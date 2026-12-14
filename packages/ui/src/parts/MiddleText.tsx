import {cx} from '../lib/cx'
import s from './MiddleText.module.css'

/**
 * A name that is cut in the middle when there is no room: the end tells similar names apart. It stays one text for whoever
 * copies, searches or listens
 */
export function MiddleText({text, className}: { text: string, className?: string }) {
    const end: number = text.length > 12 ? Math.min(7, Math.floor(text.length / 3)) : 0
    return (
        <span className={cx(s.text, className)} title={end ? text : undefined}>
            <span className={s.start}>{text.slice(0, text.length - end)}</span>
            {end ? <span className={s.end}>{text.slice(-end)}</span> : null}
        </span>
    )
}
