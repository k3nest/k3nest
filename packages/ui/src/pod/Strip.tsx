'use client'

import type {ReactNode} from 'react'
import type {KubeObject, WorkloadView} from 'shared/health'
import {askFor} from '../change/asked'
import {scalerOf, scalerView, type ScalerView} from '../change/scaler'
import type {ListState} from '../data/list'
import {useList, useReachable, useRight} from '../data/store'
import {useHistory, workloadUsage} from '../data/history'
import {claimOf, type Claim, type PodUse, type Used} from '../data/usage'
import {useWords} from '../i18n'
import {PodCells} from '../parts/PodCells'
import {Push} from '../parts/Push'
import {LEAST, UsageLine} from '../parts/UsageLine'
import {StatusMark} from '../parts/StatusMark'
import s from './Strip.module.css'

/**
 * The numbers of a workload at a glance: how many serve, who sets how many there are, and what they use
 */
export function Strip({workload: one, template, usage, may}: { workload: WorkloadView, template: KubeObject | undefined, usage: ReadonlyMap<string, PodUse>, may: boolean }) {
    const {t, format} = useWords()
    const scalable: boolean = one.kind === 'Deployment' || one.kind === 'StatefulSet'
    const timed: boolean = one.kind === 'CronJob' || one.kind === 'Job'
    const off: boolean = !useReachable('cluster')
    const create: boolean = useRight(one.namespace, 'create:autoscaling/horizontalpodautoscalers')
    const scalers: ListState = useList(scalable ? {path: `/apis/autoscaling/v2/namespaces/${encodeURIComponent(one.namespace)}/horizontalpodautoscalers`} : undefined)
    const found: KubeObject | undefined = scalerOf(scalers.items, one)
    const scaler: ScalerView | undefined = found && scalerView(found)
    const measured: PodUse[] = one.pods.flatMap(({name}) => usage.get(name) ?? [])
    //Of all its pods over the last hours, also those that are gone
    const history = useHistory(one.namespace)
    const past = history && workloadUsage(history, one.kind, one.name)
    const use = (of: keyof Used, title: string, text: (value: number) => string): ReactNode => {
        const sum: number = measured.reduce((total: number, each: PodUse) => total + each[of], 0)
        const [request, limit] = [claimOf(template, 'requests', of), claimOf(template, 'limits', of)]
        //A share of a sum that some containers are not part of would be wrong
        const most: Claim | undefined = [limit, request].find((claim: Claim | undefined) => claim && !claim.open)
        const share: number | undefined = most?.sum ? sum / (most.sum * measured.length) : undefined
        const say = (claim: Claim | undefined, words: (value: string) => string): string => claim ? words(text(claim.sum * measured.length)) : ''
        return (
            <section className={s.card}>
                <h2>{title}</h2>
                {measured.length ? (
                    <>
                        <p className={s.value}><b className="num">{text(sum)}</b>{share === undefined ? null : <i className={s.share} data-high={most === limit && share >= .9 || undefined} aria-hidden><i style={{width: `${Math.min(100, Math.round(share * 100))}%`}}/></i>}</p>
                        <p className={s.sub}>{request || limit ? [say(request, t.running.request), say(limit, t.running.limit), request?.open || limit?.open ? t.running.partly : ''].filter(Boolean).join(' · ') : t.running.unset}</p>
                        {history && past ? <UsageLine compact label={title} at={history.at} values={past[of]} every={history.every} text={text} least={LEAST[of]}/> : null}
                    </>
                ) : <p className={s.sub}>{t.running.unknown}</p>}
            </section>
        )
    }
    return (
        <div className={s.strip}>
            {timed ? null : (
                <section className={s.card}>
                    <h2>{t.running.replicas}{may && scalable ? <Push small look="quiet" isDisabled={off} onPress={() => askFor(one.wanted ? 'scale' : 'start', one)}>{t.running.adjust}</Push> : null}</h2>
                    <p className={s.value}><b className="num">{one.ready}/{one.wanted}</b><PodCells workload={one} large/></p>
                    <p className={s.sub}>{one.paused ? <><StatusMark mark="warning" size={12} silent/>{t.running.paused}</> : t.running.ready(one.ready, one.wanted)}</p>
                </section>
            )}
            {scalable && scalers.items ? (
                <section className={s.card}>
                    <h2>{t.scaler.title}{create ? <Push small look="quiet" isDisabled={off} onPress={() => askFor('autoscale', one)}>{scaler ? t.running.adjust : t.scaler.set}</Push> : null}</h2>
                    {scaler ? (
                        <>
                            <p className={s.value}><b>{t.scaler.range(scaler.min, scaler.max)}</b></p>
                            <p className={s.sub}>{scaler.trouble ? <><StatusMark mark="warning" size={12} silent/><span title={scaler.trouble.message}>{t.scaler.trouble}</span></> : scaler.targets.map(({of, target, current}) => <span key={of} className="num">{of === 'cpu' ? t.scaler.cpuShort : t.scaler.memoryShort} {t.scaler.now(current === undefined ? '—' : `${current}%`, target)}</span>)}</p>
                        </>
                    ) : <p className={s.sub}>{t.scaler.off}</p>}
                </section>
            ) : null}
            {use('cpu', t.running.cpu, (value: number) => format.cpu(value))}
            {use('memory', t.running.memory, (value: number) => format.bytes(value))}
        </div>
    )
}
