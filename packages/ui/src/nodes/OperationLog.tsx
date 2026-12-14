'use client'

import {useEffect, useLayoutEffect, useRef, useState} from 'react'
import type {Reason} from 'shared'
import {pause, reasonOf} from '../api/http'
import {orders} from '../data/store'
import {useWords} from '../i18n'
import {Refused} from '../session/Card'
import s from './OperationLog.module.css'

/**
 * So much of the end of it is held, in characters
 */
const MOST: number = 200_000

const AGAIN: number = 2000

/**
 * What was written down of an operation. While it goes on, what is new is fetched
 */
export function OperationLog({id, over}: { id: string, over: boolean }) {
    const {t} = useWords()
    const [text, setText] = useState<string>()
    const [reason, setReason] = useState<Reason>()
    const known = useRef<number>(0)
    const box = useRef<HTMLPreElement>(null)
    useEffect(() => {
        const stop: AbortController = new AbortController()
        const read = async (): Promise<void> => {
            while (!stop.signal.aborted) {
                try {
                    const {text: more, size} = await orders().operationLog(id, known.current)
                    if (stop.signal.aborted) return
                    known.current = size
                    setReason(undefined)
                    setText((before: string | undefined) => `${before ?? ''}${more}`.slice(-MOST))
                } catch (error) {
                    setReason(reasonOf(error))
                }
                if (over) return
                await pause(AGAIN, stop.signal).catch(() => undefined)
            }
        }
        void read()
        return () => stop.abort()
    }, [id, over])
    useLayoutEffect(() => {
        if (box.current) box.current.scrollTop = box.current.scrollHeight
    }, [text])
    if (text === undefined) return reason ? <Refused reason={reason}/> : <p className={s.none}>{t.lists.reading}</p>
    return text ? <pre ref={box} className={s.log} tabIndex={0} aria-label={t.activity.log}>{text}</pre> : <p className={s.none}>{t.activity.noLog}</p>
}
