'use client'

import {useCallback, useState, type ReactNode} from 'react'
import type {SessionView} from 'shared/access'
import {outdated, signOut, stayHere} from '../api/session'
import {useClock} from '../lib/clock'
import {useWords} from '../i18n'
import s from './Ends.module.css'

const MINUTE: number = 60_000

const left = (until: string | null, now: number): number => until ? Date.parse(until) - now : Infinity

/**
 * Above everything else, which moves down by its height. said is read out once: the time that is left changes every second
 */
function Bar({children, said, loud}: { children: ReactNode, said: string, loud?: boolean }) {
    const measure = useCallback((element: HTMLElement | null) => {
        if (!element) return
        const {style} = document.documentElement
        const observer: ResizeObserver = new ResizeObserver(() => style.setProperty('--above', `${element.offsetHeight}px`))
        observer.observe(element)
        return () => {
            observer.disconnect()
            style.removeProperty('--above')
        }
    }, [])
    return <div ref={measure} className={s.bar}><span className="only-read" role={loud ? 'alert' : 'status'}>{said}</span>{children}</div>
}

/**
 * What has to be said about the session above every page: that it is one for an emergency, or that it ends soon. Never red:
 * that means that something has failed
 */
export function Ends({view}: { view: SessionView }) {
    const {t, format} = useWords()
    const old: boolean = outdated.use()
    const [going, setGoing] = useState<boolean>(false)
    const whole: string = useClock((now: number) => format.exact(Math.max(0, left(view.endsAt, now))), 'k3nest')
    const idle: string = useClock((now: number) => left(view.idleUntil, now) < 2 * MINUTE ? format.exact(Math.max(0, left(view.idleUntil, now))) : '', 'k3nest')
    const last: boolean = useClock((now: number) => left(view.endsAt, now) < 10 * MINUTE, 'k3nest')
    if (view.identity.emergency) {
        return (
            <Bar said={t.ends.emergency}>
                <p><b>{t.ends.emergency}</b><span>{t.role[view.identity.role]}</span><span className="num">{t.ends.left(whole)}</span></p>
                <button type="button" className="ctl" disabled={going} onClick={() => {
                    setGoing(true)
                    signOut().catch(() => setGoing(false))
                }}>{t.ends.end}</button>
            </Bar>
        )
    }
    if (idle) return <Bar loud said={t.ends.idle(format.exact(2 * MINUTE))}><p className="num">{t.ends.idle(idle)}</p><button type="button" className="ctl" onClick={() => void stayHere().catch(() => undefined)}>{t.ends.stay}</button></Bar>
    if (last) return <Bar said={t.ends.whole(format.exact(10 * MINUTE))}><p className="num">{t.ends.whole(whole)}</p></Bar>
    if (old) return <Bar said={t.ends.outdated}><p>{t.ends.outdated}</p><button type="button" className="ctl" onClick={() => location.reload()}>{t.ends.reload}</button></Bar>
    return null
}
