'use client'

import {useEffect, useMemo, useState, useSyncExternalStore, type ReactNode} from 'react'
import {Autocomplete} from 'react-aria-components/Autocomplete'
import {Dialog} from 'react-aria-components/Dialog'
import {Header} from 'react-aria-components/Header'
import {Input} from 'react-aria-components/Input'
import {ListBox, ListBoxItem, ListBoxSection} from 'react-aria-components/ListBox'
import {Modal, ModalOverlay} from 'react-aria-components/Modal'
import {SearchField} from 'react-aria-components/SearchField'
import {Cpu, Plus, Search, SquareDashed, SunMoon, type LucideIcon} from 'lucide-react'
import type {NodeView} from 'shared'
import type {Attention, ClusterOverview, Mark, NamespaceOverview, NamespaceSummary, WorkloadGroup, WorkloadView} from 'shared/health'
import {useCanAdd, useKnown, useNodes, useNodeStates, useSnapshot} from '../data/store'
import type {Snapshot} from '../data/model'
import {useCreations} from '../create/CreateMenu'
import type {Item} from '../parts/Float'
import {useNamespaceName} from '../lib/address'
import {useKey} from '../lib/keys'
import {cx} from '../lib/cx'
import {useGo} from '../lib/Link'
import {look, setLook} from '../lib/look'
import {useWords} from '../i18n'
import type {NodeState} from '../nodes/state'
import {StatusMark} from '../parts/StatusMark'
import {BASE, CLUSTER, hrefOf, nodeHref, overviewHref, workloadHref, type Place} from './nav'
import s from './CommandPalette.module.css'

interface Hit {
    id: string
    text: string
    /**
     * What it is, at the right
     */
    note?: string
    mark?: Mark
    icon?: LucideIcon
    act: () => void
}

interface HitGroup {
    title: string
    hits: Hit[]
}

const MOST: number = 40
const clusterOf = (snapshot: Snapshot): ClusterOverview | undefined => snapshot.cluster

/**
 * What can be found, with the best at the top: what begins with the words before what only holds them
 */
function useHits(text: string, onDone: () => void): HitGroup[] {
    const {t} = useWords()
    const visit = useGo()
    const namespace: string | undefined = useNamespaceName()
    const overview: NamespaceOverview | undefined | null = useKnown(namespace ?? '')
    const cluster: ClusterOverview | undefined = useSnapshot(clusterOf)
    const nodes: NodeView[] = useNodes()
    const states: Map<string, NodeState> = useNodeStates()
    const addable: boolean = useCanAdd()
    const creations: Item[] = useCreations(namespace)
    return useMemo(() => {
        const go = (href: string) => (): void => {
            onDone()
            visit(href)
        }
        const wanted: string = text.trim().toLowerCase()
        const pick = (hits: Hit[], most: number): Hit[] => {
            if (!wanted) return hits.slice(0, most)
            const rank = (hit: Hit): number => {
                const name: string = hit.text.toLowerCase()
                return name === wanted ? 0 : name.startsWith(wanted) ? 1 : name.includes(wanted) ? 2 : hit.note?.toLowerCase().includes(wanted) ? 3 : 4
            }
            return hits.filter((hit: Hit) => rank(hit) < 4).toSorted((one: Hit, other: Hit) => rank(one) - rank(other)).slice(0, most)
        }
        const workloads: Hit[] = (overview?.groups ?? []).flatMap((group: WorkloadGroup) => group.workloads.map((one: WorkloadView) => ({id: `w:${one.kind}/${one.name}`, text: one.name, note: [one.description, t.kind[one.kind]].filter(Boolean).join(' · '), mark: one.mark, act: go(workloadHref(one))})))
        const needy: Hit[] = (cluster?.attention ?? []).filter((each: Attention) => each.subject.kind !== 'Node').map((each: Attention) => ({id: `a:${each.id}`, text: each.subject.name, note: each.subject.namespace, mark: each.mark, act: go(workloadHref({namespace: each.subject.namespace ?? '', kind: each.subject.kind as WorkloadView['kind'], name: each.subject.name}))}))
        const groups: HitGroup[] = [
            ...wanted ? [] : [{title: t.attention.title, hits: needy.slice(0, 4)}],
            {title: t.place.workloads, hits: wanted ? pick(workloads, MOST) : []},
            {title: t.namespaces.title, hits: pick([
                {id: 'n:*', text: t.namespaces.all, icon: SquareDashed, act: go(overviewHref())},
                ...(cluster?.namespaces ?? []).map((one: NamespaceSummary) => ({id: `n:${one.name}`, text: one.name, note: one.needy ? t.overview.needyShort(one.needy) : undefined, mark: one.mark, act: go(overviewHref(one.name))}))
            ], wanted ? MOST : 5)},
            {title: t.place.nodes, hits: pick(nodes.map((node: NodeView) => {
                const state: NodeState = states.get(node.name)!
                return {id: `h:${node.name}`, text: node.name, note: t.node[state.word], mark: state.mark, act: go(nodeHref(node.name))}
            }), wanted ? MOST : 3)},
            {title: t.palette.pages, hits: pick([...CLUSTER, ...BASE].map((place: Place) => ({id: `p:${place.name}`, text: t.place[place.name], icon: place.icon, act: go(hrefOf(place, namespace))})), wanted ? MOST : 12)},
            {title: t.palette.actions, hits: pick([
                ...creations.map(({id, text, icon, act}: Item) => ({id: `c:${id}`, text, icon, act: () => {
                    onDone()
                    act!()
                }})),
                ...addable ? [{id: 'x:add', text: t.nodes.add, icon: Plus, act: go('/nodes/?add=1')}] : [],
                {id: 'x:look', text: t.palette.theme, icon: SunMoon, act: () => {
                    onDone()
                    const dark: boolean = look().theme === 'dark' || look().theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches
                    setLook({theme: dark ? 'light' : 'dark'})
                }}
            ], MOST)}
        ]
        return groups.filter((group: HitGroup) => group.hits.length)
    }, [text, overview, cluster, nodes, states, namespace, addable, creations.length, visit, onDone, t]) // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * The field and what it finds. In a window on a computer, and as the page of the search tab on a phone
 */
export function Finder({onDone, autoFocus}: { onDone: () => void, autoFocus?: boolean }) {
    const {t} = useWords()
    const [text, setText] = useState<string>('')
    const groups: HitGroup[] = useHits(text, onDone)
    return (
        <Autocomplete inputValue={text} onInputChange={setText}>
            <SearchField className={s.find} aria-label={t.palette.hint} autoFocus={autoFocus}>
                <Search size={19} strokeWidth={1.75} aria-hidden/>
                <Input placeholder={t.palette.hint} enterKeyHint="go"/>
            </SearchField>
            <ListBox aria-label={t.palette.found} className={s.list} renderEmptyState={() => <p className={s.none}>{t.palette.none(text)}</p>}
                onAction={(key) => groups.flatMap((group: HitGroup) => group.hits).find((hit: Hit) => hit.id === key)?.act()}>
                {groups.map((group: HitGroup) => (
                    <ListBoxSection key={group.title} id={group.title} className={s.section}>
                        <Header className={s.heading}>{group.title}</Header>
                        {group.hits.map((hit: Hit) => (
                            <ListBoxItem key={hit.id} id={hit.id} textValue={hit.text} className={s.item}>
                                {hit.mark ? <StatusMark mark={hit.mark} size={14}/> : hit.icon ? <hit.icon size={16} strokeWidth={1.75} aria-hidden/> : <Cpu size={16} aria-hidden/>}
                                <span className={s.label}>{hit.text}</span>
                                {hit.note ? <span className={s.note}>{hit.note}</span> : null}
                            </ListBoxItem>
                        ))}
                    </ListBoxSection>
                ))}
            </ListBox>
        </Autocomplete>
    )
}

let opened: boolean = false
const listeners: Set<() => void> = new Set()

export function openPalette(next: boolean = true): void {
    opened = next
    for (const listener of listeners) listener()
}

/**
 * Command K: straight to a workload, a namespace, a node or a page, from wherever one is
 */
export function CommandPalette(): ReactNode {
    const {t} = useWords()
    const open: boolean = useSyncExternalStore((listener: () => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
    }, () => opened, () => false)
    useKey('mod+k', () => openPalette(!opened))
    useEffect(() => () => openPalette(false), [])
    return (
        <ModalOverlay isOpen={open} onOpenChange={openPalette} isDismissable data-dims className={s.backdrop}>
            <Modal className={cx('glass-over', s.window)}>
                <Dialog aria-label={t.palette.title} className={s.dialog}><Finder onDone={() => openPalette(false)} autoFocus/></Dialog>
            </Modal>
        </ModalOverlay>
    )
}
