'use client'

import {addTransitionType, startTransition, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState} from 'react'
import type {Reason} from 'shared'
import type {Grouping, NamespaceOverview, WorkloadView} from 'shared/health'
import {useFirst, useNamespace, useSnapshot, useTrouble} from '../data/store'
import type {Snapshot, Trouble} from '../data/model'
import {setQuery, useQuery} from '../lib/address'
import {useGo} from '../lib/Link'
import {useKey} from '../lib/keys'
import {useScreen} from '../lib/size'
import {useSteps} from '../lib/width'
import {useWords} from '../i18n'
import {Push} from '../parts/Push'
import {setLens} from '../shell/lens'
import {workloadHref} from '../shell/nav'
import {Actions} from './Actions'
import {Band} from './Band'
import {NoNamespace, Refused, Waiting} from './Empty'
import {EmptyNamespace} from './EmptyNamespace'
import {filters, FilterSheet} from './FilterSheet'
import {Groups} from './Groups'
import {Elsewhere, Header, Lens, Missing} from './Header'
import {LayerEditor} from './LayerEditor'
import {vacancy} from './vacancy'
import {active, densityFor, fits, keyOf, useChanges, useZones, type Density, type Filter, type Placed, type Zone} from './layout'
import s from './Overview.module.css'

const DENSITY: string = 'k3nest.density'
/**
 * The widths of the main area at which its form changes: two columns of rows, boxes, layers beside each other
 */
const LIMITS: readonly number[] = [520, 640, 1120]

const summaries = (snapshot: Snapshot) => snapshot.cluster?.namespaces

function chosenDensity(): Density | undefined {
    try {
        const value: string | null = localStorage.getItem(DENSITY)
        return value === 'tiles' || value === 'compact' || value === 'folded' ? value : undefined
    } catch {
        return undefined
    }
}

/**
 * The most important page: how the applications of one namespace are, as a map that stays where it is. Nothing stands beside it:
 * a tile leads to the page of its workload, and the ways in, the events and the storage have their own pages
 */
export function Overview({namespace}: { namespace: string }) {
    const wish = useQuery('group') as Grouping | undefined
    const [opened, setOpened] = useState<Grouping>()
    //How it is grouped is decided when the page opens, or one label would move the whole page
    const overview: NamespaceOverview | undefined | null = useNamespace(namespace, wish ?? opened)
    const trouble: Trouble = useTrouble(namespace)
    if (overview && !opened) setOpened(overview.grouping)
    if (overview === null) return <NoNamespace name={namespace}/>
    if (!overview) return <Waiting/>
    const refused: Reason | undefined = trouble.deployments ?? trouble.statefulSets ?? trouble.daemonSets ?? trouble.jobs ?? trouble.cronJobs
    if (!overview.total && refused) return <Refused reason={refused}/>
    if (!overview.total) return <EmptyNamespace overview={overview}/>
    //Other layers, or another order of them, are another picture
    return <Board key={`${overview.grouping}/${overview.grouping === 'layer' ? overview.layout.layers.map(({id}) => id).join() : ''}`} overview={overview}/>
}

function Board({overview}: { overview: NamespaceOverview }) {
    const {t} = useWords()
    const go = useGo()
    const screen = useScreen()
    const [main, step] = useSteps(LIMITS)
    const field = useRef<HTMLInputElement>(null)
    const map = useRef<HTMLDivElement>(null)
    const around = useSnapshot(summaries) ?? []

    const first: Density = useFirst(chosenDensity() ?? densityFor(overview.total))!
    const [chosen, setChosen] = useState<Density>()
    const density: Density = chosen ?? first
    const mark = useQuery('mark') as Filter['mark']
    const kind = useQuery('kind') as Filter['kind']
    //What is typed stands here first: the address follows a moment later, and would lose letters
    const given: string = useQuery('q') ?? ''
    const [text, setText] = useState<string>(given)
    useEffect(() => {
        const timer = setTimeout(() => setQuery({q: text}), 250)
        return () => clearTimeout(timer)
    }, [text])
    const late: string = useDeferredValue(text)
    const filter: Filter = useMemo(() => ({text: late, mark, kind}), [late, mark, kind])
    const onFilter = useCallback((change: Partial<Filter>) => {
        if (change.text !== undefined) setText(change.text)
        if ('mark' in change || 'kind' in change) setQuery({...'mark' in change ? {mark: change.mark} : {}, ...'kind' in change ? {kind: change.kind} : {}})
    }, [])

    const zones: Zone[] = useZones(overview)
    const changes: Map<string, number> = useChanges(overview)
    const [target, setTarget] = useState<{ workload: WorkloadView, at: Element }>()
    const [leaving, setLeaving] = useState<string>()

    const toPage = useCallback((one: WorkloadView, tab?: string) => {
        setLeaving(keyOf(one))
        //One frame for the mark and the name to get the name by which the browser finds them on the next page
        requestAnimationFrame(() => startTransition(() => {
            addTransitionType('open')
            go(`${workloadHref(one)}${tab ? `&tab=${tab}` : ''}`)
        }))
    }, [go])
    const onOpen = useCallback((one: WorkloadView) => toPage(one), [toPage])
    const onLogs = useCallback((one: WorkloadView) => toPage(one, 'logs'), [toPage])
    const onActions = useCallback((workload: WorkloadView, at: Element) => setTarget({workload, at}), [])

    useKey('/', () => field.current ? field.current.focus() : filters.set(true))
    useKey('Escape', () => {
        if (active(filter)) onFilter({text: '', mark: undefined, kind: undefined})
    })
    //The look through a node belongs to this page
    useEffect(() => () => setLens(undefined, true), [])

    const vacant: boolean = vacancy.use()
    const ready: boolean = step !== undefined
    const narrow: boolean = screen.short || (step ?? 2) < 2
    const wide: boolean = !narrow && (step ?? 0) >= 3

    const found: number = useMemo(() => zones.reduce((sum: number, zone: Zone) => sum + zone.places.filter((place: Placed) => !place.gone && fits(place.workload, filter)).length, 0), [zones, filter])
    const onFind = (): void => {
        const first: HTMLElement | null | undefined = map.current?.querySelector<HTMLElement>('[data-key]:not([data-faint]) [data-tile]')
        first?.focus()
        first?.scrollIntoView({block: 'center', behavior: 'smooth'})
    }

    const onDensity = (next: Density): void => {
        setChosen(next)
        try {
            localStorage.setItem(DENSITY, next)
        } catch {
            //It holds until the page is left
        }
    }
    const onGrouping = (grouping: Grouping): void => setQuery({group: grouping})
    return (
        <div ref={main} className={s.page} data-narrow={narrow || undefined}>
            {ready ? (
                <>
                    <div className={s.top}>
                        <Header overview={overview} filter={{...filter, text}} onFilter={onFilter} density={density} onDensity={onDensity} onGrouping={onGrouping} narrow={narrow} field={field} found={found} onFind={onFind}
                            onFilterSheet={() => filters.set(true)}/>
                        <Elsewhere names={overview.elsewhere} summaries={around}/>
                        <Lens/>
                        <Missing namespace={overview.namespace}/>
                    </div>
                    <div className={s.map} ref={map}>
                        <Band attention={overview.attention} namespace={overview.namespace} most={narrow ? 5 : 3}/>
                        <Groups zones={zones} layers={overview.layout.layers} grouping={overview.grouping} density={density} filter={filter} narrow={narrow} low={screen.short} changes={changes} leaving={leaving} columns={wide && overview.grouping === 'layer' && density !== 'folded'} vacant={vacant}
                            onOpen={onOpen} onActions={onActions} onLogs={onLogs}/>
                        {found ? null : (
                            <div className={s.nothing}>
                                <p>{t.overview.nothingFits}</p>
                                <Push onPress={() => onFilter({text: '', mark: undefined, kind: undefined})}>{t.overview.clear}</Push>
                            </div>
                        )}
                    </div>
                </>
            ) : null}
            <Actions target={target} entries={overview.entries} onClose={() => setTarget(undefined)}/>
            <LayerEditor namespace={overview.namespace}/>
            <FilterSheet overview={overview} filter={{...filter, text}} onFilter={onFilter} density={density} onDensity={onDensity} onGrouping={onGrouping}/>
        </div>
    )
}
