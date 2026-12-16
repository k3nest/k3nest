'use client'

import {useEffect, useState} from 'react'
import type {Reason} from 'shared'
import {type K3sSource, sameSource, SOURCE_URL} from 'shared/releases'
import {reasonOf} from '../api/http'
import {useOutside} from '../api/session'
import {orders, usePermission} from '../data/store'
import {useWords} from '../i18n'
import {Choice} from '../parts/Choice'
import {Field} from '../parts/Field'
import {Push} from '../parts/Push'
import {Refused} from '../session/Card'
import {confirmed} from '../session/Confirm'
import {tell} from '../shell/notice'
import type {ReleasesApi} from './model'
import s from './K3sDownloads.module.css'

/**
 * Where the files of k3s come from. Only where k3nest installs k3s itself, and for who may change it
 */
export function K3sDownloads() {
    const api: ReleasesApi | undefined = orders().releases
    const may: boolean = usePermission('settings.network')
    const outside: boolean = !!useOutside()
    const [source, setSource] = useState<K3sSource>()
    const shown: boolean = !!api && may && !outside
    useEffect(() => {
        if (!shown) return
        const stop: AbortController = new AbortController()
        //Nothing is shown where k3nest has no nodes of its own
        api!.source(stop.signal).then(setSource, () => undefined)
        return () => stop.abort()
    }, [api, shown])
    return shown && source ? <Form api={api!} source={source} onSaved={setSource}/> : null
}

function Form({api, source, onSaved}: { api: ReleasesApi, source: K3sSource, onSaved: (source: K3sSource) => void }) {
    const {t} = useWords()
    const [from, setFrom] = useState<K3sSource['from']>(source.from)
    const [url, setUrl] = useState<string>(source.from === 'custom' ? source.url : '')
    const [tried, setTried] = useState<boolean>(false)
    const [saving, setSaving] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const chosen: K3sSource = from === 'custom' ? {from, url: url.trim()} : {from}
    const wrong: boolean = chosen.from === 'custom' && !SOURCE_URL.test(chosen.url)
    const save = (): void => {
        setTried(true)
        if (wrong) return
        setSaving(true)
        setReason(undefined)
        confirmed(() => api.setSource(chosen)).then((saved: K3sSource | undefined) => {
            if (!saved) return
            onSaved(saved)
            tell(t.settings.k3sSaved)
        }, (error: unknown) => setReason(reasonOf(error))).finally(() => setSaving(false))
    }
    return (
        <section>
            <h2>{t.settings.k3s}</h2>
            <div className={s.form}>
                <Choice<K3sSource['from']> wide label={t.settings.k3s} value={from} onChange={setFrom} options={[{id: 'github', text: t.settings.k3sGithub}, {id: 'mirror', text: t.settings.k3sMirror}, {id: 'custom', text: t.settings.k3sCustom}]}/>
                {from === 'custom' ? <Field label={t.settings.k3sUrl} code autoComplete="off" value={url} onChange={setUrl} placeholder="https://files.example.org/k3s" note={t.settings.k3sUrlNote} wrong={tried && wrong ? t.settings.k3sUrlWrong : undefined}/> : null}
                <p>{t.settings.k3sNote}</p>
                <Refused reason={reason}/>
                <div className={s.foot}><Push look="main" isPending={saving} isDisabled={sameSource(chosen, source)} onPress={save}>{t.settings.k3sSave}</Push></div>
            </div>
        </section>
    )
}
