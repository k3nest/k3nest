'use client'

import {useEffect, useMemo, useRef, useState} from 'react'
import {Check} from 'lucide-react'
import {Checkbox} from 'react-aria-components/Checkbox'
import {Input} from 'react-aria-components/Input'
import {Label} from 'react-aria-components/Label'
import {TextField} from 'react-aria-components/TextField'
import type {Finding, NodeView, Operation, Plan, Reason, StepCode} from 'shared'
import {limitOf} from 'shared/structure'
import {reasonOf} from '../api/http'
import {orders} from '../data/store'
import {useWords, type Words} from '../i18n'
import {BuildTrack, segmentName} from '../parts/BuildTrack'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {Refusal, useAgain, type Again} from '../session/again'
import {Refused} from '../session/Card'
import {setLens} from '../shell/lens'
import {Findings} from './Findings'
import {segmentOf} from './state'
import s from './NodeOrder.module.css'

/**
 * What is ordered for one node at once, and may lose something: to build it again, or to go on with this server alone
 */
export interface OneOrder {
    what: 'rebuild' | 'recover'
    node: NodeView
}

const KIND = {rebuild: 'node.rebuild', recover: 'cluster.recover'} as const

const planOf = ({what, node}: OneOrder): Promise<Plan> => what === 'rebuild' ? orders().planRebuild(node.name) : orders().planRecovery(node.name)

const send = ({what, node}: OneOrder, plan: string, allow: string[], confirm: string): Promise<void> => what === 'rebuild' ? orders().rebuildNode(node.name, plan, allow, confirm) : orders().recover(node.name, plan, allow, confirm)

function Loss({finding, ticked, onTick}: { finding: Finding, ticked: boolean, onTick: (ticked: boolean) => void }) {
    const words: Words = useWords()
    return (
        <li className={s.loss}>
            <Checkbox isSelected={ticked} onChange={onTick} className={s.tick}>
                <span className={s.box} aria-hidden><Check size={13} strokeWidth={3}/></span>
                <span>{words.reasons.text(finding, words)}</span>
            </Checkbox>
            {finding.items?.length ? (
                <ul className={s.items}>
                    {finding.items.map((item) => <li key={`${item.namespace}/${item.name}`}><code>{item.name}</code><span>{[item.namespace, item.detail && words.reasons.text(item.detail, words)].filter(Boolean).join(' · ')}</span></li>)}
                </ul>
            ) : null}
        </li>
    )
}

/**
 * First everything that is lost, by name, each to be accepted; then the name of the node, typed, and the password. The button
 * says what it does, and what is still missing. What cannot be done says only why
 */
function Deciding({order, plan, changed, onAgain, onClose}: { order: OneOrder, plan: Plan, changed: boolean, onAgain: () => void, onClose: () => void }) {
    const words: Words = useWords()
    const {t} = words
    const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set())
    const [typed, setTyped] = useState<string>('')
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const {what, node} = order
    const text = what === 'rebuild' ? t.rebuilding : t.recovering
    const again: Again = useAgain(what === 'rebuild' ? 'nodes.rebuild' : 'nodes.change')
    const losses: Finding[] = plan.startable ? plan.findings.filter(({level}: Finding) => level === 'loss') : []
    const others: Finding[] = plan.findings.filter(({level}: Finding) => plan.startable ? level !== 'loss' : level === 'blocker')
    const open: number = losses.filter(({allow}: Finding) => allow && !ticked.has(allow)).length
    const typing: boolean = plan.confirm === 'typed'
    const named: boolean = !typing || typed.trim() === node.name
    const ready: boolean = plan.startable && !open && named && !again.missing
    const limit: StepCode | undefined = limitOf(plan.steps)
    const preview: Operation = useMemo(() => ({
        id: 'preview', kind: KIND[what], node: node.name, by: {kind: 'supervisor'}, state: 'queued', cancellable: true, createdAt: '',
        steps: plan.steps.map((code: StepCode) => ({code, state: 'pending' as const, ...(code === limit ? {limit: true as const} : {})}))
    }), [plan, limit, node.name, what])
    const go = (): void => {
        setBusy(true)
        setReason(undefined)
        again.send(() => send(order, plan.hash, [...ticked], typed.trim())).then(onClose, (error: unknown) => {
            setBusy(false)
            if (error instanceof Refusal) return
            const why: Reason = reasonOf(error)
            //What is lost may be something else by now: it has to be read again
            if (why.code === 'E_PLAN_CHANGED') onAgain()
            else setReason(why)
        })
    }
    const label: string = open ? t.removing.ticks(open) : text.submit(node.name)
    return (
        <Window open alert tall={losses.length > 0} onClose={onClose} title={text.title(node.name)} width={560} foot={
            <form className={s.confirm} onSubmit={(event) => {
                event.preventDefault()
                if (ready && !busy) go()
            }}>
                {typing && plan.startable ? (
                    <TextField className={s.type} value={typed} onChange={setTyped} autoComplete="off"><Label>{t.removing.type(node.name)}</Label><Input autoCorrect="off" autoCapitalize="none" spellCheck={false}/></TextField>
                ) : null}
                {plan.startable ? again.field : null}
                <Refused reason={reason}/>
                <div className={s.buttons}>
                    <Push onPress={onClose}>{plan.startable ? t.action.cancel : t.action.close}</Push>
                    {plan.startable ? <Push look="danger" type="submit" isDisabled={!ready} isPending={busy}>{label}</Push> : null}
                </div>
            </form>
        }>
            {changed ? <p className={s.changed} role="alert"><StatusMark mark="warning" size={15} silent/>{words.reasons.text({code: 'E_PLAN_CHANGED'}, words)}</p> : null}
            {plan.startable ? <p className={s.text}>{losses.length ? text.lossText(node.name) : text.text(node.name)}</p> : null}
            {losses.length ? (
                <>
                    <h3 className={s.heading} data-loss>{t.removing.lost}</h3>
                    <ul className={s.losses}>
                        {losses.map((finding: Finding) => <Loss key={finding.code} finding={finding} ticked={ticked.has(finding.allow ?? '')} onTick={(on: boolean) => setTicked((before: ReadonlySet<string>) => {
                            const next: Set<string> = new Set(before)
                            if (on) next.add(finding.allow ?? '')
                            else next.delete(finding.allow ?? '')
                            return next
                        })}/>)}
                    </ul>
                </>
            ) : null}
            {others.length ? <>{plan.startable ? <h3 className={s.heading}>{t.removing.note}</h3> : null}<Findings findings={others} label={t.removing.note}/></> : null}
            {plan.startable ? <><h3 className={s.heading}>{t.removing.steps}</h3><div className={s.track}><BuildTrack operation={preview}/>{limit ? <p>{t.removing.wayBack(segmentName({code: segmentOf(limit), state: 'pending', steps: [], limit: true}, t))}</p> : null}</div></> : null}
        </Window>
    )
}

/**
 * What would be lost is looked up once, when the window opens: it must not change under the eyes of who reads it
 */
export function NodeOrder({order, onClose}: { order: OneOrder | undefined, onClose: () => void }) {
    const {t} = useWords()
    const asked: string | undefined = order && `${order.what}/${order.node.name}`
    const [plan, setPlan] = useState<{ key: string, plan?: Plan, reason?: Reason }>()
    const [turn, setTurn] = useState<number>(0)
    const key: string = `${asked}/${turn}`
    const latest = useRef<OneOrder>(undefined)
    useEffect(() => {
        latest.current = order
    })
    useEffect(() => {
        if (!asked) return setTurn(0)
        let wanted: boolean = true
        planOf(latest.current!).then((found: Plan) => wanted && setPlan({key, plan: found}), (error: unknown) => wanted && setPlan({key, reason: reasonOf(error)}))
        return () => {
            wanted = false
        }
    }, [asked, key])
    if (!order) return null
    const close = (): void => {
        setLens(undefined, true)
        onClose()
    }
    const found = plan?.key === key ? plan : undefined
    if (found?.plan) return <Deciding key={key} order={order} plan={found.plan} changed={turn > 0} onAgain={() => setTurn(turn + 1)} onClose={close}/>
    const text = order.what === 'rebuild' ? t.rebuilding : t.recovering
    return (
        <Window open alert onClose={close} title={text.title(order.node.name)} width={560}>
            {found?.reason ? <Refused reason={found.reason}/> : <p className={s.text} role="status">{text.looking}</p>}
        </Window>
    )
}
