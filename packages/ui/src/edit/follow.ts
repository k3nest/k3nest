import type {IngressEntry, PathEntry, RuleEntry, ServiceEntry, ServicePort} from './entries.ts'
import type {BackendEntry, RouteEntry, RouteRuleEntry} from './routes.ts'

/*
 * In the form of a workload, what leads to one of its Services follows it while it is edited: a port that gets another number or name,
 * and a new Service that gets another name. Only what pointed at the old value: what pointed elsewhere stays
 */

export interface Leading {
    routes: RouteEntry[]
    ingresses: IngressEntry[]
}

/**
 * @param was the name of the Service as it was a moment ago, as the form shows it: also where it is still left empty
 * @param now the same, now
 * @param first whether it is the first Service: a backend that names none means it
 * @param elsewhere the names of the other Services, of the form and of the namespace: one of those is not meant by its name
 */
export function followed({routes, ingresses}: Leading, before: ServiceEntry, after: ServiceEntry, was: string, now: string, first: boolean, elsewhere: ReadonlySet<string>): Leading {
    const means = (service: string): boolean => service.trim() ? service.trim() === was && !elsewhere.has(was) : first
    //A port that was added or taken away moves the others: nothing is said of them then
    const changes: [from: ServicePort, to: ServicePort][] = before.ports.length === after.ports.length ? before.ports.map((port: ServicePort, i: number): [ServicePort, ServicePort] => [port, after.ports[i]]) : []
    const number = (port: string): string => {
        const found = changes.find(([from]) => from.port.trim() && from.port.trim() === port.trim())
        return found ? found[1].port.trim() : port
    }
    const name = (port: string): string => {
        const found = changes.find(([from]) => from.name.trim() && from.name.trim() === port.trim())
        return found ? found[1].name.trim() : port
    }
    const renamed = (service: string): string => service.trim() && service.trim() === was && was !== now && !elsewhere.has(was) ? now : service
    //The same one where nothing changes: the draft is compared with the one it was opened with
    const kept = <T extends { service: string, port: string }>(one: T, service: string, port: string): T => service === one.service && port === one.port ? one : {...one, service, port}
    const backend = (one: BackendEntry): BackendEntry => means(one.service) ? kept(one, renamed(one.service), number(one.port)) : one
    const path = (one: PathEntry): PathEntry => {
        if (!means(one.service) || one.origin?.backend?.resource) return one
        const port: string = /^\d+$/.test(one.port.trim()) ? number(one.port) : name(one.port)
        return kept(one, renamed(one.service), port)
    }
    const same = <T>(all: T[], next: T[]): T[] => next.every((one: T, i: number) => one === all[i]) ? all : next
    return {
        routes: same(routes, routes.map((route: RouteEntry) => {
            const rules: RouteRuleEntry[] = route.rules.map((rule: RouteRuleEntry) => {
                const backends: BackendEntry[] = same(rule.backends, rule.backends.map(backend))
                return backends === rule.backends ? rule : {...rule, backends}
            })
            return same(route.rules, rules) === route.rules ? route : {...route, rules}
        })),
        ingresses: same(ingresses, ingresses.map((ingress: IngressEntry) => {
            const rules: RuleEntry[] = ingress.rules.map((rule: RuleEntry) => {
                const paths: PathEntry[] = same(rule.paths, rule.paths.map(path))
                return paths === rule.paths ? rule : {...rule, paths}
            })
            return same(ingress.rules, rules) === ingress.rules ? ingress : {...ingress, rules}
        }))
    }
}
