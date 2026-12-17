'use client'

import {useEffect, useState, type ReactNode} from 'react'
import type {MachineOrder, NodeRole, Reason} from 'shared'
import {LAN_ADDRESS, type LanNetwork} from 'shared/lan'
import {reasonOf} from '../api/http'
import type {Sizes} from '../data/model'
import {orders, usePermission} from '../data/store'
import {useWords} from '../i18n'
import {AddMachine} from '../nodes/AddMachine'
import type {MachinesApi} from '../nodes/machines'
import {Duties} from '../nodes/Duties'
import {usualDuties} from '../nodes/duty'
import {useLanNetworks} from '../nodes/lan'
import {Choice} from '../parts/Choice'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {Stepper} from '../parts/Stepper'
import {Refused} from '../session/Card'
import type {Size} from './draft'
import s from './Structure.module.css'

export interface WantedPiece {
    role: NodeRole
}

export type Added = { do: 'add', role: NodeRole, size: Size, lan?: string } | { do: 'join', machine: MachineOrder }

type Kind = 'vm' | 'external'

function useSizes(): { sizes?: Sizes, reason?: Reason } {
    const [sizes, setSizes] = useState<Sizes>()
    const [reason, setReason] = useState<Reason>()
    useEffect(() => {
        orders().sizes().then(setSizes, (error: unknown) => setReason(reasonOf(error)))
    }, [])
    return {sizes, reason}
}

/**
 * @param from the size it has now, for a machine that is there: the steps go on from it, as a field shows only what is one of
 * its steps
 */
function SizeFields({size, most, from, onChange}: { size: Size, most: Sizes['most'], from?: Size, onChange: (size: Size) => void }) {
    const {t} = useWords()
    const least: number = from?.disk ?? 10
    const odd: number = (from?.memory ?? 0) % 512
    return (
        <>
            <Stepper label={t.adding.cpus} value={size.cpus} onChange={(cpus: number) => onChange({...size, cpus})} min={1} max={most.cpus}/>
            <Stepper label={t.adding.memory} value={size.memory / 1024} onChange={(memory: number) => onChange({...size, memory: Math.round(memory * 1024)})} min={(odd ? 512 + odd : 512) / 1024} max={most.memory / 1024} step={.5} unit="GiB"/>
            <Stepper label={t.adding.disk} value={size.disk} onChange={(disk: number) => onChange({...size, disk})} min={least} max={Math.max(most.disk, least)} step={10} unit="GiB"/>
        </>
    )
}

/**
 * Nodes to add to the plan: virtual machines of this host, or a machine of somebody. Nothing is made here
 * @param given the addresses in the local network that other nodes have, or will have
 */
export function AddPiece({wanted, taken, given, planned, onClose, onAdd}: { wanted: WantedPiece, taken: readonly string[], given: readonly string[], planned: boolean, onClose: () => void, onAdd: (added: Added[]) => void }) {
    const {t, format} = useWords()
    const {sizes, reason} = useSizes()
    const [kind, setKind] = useState<Kind>('vm')
    const [role, setRole] = useState<NodeRole>(wanted.role)
    const [count, setCount] = useState<number>(1)
    const [chosen, setSize] = useState<Size>()
    const [addresses, setAddresses] = useState<readonly string[]>([])
    const [tried, setTried] = useState<boolean>(false)
    const {networks, reason: unread} = useLanNetworks()
    const machines: MachinesApi | undefined = orders().machines
    const may: boolean = usePermission('nodes.add.external')
    const size: Size | undefined = chosen ?? sizes?.defaults
    const title: string = t.adding.title
    const wishes: string[] = networks?.length ? Array.from({length: count}, (_: unknown, i: number) => addresses[i]?.trim() ?? '') : []
    const wrongs: (string | undefined)[] = wishes.map((address: string, i: number) => !address ? undefined : !LAN_ADDRESS.test(address) ? t.lan.wrong : given.includes(address) || wishes.indexOf(address) !== i ? t.lan.twice : undefined)
    const add = (): void => {
        setTried(true)
        if (!size || wrongs.some((one) => one)) return
        onAdd(Array.from({length: count}, (_: unknown, i: number): Added => ({do: 'add', role, size: {cpus: size.cpus, memory: size.memory, disk: size.disk}, ...wishes[i] ? {lan: wishes[i]} : {}})))
    }
    const head: ReactNode = (
        <>
            {machines && may ? <Choice<Kind> label={t.machine.kind} value={kind} onChange={setKind} wide options={[{id: 'vm', text: t.machine.vm}, {id: 'external', text: t.machine.external}]}/> : null}
            <div className={s.line}><b>{t.nodes.role}</b><Choice<NodeRole> label={t.nodes.role} value={role} onChange={setRole} options={(['server', 'agent'] as const).map((id: NodeRole) => ({id, text: t.nodes.roles[id]}))}/></div>
            <div className={s.duties}><Duties duties={usualDuties(role)}/></div>
        </>
    )
    if (kind === 'external' && machines) return <AddMachine api={machines} title={title} head={head} role={role} taken={taken} planned={planned} onClose={onClose} onAdd={(machine: MachineOrder) => onAdd([{do: 'join', machine}])}/>
    return (
        <Window open firm onClose={onClose} title={title} width={560} foot={
            <div className={s.foot}><Push onPress={onClose}>{t.action.cancel}</Push><Push look="main" isDisabled={!size} onPress={add}>{t.structure.plan}</Push></div>
        }>
            <div className={s.form}>
                {head}
                {sizes && size ? (
                    <div className={s.sizes}>
                        <Stepper label={t.adding.count} value={count} onChange={setCount} min={1} max={sizes.most.count}/>
                        <SizeFields size={size} most={sizes.most} onChange={setSize}/>
                    </div>
                ) : reason ? null : <p className={s.dim} role="status">{t.lists.reading}</p>}
                {sizes && networks && !networks.length ? <Field label={t.nodes.addresses.lan} code isDisabled note={t.lan.missing}/> : null}
                {sizes ? wishes.map((_: string, i: number) => (
                        <Field key={i} label={count > 1 ? t.lan.ofNumber(i + 1) : t.nodes.addresses.lan} code autoComplete="off" value={addresses[i] ?? ''} wrong={tried ? wrongs[i] : undefined}
                            note={i === count - 1 ? t.lan.note(format.list(networks!.map(({subnet}: LanNetwork) => subnet))) : undefined} onChange={(next: string) => setAddresses(Array.from({length: Math.max(count, addresses.length)}, (_old: unknown, at: number) => at === i ? next : addresses[at] ?? ''))}/>
                )) : null}
                <Refused reason={reason ?? unread}/>
            </div>
        </Window>
    )
}

/**
 * The size of a virtual machine. A disk that is there only grows: what is on it would be damaged otherwise
 */
export function Resize({name, size: now, from, onClose, onDone}: { name: string, size: Size, from: Size | undefined, onClose: () => void, onDone: (size: Size) => void }) {
    const {t} = useWords()
    const {sizes, reason} = useSizes()
    const [size, setSize] = useState<Size>(now)
    return (
        <Window open firm onClose={onClose} title={t.structure.resizeTitle(name)} width={480} foot={
            <div className={s.foot}><Push onPress={onClose}>{t.action.cancel}</Push><Push look="main" isDisabled={!sizes} onPress={() => onDone(size)}>{t.structure.plan}</Push></div>
        }>
            <div className={s.form}>
                {sizes ? <div className={s.sizes}><SizeFields size={size} most={sizes.most} from={from} onChange={setSize}/></div> : reason ? null : <p className={s.dim} role="status">{t.lists.reading}</p>}
                {from === undefined ? null : <p className={s.dim}>{t.structure.diskGrows}</p>}
                <Refused reason={reason}/>
            </div>
        </Window>
    )
}
