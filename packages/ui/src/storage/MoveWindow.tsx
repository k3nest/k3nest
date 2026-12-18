'use client'

import {useEffect, useState} from 'react'
import type {NodeView, Plan, Reason} from 'shared'
import type {KubeObject} from 'shared/health'
import {reasonOf} from '../api/http'
import s from '../change/ChangeWindow.module.css'
import {KINDS, pathOfKind} from '../data/kinds'
import {orders, useNodes} from '../data/store'
import {useWords} from '../i18n'
import {Findings} from '../nodes/Findings'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {Select} from '../parts/Select'
import {tell} from '../shell/notice'
import {Refused} from './ClaimActs'
import {homeOf} from './claims'

/**
 * Move the data of a claim to another node: where to, what that means there, then the order. What was found is asked for anew for each node
 * and when something has changed since
 */
export function MoveWindow({claim, onClose, onOrdered}: { claim: KubeObject, onClose: () => void, onOrdered?: () => void }) {
    const {t, format} = useWords()
    const {name, namespace = ''} = claim.metadata
    const nodes: NodeView[] = useNodes()
    const [from, setFrom] = useState<string>()
    const [to, setTo] = useState<string>('')
    const [found, setFound] = useState<{ key: string, plan?: Plan, reason?: Reason }>()
    const [turn, setTurn] = useState<number>(0)
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const key: string = `${to}/${turn}`
    const volume: string = String(claim.spec?.volumeName ?? '')
    useEffect(() => {
        let wanted: boolean = true
        //Where it is stands on the volume only. Without it the plan says the same
        orders().read(pathOfKind(KINDS.volumes, undefined, volume)).then((object: KubeObject) => wanted && setFrom(homeOf(object)), () => undefined)
        return () => {
            wanted = false
        }
    }, [volume])
    useEffect(() => {
        if (!to) return
        //Who chooses another node does not wait for the answer about this one
        const stop: AbortController = new AbortController()
        orders().volumes!.planMove(namespace, name, to, stop.signal).then((plan: Plan) => stop.signal.aborted || setFound({key, plan}), (error: unknown) => stop.signal.aborted || setFound({key, reason: reasonOf(error)}))
        return () => stop.abort()
    }, [namespace, name, to, key])
    const now = found?.key === key ? found : undefined
    const go = async (): Promise<void> => {
        if (!now?.plan?.startable || busy) return
        setBusy(true)
        setReason(undefined)
        try {
            await orders().volumes!.move(namespace, name, to, now.plan.hash)
            tell(t.claim.moving(name, to))
            onClose()
            onOrdered?.()
        } catch (error: unknown) {
            const why: Reason = reasonOf(error)
            setReason(why)
            if (why.code === 'E_PLAN_CHANGED') setTurn(turn + 1)
            setBusy(false)
        }
    }
    return (
        <Window open firm={busy} onClose={() => busy || onClose()} title={t.claim.moveOf(name)} width={540} foot={<div className={s.foot}><Push isDisabled={busy} onPress={onClose}>{t.action.cancel}</Push><Push look="main" isPending={busy} isDisabled={!now?.plan?.startable} onPress={() => void go()}>{t.claim.moveGo}</Push></div>}>
            <div className={s.body}>
                <p className={s.text}>{t.claim.moveText}</p>
                <Select label={t.claim.moveTo} value={to} onChange={(next: string) => {
                    setTo(next)
                    setReason(undefined)
                }} placeholder={t.claim.moveChoose} note={from ? `${t.claim.at}${format.colon}${from}` : undefined} disabled={busy} options={nodes.filter((node: NodeView) => node.installation === 'installed' && node.name !== from).map(({name: id}: NodeView) => ({id, text: id}))}/>
                {now?.plan ? <Findings findings={now.plan.startable ? now.plan.findings : now.plan.findings.filter(({level}) => level === 'blocker')} label={t.claim.moveOf(name)}/> : to && !now ? <p className={s.text} role="status">{t.claim.moveLooking}</p> : null}
                {now?.reason ? <Refused reason={now.reason}/> : null}
                {reason ? <Refused reason={reason}/> : null}
            </div>
        </Window>
    )
}
