'use client'

import {useEffect, useState, type ReactNode} from 'react'
import {Link} from '../lib/Link'
import {Boxes, Link2, Loader, Lock, SearchX, Unplug, type LucideIcon} from 'lucide-react'
import type {Reason} from 'shared'
import {useScreen} from '../lib/size'
import type {Link as Connection, Snapshot} from '../data/model'
import {orders, usePermission, useSnapshot} from '../data/store'
import {useWords, type Words} from '../i18n'
import {Push} from '../parts/Push'
import {Page} from '../shell/Page'
import {Connect} from '../structure/Connect'
import s from './Empty.module.css'

/**
 * Nothing is here, why, and the one useful thing to do about it
 */
export function EmptyState({icon: Icon, title, children}: { icon: LucideIcon, title: string, children?: ReactNode }) {
    return (
        <section className={s.empty}>
            <span className={s.picture} aria-hidden><i/><i/><b><Icon size={26} strokeWidth={1.5}/></b></span>
            <h2>{title}</h2>
            {children}
        </section>
    )
}

export function NoNamespace({name}: { name: string }) {
    const {t} = useWords()
    return (
        <EmptyState icon={SearchX} title={t.empty.noNamespace(name)}>
            <p>{t.empty.noNamespaceText}</p>
            <Link className={s.link} href="/cluster/">{t.place.cluster}</Link>
        </EmptyState>
    )
}

/**
 * What stands in the place of every page about the cluster while there is none
 */
export function NoCluster() {
    const {t} = useWords()
    const may: boolean = usePermission('nodes.add.external') && !!orders().connect
    const [connecting, setConnecting] = useState<boolean>(false)
    return (
        <Page name={t.place.cluster}>
            <EmptyState icon={Boxes} title={t.structure.empty}>
                <p>{t.structure.emptyText}</p>
                <Link className={s.link} href="/nodes/">{t.sub.nodeList}</Link>
                {may ? <Push icon={Link2} onPress={() => setConnecting(true)}>{t.connect.title}</Push> : null}
                {connecting ? <Connect onClose={() => setConnecting(false)}/> : null}
            </EmptyState>
        </Page>
    )
}

/**
 * It cannot be read, which is not the same as empty
 */
export function Refused({reason}: { reason: Reason }) {
    const words: Words = useWords()
    return <EmptyState icon={Lock} title={words.reasons.text(reason, words)}>{reason.raw ? <p><code>{reason.raw}</code></p> : null}</EmptyState>
}

const linkOf = (snapshot: Snapshot): Connection => snapshot.link

/**
 * While the data is on its way. Nothing for the first moment, as it is usually there by then, then the shape of the page
 */
export function Waiting() {
    const {t} = useWords()
    const {size} = useScreen()
    const words: Words = useWords()
    const link: Connection = useSnapshot(linkOf)
    const [late, setLate] = useState<boolean>(false)
    useEffect(() => {
        const timer = setTimeout(() => setLate(true), 300)
        return () => clearTimeout(timer)
    }, [])
    if (!late) return null
    //There is nothing yet that could be shown as it was
    if (link.state !== 'up') {
        return (
            <EmptyState icon={link.phase === 'starting' ? Loader : Unplug} title={link.phase ? t.link[link.phase] : link.state === 'api' ? t.link.api : t.link.browser}>
                {link.doing && link.doing in t.link.doing ? <p>{t.link.doing[link.doing as keyof typeof t.link.doing]}</p> : link.reason ? <p>{words.reasons.text(link.reason, words)}</p> : null}
                {link.state === 'api' ? <Link className={s.link} href="/nodes/">{t.place.nodes}</Link> : null}
            </EmptyState>
        )
    }
    return (
        <div className={s.waiting} role="status" aria-label={t.overview.loading}>
            <i style={{width: 280, height: 26}}/>
            <i style={{height: 4}}/>
            {[6, 9].map((many: number) => <div key={many}>{Array.from({length: many}, (_, i: number) => <i key={i} style={{height: size === 'compact' ? 44 : 64}}/>)}</div>)}
        </div>
    )
}
