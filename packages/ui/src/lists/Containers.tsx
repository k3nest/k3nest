'use client'

import type {ReactNode} from 'react'
import {Link} from '../lib/Link'
import type {KubeObject, Mark} from 'shared/health'
import {KINDS, keyOfKind} from '../data/kinds'
import {useWords} from '../i18n'
import {StatusMark} from '../parts/StatusMark'
import {objectHref} from '../shell/nav'
import box from './ObjectPage.module.css'
import s from './Containers.module.css'

interface Reference {
    name: string
    key?: string
    optional?: boolean
}

interface Variable {
    name: string
    value?: string
    valueFrom?: { configMapKeyRef?: Reference, secretKeyRef?: Reference, fieldRef?: { fieldPath: string }, resourceFieldRef?: { resource: string } }
}

interface Container {
    name: string
    image?: string
    imagePullPolicy?: string
    command?: string[]
    args?: string[]
    ports?: { name?: string, containerPort: number, protocol?: string }[]
    resources?: { requests?: Record<string, string>, limits?: Record<string, string> }
    env?: Variable[]
    envFrom?: { prefix?: string, configMapRef?: Reference, secretRef?: Reference }[]
    volumeMounts?: { name: string, mountPath: string, readOnly?: boolean, subPath?: string }[]
}

interface Volume {
    name: string
    configMap?: { name: string }
    secret?: { secretName: string }
    persistentVolumeClaim?: { claimName: string }
    hostPath?: { path: string }
    emptyDir?: object
}

interface Status {
    name: string
    ready?: boolean
    restartCount?: number
    state?: Record<string, { reason?: string, exitCode?: number } | undefined>
}

/**
 * How a container is, beside the judgement of its pod
 */
function markOf({ready, state = {}}: Status): Mark {
    if (state.running) return ready === false ? 'progress' : 'ok'
    if (state.terminated) return state.terminated.exitCode ? 'failed' : 'ok'
    return /BackOff|Err|Invalid/.test(state.waiting?.reason ?? '') ? 'failed' : 'progress'
}

/**
 * The containers of a template or a pod, with what they are made of: to read, as everything else in the first version
 */
export function Containers({template, namespace, statuses}: { template: KubeObject, namespace: string, statuses?: { containerStatuses?: Status[], initContainerStatuses?: Status[] } }) {
    const {t} = useWords()
    const {containers = [], initContainers = [], volumes = []} = (template.spec ?? {}) as { containers?: Container[], initContainers?: Container[], volumes?: Volume[] }
    const states: Status[] = [...statuses?.containerStatuses ?? [], ...statuses?.initContainerStatuses ?? []]
    const to = (kind: 'configMaps' | 'secrets' | 'claims', name: string, key?: string): ReactNode => <Link href={objectHref(keyOfKind(KINDS[kind]), namespace, name)}>{KINDS[kind].kind} {name}{key ? ` · ${key}` : ''}</Link>
    const volumeOf = (name: string): ReactNode => {
        const volume: Volume | undefined = volumes.find((each: Volume) => each.name === name)
        if (volume?.configMap) return to('configMaps', volume.configMap.name)
        if (volume?.secret) return to('secrets', volume.secret.secretName)
        if (volume?.persistentVolumeClaim) return to('claims', volume.persistentVolumeClaim.claimName)
        return volume?.hostPath ? `hostPath ${volume.hostPath.path}` : volume?.emptyDir ? 'emptyDir' : name
    }
    const valueOf = ({value, valueFrom}: Variable): ReactNode => {
        if (valueFrom?.configMapKeyRef) return to('configMaps', valueFrom.configMapKeyRef.name, valueFrom.configMapKeyRef.key)
        if (valueFrom?.secretKeyRef) return to('secrets', valueFrom.secretKeyRef.name, valueFrom.secretKeyRef.key)
        return valueFrom ? valueFrom.fieldRef?.fieldPath ?? valueFrom.resourceFieldRef?.resource ?? '' : value ?? '""'
    }
    const row = (name: string, value: ReactNode): ReactNode => <><dt>{name}</dt><dd>{value}</dd></>
    const amounts = (all: Record<string, string> | undefined): string => Object.entries(all ?? {}).map(([name, value]) => `${name} ${value}`).join(', ')
    const one = (container: Container, init: boolean): ReactNode => {
        const {name, image, imagePullPolicy, command, args, ports, resources, env = [], envFrom = [], volumeMounts = []} = container
        const state: Status | undefined = states.find((each: Status) => each.name === name)
        return (
            <section key={`${init}/${name}`} className={box.box}>
                <h2>{state ? <StatusMark mark={markOf(state)} size={14}/> : null}{name}{init ? <span>{t.change.init}</span> : null}{state?.restartCount ? <span className="num">{t.workload.restarts(state.restartCount)}</span> : null}</h2>
                <dl className={s.rows}>
                    {row(t.workload.image, <code>{image}</code>)}
                    {imagePullPolicy ? row(t.object.pull, imagePullPolicy) : null}
                    {command?.length ? row(t.object.command, <code>{command.join(' ')}</code>) : null}
                    {args?.length ? row(t.object.args, <code>{args.join(' ')}</code>) : null}
                    {ports?.length ? row(t.object.ports, ports.map((port) => `${port.containerPort}/${port.protocol ?? 'TCP'}${port.name ? ` (${port.name})` : ''}`).join(', ')) : null}
                    {resources?.requests ? row(t.object.requests, amounts(resources.requests)) : null}
                    {resources?.limits ? row(t.object.limits, amounts(resources.limits)) : null}
                    {env.length || envFrom.length ? row(t.object.environment, (
                        <ul className={s.list}>
                            {envFrom.map((each, i: number) => <li key={i}>{each.configMapRef ? to('configMaps', each.configMapRef.name) : each.secretRef ? to('secrets', each.secretRef.name) : null}{each.prefix ? <code>{each.prefix}*</code> : null}</li>)}
                            {env.map((each: Variable) => <li key={each.name}><code>{each.name}</code><span>{valueOf(each)}</span></li>)}
                        </ul>
                    )) : null}
                    {volumeMounts.length ? row(t.object.mounts, <ul className={s.list}>{volumeMounts.map((mount) => <li key={mount.mountPath}><code>{mount.mountPath}</code><span>{volumeOf(mount.name)}</span></li>)}</ul>) : null}
                </dl>
            </section>
        )
    }
    return <>{containers.map((container: Container) => one(container, false))}{initContainers.map((container: Container) => one(container, true))}</>
}
