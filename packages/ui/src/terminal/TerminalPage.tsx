'use client'

import {useEffect} from 'react'
import {SearchX} from 'lucide-react'
import type {TerminalPlace} from '../data/model'
import {orders} from '../data/store'
import {useQuery} from '../lib/address'
import {brand} from '../lib/brand'
import {useWords} from '../i18n'
import {EmptyState} from '../overview/Empty'
import {TerminalView} from './TerminalView'
import s from './ContainerTerminal.module.css'

/**
 * A terminal in a window of its own, so that it stays while one goes on in the other: nothing stands around it
 */
export function TerminalPage() {
    const {t} = useWords()
    const namespace: string | undefined = useQuery('ns')
    const pod: string | undefined = useQuery('pod')
    const container: string | undefined = useQuery('container')
    const node: string | undefined = useQuery('node')
    const place: TerminalPlace | undefined = node ? {node, what: 'shell'} : namespace && pod && container ? {namespace, pod, container} : undefined
    const names: string[] = node ? [node] : [namespace, pod, container].filter((name: string | undefined) => name !== undefined)
    const name: string = names.at(-1) ?? ''
    const own: string = brand.use().name
    useEffect(() => {
        document.title = `${t.terminal.of(node ?? pod ?? '')} · ${own}`
    }, [t, node, pod, own])
    if (!place || !orders().terminals) return <EmptyState icon={SearchX} title={t.pages.gone}><p>{t.pages.goneText}</p></EmptyState>
    return <main aria-label={t.terminal.of(name)}><TerminalView place={place} tools={<span className={s.where}>{names.map((each: string) => <span key={each}>{each}</span>)}</span>}/></main>
}
