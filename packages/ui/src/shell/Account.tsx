'use client'

import {useState} from 'react'
import {Info, LogOut, RectangleEllipsis, Settings, UserRound, UsersRound} from 'lucide-react'
import {Button} from 'react-aria-components/Button'
import type {SessionView} from 'shared/access'
import {session, signOut, type SessionState} from '../api/session'
import {languageOf, setLook, useLook, type Theme} from '../lib/look'
import type {Snapshot} from '../data/model'
import {usePermission, useSnapshot} from '../data/store'
import {cx} from '../lib/cx'
import {useGo} from '../lib/Link'
import {useWords} from '../i18n'
import {PopTrigger} from '../parts/Float'
import {Choice} from '../parts/Choice'
import {changing} from '../session/OwnPassword'
import s from './Account.module.css'

const viewOf = (at: SessionState): SessionView | undefined => at.state === 'in' ? at.view : undefined
const personOf = (snapshot: Snapshot): Snapshot['person'] => snapshot.person

function Avatar({name}: { name: string | undefined }) {
    return <span className={s.avatar} aria-hidden>{name ? name[0].toUpperCase() : <UserRound size={15} strokeWidth={2}/>}</span>
}

/**
 * The person, and what belongs to the person: how it looks, the language. On narrow screens also the way to the pages that
 * are not among the five
 */
export function Account({form}: { form: 'side' | 'rail' | 'bar' }) {
    const {t} = useWords()
    const look = useLook()
    const visit = useGo()
    const person: Snapshot['person'] = useSnapshot(personOf)
    const who: SessionView | undefined = session.use(viewOf)
    const manages: boolean = usePermission('users.manage')
    const [leaving, setLeaving] = useState<boolean>(false)
    const go = (close: () => void, path: string) => (): void => {
        close()
        visit(path)
    }
    return (
        <PopTrigger label={t.shell.account} placement={form === 'side' ? 'top start' : form === 'rail' ? 'right bottom' : 'bottom end'} className={s.pop} trigger={
            <Button className={cx('ctl', s.face)} data-form={form} aria-label={t.shell.account}>
                <Avatar name={person?.name}/>
                {form === 'side' ? <span className={s.who}><b>{person?.name ?? t.shell.nobody}</b>{person ? <span>{t.role[person.role]}</span> : null}</span> : null}
            </Button>
        }>
            {(close: () => void) => (
                <div className={s.menu}>
                    <p className={s.me}><Avatar name={person?.name}/><span className={s.who}><b>{person?.name ?? t.shell.nobody}</b>{person ? <span>{t.role[person.role]}</span> : null}</span></p>
                    <div className={s.rows}>
                        <span>{t.settings.theme}</span>
                        <Choice<Theme> label={t.settings.theme} value={look.theme} onChange={(theme: Theme) => setLook({theme})} options={[{id: 'system', text: t.settings.system}, {id: 'light', text: t.settings.light}, {id: 'dark', text: t.settings.dark}]}/>
                        <span>{t.settings.language}</span>
                        <Choice label={t.settings.language} value={languageOf(look)} onChange={(language) => setLook({language})} options={[{id: 'zh', text: '中文'}, {id: 'en', text: 'English'}]}/>
                    </div>
                    <ul className={s.links}>
                        {manages ? <li><button type="button" onClick={go(close, '/users/')}><UsersRound size={16} strokeWidth={1.75} aria-hidden/>{t.place.users}</button></li> : null}
                        <li><button type="button" onClick={go(close, '/settings/')}><Settings size={16} strokeWidth={1.75} aria-hidden/>{t.place.settings}</button></li>
                        <li><button type="button" onClick={go(close, '/settings/#about')}><Info size={16} strokeWidth={1.75} aria-hidden/>{t.settings.about}</button></li>
                        {who && !who.identity.emergency && who.mode === 'builtin' ? <li><button type="button" onClick={() => {
                            close()
                            changing.set(true)
                        }}><RectangleEllipsis size={16} strokeWidth={1.75} aria-hidden/>{t.password.change}</button></li> : null}
                        {who ? <li><button type="button" disabled={leaving} onClick={() => {
                            setLeaving(true)
                            signOut().catch(() => setLeaving(false))
                        }}><LogOut size={16} strokeWidth={1.75} aria-hidden/>{t.shell.signOut}</button></li> : null}
                    </ul>
                </div>
            )}
        </PopTrigger>
    )
}
