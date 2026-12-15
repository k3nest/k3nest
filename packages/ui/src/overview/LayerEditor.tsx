'use client'

import {useMemo, useRef, useState} from 'react'
import {ArrowDown, ArrowUp, ChevronDown, GripVertical, Plus, Trash2} from 'lucide-react'
import {Button} from 'react-aria-components/Button'
import {GridList, GridListItem} from 'react-aria-components/GridList'
import {isTextDropItem, useDragAndDrop} from 'react-aria-components/useDragAndDrop'
import {Input} from 'react-aria-components/Input'
import {TextField} from 'react-aria-components/TextField'
import type {Reason} from 'shared'
import {columnOf, DEFAULT_LAYER, LAYOUT_HOME, type LayerColumn, type LayerSpec, isInstance, membersOf, type InstanceView, type NamespaceOverview, type Running} from 'shared/health'
import {reasonOf} from '../api/http'
import type {Order, Target} from '../change/orders'
import type {Snapshot} from '../data/model'
import {orders, useKnown, useMay, useSnapshot} from '../data/store'
import {signal} from '../lib/signal'
import {useWords, type Words} from '../i18n'
import {Choice} from '../parts/Choice'
import {MenuPush, Window} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {IconPicker} from '../icons/IconPicker'
import {finished, nameOfLayer, type Drawn} from './layers'
import {layerInstance} from './layering'
import {keyOf} from './layout'
import s from './LayerEditor.module.css'

/**
 * Opened from the header of the overview, and from the sheet of a phone
 */
export const editing = signal()

const DRAGGED: string = 'k3nest-workload'
const COLUMNS: readonly LayerColumn[] = ['left', 'middle', 'right']

const isAdministrator = (snapshot: Snapshot): boolean => snapshot.person?.role === 'administrator'

/**
 * Whether this person can give the workloads of a namespace another layer
 */
export function useMayLayer(namespace: string): boolean {
    return useMay(namespace)(namespace) === true && !!orders().saveLayout
}

/**
 * One layer: what stands in it can be dragged to another, by mouse, by finger and with the keyboard, or be sent there from
 * its menu
 */
function Shelf({id, name, all, choices, onMove}: { id: string, name: string, all: { key: string, one: Running }[], choices: { id: string, text: string }[], onMove: (key: string, to: string) => void }) {
    const {t} = useWords()
    const {dragAndDropHooks} = useDragAndDrop({
        getItems: (keys) => [...keys].map((key) => ({[DRAGGED]: String(key), 'text/plain': String(key).split('/')[1]})),
        acceptedDragTypes: [DRAGGED],
        getDropOperation: () => 'move',
        //Their order is by name: there is no place between two of them
        onRootDrop: ({items}) => {
            for (const item of items) if (isTextDropItem(item) && item.types.has(DRAGGED)) void item.getText(DRAGGED).then((key: string) => onMove(key, id))
        }
    })
    return (
        <GridList aria-label={name} items={all.map(({key, one}) => ({id: key, one}))} dependencies={[choices, id]} layout="grid" className={s.shelf} dragAndDropHooks={dragAndDropHooks} renderEmptyState={() => <span className={s.nothing}>{t.layers.nothing}</span>}>
            {({id: key, one}) => (
                <GridListItem id={key} textValue={one.name} className={s.chip}>
                    <Button slot="drag" className={s.grip} aria-label={t.layers.drag(one.name)}><GripVertical size={14} strokeWidth={1.75} aria-hidden/></Button>
                    <StatusMark mark={one.mark} size={12}/>
                    <span>{one.name}</span>
                    <MenuPush label={t.layers.moveTo(one.name)} placement="bottom end" picked={[id]} trigger={<IconPush icon={ChevronDown} size={14} label={t.layers.moveTo(one.name)} className={s.to}/>}
                        sections={[{title: t.layers.move, items: choices.map((choice) => ({id: choice.id, text: choice.text, act: () => onMove(key, choice.id)}))}]}/>
                </GridListItem>
            )}
        </GridList>
    )
}

type Scope = 'namespace' | 'cluster'

function Editor({overview, onClose}: { overview: NamespaceOverview, onClose: () => void }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const {namespace, layout} = overview
    const administrator: boolean = useSnapshot(isAdministrator)
    const workloads: { key: string, one: Running }[] = useMemo(() => overview.groups.flatMap(membersOf).map((one: Running) => ({key: keyOf(one), one})), [overview.groups])
    //What was there when it was opened is what is compared with, and what is written over
    const [seen] = useState(layout)
    const [drawn, setDrawn] = useState<Drawn[]>(() => layout.layers.map((spec: LayerSpec) => ({id: spec.id, name: nameOfLayer(spec.id, layout.layers, t), column: columnOf(spec), icon: spec.icon})))
    const [moved, setMoved] = useState<Record<string, string>>({})
    const [scope, setScope] = useState<Scope>(layout.from === 'cluster' && administrator ? 'cluster' : 'namespace')
    const [pressed, setPressed] = useState<boolean>(false)
    const [busy, setBusy] = useState<string>()
    const [reason, setReason] = useState<Reason>()
    const [failed, setFailed] = useState<{ target: Pick<Target, 'name'> & { kind: string }, error: unknown }[]>([])
    const list = useRef<HTMLOListElement>(null)
    const there: ReadonlySet<string> = new Set(drawn.map(({id}: Drawn) => id))
    const placeOf = (key: string, one: Running): string => {
        const place: string = moved[key] ?? one.layer ?? DEFAULT_LAYER
        return there.has(place) ? place : DEFAULT_LAYER
    }
    const names: string[] = drawn.map(({name}: Drawn) => name.trim())
    const wrong = (i: number): string | undefined => !names[i] ? t.create.problem.required : names.indexOf(names[i]) !== i ? t.layers.twice : undefined
    const choices = drawn.map(({id, name}: Drawn) => ({id, text: name.trim() || t.layers.unnamed}))
    const {layers, ids} = finished(drawn, t)
    const own: boolean = scope === 'namespace'
    const same: boolean = JSON.stringify(layers) === JSON.stringify(seen.layers) && (seen.from === 'default' || seen.from === scope)
    const written: { one: Running, to: string | undefined }[] = workloads.flatMap(({key, one}) => {
        const place: string = placeOf(key, one)
        //Who stands in the default layer has no label
        const to: string | undefined = place === DEFAULT_LAYER ? undefined : ids.get(place)
        return to === one.layer ? [] : [{one, to}]
    })
    const move = (key: string, to: string): void => setMoved((before: Record<string, string>) => ({...before, [key]: to}))
    const shift = (i: number, by: number): void => setDrawn(drawn.toSpliced(i, 1).toSpliced(i + by, 0, drawn[i]))
    const add = (): void => {
        const at: number = drawn.at(-1)?.id === DEFAULT_LAYER ? drawn.length - 1 : drawn.length
        setDrawn(drawn.toSpliced(at, 0, {id: `layer-${Math.random().toString(36).slice(2, 7)}`, name: '', column: 'middle', fresh: true}))
        requestAnimationFrame(() => list.current?.children[at]?.querySelector<HTMLInputElement>('input')?.focus())
    }

    /**
     * Until the pages know of it, or a few seconds: closing the window shows the new picture, not the old one once more
     */
    const arrived = async (): Promise<void> => {
        for (let count: number = 0; count < 30; count++) {
            const {own: mine, common} = orders().layout(namespace)
            if (mine !== seen.own || common !== seen.common) return
            await new Promise((resolve) => setTimeout(resolve, 100))
        }
    }
    const save = async (reset: boolean): Promise<void> => {
        setPressed(true)
        if (!reset && drawn.some((_: Drawn, i: number) => wrong(i))) return
        setReason(undefined)
        setFailed([])
        setBusy(t.layers.saving)
        try {
            if (reset) await orders().saveLayout!(seen.from === 'namespace' ? namespace : LAYOUT_HOME, undefined, seen.from === 'namespace' ? seen.own : seen.common)
            else if (!same) {
                await orders().saveLayout!(own ? namespace : LAYOUT_HOME, layers, own ? seen.own : seen.common)
                //What holds for all does not hold here as long as there is something of its own
                if (!own && seen.own !== undefined) await orders().saveLayout!(namespace, undefined, seen.own)
            }
            if (reset || !same) await arrived()
            if (reset) return onClose()
            const some: [Target, Order][] = written.flatMap(({one, to}): [Target, Order][] => isInstance(one) ? [] : [[{namespace, kind: one.kind, name: one.name}, {what: 'layer', to}]])
            const left: { target: Pick<Target, 'name'> & { kind: string }, error: unknown }[] = await orders().changeAll(some, (count: number) => setBusy(t.change.layered(count, written.length)))
            for (const [i, {one, to}] of written.filter(({one}) => isInstance(one)).entries()) {
                await layerInstance(one as InstanceView, to).catch((error: unknown) => left.push({target: one, error}))
                setBusy(t.change.layered(some.length + i + 1, written.length))
            }
            if (!left.length) return onClose()
            setFailed(left)
        } catch (error) {
            setReason(reasonOf(error))
        }
        setBusy(undefined)
    }
    return (
        <Window open onClose={onClose} title={t.layers.title} width={960} tall foot={
            <div className={s.foot}>
                <span className={s.sum} role="status">{busy ?? (written.length ? t.layers.writes(written.length) : '')}</span>
                {seen.from === 'namespace' || seen.from === 'cluster' && administrator ? <Push look="quiet" isDisabled={!!busy} onPress={() => void save(true)}>{seen.from === 'namespace' ? t.layers.reset : t.layers.resetAll}</Push> : null}
                <Push onPress={onClose}>{t.action.cancel}</Push>
                <Push look="main" isPending={!!busy} isDisabled={same && !written.length} onPress={() => void save(false)}>{t.change.goLayer}</Push>
            </div>
        }>
            <div className={s.body} inert={!!busy}>
                <p className={s.text}>{t.layers.text}</p>
                <p className={s.text}>{t.layers.columnNote}</p>
                <ol className={s.layers} ref={list}>
                    {drawn.map(({id, name, column, icon}: Drawn, i: number) => {
                        const problem: string | undefined = pressed || name.trim() ? wrong(i) : undefined
                        const text: string = name.trim() || t.layers.unnamed
                        return (
                            <li key={id} className={s.layer}>
                                <div className={s.head}>
                                    <IconPicker label={t.icons.of(text)} value={icon} onChange={(next: string | undefined) => setDrawn(drawn.with(i, {...drawn[i], icon: next}))}/>
                                    <TextField className={s.field} aria-label={t.layers.name} value={name} maxLength={40} isInvalid={!!problem} onChange={(next: string) => setDrawn(drawn.with(i, {...drawn[i], name: next}))}><Input className={s.name} placeholder={t.layers.name}/></TextField>
                                    <span className={s.tools}>
                                        <IconPush icon={ArrowUp} size={16} label={t.layers.up(text)} isDisabled={!i} onPress={() => shift(i, -1)}/>
                                        <IconPush icon={ArrowDown} size={16} label={t.layers.down(text)} isDisabled={i === drawn.length - 1} onPress={() => shift(i, 1)}/>
                                        <IconPush icon={Trash2} size={16} label={t.layers.drop(text)} isDisabled={id === DEFAULT_LAYER} onPress={() => setDrawn(drawn.toSpliced(i, 1))}/>
                                    </span>
                                    {problem ? <p className={s.wrong}>{problem}</p> : null}
                                    <span className={s.column}><Choice<LayerColumn> label={`${text}: ${t.layers.column}`} value={column} onChange={(next: LayerColumn) => setDrawn(drawn.with(i, {...drawn[i], column: next}))} options={COLUMNS.map((each: LayerColumn) => ({id: each, text: t.layers.columnOf[each]}))}/></span>
                                </div>
                                <Shelf id={id} name={text} all={workloads.filter(({key, one}) => placeOf(key, one) === id)} choices={choices} onMove={move}/>
                            </li>
                        )
                    })}
                </ol>
                <Push look="plain" icon={Plus} className={s.add} onPress={add}>{t.layers.add}</Push>
                {administrator ? (
                    <div className={s.scope}>
                        <b>{t.layers.scope}</b>
                        <Choice<Scope> label={t.layers.scope} value={scope} onChange={setScope} options={[{id: 'namespace', text: t.layers.scopeOf.namespace}, {id: 'cluster', text: t.layers.scopeOf.cluster}]}/>
                        <p className={s.small}>{own ? t.layers.scopeNote.namespace(namespace) : t.layers.scopeNote.cluster}</p>
                    </div>
                ) : null}
                {failed.length ? <div className={s.failed} role="alert"><p>{t.change.notLayered(failed.length)}</p><ul>{failed.map(({target, error}) => <li key={`${target.kind}/${target.name}`}><b>{target.name}</b> {reasons.text(reasonOf(error), words)}</li>)}</ul></div> : null}
                {reason ? <div className={s.failed} role="alert"><p>{reasons.text(reason, words)}</p>{reason.raw ? <small>{reason.raw}</small> : null}</div> : null}
            </div>
        </Window>
    )
}

/**
 * The layers of a namespace: which there are, what they are called, their order, and what stands in each
 */
export function LayerEditor({namespace}: { namespace: string }) {
    const open: boolean = editing.use()
    //Whatever the page is grouped by
    const overview: NamespaceOverview | undefined | null = useKnown(open ? namespace : '', 'layer')
    return open && overview ? <Editor overview={overview} onClose={() => editing.set(false)}/> : null
}
