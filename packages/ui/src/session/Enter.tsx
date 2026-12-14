'use client'

import {useEffect, useState} from 'react'
import type {Reason} from 'shared'
import type {LinkView} from 'shared/access'
import {reasonOf} from '../api/http'
import {lookAtLink, useLink as followLink} from '../api/session'
import {useWords, type Words} from '../i18n'
import {Field} from '../parts/Field'
import {Push} from '../parts/Push'
import {Card, Refused} from './Card'
import {NewPassword} from './NewPassword'
import s from './Card.module.css'

const inside = (): void => location.replace('/')

/**
 * Where a one-time link leads. Its secret is behind the #, which no server and no log ever sees, and it leaves the address
 * at once
 */
export function Enter() {
    const words: Words = useWords()
    const {t, format} = words
    const [secret, setSecret] = useState<string>()
    const [link, setLink] = useState<LinkView>()
    const [reason, setReason] = useState<Reason>()
    const [name, setName] = useState<string>('admin')
    const [whose, setWhose] = useState<string>()
    const [busy, setBusy] = useState<boolean>(false)
    useEffect(() => {
        document.title = `${t.enter.title} · k3nest`
    }, [t])
    useEffect(() => {
        const read = (): void => {
            const found: string = location.hash.slice(1)
            if (!found) return setSecret((before: string | undefined) => before ?? '')
            history.replaceState(null, '', location.pathname)
            setSecret(found)
            setReason(undefined)
            lookAtLink(found).then((view: LinkView) => {
                setLink(view)
                setWhose(view.administrators[0])
            }, (error: unknown) => setReason(reasonOf(error)))
        }
        read()
        addEventListener('hashchange', read)
        return () => removeEventListener('hashchange', read)
    }, [])
    const go = async (act: () => Promise<void>): Promise<void> => {
        await act()
        inside()
    }
    const home = <Push onPress={inside}>{t.enter.toSignIn}</Push>
    if (secret === '') return <Card title={t.enter.without} text={t.sign.forgottenText}><div className={s.form}><code>{t.sign.command}</code>{home}</div></Card>
    if (reason && !link) return <Card title={t.enter.title}><div className={s.form}><Refused reason={reason}/><code>{t.sign.command}</code>{home}</div></Card>
    if (!link) return <Card title={t.enter.title} text={t.enter.looking}>{null}</Card>
    const fresh: boolean = link.state === 'noAdministrator'
    const broken: boolean = link.state === 'accountsUnavailable'
    const emergency = (
        <div className={s.emergency}>
            <h2>{t.enter.emergency}</h2>
            <p>{t.enter.emergencyText}</p>
            <Refused reason={reason}/>
            <Push look={broken ? 'main' : 'plain'} isPending={busy} onPress={() => {
                setBusy(true)
                go(() => followLink({secret: secret!, action: 'emergency'})).catch((error: unknown) => {
                    setReason(reasonOf(error))
                    setBusy(false)
                })
            }}>{t.enter.emergencyGo}</Push>
        </div>
    )
    return (
        <Card title={broken ? t.enter.title : fresh ? t.enter.create : t.enter.password} text={broken ? t.sign.broken : t.enter.expires(format.hour(link.expiresAt))}>
            {broken ? null : (
                <>
                    <NewPassword name={fresh ? name : whose ?? ''} ready={fresh ? !!name : !!whose} go={fresh ? t.enter.createGo : t.enter.passwordGo}
                        submit={(password: string) => go(() => followLink({secret: secret!, action: fresh ? 'create' : 'password', username: fresh ? name : whose!, password}))}>
                        {fresh ? <Field label={t.sign.name} autoComplete="off" value={name} onChange={setName} code/> : link.administrators.length > 1 ? (
                            <label className={s.whose}>{t.enter.whose}<select value={whose} onChange={(event) => setWhose(event.target.value)}>{link.administrators.map((each: string) => <option key={each}>{each}</option>)}</select></label>
                        ) : <p className={s.text}>{t.enter.whose} <b>{whose}</b></p>}
                    </NewPassword>
                    <p className={s.or}>{t.enter.or}</p>
                </>
            )}
            {emergency}
        </Card>
    )
}
