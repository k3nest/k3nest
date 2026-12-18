import {isDefaultIngressClass} from './classes.js'
import type {KubeObject} from './types.js'

/*
 * How requests over HTTP are sent on to HTTPS. With the Gateway API a second route does it, beside the one of the application. An Ingress
 * has no such thing: each controller has a way of its own
 */

/**
 * On the route that only redirects: the name of the one it stands beside
 */
export const REDIRECTS: string = 'k3nest.dev/redirects'

/**
 * The route a route redirects for, where k3nest has made it for one
 */
export const redirectsFor = ({metadata}: Pick<KubeObject, 'metadata'>): string | undefined => metadata.annotations?.[REDIRECTS]

/**
 * The Middleware of Traefik that does it for all Ingresses. One for the cluster, in the namespace of Traefik: an Ingress names it together
 * with its namespace, so it goes on working when it is taken to another one
 */
export const REDIRECTOR: string = 'k3nest-redirect'

/**
 * On an Ingress: the Middlewares its requests go through, several with commas between them
 */
export const MIDDLEWARES: string = 'traefik.ingress.kubernetes.io/router.middlewares'

const END: string = `-${REDIRECTOR}@kubernetescrd`

export const refOfRedirector = (namespace: string): string => `${namespace}${END}`

export const middlewaresOf = ({metadata}: Pick<KubeObject, 'metadata'>): string[] => (metadata.annotations?.[MIDDLEWARES] ?? '').split(',').map((one: string): string => one.trim()).filter(Boolean)

/**
 * The namespace of the Middleware an Ingress is redirected by, if it names that of k3nest
 */
export const redirectorOf = (ingress: Pick<KubeObject, 'metadata'>): string | undefined => middlewaresOf(ingress).find((one: string): boolean => one.endsWith(END))?.slice(0, -END.length)

export const TRAEFIK_CONTROLLER: string = 'traefik.io/ingress-controller'

/**
 * Who looks after the Ingresses of a class
 * @param className empty for the default one
 */
export const controllerOfClass = (classes: readonly KubeObject[], className: string | undefined): string | undefined =>
    classes.find((one: KubeObject): boolean => className ? one.metadata.name === className : isDefaultIngressClass(one))?.spec?.controller

/**
 * Whether an Ingress names the Middleware, and it is not there. Traefik then answers nothing at all for it, neither over HTTP nor over
 * HTTPS (tried with 3.7)
 * @param ingress
 * @param classes undefined when they are not loaded, as the Middlewares
 * @param redirectors
 */
export function isCutOff(ingress: KubeObject, classes: readonly KubeObject[] | undefined, redirectors: readonly KubeObject[] | undefined): boolean {
    const home: string | undefined = redirectorOf(ingress)
    return home !== undefined && !!classes && !!redirectors && controllerOfClass(classes, ingress.spec?.ingressClassName) === TRAEFIK_CONTROLLER
        && !redirectors.some(({metadata}: KubeObject): boolean => metadata.name === REDIRECTOR && metadata.namespace === home)
}
