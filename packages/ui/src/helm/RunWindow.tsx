'use client'

import {useEffect, useRef, useState, type ReactNode} from 'react'
import type {Reason} from 'shared'
import type {HelmRun} from 'shared/helm'
import {reasonOf} from '../api/http'
import {useClock} from '../lib/clock'
import {useWords, type Words} from '../i18n'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {helmOf} from './asking'
import s from './Helm.module.css'

const LOOK: number = 1500

/**
 * A change that helm makes, from the order to its end. It goes on when the window is closed
 * @param begin gives the order. force: also take the fields that somebody else has changed
 */
export function RunWindow({title, begin, onClose, onDone}: { title: string, begin: (force: boolean) => Promise<HelmRun>, onClose: () => void, onDone: () => void }) {
    const words: Words = useWords()
    const {t, format, reasons} = words
    const [run, setRun] = useState<HelmRun>()
    const [reason, setReason] = useState<Reason>()
    const begun = useRef<boolean>(false)
    const there = useRef<boolean>(true)
    const go = (force: boolean): void => {
        setRun(undefined)
        setReason(undefined)
        begin(force).then((next: HelmRun) => there.current && setRun(next), (error: unknown) => there.current && setReason(reasonOf(error)))
    }
    useEffect(() => {
        there.current = true
        //Once, also where React makes everything twice
        if (!begun.current) go(false)
        begun.current = true
        return () => {
            there.current = false
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
    useEffect(() => {
        if (run?.state !== 'running') return
        const timer = setInterval(() => void helmOf().runs().then((runs: HelmRun[]) => {
            const now: HelmRun | undefined = runs.find(({id}: HelmRun) => id === run.id)
            if (!there.current) return
            //k3nest was started anew meanwhile, and knows nothing of it any more
            if (!now) setReason({code: 'E_HELM_STOPPED'})
            else if (now.state !== 'running') setRun(now)
        }, () => undefined), LOOK)
        return () => clearInterval(timer)
    }, [run])
    useEffect(() => {
        if (run?.state === 'succeeded') onDone()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [run?.state])
    const since: string = useClock((now: number) => run ? format.exact(Math.max(0, now - Date.parse(run.began))) : '', 'k3nest')
    const failed: Reason | undefined = reason ?? (run?.state === 'failed' ? {code: run.code ?? 'E_HELM_FAILED', ...run.raw ? {raw: run.raw} : {}} : undefined)
    const conflict: boolean = failed?.code === 'E_HELM_CONFLICT'
    const foot: ReactNode = failed ? <><Push onPress={onClose}>{t.action.close}</Push>{conflict ? <Push look="danger" onPress={() => go(true)}>{t.helm.force}</Push> : <Push look="main" onPress={() => go(false)}>{t.helm.again}</Push>}</> : <Push onPress={onClose}>{t.helm.aside}</Push>
    return (
        <Window open onClose={onClose} title={title} width={560} foot={<div className={s.foot}>{foot}</div>}>
            <div className={s.run}>
                {failed ? (
                    <div role="alert" className={s.failed}>
                        <StatusMark mark="failed" size={17} silent/>
                        <div><p>{reasons.text(failed, words)}</p>{conflict ? <p className={s.text}>{t.helm.forceNote}</p> : null}{failed.raw ? <pre>{failed.raw}</pre> : null}</div>
                    </div>
                ) : (
                    <div role="status" className={s.going}><StatusMark mark="progress" size={17} silent/><div><p>{t.helm.going}{since ? <span className="num"> · {since}</span> : null}</p><p className={s.text}>{t.helm.goingNote}</p></div></div>
                )}
            </div>
        </Window>
    )
}
