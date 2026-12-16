'use client'

import {useEffect, useMemo, useState} from 'react'
import {Check} from 'lucide-react'
import {Checkbox} from 'react-aria-components/Checkbox'
import {Input} from 'react-aria-components/Input'
import {Label} from 'react-aria-components/Label'
import {TextField} from 'react-aria-components/TextField'
import type {Finding, NodeView, Operation, Plan, Reason, StepCode} from 'shared'
import {reasonOf} from '../api/http'
import type {Taking} from '../data/model'
import {orders} from '../data/store'
import {useWords, type Words} from '../i18n'
import {BuildTrack} from '../parts/BuildTrack'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {Refusal, useAgain, type Again} from '../session/again'
import {Refused} from '../session/Card'
import {setLens} from '../shell/lens'
import {Findings} from './Findings'
import s from './TakeNode.module.css'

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
 * Taking a node away for good, or building it again. First everything that is lost with it, by name, each to be accepted;
 * then the name of the node, typed, and the password. The button says what it does, and what is still missing
 */
function Deciding({node, kind, plan, changed, onAgain, onClose}: { node: NodeView, kind: Taking, plan: Plan, changed: boolean, onAgain: () => void, onClose: () => void }) {
    const words: Words = useWords()
    const {t} = words
    const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set())
    const [typed, setTyped] = useState<string>('')
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const again: Again = useAgain(kind === 'node.remove' ? 'nodes.remove' : 'nodes.rebuild')
    const losses: Finding[] = plan.findings.filter(({level}: Finding) => level === 'loss')
    const others: Finding[] = plan.findings.filter(({level}: Finding) => level !== 'loss')
    const open: number = losses.filter(({allow}: Finding) => allow && !ticked.has(allow)).length
    const typing: boolean = plan.confirm === 'typed'
    const named: boolean = !typing || typed.trim() === node.name
    const ready: boolean = plan.startable && !open && named && !again.missing
    const preview: Operation = useMemo(() => ({
        id: 'preview', kind, node: node.name, by: {kind: 'supervisor'}, state: 'queued', cancellable: true, createdAt: '',
        steps: plan.steps.map((code: StepCode) => ({code, state: 'pending' as const, ...(code === 'deleteDisk' || code === 'leaveCluster' && !plan.steps.includes('deleteDisk') ? {limit: true as const} : {})}))
    }), [plan, kind, node.name])
    const go = (): void => {
        setBusy(true)
        setReason(undefined)
        again.send(() => orders().takeNode(node.name, plan, [...ticked], typed.trim())).then(onClose, (error: unknown) => {
            setBusy(false)
            if (error instanceof Refusal) return
            const why: Reason = reasonOf(error)
            //What is lost may be something else by now: it has to be read again
            if (why.code === 'E_PLAN_CHANGED') onAgain()
            else setReason(why)
        })
    }
    const texts = kind === 'node.remove' ? t.removing : t.rebuilding
    const submit = (name: string): string => kind === 'node.remove' && node.kind === 'external' ? t.removing.submitExternal(name) : texts.submit(name)
    const label: string = !plan.startable ? submit(node.name) : open ? t.removing.ticks(open) : !named ? t.removing.typeFirst(node.name) : again.missing ? t.removing.password : submit(node.name)
    return (
        <Window open alert tall={losses.length > 0} onClose={onClose} title={texts.title(node.name)} width={560} foot={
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
                    <Push onPress={onClose}>{t.action.cancel}</Push>
                    <Push look="danger" type="submit" isDisabled={!ready} isPending={busy}>{label}</Push>
                </div>
            </form>
        }>
            {changed ? <p className={s.changed} role="alert"><StatusMark mark="warning" size={15} silent/>{words.reasons.text({code: 'E_PLAN_CHANGED'}, words)}</p> : null}
            {kind === 'node.rebuild' ? <p className={s.text}>{losses.length ? t.rebuilding.lossText : t.rebuilding.text}</p> : null}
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
            {others.length ? <><h3 className={s.heading}>{t.removing.note}</h3><Findings findings={others} label={t.removing.note}/></> : null}
            <h3 className={s.heading}>{t.removing.steps}</h3>
            <div className={s.track}><BuildTrack operation={preview}/><p>{node.kind === 'external' ? t.removing.wayBackExternal : t.removing.wayBack}</p></div>
        </Window>
    )
}

/**
 * What would be lost is looked up once, when the window opens: it must not change under the eyes of who reads it
 */
export function TakeNode({node, kind, onClose}: { node: NodeView | undefined, kind: Taking, onClose: () => void }) {
    const {t} = useWords()
    const name: string | undefined = node?.name
    const [plan, setPlan] = useState<{ key: string, plan?: Plan, reason?: Reason }>()
    const [turn, setTurn] = useState<number>(0)
    const key: string = `${kind}/${name}/${turn}`
    useEffect(() => {
        if (!name) return setTurn(0)
        let wanted: boolean = true
        orders().planTaking(name, kind).then((found: Plan) => wanted && setPlan({key, plan: found}), (error: unknown) => wanted && setPlan({key, reason: reasonOf(error)}))
        return () => {
            wanted = false
        }
    }, [name, kind, key])
    if (!node) return null
    const close = (): void => {
        setLens(undefined, true)
        onClose()
    }
    const found = plan?.key === key ? plan : undefined
    if (found?.plan) return <Deciding key={key} node={node} kind={kind} plan={found.plan} changed={turn > 0} onAgain={() => setTurn(turn + 1)} onClose={close}/>
    return (
        <Window open alert onClose={close} title={(kind === 'node.remove' ? t.removing : t.rebuilding).title(node.name)} width={560}>
            {found?.reason ? <Refused reason={found.reason}/> : <p className={s.text} role="status">{t.removing.looking}</p>}
        </Window>
    )
}
