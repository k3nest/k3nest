'use client'

import {useState} from 'react'
import type {NodeView, Reason} from 'shared'
import {LAN_ADDRESS, type LanNetwork} from 'shared/lan'
import {reasonOf} from '../api/http'
import {orders, usePermission} from '../data/store'
import {useWords} from '../i18n'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {Refused} from '../session/Card'
import {confirmed} from '../session/Confirm'
import {tell} from '../shell/notice'
import type {LanApi} from './lan'
import s from './LanAddress.module.css'

/**
 * The address of a virtual machine in the local network, and the way to give it one
 * @param networks those it can have one in, undefined while it is not known
 */
export function LanAddress({node, networks = []}: { node: NodeView, networks?: readonly LanNetwork[] }) {
    const {t} = useWords()
    const api: LanApi | undefined = orders().lan
    const may: boolean = usePermission('settings.network')
    const [open, setOpen] = useState<boolean>(false)
    if (!node.lan && !networks.length) return <span className={s.none}>{t.lan.missing}</span>
    return (
        <span className={s.row}>
            {node.lan ? <code>{node.lan.address}</code> : <span className={s.none}>{t.lan.none}</span>}
            {api && may ? <Push small look="quiet" onPress={() => setOpen(true)}>{node.lan ? t.lan.change : t.lan.set}</Push> : null}
            {node.lan && !node.lan.active ? <small className={s.off}>{t.lan.inactive}</small> : null}
            {open && api ? <Change api={api} node={node} networks={networks} onClose={() => setOpen(false)}/> : null}
        </span>
    )
}

function Change({api, node, networks, onClose}: { api: LanApi, node: NodeView, networks: readonly LanNetwork[], onClose: () => void }) {
    const {t, format} = useWords()
    const [address, setAddress] = useState<string>(node.lan?.address ?? '')
    const [tried, setTried] = useState<boolean>(false)
    const [saving, setSaving] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const typed: string = address.trim()
    const wrong: boolean = !!typed && !LAN_ADDRESS.test(typed)
    const save = (): void => {
        setTried(true)
        if (wrong) return
        setSaving(true)
        setReason(undefined)
        confirmed(async () => {
            await api.set(node.name, typed || undefined)
            return true
        }).then((done: boolean | undefined) => {
            if (!done) return
            tell(typed ? t.lan.saved(node.name, typed) : t.lan.removed(node.name))
            onClose()
        }, (error: unknown) => setReason(reasonOf(error))).finally(() => setSaving(false))
    }
    return (
        <Window open title={t.lan.title(node.name)} onClose={onClose} foot={
            <div className={s.foot}>
                <Push onPress={onClose}>{t.action.cancel}</Push>
                <Push look="main" isPending={saving} isDisabled={typed === (node.lan?.address ?? '')} onPress={save}>{t.lan.save}</Push>
            </div>
        }>
            <div className={s.form}>
                <p>{t.lan.text}</p>
                <Field label={t.nodes.addresses.lan} code autoFocus autoComplete="off" value={address} onChange={setAddress} note={networks.length ? t.lan.note(format.list(networks.map(({subnet}: LanNetwork) => subnet))) : undefined} wrong={tried && wrong ? t.lan.wrong : undefined}/>
                <Refused reason={reason}/>
            </div>
        </Window>
    )
}
