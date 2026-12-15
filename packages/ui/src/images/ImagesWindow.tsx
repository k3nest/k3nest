'use client'

import {useEffect, useRef, useState, type ReactNode} from 'react'
import type {Reason} from 'shared'
import type {NamespaceOverview, WorkloadGroup, WorkloadView} from 'shared/health'
import {reasonOf} from '../api/http'
import {Conflict, type ImageChange, type Keeper} from '../change/orders'
import {outcomeOf, podsOf, type Outcome} from '../change/outcome'
import type {Difference} from '../change/patch'
import {Changes} from '../change/Changes'
import {orders, useNamespace} from '../data/store'
import {useWords, type Words} from '../i18n'
import {few} from '../lib/few'
import {Link} from '../lib/Link'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {workloadHref} from '../shell/nav'
import {isImage, type ImageOrder, type ImageRow} from './model'
import c from '../change/ChangeWindow.module.css'
import s from './ImagesPage.module.css'

interface Standing {
    state: 'left' | 'going' | 'sent' | 'refused' | 'conflict' | 'surplus'
    reason?: Reason
    /**
     * What else would change, when nothing was written because of it
     */
    surplus?: Difference[]
    /**
     * The pods there were: their trouble is not the fault of the change
     */
    before?: ReadonlySet<string>
    at?: number
}

const viewOf = (overview: NamespaceOverview | undefined | null, {target: {kind, name}}: ImageOrder): WorkloadView | undefined =>
    overview?.groups.flatMap((group: WorkloadGroup) => group.workloads).find((one: WorkloadView) => one.kind === kind && one.name === name)

/**
 * What will change, and then what became of each workload. Kubernetes tries each before it is written. One that is refused does
 * not stop the others
 * @param onClose gets the containers whose image was changed
 */
export function ImagesWindow({namespace, all, onClose}: { namespace: string, all: ImageOrder[], onClose: (done: string[]) => void }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const overview: NamespaceOverview | undefined | null = useNamespace(namespace, 'kind')
    const [standings, setStandings] = useState<Standing[]>(() => all.map(() => ({state: 'left'})))
    const [now, setNow] = useState<number>(0)
    const latest = useRef<NamespaceOverview | undefined | null>(overview)
    latest.current = overview
    const begun: boolean = standings.some(({state}: Standing) => state !== 'left')
    const busy: boolean = standings.some(({state}: Standing) => state === 'going')
    const wrong: boolean = all.some(({order}: ImageOrder) => order.images.some(({to}: ImageChange) => !isImage(to)))
    useEffect(() => {
        if (!begun) return
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
    }, [begun])
    const put = (i: number, next: Standing): void => setStandings((before: Standing[]) => before.with(i, next))
    const change = async (i: number, accepted: boolean): Promise<void> => {
        const {target, order} = all[i]
        const before: ReadonlySet<string> = podsOf(viewOf(latest.current, all[i]))
        put(i, {state: 'going'})
        try {
            const surplus: Difference[] | undefined = await orders().change(target, order, accepted)
            put(i, surplus ? {state: 'surplus', surplus} : {state: 'sent', before, at: Date.now()})
        } catch (error) {
            put(i, error instanceof Conflict ? {state: 'conflict'} : {state: 'refused', reason: reasonOf(error)})
        }
    }
    const go = (wanted: number[]): void => void few(4, wanted, (i: number) => change(i, false))
    const failed: number[] = standings.flatMap(({state}: Standing, i: number) => state === 'refused' ? [i] : [])
    const close = (): void => busy ? undefined : onClose(all.flatMap(({rows}: ImageOrder, i: number) => standings[i].state === 'sent' ? rows.map(({key}: ImageRow) => key) : []))
    const keepers: string[] = [...new Set(all.flatMap(({rows}: ImageOrder) => rows[0].keeper ? [rows[0].keeper] : []).map(({by, name}: Keeper) => t.change.keeper[by](name)))]
    const line = (one: ImageOrder, i: number): ReactNode => {
        const {state, reason, surplus, before, at} = standings[i]
        const view: WorkloadView | undefined = viewOf(overview, one)
        const outcome: Outcome | undefined = state === 'sent' && view ? outcomeOf('image', before!, view, now - at! > 2500) : undefined
        const bad: boolean = state === 'refused' || state === 'conflict' || outcome?.state === 'failed'
        return (
            <li key={`${one.target.kind}/${one.target.name}`}>
                <p><StatusMark mark={bad ? 'failed' : state === 'surplus' || outcome?.state === 'warning' ? 'warning' : state === 'left' ? 'idle' : outcome?.state === 'done' ? 'ok' : 'progress'} size={15} silent/><Link href={workloadHref(one.target)}>{one.target.name}</Link><small>{t.kind[one.target.kind]}</small>
                    {state === 'left' ? null : <em role="status">{state === 'sent' ? outcome?.state === 'done' ? t.change.done : outcome?.reason ? reasons.text(outcome.reason, words) : view?.paused ? t.running.paused : t.change.sent : state === 'going' ? t.change.sent : ''}</em>}</p>
                <dl>{one.order.images.map(({container, from, to}: ImageChange) => <div key={container}><dt>{container}</dt><dd><del>{from}</del><ins data-bad={!isImage(to) || undefined}>{to}</ins></dd></div>)}</dl>
                {state === 'conflict' ? <p className={s.wrong}>{t.change.conflict}</p> : reason ? <p className={s.wrong}>{reasons.text(reason, words)}{reason.raw ? <small>{reason.raw}</small> : null}</p> : null}
                {surplus ? <><p className={c.warn}><span>{t.change.surplus}</span></p><Changes all={surplus}/><div><Push small onPress={() => void change(i, true)}>{t.change.anyway}</Push></div></> : null}
            </li>
        )
    }
    return (
        <Window open firm={busy} onClose={close} title={begun ? t.images.title : t.images.review(all.length)} width={720} foot={<div className={c.foot}>{begun ? <>{failed.length && !busy ? <Push onPress={() => go(failed)}>{t.create.again}</Push> : null}<Push look="main" isPending={busy} onPress={close}>{t.action.close}</Push></> : <><Push onPress={close}>{t.action.cancel}</Push><Push look="main" isDisabled={wrong} onPress={() => go(all.map((_: ImageOrder, i: number) => i))}>{t.images.apply}</Push></>}</div>}>
            <div className={c.body}>
                <p className={c.text}>{begun ? busy ? t.change.sent : t.change.background : wrong ? t.images.wrong : t.change.imageText}</p>
                {begun ? null : <>{keepers.map((text: string) => <p key={text} className={c.warn}><StatusMark mark="warning" size={15} silent/>{text}</p>)}{all.some(({rows}: ImageOrder) => rows[0].paused) ? <p className={c.warn}><StatusMark mark="warning" size={15} silent/>{t.images.paused(all.filter(({rows}: ImageOrder) => rows[0].paused).map(({target}: ImageOrder) => target.name).join(', '))}</p> : null}</>}
                <ul className={s.lines}>{all.map(line)}</ul>
            </div>
        </Window>
    )
}
