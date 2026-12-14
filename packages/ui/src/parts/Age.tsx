'use client'

import {useClock} from '../lib/clock'
import {useWords} from '../i18n'

/**
 * How long something has been, or how long ago it was. The exact time is in its title
 */
export function Age({at, form = 'span', className}: { at: string, form?: 'span' | 'ago' | 'exact', className?: string }) {
    const {format} = useWords()
    const text: string = useClock((now: number) => format[form](now - Date.parse(at)))
    return <time className={className} dateTime={at} title={`${format.moment(at)} (${format.clock(at)})`}>{text}</time>
}
