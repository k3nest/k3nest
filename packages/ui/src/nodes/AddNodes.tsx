'use client'

import {useEffect, useState, type ReactNode} from 'react'
import type {Plan, Reason} from 'shared'
import {reasonOf} from '../api/http'
import type {NewNodes, Sizes} from '../data/model'
import {orders, usePermission} from '../data/store'
import {useWords} from '../i18n'
import {Push} from '../parts/Push'
import {Choice} from '../parts/Choice'
import {Window} from '../parts/Float'
import {Stepper} from '../parts/Stepper'
import {Refused} from '../session/Card'
import {AddMachine} from './AddMachine'
import {Findings} from './Findings'
import type {MachinesApi} from './machines'
import s from './AddNodes.module.css'

const sameOrder = (one: NewNodes | undefined, other: NewNodes): boolean => !!one && one.count === other.count && one.cpus === other.cpus && one.memory === other.memory && one.disk === other.disk

/**
 * Adding nodes: what they are made of, and what the host has left then. The k3s version is told, not asked: it is the one of
 * the server
 */
function Form({onDone, switcher}: { onDone: (added: boolean) => void, switcher: ReactNode }) {
    const {t} = useWords()
    const [sizes, setSizes] = useState<Sizes>()
    const [wanted, setWanted] = useState<NewNodes>()
    const [found, setFound] = useState<{ for: NewNodes, plan: Plan }>()
    const [reason, setReason] = useState<Reason>()
    const [busy, setBusy] = useState<boolean>(false)
    const [turn, setTurn] = useState<number>(0)
    useEffect(() => {
        orders().sizes().then((known: Sizes) => {
            setSizes(known)
            setWanted(known.defaults)
        }, (error: unknown) => setReason(reasonOf(error)))
    }, [])
    useEffect(() => {
        if (!wanted) return
        //k3nest makes only a few plans at a time, and only the last one is wanted
        const stop: AbortController = new AbortController()
        //Not for every step of a button that is held
        const timer = setTimeout(() => orders().planAddition(wanted, stop.signal).then((plan: Plan) => {
            if (stop.signal.aborted) return
            setFound({for: wanted, plan})
            setReason((before: Reason | undefined) => before?.code === 'E_PLAN_CHANGED' ? before : undefined)
        }, (error: unknown) => {
            if (stop.signal.aborted) return
            const why: Reason = reasonOf(error)
            setReason(why)
            //The one before has not ended yet
            if (why.code === 'E_LIMIT') setTimeout(() => stop.signal.aborted || setTurn((before: number) => before + 1), 1000)
        }), found ? 180 : 0)
        return () => {
            stop.abort()
            clearTimeout(timer)
        }
        // Only what is wanted asks for another plan
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [wanted, turn])
    const current: boolean = !!wanted && sameOrder(found?.for, wanted)
    const go = (): void => {
        if (!wanted || !found) return
        setBusy(true)
        setReason(undefined)
        orders().addNodes(wanted, found.plan.hash).then(() => onDone(true), (error: unknown) => {
            setBusy(false)
            const why: Reason = reasonOf(error)
            setReason(why)
            if (why.code === 'E_PLAN_CHANGED') setTurn(turn + 1)
        })
    }
    const set = (key: keyof NewNodes, factor: number = 1) => (value: number): void => setWanted((before: NewNodes | undefined) => before && {...before, [key]: Math.round(value * factor)})
    return (
        <Window open onClose={() => onDone(false)} title={t.adding.title} width={600} foot={
            <div className={s.foot}>
                <Push onPress={() => onDone(false)}>{t.action.cancel}</Push>
                <Push look="main" isDisabled={!current || !found?.plan.startable} isPending={busy} onPress={go}>{t.adding.submit(wanted?.count ?? 1)}</Push>
            </div>
        }>
            {switcher}
            {sizes && wanted ? (
                <div className={s.sizes}>
                    <Stepper label={t.adding.count} value={wanted.count} onChange={set('count')} min={1} max={sizes.most.count}/>
                    <Stepper label={t.adding.cpus} value={wanted.cpus} onChange={set('cpus')} min={1} max={sizes.most.cpus}/>
                    <Stepper label={t.adding.memory} value={wanted.memory / 1024} onChange={set('memory', 1024)} min={.5} max={sizes.most.memory / 1024} step={.5} unit="GiB"/>
                    <Stepper label={t.adding.disk} value={wanted.disk} onChange={set('disk')} min={10} max={sizes.most.disk} step={10} unit="GiB"/>
                </div>
            ) : reason ? null : <p className={s.reading} role="status">{t.lists.reading}</p>}
            {found ? <Findings findings={found.plan.findings} label={t.adding.left}/> : null}
            <Refused reason={reason}/>
        </Window>
    )
}

type Kind = 'vm' | 'external'

export function AddNodes({open, onClose}: { open: boolean, onClose: (added: boolean) => void }) {
    const {t} = useWords()
    const [kind, setKind] = useState<Kind>('vm')
    const machines: MachinesApi | undefined = orders().machines
    const may: boolean = usePermission('nodes.add.external')
    if (!open) return null
    const switcher: ReactNode = machines && may ? (
        <Choice<Kind> label={t.machine.kind} value={kind} onChange={setKind} wide options={[{id: 'vm', text: t.machine.vm}, {id: 'external', text: t.machine.external}]}/>
    ) : null
    return kind === 'external' && machines ? <AddMachine api={machines} switcher={switcher} onDone={onClose}/> : <Form onDone={onClose} switcher={switcher}/>
}
