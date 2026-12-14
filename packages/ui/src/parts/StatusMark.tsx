'use client'

import {memo, useState} from 'react'
import type {Mark} from 'shared/health'
import {cx} from '../lib/cx'
import {useWords} from '../i18n'
import s from './StatusMark.module.css'

/**
 * The shapes, told apart at 10 px without colour. Drawn for 16 x 16
 */
function Shape({mark, className, onGone}: { mark: Mark, className?: string, onGone?: () => void }) {
    return (
        <svg className={cx(s.shape, className)} viewBox="0 0 16 16" data-shape={mark} onAnimationEnd={onGone} aria-hidden>
            {mark === 'ok' ? <circle className={s.solid} cx="8" cy="8" r="5.25"/>
                : mark === 'failed' ? <>
                    <path className={s.solid} d="M8 1.6 14.4 8 8 14.4 1.6 8Z"/>
                    <path className={s.cut} d="M5.9 5.9 10.1 10.1M10.1 5.9 5.9 10.1"/>
                </>
                    : mark === 'warning' ? <path className={s.solid} d="M8 2.2 14.6 13.4H1.4Z"/>
                        : mark === 'progress' ? <>
                            <circle className={s.track} cx="8" cy="8" r="5.25"/>
                            <path className={s.turning} d="M8 2.75A5.25 5.25 0 1 1 2.75 8"/>
                        </>
                            : mark === 'idle' ? <circle className={s.hollow} cx="8" cy="8" r="4.9"/>
                                : <circle className={s.dashed} cx="8" cy="8" r="5.1"/>}
        </svg>
    )
}

/**
 * The state of something: shape and colour, and the word for who does not see them. A change fades over, in place. Where the
 * word stands beside it anyway, silent keeps it from being read twice
 */
export const StatusMark = memo(function StatusMark({mark, size = 14, silent, className}: { mark: Mark, size?: number, silent?: boolean, className?: string }) {
    const {t} = useWords()
    const [shown, setShown] = useState<{ mark: Mark, before?: Mark }>({mark})
    if (shown.mark !== mark) setShown({mark, before: shown.mark})
    return (
        <span className={cx(s.mark, className)} data-mark={mark} style={{width: size, height: size}}>
            {shown.before ? <Shape key={`-${shown.before}`} mark={shown.before} className={s.leaving} onGone={() => setShown({mark})}/> : null}
            <Shape key={mark} mark={mark} className={shown.before && s.coming}/>
            {silent ? null : <span className="only-read">{t.mark[mark]}</span>}
        </span>
    )
})
