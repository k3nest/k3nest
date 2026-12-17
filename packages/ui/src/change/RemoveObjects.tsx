'use client'

import {useEffect, useState, type ReactNode} from 'react'
import type {Reason} from 'shared'
import type {ClaimView, NamespaceOverview} from 'shared/health'
import {reasonOf} from '../api/http'
import {isCustom, KINDS, pathOfKind, type Kind} from '../data/kinds'
import {orders, useKnown} from '../data/store'
import {isRouteKind} from '../edit/routes'
import {useWords, type Words} from '../i18n'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {notice, tell} from '../shell/notice'
import {isWorkload, proofOf, type Removal} from './removal'
import {removing, type Removing} from './removing'
import s from './ChangeWindow.module.css'

interface Standing {
    one: Removal
    state: 'left' | 'going' | 'gone' | 'refused'
    reason?: Reason
}

/**
 * How many objects go with the definition of their kind, by the name of the definition. Nothing as long as it is not known
 */
function useInstances(all: readonly Removal[]): ReadonlyMap<string, number> {
    const [counts, setCounts] = useState<ReadonlyMap<string, number>>(new Map())
    useEffect(() => {
        const names: string[] = all.filter(({kind}: Removal) => kind.resource === KINDS.definitions.resource).map(({name}: Removal) => name)
        if (!names.length) return
        let wanted: boolean = true
        void orders().kinds().then((kinds: Kind[]) => Promise.all(kinds.filter(({resource, group}: Kind) => names.includes(`${resource}.${group}`)).map((kind: Kind) => orders().count(pathOfKind(kind)).then((count: number) => [`${kind.resource}.${kind.group}`, count] as const))))
            .then((found) => wanted && setCounts(new Map(found)), () => undefined)
        return () => {
            wanted = false
        }
    }, [all])
    return counts
}

/**
 * The question before objects are deleted, and what became of each: nothing brings them back. One that is refused does not stop
 * the others
 * @param all of one kind, or workloads of several
 */
function RemoveObjects({all, onClose, onDone}: { all: readonly Removal[], onClose: () => void, onDone?: () => void }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const [standings, setStandings] = useState<Standing[]>(() => all.map((one: Removal) => ({one, state: 'left'})))
    const [typed, setTyped] = useState<string>('')
    const [busy, setBusy] = useState<boolean>(false)
    const [{kind, name, namespace}] = all
    const many: boolean = all.length > 1
    //The list of the routes has several kinds: what is said of one of them is true of all
    const several: boolean = all.some(({kind: one}: Removal) => one.kind !== kind.kind)
    const called: string = isWorkload(kind) ? t.place.workloads : several && all.every(({kind: one}: Removal) => isRouteKind(one.kind)) ? t.sub.routes : t.removal.kinds[kind.kind] ?? kind.kind
    const proof: string | undefined = proofOf(all)
    const overview: NamespaceOverview | undefined | null = useKnown(namespace ?? '')
    const refused: boolean = standings.some(({state}: Standing) => state === 'refused')
    const go = async (): Promise<void> => {
        const wanted: number[] = standings.flatMap(({state}: Standing, i: number) => state === 'gone' ? [] : [i])
        const put = (i: number, next: Partial<Standing>): void => setStandings((before: Standing[]) => before.with(i, {...before[i], ...next}))
        let bad: boolean = false
        setBusy(true)
        for (const i of wanted) put(i, {state: 'going', reason: undefined})
        await orders().manager!.removeEach(wanted.map((i: number) => all[i]), (n: number, error?: unknown) => {
            const reason: Reason | undefined = error === undefined ? undefined : reasonOf(error)
            //It is gone all the same when only the audit log could not be written, or when somebody else was faster
            const gone: boolean = !reason || reason.code === 'E_AUDIT' && !!reason.params?.done || reason.code === 'K8S_NotFound'
            if (reason?.code === 'E_AUDIT') notice.set(reason)
            if (!gone) bad = true
            put(wanted[n], gone ? {state: 'gone'} : {state: 'refused', reason})
        })
        setBusy(false)
        if (bad) return
        tell(many ? t.removal.doneAll(all.length) : t.removal.done(name))
        onClose()
        onDone?.()
    }
    const close = (): void => {
        if (busy) return
        onClose()
        //Some of them are gone: whoever has chosen them begins anew
        if (standings.some(({state}: Standing) => state === 'gone')) onDone?.()
    }
    const usedBy = (one: Removal): string => one.kind.kind !== 'PersistentVolumeClaim' || one.namespace !== namespace ? '' : overview?.claims.find((claim: ClaimView) => claim.name === one.name)?.usedBy.join(', ') ?? ''
    const counts: ReadonlyMap<string, number> = useInstances(all)
    const line = ({one, state, reason}: Standing): ReactNode => (
        <li key={`${one.kind.kind}/${one.namespace}/${one.name}`} data-state={state}>
            {state === 'left' ? null : <StatusMark mark={state === 'gone' ? 'ok' : state === 'refused' ? 'failed' : 'progress'} size={14} silent/>}
            <span><code>{one.name}</code>{many && isWorkload(one.kind) ? <small>{t.kind[one.kind.kind as 'Deployment']}</small> : several ? <small>{t.removal.kinds[one.kind.kind] ?? one.kind.kind}</small> : null}{one.namespace && one.namespace !== namespace ? <small>{one.namespace}</small> : null}{counts.has(one.name) ? <small>{t.removal.instances(counts.get(one.name)!)}</small> : null}{usedBy(one) ? <small>{t.facts.usedBy(usedBy(one))}</small> : null}
                {reason ? <em>{reasons.text(reason, words)}</em> : null}</span>
        </li>
    )
    const shown: boolean = many || refused || !!usedBy(all[0]) || counts.size > 0
    return (
        <Window open firm={busy} onClose={close} title={many ? t.removal.titleAll(called, all.length) : t.removal.title(isWorkload(kind) ? '' : called, name)} alert width={500} foot={(
            <div className={s.foot}><Push onPress={close}>{refused ? t.action.close : t.action.cancel}</Push><Push look="danger" isDisabled={proof !== undefined && typed.trim() !== proof} isPending={busy} onPress={() => void go()}>{refused ? t.create.again : t.editor.drop}</Push></div>
        )}>
            <div className={s.body}>
                <p className={s.text}>{isWorkload(kind) ? <><b>{many ? t.removal.workloads : t.change.removeText}</b><br/>{t.change.removeStays}</> : (isCustom(kind) ? t.removal.custom : t.removal.text[several ? 'GRPCRoute' : kind.kind] ?? t.removal.plain)}</p>
                {shown ? <ul className={s.removals} tabIndex={0} aria-label={t.removal.list}>{standings.map(line)}</ul> : null}
                {proof === undefined ? null : <Field label={many ? t.removal.typeCount(proof) : t.change.removeType(proof)} code autoFocus autoComplete="off" inputMode={many ? 'numeric' : undefined} value={typed} onChange={setTyped}/>}
            </div>
        </Window>
    )
}

export default function RemovingWindow() {
    const one: Removing | undefined = removing.use()
    return one?.all.length ? <RemoveObjects key={one.all.map(({kind, namespace, name}: Removal) => `${kind.kind}/${namespace}/${name}`).join()} all={one.all} onClose={() => removing.set(undefined)} onDone={one.onDone}/> : null
}
