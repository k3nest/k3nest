'use client'

import {useState} from 'react'
import type {Operation, Reason} from 'shared'
import {permissionToDecide} from 'shared/access'
import type {Choice} from 'shared/samples'
import {reasonOf} from '../api/http'
import {orders, usePermission, useReachable} from '../data/store'
import {useWords, type Words} from '../i18n'
import {Fold} from '../parts/Fold'
import {Push} from '../parts/Push'
import {Refused} from '../session/Card'
import {confirmed} from '../session/Confirm'
import {isAsking, isOver} from './state'
import s from './Decide.module.css'

/**
 * In the order they are offered: what loses nothing first
 */
const ORDER: readonly Choice[] = ['continue', 'retry', 'restore', 'force']

/**
 * What an operation waits for, and what a person can answer. Nothing goes on by itself after a failure or an interruption.
 * What deletes something is said once more before it is done
 */
export function Decide({operation}: { operation: Operation }) {
    const words: Words = useWords()
    const {t} = words
    const mayDecide: boolean = usePermission('operations.decide')
    const mayOrder: boolean = usePermission(permissionToDecide(operation.kind))
    const may: boolean = mayDecide && mayOrder
    const reachable: boolean = useReachable('nodes')
    const [sure, setSure] = useState<Choice>()
    const [busy, setBusy] = useState<Choice>()
    const [reason, setReason] = useState<Reason>()
    if (isOver(operation)) return null
    const {waitingFor, error, state} = operation
    const choices: Choice[] = ORDER.filter((choice: Choice) => operation.choices?.includes(choice))
    const go = (choice: Choice): void => {
        setBusy(choice)
        setSure(undefined)
        setReason(undefined)
        //Going on with a removal is an order to destroy something: k3nest may want the password for it
        confirmed(() => orders().decide(operation.id, choice)).catch((failed: unknown) => setReason(reasonOf(failed))).finally(() => setBusy(undefined))
    }
    const asking: boolean = isAsking(operation)
    //What had to come before was not done: going on all the same is nothing to be led into
    const held: boolean = waitingFor?.code === 'WAIT_BEFORE'
    if (!waitingFor && !asking && !operation.cancellable && !reason) return null
    const force = t.activity.forceText
    return (
        <div className={s.decide} data-asking={asking || undefined}>
            {waitingFor ? <p className={s.why}>{words.reasons.text(waitingFor, words)}</p> : state === 'failed' && error ? <p className={s.why} data-failed>{words.reasons.text(error, words)}</p> : null}
            {error?.raw && state === 'failed' ? <Fold title={t.workload.raw} quiet><pre>{error.raw}</pre></Fold> : null}
            {asking && state !== 'waiting' ? <p className={s.note}>{t.activity.stopped}</p> : null}
            {sure ? (
                <div className={s.sure} role="group">
                    <p>{sure === 'force' ? force[(waitingFor?.code ?? 'other') as keyof typeof force] ?? force.other : t.activity.restoreText}</p>
                    <Push small onPress={() => setSure(undefined)}>{t.action.cancel}</Push>
                    <Push small look={sure === 'force' ? 'danger' : 'main'} onPress={() => go(sure)}>{t.activity.choice[sure]}</Push>
                </div>
            ) : may ? (
                <div className={s.buttons}>
                    {choices.map((choice: Choice, i: number) => (
                        <Push key={choice} small look={choice === 'force' ? 'bad' : i || held ? 'plain' : 'main'} isDisabled={!reachable || !!busy} isPending={busy === choice} onPress={() => choice === 'force' || choice === 'restore' ? setSure(choice) : go(choice)}>{held && choice === 'continue' ? t.activity.anyway(t.operation[operation.kind]) : t.activity.choice[choice]}</Push>
                    ))}
                    {operation.cancellable ? <Push small look="quiet" isDisabled={!reachable || !!busy} isPending={busy === 'cancel'} onPress={() => go('cancel')}>{t.activity.choice.cancel}</Push> : null}
                </div>
            ) : null}
            <Refused reason={reason}/>
        </div>
    )
}
