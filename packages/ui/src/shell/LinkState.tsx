'use client'

import type {Link as Connection} from '../data/model'
import {useEffect, useState} from 'react'
import {Link, stuck} from '../lib/Link'
import {Button} from 'react-aria-components/Button'
import {Unplug, X} from 'lucide-react'
import type {NodeView, Reason} from 'shared'
import type {Mark} from 'shared/health'
import {useNodes, useSnapshot} from '../data/store'
import type {Snapshot} from '../data/model'
import {useClock} from '../lib/clock'
import {cx} from '../lib/cx'
import {useWords, type Words} from '../i18n'
import {PopTrigger} from '../parts/Float'
import {StatusMark} from '../parts/StatusMark'
import {useWorstNode} from './Navigation'
import {nodeHref} from './nav'
import {notice, told} from './notice'
import s from './LinkState.module.css'

const linkOf = (snapshot: Snapshot): Connection => snapshot.link

/**
 * Who reaches whom: the browser, k3nest, the API of the cluster, the nodes. The mark in the toolbar is the worst of it
 */
export function Links() {
    const {t} = useWords()
    const link: Connection = useSnapshot(linkOf)
    const nodes: Mark = useWorstNode()
    const first: Mark = link.state === 'browser' ? 'failed' : 'ok'
    const second: Mark = link.state === 'browser' ? 'unknown' : link.state === 'api' ? 'failed' : 'ok'
    const third: Mark = link.state === 'browser' ? 'unknown' : nodes
    const worst: Mark = link.state === 'up' ? 'ok' : 'failed'
    const live: string = link.polling ? t.link.polling : t.link.live
    return (
        <PopTrigger label={t.link.title} placement="bottom end" className={s.pop} trigger={
            <Button className={cx('ctl', s.face)} aria-label={`${t.link.title}: ${link.state === 'up' ? live : t.link[link.state]}`}>
                <span className={s.live} data-state={link.polling ? 'warning' : worst}/><span>{link.state === 'up' ? live : t.link.lost}</span>
            </Button>
        }>
            <ol className={s.chain}>
                <li><b>{t.link.you}</b></li>
                <li data-state={first}><StatusMark mark={first} size={13}/><span>{link.state === 'browser' ? t.link.browser : t.link.connected}</span></li>
                <li><b>k3nest</b></li>
                <li data-state={second}><StatusMark mark={second} size={13}/><span>{link.state === 'api' ? t.link.api : link.state === 'browser' ? t.mark.unknown : t.link.connected}</span></li>
                <li><b>Kubernetes API</b></li>
                <li data-state={third}><StatusMark mark={third} size={13}/><span>{third === 'ok' ? t.link.allNodes : third === 'unknown' ? t.mark.unknown : t.link.someNodes}</span></li>
                <li><b>{t.place.nodes}</b></li>
            </ol>
            {link.polling ? <p className={s.polling}>{t.link.pollingText} <a href="/ca.crt" download>{t.sign.certificateGet}</a></p> : null}
        </PopTrigger>
    )
}

const tooOpenOf = (snapshot: Snapshot): readonly string[] => snapshot.tooOpen

/**
 * What has to be known on every page, and what did not work that had no window of its own
 */
export function Notices() {
    const words: Words = useWords()
    const {t, format} = words
    const open: readonly string[] = useSnapshot(tooOpenOf)
    const reason: Reason | undefined = notice.use()
    const said: string | undefined = told.use()
    return (
        <>
            {open.length ? <div className={s.notice} role="alert"><StatusMark mark="warning" size={15} silent/><p>{t.link.rights(open.includes('*') ? t.link.everywhere : format.list([...open]))}</p></div> : null}
            {said ? <div className={s.notice} data-done role="status"><StatusMark mark="ok" size={15} silent/><p>{said}</p><button type="button" aria-label={t.action.close} onClick={() => told.set(undefined)}><X size={16} aria-hidden/></button></div> : null}
            {reason ? <div className={s.notice} data-failed role="alert"><StatusMark mark="failed" size={15} silent/><p>{words.reasons.text(reason, words)}</p><button type="button" aria-label={t.action.close} onClick={() => notice.set(undefined)}><X size={16} aria-hidden/></button></div> : null}
        </>
    )
}

/**
 * A lost connection, above the page and not over it: until when the data was right, and what still works. A short gap does
 * not flash. When it is back it says how long it was away
 */
export function LinkBanner() {
    const words: Words = useWords()
    const {t, format} = words
    const link: Connection = useSnapshot(linkOf)
    const nodes: NodeView[] = useNodes()
    const held: boolean = stuck.use()
    const [late, setLate] = useState<boolean>(false)
    const [back, setBack] = useState<{ state: 'browser' | 'api', took: number }>()
    const [last, setLast] = useState<Connection>(link)
    const down: boolean = link.state !== 'up'
    if (last !== link) {
        if (last.state !== 'up' && !down && late) setBack({state: last.state, took: Date.now() - Date.parse(last.since ?? new Date().toISOString())})
        if (down) setBack(undefined)
        setLast(link)
        if (!down) setLate(false)
    }
    useEffect(() => {
        if (!down) return
        const timer = setTimeout(() => setLate(true), 2000)
        return () => clearTimeout(timer)
    }, [down])
    const waited: string = useClock((now: number) => link.since ? format.exact(now - Date.parse(link.since)) : '')
    if (down && late) {
        const server: NodeView | undefined = nodes.find((node: NodeView) => node.role === 'server')
        return (
            <div className={s.banner} role="alert">
                <Unplug size={16} strokeWidth={2} aria-hidden/>
                <p>
                    <b>{link.phase ? t.link[link.phase] : link.state === 'api' ? t.link.api : t.link.browser}</b>
                    {link.doing && link.doing in t.link.doing ? <span>{t.link.doing[link.doing as keyof typeof t.link.doing]}</span> : null}
                    {link.reason && !link.phase && link.reason.code !== 'E_API_UNREACHABLE' ? <span>{words.reasons.text(link.reason, words)}</span> : null}
                    {link.since && link.phase !== 'starting' ? <span>{t.link.until(format.clock(link.since))}</span> : null}
                    {link.phase ? null : <span className="num">{t.link.trying(waited)}</span>}
                    {held ? <span>{t.link.stay}</span> : null}
                </p>
                {link.state === 'api' && server && !link.phase ? <Link href={nodeHref(server.name)}>{t.link.look(server.name)}</Link> : null}
            </div>
        )
    }
    if (back) {
        return (
            <div className={s.banner} data-back role="status">
                <StatusMark mark="ok" size={15} silent/>
                <p><b>{t.link.back(format.exact(back.took))}</b></p>
                <button type="button" aria-label={t.action.close} onClick={() => setBack(undefined)}><X size={16} aria-hidden/></button>
            </div>
        )
    }
    return null
}
