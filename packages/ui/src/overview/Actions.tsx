'use client'

import {useMemo, type RefObject} from 'react'
import {AppWindow, ArrowUpRight, CirclePause, CirclePlay, Copy, CopyPlus, FileDown, Gauge, Image, Layers, Pencil, Play, RotateCcw, RotateCw, ScrollText, SlidersVertical, Trash2} from 'lucide-react'
import {isInstance, type EntryView, type Running, type WorkloadView} from 'shared/health'
import {askFor, type Asked} from '../change/asked'
import {orders, useMay, useReachable, useRight} from '../data/store'
import {copyText} from '../lib/copy'
import {hrefOf, isPage, type EntryPorts} from '../lib/entry'
import {useEntryPorts} from '../network/asking'
import {useScreen} from '../lib/size'
import {useGo} from '../lib/Link'
import {useWords, type Words} from '../i18n'
import {Items, Pop, Window, type Item} from '../parts/Float'
import {StatusMark} from '../parts/StatusMark'
import {copyHref, editHref, runningHref, severalHref} from '../shell/nav'
import {tell} from '../shell/notice'
import {editing, useMayLayer} from './LayerEditor'
import {serving} from './Tile'
import s from './Actions.module.css'

/**
 * What this person can change of a workload, as far as its kind has it
 */
export function useChanges(one: WorkloadView | undefined): Item[] {
    const {t} = useWords()
    const go = useGo()
    const may: boolean = useMay(one?.namespace)(one?.namespace) === true
    const off: boolean = !useReachable('cluster')
    const removes: boolean = useRight(one?.namespace ?? '', `delete:${one?.kind === 'CronJob' || one?.kind === 'Job' ? 'batch' : 'apps'}/${(one?.kind ?? 'Deployment').toLowerCase()}s`)
    const scales: boolean = useRight(one?.namespace ?? '', 'create:autoscaling/horizontalpodautoscalers')
    const managed: boolean = !!orders().manager
    if (!one || !may) return []
    const item = (what: Asked['what'], text: string, icon: Item['icon']): Item => ({id: what, text, icon, off, act: () => askFor(what, one)})
    const running: boolean = one.kind === 'Deployment' || one.kind === 'StatefulSet' || one.kind === 'DaemonSet'
    const counted: boolean = one.kind === 'Deployment' || one.kind === 'StatefulSet'
    const stopped: boolean = counted && one.wanted === 0
    return [
        //The pods of a Job cannot be changed once it is there
        ...one.kind === 'Job' ? [] : [...managed ? [{id: 'edit', text: t.action.edit, icon: Pencil, off, act: () => go(editHref(one))}] : [], item('image', t.action.image, Image)],
        ...stopped ? [item('start', t.action.start, Play)] : counted ? [item('scale', t.action.scale, SlidersVertical)] : [],
        ...counted && scales && managed ? [item('autoscale', t.action.autoscale, Gauge)] : [],
        ...running && !stopped ? [item('restart', t.action.restart, RotateCw)] : [],
        ...running ? [item('rollBack', t.action.rollback, RotateCcw)] : [],
        ...one.kind === 'Deployment' ? [one.paused ? item('resume', t.action.resume, CirclePlay) : item('pause', t.action.pause, CirclePause)] : [],
        item('layer', t.action.layer, Layers),
        ...managed ? [{id: 'duplicate', text: t.action.copy, icon: CopyPlus, off, act: () => go(copyHref(one))}] : [],
        ...removes && managed ? [{...item('remove', t.action.remove, Trash2), bad: true}] : []
    ]
}

/**
 * What can be done with a workload: a menu at the pointer, a sheet under a finger
 */
export function Actions({target, entries, onClose}: { target: { workload: Running, at: Element } | undefined, entries: EntryView[], onClose: () => void }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const go = useGo()
    const ports: EntryPorts = useEntryPorts()
    const {size, touch, short} = useScreen()
    const anchor: RefObject<Element | null> = useMemo(() => ({current: target?.at ?? null}), [target])
    const one: Running | undefined = target?.workload
    const workload: WorkloadView | undefined = one && !isInstance(one) ? one : undefined
    const layers: boolean = useMayLayer(one?.namespace ?? '')
    const entry: EntryView | undefined = workload && entries.find((each: EntryView) => each.workload === workload.name && each.port === undefined && isPage(each))
    const changes: Item[] = useChanges(workload)
    const sections: { title?: string, items: Item[] }[] = one ? [
        {items: [
            {id: 'open', text: t.action.open, icon: AppWindow, act: () => go(runningHref(one))},
            {id: 'logs', text: t.action.logs, icon: ScrollText, act: () => go(`${runningHref(one)}&tab=logs`)},
            ...workload ? [{id: 'export', text: t.action.export, icon: FileDown, act: () => go(severalHref('export', workload.namespace, [workload]))}] : [],
            ...entry ? [{id: 'visit', text: entry.host, icon: ArrowUpRight, act: () => void window.open(hrefOf(entry, ports), '_blank', 'noreferrer')}] : [],
            {id: 'copy', text: t.action.copyName, icon: Copy, act: () => void copyText(one.name).then((done: boolean) => done && tell(t.action.copied))}
        ]},
        ...changes.length ? [{title: t.action.change, items: changes}] : one && !workload && layers ? [{title: t.action.change, items: [{id: 'layer', text: t.layers.title, icon: Layers, act: () => editing.set(true)}]}] : []
    ] : []
    if (size === 'compact' || short || touch && size === 'medium') {
        return (
            <Window open={!!one} onClose={onClose} title={one?.name ?? ''} width={420}>
                {one ? <p className={s.why}><StatusMark mark={one.mark} size={16}/><span>{[one.reason && reasons.text(one.reason, words), serving(one, words)].filter(Boolean).join(' · ') || t.mark[one.mark]}</span></p> : null}
                <div className={s.list}><Items label={t.action.more} sections={sections} close={onClose}/></div>
            </Window>
        )
    }
    return (
        <Pop isOpen={!!one} onOpenChange={(open: boolean) => open || onClose()} triggerRef={anchor} placement="bottom end" offset={4}>
            <Items label={t.action.moreOf(one?.name ?? '')} sections={sections} close={onClose}/>
        </Pop>
    )
}
