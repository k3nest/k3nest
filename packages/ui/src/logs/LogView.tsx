'use client'

import {memo, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode} from 'react'
import {ArrowDown, ArrowDownToLine, ArrowUp, ChevronDown, Clock, Download, Ellipsis, History, Maximize2, Minimize2, Pause, Play, Save, Search, WrapText, X, type LucideIcon} from 'lucide-react'
import {Input} from 'react-aria-components/Input'
import {SearchField} from 'react-aria-components/SearchField'
import {ToggleButton} from 'react-aria-components/ToggleButton'
import type {Reason} from 'shared'
import type {KubeObject, PodView} from 'shared/health'
import {reasonOf} from '../api/http'
import {orders} from '../data/store'
import {cx} from '../lib/cx'
import {useScreen} from '../lib/size'
import {useWords, type Words} from '../i18n'
import {MenuPush, type Item} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import type {Chunk, LogLine} from './book'
import type {LogSource} from './follow'
import {LogSession, MOST_LOGS, type Followed} from './session'
import s from './LogView.module.css'

/**
 * How many lines are held: a phone has less memory, and nobody reads more on it
 */
const MOST: { small: number, large: number } = {small: 4000, large: 12_000}

/**
 * How many colours there are for the pods
 */
const COLOURS: number = 8

const AWAY: ReadonlySet<string> = new Set(['E_UNREACHABLE_K3NEST', 'E_FOREIGN_ANSWER', 'E_CLUSTER_DOWN', 'E_CLUSTER_STARTING', 'E_SIGN_IN', 'E_STOPPING'])

const RANK: Record<PodView['mark'], number> = {failed: 0, warning: 1, unknown: 2, progress: 3, ok: 4, idle: 5}

/**
 * The last part of the name of a pod: the rest is the same for all
 */
const shortOf = (pod: string): string => pod.slice(pod.lastIndexOf('-') + 1)

const hourOf = (at: number): string => {
    if (!Number.isFinite(at)) return ''
    const time: Date = new Date(at)
    const two = (value: number, length: number = 2): string => String(value).padStart(length, '0')
    return `${two(time.getHours())}:${two(time.getMinutes())}:${two(time.getSeconds())}.${two(time.getMilliseconds(), 3)}`
}

function levelOf(text: string): 'bad' | 'warn' | undefined {
    const head: string = text.slice(0, 160)
    return /\b(?:error|fatal|panic|critical)\b|^E\d{4} |"level":"(?:error|fatal)"/i.test(head) ? 'bad' : /\bwarn(?:ing)?\b|^W\d{4} /i.test(head) ? 'warn' : undefined
}

function marked(text: string, wanted: string): ReactNode {
    if (!wanted) return text
    const parts: ReactNode[] = []
    const plain: string = text.toLowerCase()
    let from: number = 0
    for (let at: number = plain.indexOf(wanted); at >= 0 && parts.length < 200; at = plain.indexOf(wanted, from)) {
        parts.push(text.slice(from, at), <mark key={at}>{text.slice(at, at + wanted.length)}</mark>)
        from = at + wanted.length
    }
    return parts.length ? [...parts, text.slice(from)] : text
}

const Lines = memo(function Lines({chunk, names, wanted, only, found}: { chunk: Chunk, names: string[], wanted: string, only: boolean, found: number | undefined }) {
    const lines: LogLine[] = only && wanted ? chunk.lines.filter(({text}: LogLine) => text.toLowerCase().includes(wanted)) : chunk.lines
    if (!lines.length) return null
    return (
        <div className={s.chunk} style={{containIntrinsicBlockSize: `auto ${lines.length * 19}px`}}>
            {lines.map(({id, pod, at, text}: LogLine) => (
                <div key={id} data-line={id} data-found={id === found || undefined} data-level={levelOf(text)}>
                    {names.length ? <i style={{color: `var(--pod-${pod % COLOURS})`}}>{names[pod]}</i> : null}<time>{hourOf(at)}</time><span>{marked(text, wanted)}</span>
                </div>
            ))}
        </div>
    )
})

function Toggle({icon: Icon, label, on, onChange}: { icon: LucideIcon, label: string, on: boolean, onChange: (on: boolean) => void }) {
    return <ToggleButton className={cx('ctl', s.toggle)} isSelected={on} onChange={onChange} aria-label={label}><Icon size={17} strokeWidth={1.75} aria-hidden/></ToggleButton>
}

export interface LogChoice {
    /**
     * One pod, or all
     */
    pod?: string
    container?: string
    previous: boolean
}

/**
 * The logs of the pods of a workload as one, each line with the colour of its pod, or of one of them
 */
export function LogView({namespace, pods, name, objects, first}: { namespace: string, pods: PodView[], name: string, objects?: KubeObject[], first?: Partial<LogChoice> }) {
    const {t} = useWords()
    const [choice, setChoice] = useState<LogChoice>({previous: false, ...first})
    const chosen: PodView[] = useMemo(() => pods.filter((pod: PodView) => (!choice.pod || pod.name === choice.pod) && (!choice.previous || pod.restarts > 0)).toSorted((one: PodView, other: PodView) => RANK[one.mark] - RANK[other.mark]), [pods, choice])
    const containers: string[] = useMemo(() => {
        const wanted: string | undefined = (pods.find(({name}: PodView) => name === choice.pod) ?? pods[0])?.name
        const object: KubeObject | undefined = wanted ? objects?.find(({metadata}: KubeObject) => metadata.name === wanted) ?? orders().pod(namespace, wanted) : undefined
        return [...object?.spec?.containers ?? [], ...object?.spec?.initContainers ?? []].map((each: { name: string }) => each.name)
    }, [namespace, pods, objects, choice.pod])
    const container: string | undefined = choice.container ?? containers[0]
    const ended: ReadonlySet<string> = useMemo(() => new Set(objects?.filter(({status}: KubeObject) => status?.phase === 'Succeeded' || status?.phase === 'Failed').map(({metadata}: KubeObject) => metadata.name)), [objects])
    if (!pods.length || !container) return <p className={s.none}>{t.workload.noPods}</p>
    //Another choice is another reading: nothing of the one before may stay between the lines
    return <Reading key={`${choice.pod ?? ''}/${container}/${choice.previous}`} {...{namespace, name, pods, chosen, containers, container, choice, setChoice, ended}}/>
}

interface ReadingProps {
    namespace: string
    name: string
    pods: PodView[]
    chosen: PodView[]
    containers: string[]
    container: string
    choice: LogChoice
    setChoice: (choice: LogChoice) => void
    /**
     * The pods that will write nothing more
     */
    ended: ReadonlySet<string>
}

function Reading({namespace, name, pods, chosen, containers, container, choice, setChoice, ended}: ReadingProps) {
    const words: Words = useWords()
    const {t, reasons} = words
    const {size, short} = useScreen()
    const narrow: boolean = size === 'compact' || short
    const [session, setSession] = useState<LogSession>()
    useEffect(() => {
        const made: LogSession = new LogSession(orders().logs, narrow ? MOST.small : MOST.large, choice.previous)
        setSession(made)
        return () => made.close()
        // The memory of a page does not change with its width
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [choice.previous])
    const wantedPods: string = chosen.map((pod: PodView) => pod.name).join(' ')
    useEffect(() => session?.open(wantedPods.split(' ').filter(Boolean).map((pod: string): LogSource => ({namespace, pod, container, ended: ended.has(pod)}))), [session, wantedPods, namespace, container, ended])
    useSyncExternalStore(session?.subscribe ?? never, session?.version ?? zero, zero)

    const [wrap, setWrap] = useState<boolean>(narrow)
    const [times, setTimes] = useState<boolean>(!narrow)
    const [large, setLarge] = useState<boolean>(false)
    const [text, setText] = useState<string>('')
    const [only, setOnly] = useState<boolean>(false)
    const [found, setFound] = useState<number>()
    const [following, setFollowing] = useState<boolean>(true)
    const [reason, setReason] = useState<Reason>()
    const [earlier, setEarlier] = useState<'ready' | 'busy' | 'none'>('ready')
    const scroller = useRef<HTMLDivElement>(null)
    const before = useRef<number>(0)
    const wanted: string = useDeferredValue(text).trim().toLowerCase()
    const chunks: readonly Chunk[] = session?.book.chunks ?? []
    const followed: Followed[] = session?.followed ?? []
    const names: string[] = []
    if (pods.length > 1 && !choice.pod) for (const {index, pod} of followed) names[index] = shortOf(pod)
    const matches: number[] = useMemo(() => wanted ? chunks.flatMap((chunk: Chunk) => chunk.lines.filter(({text}: LogLine) => text.toLowerCase().includes(wanted)).map(({id}: LogLine) => id)) : [], [chunks, wanted])

    const follow = (next: boolean): void => {
        setFollowing(next)
        session?.hold(!next)
    }
    const toEnd = (): void => {
        const element: HTMLDivElement | null = scroller.current
        if (!element) return
        element.scrollTop = element.scrollHeight
        before.current = element.scrollTop
    }
    useLayoutEffect(() => {
        if (!following) return
        toEnd()
        //What has just come into sight now has its real height
        const frame: number = requestAnimationFrame(toEnd)
        return () => cancelAnimationFrame(frame)
    }, [chunks, following, wrap, times, large, only])
    const onScroll = (): void => {
        const {scrollTop, scrollHeight, clientHeight} = scroller.current!
        const left: number = scrollHeight - clientHeight - scrollTop
        if (following && scrollTop < before.current - 4 && left > 40) follow(false)
        else if (!following && left < 4 && scrollTop > before.current) follow(true)
        before.current = scrollTop
    }
    const step = (by: number): void => {
        if (!matches.length) return
        follow(false)
        const at: number = found === undefined ? -1 : matches.indexOf(found)
        const next: number = matches[at < 0 ? by > 0 ? 0 : matches.length - 1 : (at + by + matches.length) % matches.length]
        setFound(next)
        //Twice: what comes into sight only now gets its real height. Only the lines move, the page does not
        const show = (): void => {
            const [element, line] = [scroller.current, scroller.current?.querySelector(`[data-line="${next}"]`)]
            if (element && line) element.scrollTop = before.current = element.scrollTop + line.getBoundingClientRect().top - element.getBoundingClientRect().top - element.clientHeight / 2
        }
        requestAnimationFrame(() => {
            show()
            requestAnimationFrame(show)
        })
    }
    const onKey = (event: KeyboardEvent): void => {
        if (event.key !== 'Enter') return
        event.preventDefault()
        step(event.shiftKey ? 1 : -1)
    }
    const readEarlier = async (): Promise<void> => {
        if (!session) return
        setEarlier('busy')
        const {scrollHeight, scrollTop} = scroller.current!
        setFollowing(false)
        session.hold(true)
        const more: boolean = await session.earlier()
        setEarlier(more ? 'ready' : 'none')
        //The line that was read stays where it is
        requestAnimationFrame(() => {
            const element: HTMLDivElement | null = scroller.current
            if (element) element.scrollTop = before.current = element.scrollHeight - scrollHeight + scrollTop
        })
    }
    const save = (): void => {
        const lines: string = session!.book.all().map(({pod, at, text}: LogLine) => `${Number.isFinite(at) ? new Date(at).toISOString() : ''} ${names.length ? `[${names[pod]}] ` : ''}${text}`).join('\n')
        const link: HTMLAnchorElement = document.createElement('a')
        link.href = URL.createObjectURL(new Blob([`${lines}\n`], {type: 'text/plain'}))
        link.download = `${name}.log`
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 10_000)
    }
    useEffect(() => {
        if (!large) return
        const listen = (event: globalThis.KeyboardEvent): void => {
            if (event.key === 'Escape' && !event.defaultPrevented) setLarge(false)
        }
        addEventListener('keydown', listen)
        return () => removeEventListener('keydown', listen)
    }, [large])
    //As high as there is room below it
    const place = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
        const element: HTMLDivElement | null = place.current
        if (element) element.style.setProperty('--from', `${Math.round(element.getBoundingClientRect().top + scrollY)}px`)
    }, [])

    const restarted: boolean = pods.some((pod: PodView) => pod.restarts > 0 && (!choice.pod || pod.name === choice.pod))
    const waiting: number = session?.book.waiting ?? 0
    const one: PodView | undefined = chosen.length === 1 ? chosen[0] : undefined
    //That nothing can be reached is said at the top of the page, once
    const quiet: Followed[] = followed.filter(({state}: Followed) => (state.state === 'refused' || state.state === 'waiting') && !AWAY.has(state.reason?.code ?? ''))
    const more: Item[] = [
        ...narrow ? [{id: 'times', text: t.logs.times, icon: Clock, act: () => setTimes(!times)}, {id: 'wrap', text: t.logs.wrap, icon: WrapText, act: () => setWrap(!wrap)}] : [],
        {id: 'save', text: t.logs.save, note: t.logs.saveNote, icon: Save, act: save},
        ...orders().download ? chosen.slice(0, 8).map((pod: PodView): Item => ({id: `d:${pod.name}`, text: one ? t.logs.download : t.logs.downloadOf(shortOf(pod.name)), icon: Download, act: () => void orders().download!({namespace, pod: pod.name, container}).catch((error: unknown) => setReason(reasonOf(error)))})) : []
    ]
    const say = (each: Followed): string => `${shortOf(each.pod)}: ${each.state.reason ? reasons.text(each.state.reason, words) : t.logs.silent}`
    return (
        <div ref={place} className={s.logs} data-large={large || undefined} data-narrow={narrow || undefined}>
            <div className={s.bar}>
                <MenuPush label={t.logs.which} placement="bottom start" picked={[choice.pod ?? '*']} trigger={<Push small className={s.pick}><span>{choice.pod ? shortOf(choice.pod) : t.logs.all(chosen.length)}</span><ChevronDown size={14} aria-hidden/></Push>} sections={[
                    {items: [{id: '*', text: t.logs.all(pods.length), act: () => setChoice({...choice, pod: undefined})}]},
                    {items: pods.map((pod: PodView) => ({id: pod.name, text: pod.name, note: pod.mark === 'ok' || !pod.reason ? pod.node : reasons.text(pod.reason, words), act: () => setChoice({...choice, pod: pod.name})}))}
                ]}/>
                {containers.length > 1 ? <MenuPush label={t.logs.container} placement="bottom start" picked={[container]} trigger={<Push small className={s.pick}><span>{container}</span><ChevronDown size={14} aria-hidden/></Push>}
                    sections={[{items: containers.map((each: string) => ({id: each, text: each, act: () => setChoice({...choice, container: each})}))}]}/> : null}
                {restarted ? <ToggleButton className={cx('ctl', s.previous)} isSelected={choice.previous} onChange={(previous: boolean) => setChoice({...choice, previous})}><History size={15} strokeWidth={1.75} aria-hidden/>{t.logs.previous}</ToggleButton> : null}
                <SearchField className={s.find} aria-label={t.logs.find} value={text} onChange={(next: string) => {
                    setText(next)
                    setFound(undefined)
                }}>
                    <Search size={15} strokeWidth={1.75} aria-hidden/>
                    <Input placeholder={t.logs.find} onKeyDown={onKey} enterKeyHint="search" autoCapitalize="none" autoCorrect="off" spellCheck={false}/>
                    {wanted ? (
                        <>
                            <span className="num" role="status">{found === undefined ? matches.length : `${matches.indexOf(found) + 1}/${matches.length}`}</span>
                            <IconPush slot={null} icon={ArrowUp} size={15} label={t.logs.before} onPress={() => step(-1)}/>
                            <IconPush slot={null} icon={ArrowDown} size={15} label={t.logs.next} onPress={() => step(1)}/>
                            <ToggleButton slot={null} className={cx('ctl', s.only)} isSelected={only} onChange={setOnly}>{t.logs.only}</ToggleButton>
                        </>
                    ) : null}
                </SearchField>
                <span className={s.right}>
                    {choice.previous ? null : <IconPush icon={following ? Pause : Play} label={following ? t.logs.pause : t.logs.follow} onPress={() => follow(!following)}/>}
                    {narrow ? null : <><Toggle icon={Clock} label={t.logs.times} on={times} onChange={setTimes}/><Toggle icon={WrapText} label={t.logs.wrap} on={wrap} onChange={setWrap}/></>}
                    <MenuPush label={t.action.more} placement="bottom end" trigger={<IconPush icon={Ellipsis} label={t.action.more}/>} sections={[{items: more}]}/>
                    <IconPush icon={large ? Minimize2 : Maximize2} size={16} label={large ? t.logs.smaller : t.logs.larger} onPress={() => setLarge(!large)}/>
                </span>
            </div>
            {quiet.length || chosen.length > MOST_LOGS || reason ? (
                <p className={s.said} role="status">
                    <StatusMark mark={reason || quiet.some(({state}: Followed) => state.state === 'refused') ? 'warning' : 'unknown'} size={13} silent/>
                    <span>{[reason && reasons.text(reason, words), chosen.length > MOST_LOGS && t.logs.some(MOST_LOGS, chosen.length), ...quiet.slice(0, 3).map(say), quiet.length > 3 && t.change.more(quiet.length - 3)].filter(Boolean).join(' · ')}</span>
                    {reason ? <IconPush icon={X} size={14} label={t.action.close} onPress={() => setReason(undefined)}/> : null}
                </p>
            ) : null}
            <div ref={scroller} className={s.scroller} data-wrap={wrap || undefined} data-times={times || undefined} data-named={names.length > 0 || undefined} onScroll={onScroll} tabIndex={0} role="log" aria-live="off" aria-label={t.action.logsOf(name)}>
                {session?.book.full ? <p className={s.edge}>{t.logs.limit(session.book.most)}</p>
                    : session?.book.count && !choice.previous ? <p className={s.edge}>{earlier === 'none' ? t.logs.begin : <Push small look="quiet" icon={ArrowDownToLine} isPending={earlier === 'busy'} onPress={() => void readEarlier()}>{t.logs.earlier}</Push>}</p> : null}
                {chunks.map((chunk: Chunk) => <Lines key={chunk.id} chunk={chunk} names={names} wanted={wanted} only={only} found={found !== undefined && chunk.lines.some(({id}: LogLine) => id === found) ? found : undefined}/>)}
                {session && !session.book.count ? <p className={s.edge}>{followed.some(({state}: Followed) => state.state === 'opening') ? t.lists.reading : choice.previous && quiet.length ? null : t.logs.none}</p> : null}
            </div>
            {following || choice.previous ? null : <button type="button" className={cx('ctl', s.down)} data-down onClick={() => {
                follow(true)
                requestAnimationFrame(toEnd)
            }}><ArrowDown size={15} strokeWidth={2} aria-hidden/>{waiting ? t.logs.fresh(waiting) : t.logs.toEnd}</button>}
        </div>
    )
}

const never = (): (() => void) => () => undefined
const zero = (): number => 0
