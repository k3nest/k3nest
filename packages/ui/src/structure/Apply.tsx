'use client'

import {useEffect, useState, type ReactNode} from 'react'
import {Check} from 'lucide-react'
import {Checkbox} from 'react-aria-components/Checkbox'
import {lossKey, type ClusterRanges, type Finding, type NodeView, type Reason, type StructureChange, type StructurePlan} from 'shared'
import type {Permission} from 'shared/access'
import {limitOf, outcomeOf} from 'shared/structure'
import {reasonOf} from '../api/http'
import {orders} from '../data/store'
import {useWords, type Words} from '../i18n'
import {Findings} from '../nodes/Findings'
import {segmentOf} from '../nodes/state'
import {segmentName} from '../parts/BuildTrack'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {Refusal, useAgain, type Again} from '../session/again'
import {Refused} from '../session/Card'
import {tell} from '../shell/notice'
import {gibibytesOf, sizeOf, type Size} from './draft'
import {sizeText} from './Structure'
import s from './Structure.module.css'

type Part = StructurePlan['parts'][number]

/**
 * What the set needs: the one for which the password is asked
 */
const permissionOf = (changes: readonly StructureChange[]): Permission => changes.some((change: StructureChange) => change.do === 'remove') ? 'nodes.remove'
    : changes.some((change: StructureChange) => change.do === 'join') ? 'nodes.add.external'
        : changes.some((change: StructureChange) => change.do !== 'add') ? 'nodes.change' : 'nodes.add'

function titleOf({nodes, plan}: Part, change: StructureChange, {t}: Words): string {
    const names: string = nodes.join(t.structure.comma)
    switch (change.do) {
        case 'add':
        case 'join':
            return plan.findings.some(({code}: Finding) => code === 'FIRST_SERVER') ? t.structure.step.create(nodes[0] ?? '') : t.structure.step.add(names, change.do === 'join' ? change.machine.role : change.role)
        case 'role':
            return t.structure.step.role(names, change.role)
        case 'resize':
            return t.structure.step.resize(names)
        case 'remove':
            return t.structure.step.remove(names)
    }
}

function noteOf(change: StructureChange, nodes: readonly NodeView[], words: Words): string | undefined {
    const {t} = words
    if (change.do === 'join') return t.structure.step.overSsh(change.machine.host)
    if (change.do === 'role') return undefined
    const node: NodeView | undefined = 'node' in change ? nodes.find(({name}: NodeView) => name === change.node) : undefined
    if (change.do === 'remove') return node?.kind === 'vm' ? t.structure.step.destroyed : t.structure.step.unregistered
    const size: Size = {cpus: change.cpus ?? 0, memory: change.memory ?? 0, disk: gibibytesOf(change.disk ?? '')}
    if (change.do === 'add') return [t.structure.step.machine(sizeText(size, words)), ...change.lan ? [`${t.nodes.addresses.lan} ${change.lan}`] : []].join(' · ')
    const was: Size | undefined = node && sizeOf(node)
    return was ? t.structure.step.sizes(sizeText(was, words), sizeText(size, words)) : sizeText(size, words)
}

/**
 * What is said of a step beside its title. What is in order is not said, and nothing twice
 */
function saidOf(parts: readonly Part[], words: Words): Finding[][] {
    const told: Set<string> = new Set()
    return parts.map(({plan}: Part) => plan.findings.filter((finding: Finding) => {
        if (finding.level === 'ok' || finding.level === 'loss') return false
        const text: string = words.reasons.text(finding, words)
        if (told.has(text)) return false
        told.add(text)
        return true
    }))
}

function Loss({finding, ticked, onTick}: { finding: Finding, ticked: boolean, onTick: (ticked: boolean) => void }) {
    const words: Words = useWords()
    return (
        <div className={s.loss}>
            <Checkbox isSelected={ticked} onChange={onTick} className={s.tick}><span className={s.box} aria-hidden><Check size={13} strokeWidth={3}/></span><span>{words.reasons.text(finding, words)}</span></Checkbox>
            {finding.items?.length ? <ul>{finding.items.map((item) => <li key={`${item.namespace}/${item.name}`}><code>{item.name}</code><span>{[item.namespace, item.detail && words.reasons.text(item.detail, words)].filter(Boolean).join(' · ')}</span></li>)}</ul> : null}
        </div>
    )
}

function Deciding({changes, plan, nodes, changed, onAgain, onClose}: { changes: StructureChange[], plan: StructurePlan, nodes: readonly NodeView[], changed: boolean, onAgain: () => void, onClose: (done: boolean) => void }) {
    const words: Words = useWords()
    const {t} = words
    const again: Again = useAgain(permissionOf(changes))
    const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set())
    const [typed, setTyped] = useState<string>('')
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const [ranges, setRanges] = useState<ClusterRanges>()
    useEffect(() => {
        if (!nodes.length) orders().structure?.ranges().then(setRanges, () => undefined)
    }, [nodes])
    const losses: string[] = plan.parts.flatMap(({nodes: [node = ''], plan: {findings}}: Part) => findings.flatMap(({allow}: Finding) => allow ? [lossKey(node, allow)] : []))
    const open: number = losses.filter((key: string) => !ticked.has(key)).length
    const named: boolean = plan.confirm === undefined || typed.trim() === plan.confirm
    const ready: boolean = plan.startable && !open && named && !again.missing
    const said: Finding[][] = saidOf(plan.parts, words)
    const go = (): void => {
        setBusy(true)
        setReason(undefined)
        again.send(() => orders().structure!.apply(changes, plan.hash, [...ticked], plan.confirm === undefined ? undefined : typed.trim())).then(() => {
            tell(t.structure.ordered)
            onClose(true)
        }, (error: unknown) => {
            setBusy(false)
            if (error instanceof Refusal) return
            const why: Reason = reasonOf(error)
            if (why.code === 'E_PLAN_CHANGED') onAgain()
            else setReason(why)
        })
    }
    const gone: string[] = changes.flatMap((change: StructureChange) => change.do === 'remove' ? [change.node] : [])
    const ends: boolean = nodes.length > 0 && !outcomeOf(changes, nodes).nodes
    const submit: string = !nodes.length ? t.structure.create : ends ? t.structure.end : gone.length ? t.structure.applyAndRemove(gone.length === 1 ? gone[0]! : t.structure.countOf(gone.length)) : t.structure.apply
    return (
        <Window open firm tall={plan.parts.length > 3 || losses.length > 0} onClose={() => busy || onClose(false)} title={nodes.length ? t.structure.applyTitle : t.structure.createTitle} width={620} foot={
            <form className={s.confirm} onSubmit={(event) => {
                event.preventDefault()
                if (ready && !busy) go()
            }}>
                {plan.startable && plan.confirm !== undefined ? <Field label={/^\d+$/.test(plan.confirm) ? t.structure.typeCount(plan.confirm) : t.removing.type(plan.confirm)} code autoComplete="off" value={typed} onChange={setTyped}/> : null}
                {plan.startable ? again.field : null}
                <Refused reason={reason}/>
                <div className={s.foot}>
                    <Push isDisabled={busy} onPress={() => onClose(false)}>{t.structure.back}</Push>
                    <Push look={losses.length || gone.length ? 'danger' : 'main'} type="submit" isDisabled={!ready} isPending={busy}>{plan.startable && open ? t.removing.ticks(open) : submit}</Push>
                </div>
            </form>
        }>
            {changed ? <p className={s.changed} role="alert"><StatusMark mark="warning" size={15} silent/>{words.reasons.text({code: 'E_PLAN_CHANGED'}, words)}</p> : null}
            {!nodes.length && ranges ? <p className={s.dim}>{t.structure.rangesWill(ranges.pods, ranges.services)}</p> : null}
            {plan.findings.length ? <Findings findings={plan.findings} label={t.structure.applyTitle}/> : null}
            <ol className={s.steps}>
                {plan.parts.map((part: Part, i: number): ReactNode => {
                    const change: StructureChange = changes[part.change]!
                    const note: string | undefined = noteOf(change, nodes, words)
                    return (
                        <li key={part.change}>
                            <i className="num">{i + 1}</i>
                            <div>
                                <b>{titleOf(part, change, words)}</b>
                                {note ? <span className="num">{note}</span> : null}
                                {said[i]!.length ? <Findings findings={said[i]!} label={titleOf(part, change, words)}/> : null}
                                {change.do !== 'add' && change.do !== 'join' && limitOf(part.plan.steps) ? <span>{t.removing.wayBack(segmentName({code: segmentOf(limitOf(part.plan.steps)!), state: 'pending', steps: [], limit: true}, t))}</span> : null}
                                {part.plan.findings.filter(({level}: Finding) => level === 'loss').map((finding: Finding) => {
                                    const key: string = lossKey(part.nodes[0] ?? '', finding.allow ?? '')
                                    return <Loss key={key} finding={finding} ticked={ticked.has(key)} onTick={(on: boolean) => setTicked((before: ReadonlySet<string>) => new Set(on ? [...before, key] : [...before].filter((one: string) => one !== key)))}/>
                                })}
                            </div>
                        </li>
                    )
                })}
            </ol>
        </Window>
    )
}

/**
 * What the changes would do, step by step in the order in which it is done, and what is lost with them. It is looked up once,
 * when the window opens: it must not change under the eyes of who reads it
 */
export function Apply({changes, nodes, onClose}: { changes: StructureChange[], nodes: readonly NodeView[], onClose: (done: boolean) => void }) {
    const {t} = useWords()
    //As they were when the window opened
    const [wanted] = useState<{ changes: StructureChange[], nodes: readonly NodeView[] }>({changes, nodes})
    const [found, setFound] = useState<{ turn: number, plan?: StructurePlan, reason?: Reason }>()
    const [turn, setTurn] = useState<number>(0)
    useEffect(() => {
        const stop: AbortController = new AbortController()
        orders().structure?.plan(wanted.changes, stop.signal).then((plan: StructurePlan) => stop.signal.aborted || setFound({turn, plan}), (error: unknown) => stop.signal.aborted || setFound({turn, reason: reasonOf(error)}))
        return () => stop.abort()
    }, [wanted, turn])
    if (found?.turn === turn && found.plan) return <Deciding key={turn} changes={wanted.changes} plan={found.plan} nodes={wanted.nodes} changed={turn > 0} onAgain={() => setTurn(turn + 1)} onClose={onClose}/>
    return (
        <Window open onClose={() => onClose(false)} title={nodes.length ? t.structure.applyTitle : t.structure.createTitle} width={620}>
            {found?.turn === turn && found.reason ? <Refused reason={found.reason}/> : <p className={s.dim} role="status">{t.structure.checking}</p>}
        </Window>
    )
}
