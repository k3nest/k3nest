'use client'

import {useMemo, useState} from 'react'
import type {KubeObject, WorkloadView} from 'shared/health'
import {askFor} from '../change/asked'
import {revisionsOf, selectorOf, type Revision} from '../change/orders'
import type {ListState} from '../data/list'
import {useList, useReachable} from '../data/store'
import {useWords} from '../i18n'
import {Age} from '../parts/Age'
import {Push} from '../parts/Push'
import s from './Versions.module.css'

/**
 * So many are shown at first
 */
const FIRST: number = 4

const tagIn = (image: string): string => /[^/]+$/.exec(image)?.[0] ?? image

/**
 * The versions of a workload that Kubernetes keeps, the newest first, as they are now
 * @returns undefined until they are known, and for what has none
 */
export function useVersions(one: WorkloadView, object: KubeObject | undefined): { all: Revision[], counts: ReadonlyMap<string, [ready: number, pods: number]> } | undefined {
    const kept: string | undefined = {Deployment: 'replicasets', StatefulSet: 'controllerrevisions', DaemonSet: 'controllerrevisions'}[one.kind as string]
    const selector: string = object ? selectorOf(object) : ''
    const state: ListState = useList(kept && selector ? {path: `/apis/apps/v1/namespaces/${encodeURIComponent(one.namespace)}/${kept}`, labelSelector: selector} : undefined)
    return useMemo(() => object && state.items ? {
        all: revisionsOf(object, state.items),
        counts: new Map(state.items.filter(({spec}: KubeObject) => spec).map(({metadata, spec, status}: KubeObject) => [metadata.name, [status?.readyReplicas ?? 0, spec.replicas ?? 0]]))
    } : undefined, [object, state.items])
}

/**
 * The versions as a list, with the way back to each
 */
export function Versions({workload: one, versions, may}: { workload: WorkloadView, versions: NonNullable<ReturnType<typeof useVersions>>, may: boolean }) {
    const {t} = useWords()
    const off: boolean = !useReachable('cluster')
    const [whole, setWhole] = useState<boolean>(false)
    const {all, counts} = versions
    return (
        <>
            <ul className={s.versions}>
                {(whole ? all : all.slice(0, FIRST)).map(({number, at, images, cause, keptIn}: Revision, i: number) => {
                    const count = counts.get(keptIn)
                    return (
                        <li key={keptIn} data-present={!i || undefined}>
                            <p>
                                <b className="num">{t.running.version(number)}</b>
                                {i ? null : <span className={s.present}>{t.running.present}</span>}
                                {count?.[1] ? <span className="num">{t.running.pods(...count)}</span> : null}
                                {i && may ? <Push small look="quiet" isDisabled={off} aria-label={t.running.rollBackTo(number)} onPress={() => askFor('rollBack', one, number)}>{t.running.rollBack}</Push> : null}
                            </p>
                            <p className={s.sub}><span className="mono">{[...new Set(images.map(tagIn))].join(', ')}</span>{at ? <Age at={at} form="ago"/> : null}</p>
                            {cause ? <p className={s.sub}>{cause}</p> : null}
                        </li>
                    )
                })}
            </ul>
            {all.length > FIRST ? <Push small look="quiet" aria-expanded={whole} onPress={() => setWhole(!whole)}>{whole ? t.running.few : t.running.all(all.length)}</Push> : null}
        </>
    )
}
