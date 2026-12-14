import {MINUTE} from './kube.js'

const DAY: number = 24 * 60 * MINUTE

/**
 * How far to look for the next run. A 29 February is at most 8 years away
 */
const HORIZON: number = 8 * 366

const SHORTHANDS: Record<string, string> = {
    '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *', '@monthly': '0 0 1 * *', '@weekly': '0 0 * * 0',
    '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@hourly': '0 * * * *'
}

const MONTHS: string[] = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

const WEEKDAYS: string[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

interface Schedule {
    minutes: number[]
    hours: number[]
    isDay(month: number, day: number, weekday: number): boolean
}

/**
 * The numbers one field of an expression stands for. Nothing when it makes no sense
 */
function parseField(field: string, from: number, to: number, names: string[] = []): number[] | undefined {
    const numberOf = (text: string): number => {
        const name: number = names.indexOf(text.toLowerCase())
        return name >= 0 ? name + from : /^\d+$/.test(text) ? Number(text) : NaN
    }
    const numbers: Set<number> = new Set()
    for (const part of field.split(',')) {
        const [range, step = '1'] = part.split('/')
        const [first, last] = range === '*' || range === '?' ? [String(from), String(to)] : range.split('-')
        const start: number = numberOf(first)
        //"5/15" goes on to the end, "5" does not
        const end: number = last !== undefined ? numberOf(last) : part.includes('/') ? to : start
        if (!(start >= from && end <= to && start <= end && Number(step) >= 1)) return undefined
        for (let number: number = start; number <= end; number += Number(step)) numbers.add(number)
    }
    return [...numbers].sort((a: number, b: number): number => a - b)
}

const parsed: Map<string, Schedule | undefined> = new Map()

function parse(expression: string): Schedule | undefined {
    if (parsed.has(expression)) return parsed.get(expression)
    const fields: string[] = (SHORTHANDS[expression.trim()] ?? expression).trim().split(/\s+/)
    const [minutes, hours, days, months, weekdays] = fields.length === 5 ? [
        parseField(fields[0], 0, 59),
        parseField(fields[1], 0, 23),
        parseField(fields[2], 1, 31),
        parseField(fields[3], 1, 12, MONTHS),
        //Sunday is 0 and 7
        parseField(fields[4], 0, 7, WEEKDAYS)?.map((weekday: number): number => weekday % 7)
    ] : []
    //When both the day of the month and the day of the week are given, one of them is enough
    const either: boolean = !/^[*?]$/.test(fields[2] ?? '*') && !/^[*?]$/.test(fields[4] ?? '*')
    const schedule: Schedule | undefined = minutes && hours && days && months && weekdays ? {
        minutes: minutes,
        hours: hours,
        isDay: (month: number, day: number, weekday: number): boolean => months.includes(month)
            && (either ? days.includes(day) || weekdays.includes(weekday) : days.includes(day) && weekdays.includes(weekday))
    } : undefined
    //The expressions come from the cluster, and there may be any number of them
    if (parsed.size > 1000) parsed.clear()
    parsed.set(expression, schedule)
    return schedule
}

const clocks: Map<string, Intl.DateTimeFormat> = new Map()

/**
 * What the clock on the wall shows in a time zone, as if it were UTC. NaN in a zone that does not exist
 */
function wallOf(time: number, zone: string): number {
    if (zone === 'UTC') return time
    try {
        let clock: Intl.DateTimeFormat | undefined = clocks.get(zone)
        if (!clock) {
            clock = new Intl.DateTimeFormat('en-US', {
                timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric'
            })
            clocks.set(zone, clock)
        }
        const parts: Record<string, number> = Object.fromEntries(
            clock.formatToParts(time).map((part: Intl.DateTimeFormatPart): [string, number] => [part.type, Number(part.value)])
        )
        return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute)
    } catch {
        return NaN
    }
}

/**
 * Whether a CronJob is due in the minute of a time
 * @param expression
 * @param zone
 * @param time
 */
export function runsAt(expression: string, zone: string, time: number): boolean {
    const schedule: Schedule | undefined = parse(expression)
    const wall: Date = new Date(wallOf(time, zone))
    return !!schedule && schedule.minutes.includes(wall.getUTCMinutes()) && schedule.hours.includes(wall.getUTCHours())
        && schedule.isDay(wall.getUTCMonth() + 1, wall.getUTCDate(), wall.getUTCDay())
}

/**
 * When a CronJob is due the next time, to the minute. Nothing when the expression or the zone makes no sense
 * @param expression five fields, or one of the shorthands such as @daily
 * @param zone a name such as Europe/Berlin
 * @param after
 */
export function nextRun(expression: string, zone: string, after: number): number | undefined {
    const schedule: Schedule | undefined = parse(expression)
    const start: number = wallOf(after, zone)
    if (!schedule || Number.isNaN(start)) return undefined
    const midnight: number = Math.floor(start / DAY) * DAY
    for (let day: number = 0; day < HORIZON; day++) {
        const date: Date = new Date(midnight + day * DAY)
        if (!schedule.isDay(date.getUTCMonth() + 1, date.getUTCDate(), date.getUTCDay())) continue
        for (const hour of schedule.hours) for (const minute of schedule.minutes) {
            const wall: number = date.getTime() + (hour * 60 + minute) * MINUTE
            if (wall <= start) continue
            //The clock may have been changed between now and then. An hour that is left out in spring has no run
            const guess: number = wall - (start - Math.floor(after / MINUTE) * MINUTE)
            const time: number = guess + wall - wallOf(guess, zone)
            if (wallOf(time, zone) === wall && time > after) return time
        }
    }
    return undefined
}
