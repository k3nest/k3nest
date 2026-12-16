'use client'

import {useEffect, useState} from 'react'
import {Check, Copy} from 'lucide-react'
import type {NodeView, Reason} from 'shared'
import {LAN_ADDRESS, type LanNetwork} from 'shared/lan'
import {reasonOf} from '../api/http'
import {orders, usePermission} from '../data/store'
import {useWords} from '../i18n'
import {copyText} from '../lib/copy'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {Refused} from '../session/Card'
import {confirmed} from '../session/Confirm'
import {tell} from '../shell/notice'
import {connectCommands, type LanApi} from './lan'
import s from './LanAddress.module.css'

/**
 * The address of a virtual machine in the local network, and the way to give it one
 */
export function LanAddress({node}: { node: NodeView }) {
    const {t} = useWords()
    const api: LanApi | undefined = orders().lan
    const may: boolean = usePermission('settings.network')
    const [open, setOpen] = useState<boolean>(false)
    return (
        <span className={s.row}>
            {node.lan ? <code>{node.lan.address}</code> : <span className={s.none}>{t.lan.none}</span>}
            {api && may ? <Push small look="quiet" onPress={() => setOpen(true)}>{node.lan ? t.lan.change : t.lan.set}</Push> : null}
            {node.lan && !node.lan.active ? <small className={s.off}>{t.lan.inactive}</small> : null}
            {open && api ? <Change api={api} node={node} onClose={() => setOpen(false)}/> : null}
        </span>
    )
}

function Change({api, node, onClose}: { api: LanApi, node: NodeView, onClose: () => void }) {
    const {t, format} = useWords()
    const [networks, setNetworks] = useState<LanNetwork[]>()
    const [address, setAddress] = useState<string>(node.lan?.address ?? '')
    const [tried, setTried] = useState<boolean>(false)
    const [saving, setSaving] = useState<boolean>(false)
    const [copied, setCopied] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    useEffect(() => {
        const stop: AbortController = new AbortController()
        api.networks(stop.signal).then(setNetworks, (error: unknown) => stop.signal.aborted || setReason(reasonOf(error)))
        return () => stop.abort()
    }, [api])
    const typed: string = address.trim()
    const wrong: boolean = !!typed && !LAN_ADDRESS.test(typed)
    const lan: LanNetwork[] = networks?.filter(({internal}: LanNetwork) => !internal) ?? []
    const commands: string = connectCommands(t.lan.fill)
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
                {networks && (lan.length || node.lan) ? <Push look="main" isPending={saving} isDisabled={typed === (node.lan?.address ?? '')} onPress={save}>{t.lan.save}</Push> : null}
            </div>
        }>
            <div className={s.form}>
                <p>{t.lan.text}</p>
                {networks && !lan.length ? (
                    <div className={s.missing}>
                        <p>{t.lan.missing}</p>
                        <pre>{commands}</pre>
                        <Push small look="quiet" icon={copied ? Check : Copy} onPress={() => void copyText(commands).then(setCopied)}>{t.object.copy}</Push>
                    </div>
                ) : null}
                {networks && (lan.length || node.lan) ? <Field label={t.nodes.addresses.lan} code autoFocus autoComplete="off" value={address} onChange={setAddress} note={lan.length ? t.lan.note(format.list(lan.map(({subnet}: LanNetwork) => subnet))) : undefined} wrong={tried && wrong ? t.lan.wrong : undefined}/> : null}
                <Refused reason={reason}/>
            </div>
        </Window>
    )
}
