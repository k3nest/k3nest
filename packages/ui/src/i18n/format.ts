import type {Language} from '../lib/look'

const MINUTE: number = 60_000
const HOUR: number = 60 * MINUTE
const DAY: number = 24 * HOUR

/**
 * Numbers, sizes and times in one language
 */
export interface Format {
    /**
     * How long: 48 s, 6 min, 3 h
     */
    span(ms: number): string
    /**
     * To the second, for what is running: 2 min 14 s
     */
    exact(ms: number): string
    ago(ms: number): string
    /**
     * 14:32:07
     */
    clock(time: string | number): string
    /**
     * 14:32 for today, else the day too
     */
    moment(time: string | number): string
    /**
     * A day, with its year
     */
    date(time: string | number): string
    /**
     * 14:32, where the day is clear
     */
    hour(time: string | number): string
    bytes(value: number): string
    /**
     * How much of something is used, both in the unit of the whole: 0.7 / 1.5 GiB, 481 / 961 MiB
     */
    share(used: number | undefined, whole: number): string
    /**
     * Between a name and what it is
     */
    colon: string
    cores(value: number): string
    /**
     * What a container uses: in thousandths of a core, as it is written in the requests, until it is a whole one
     */
    cpu(value: number): string
    list(names: string[]): string
}

function number(value: number): string {
    return value >= 100 || Number.isInteger(value) ? String(Math.round(value)) : value.toFixed(value < 10 ? 1 : 0)
}

const UNITS: string[] = ['B', 'KiB', 'MiB', 'GiB', 'TiB']

/**
 * The unit in which a size has less than four digits before the point
 */
function unitOf(value: number): number {
    let unit: number = 0
    while (value >= 1000 && unit < UNITS.length - 1) {
        value /= 1024
        unit++
    }
    return unit
}

function bytes(value: number): string {
    const unit: number = unitOf(value)
    return `${number(value / 1024 ** unit)} ${UNITS[unit]}`
}

function share(used: number | undefined, whole: number): string {
    const unit: number = unitOf(whole)
    const part: number | undefined = used === undefined ? undefined : used / 1024 ** unit
    return `${part === undefined ? '—' : unit > 2 ? part.toFixed(1) : Math.round(part)} / ${bytes(whole)}`
}

function make(tag: string, words: { s: string, min: string, h: string, d: string, ago: (span: string) => string, now: string, core: (value: string) => string, join: string, colon: string }): Format {
    const clock: Intl.DateTimeFormat = new Intl.DateTimeFormat(tag, {hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'})
    const minute: Intl.DateTimeFormat = new Intl.DateTimeFormat(tag, {hour: '2-digit', minute: '2-digit', hourCycle: 'h23'})
    const day: Intl.DateTimeFormat = new Intl.DateTimeFormat(tag, {month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'})
    const whole: Intl.DateTimeFormat = new Intl.DateTimeFormat(tag, {year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'})
    const span = (ms: number): string => {
        ms = Math.max(0, ms)
        if (ms < MINUTE) return `${Math.floor(ms / 1000)} ${words.s}`
        if (ms < HOUR) return `${Math.floor(ms / MINUTE)} ${words.min}`
        if (ms < 2 * DAY) return `${Math.floor(ms / HOUR)} ${words.h}`
        return `${Math.floor(ms / DAY)} ${words.d}`
    }
    return {
        span,
        exact: (ms: number) => {
            const seconds: number = Math.max(0, Math.floor(ms / 1000))
            if (seconds < 60) return `${seconds} ${words.s}`
            if (seconds < 3600) return `${Math.floor(seconds / 60)} ${words.min} ${seconds % 60} ${words.s}`
            return `${Math.floor(seconds / 3600)} ${words.h} ${Math.floor(seconds / 60) % 60} ${words.min}`
        },
        ago: (ms: number) => ms < 5000 ? words.now : words.ago(span(ms)),
        clock: (time: string | number) => clock.format(new Date(time)),
        date: (time: string | number) => whole.format(new Date(time)),
        moment: (time: string | number) => {
            const date: Date = new Date(time)
            return (date.toDateString() === new Date().toDateString() ? minute : day).format(date)
        },
        hour: (time: string | number) => minute.format(new Date(time)),
        bytes,
        share,
        colon: words.colon,
        cpu: (value: number) => value < 1 ? `${Math.round(value * 1000)}m` : String(Math.round(value * 100) / 100),
        cores: (value: number) => words.core(value > 0 && value < .05 ? '<0.1' : value < 10 ? String(Math.round(value * 10) / 10) : String(Math.round(value))),
        list: (names: string[]) => names.join(words.join)
    }
}

export const FORMATS: Record<Language, Format> = {
    zh: make('zh-CN', {s: '秒', min: '分钟', h: '小时', d: '天', ago: (span: string) => `${span}前`, now: '刚刚', core: (value: string) => `${value} 核`, join: '、', colon: '：'}),
    en: make('en-GB', {s: 's', min: 'min', h: 'h', d: 'd', ago: (span: string) => `${span} ago`, now: 'just now', core: (value: string) => `${value} ${value === '1' ? 'core' : 'cores'}`, join: ', ', colon: ': '})
}
