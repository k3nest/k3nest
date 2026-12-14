'use client'

import type {ReactNode} from 'react'
import {Link} from '../lib/Link'
import type {KubeObject} from 'shared/health'
import {KINDS, keyOfKind} from '../data/kinds'
import {useWords} from '../i18n'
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

export interface Container {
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

export interface Volume {
    name: string
    configMap?: { name: string }
    secret?: { secretName: string }
    persistentVolumeClaim?: { claimName: string }
    hostPath?: { path: string }
    emptyDir?: object
}

/**
 * What a container is made of
 */
export function ContainerFacts({container, volumes, namespace, image: shown = true}: { container: Container, volumes: Volume[], namespace: string, image?: boolean }) {
    const {t} = useWords()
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
    const {image, imagePullPolicy, command, args, ports, resources, env = [], envFrom = [], volumeMounts = []} = container
    return (
        <dl className={s.rows}>
            {shown ? row(t.workload.image, <code>{image}</code>) : null}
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
    )
}

/**
 * The containers of a template: to read
 */
export function Containers({template, namespace}: { template: KubeObject, namespace: string }) {
    const {t} = useWords()
    const {containers = [], initContainers = [], volumes = []} = (template.spec ?? {}) as { containers?: Container[], initContainers?: Container[], volumes?: Volume[] }
    const one = (container: Container, init: boolean): ReactNode => (
        <section key={`${init}/${container.name}`} className={box.box}>
            <h2>{container.name}{init ? <span>{t.change.init}</span> : null}</h2>
            <ContainerFacts container={container} volumes={volumes} namespace={namespace}/>
        </section>
    )
    return <>{containers.map((container: Container) => one(container, false))}{initContainers.map((container: Container) => one(container, true))}</>
}
