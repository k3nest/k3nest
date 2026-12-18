'use client'

import {useEffect, useState} from 'react'
import {TriangleAlert} from 'lucide-react'
import type {KubeObject} from 'shared/health'
import {accountsBeyond, levelOf, LIMIT, type Unfit} from 'shared/security'
import {orders} from '../data/store'
import {useWords} from '../i18n'
import s from './Security.module.css'

/**
 * The pods of a namespace that do not fit a level, in words: what they are, and what they have
 */
export function useUnfitText(): (pods: readonly Unfit[]) => string {
    const {t} = useWords()
    return (pods: readonly Unfit[]) => pods.map(({pod, others, why}: Unfit) => t.security.pod(others ? t.security.others(pod, others) : pod, why)).join(t.security.semicolon)
}

/**
 * What somebody gets beside a namespace who may change what runs in it. Kubernetes is asked, and only for the namespaces that are chosen.
 * Nothing is shown where there is nothing
 * @param spaces the namespaces there are
 * @param chosen their names
 */
export function Exposure({spaces, chosen}: { spaces: readonly KubeObject[], chosen: readonly string[] }) {
    const {t} = useWords()
    const textOf = useUnfitText()
    const [bindings, setBindings] = useState<readonly KubeObject[]>([])
    const [unfit, setUnfit] = useState<ReadonlyMap<string, Unfit[]>>(new Map())
    const all: KubeObject[] = spaces.filter(({metadata}: KubeObject) => chosen.includes(metadata.name))
    //Those that get the limit with this
    const open: string = all.filter((space: KubeObject) => !levelOf(space)).map(({metadata}: KubeObject) => metadata.name).join()
    useEffect(() => {
        let wanted: boolean = true
        orders().read('/apis/rbac.authorization.k8s.io/v1/clusterrolebindings').then((list: KubeObject) => wanted && setBindings((list as unknown as { items?: KubeObject[] }).items ?? []), () => undefined)
        return () => {
            wanted = false
        }
    }, [])
    useEffect(() => {
        let wanted: boolean = true
        for (const name of open.split(',').filter(Boolean)) orders().manager?.unfit(name, LIMIT).then((pods: Unfit[]) => wanted && setUnfit((before) => new Map(before).set(name, pods)), () => undefined)
        return () => {
            wanted = false
        }
    }, [open])
    const lines: string[] = all.flatMap((space: KubeObject): string[] => {
        const {name} = space.metadata
        const level = levelOf(space)
        const pods: Unfit[] = level ? [] : unfit.get(name) ?? []
        const accounts: string[] = accountsBeyond(bindings, name)
        return [
            ...level === 'privileged' ? [t.security.unlimited(name)] : [],
            ...pods.length ? [t.security.unfitIn(name, textOf(pods))] : [],
            ...accounts.length ? [t.security.accounts(name, accounts.includes('*') ? undefined : accounts)] : []
        ]
    })
    return lines.length ? <ul className={s.lines} role="status">{lines.map((line: string) => <li key={line}><TriangleAlert size={15} strokeWidth={2} aria-hidden/><span>{line}</span></li>)}</ul> : null
}
