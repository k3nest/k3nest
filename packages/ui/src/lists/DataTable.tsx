'use client'

import {memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {Link} from '../lib/Link'
import {ArrowDown, ArrowUp, Search, X} from 'lucide-react'
import {Dialog} from 'react-aria-components/Dialog'
import {Input} from 'react-aria-components/Input'
import {SearchField} from 'react-aria-components/SearchField'
import type {Mark, WorkloadKind} from 'shared/health'
import {useKey} from '../lib/keys'
import {useScreen} from '../lib/size'
import {cx} from '../lib/cx'
import {useWords} from '../i18n'
import {Age} from '../parts/Age'
import {Pop} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {Box} from '../parts/Check'
import {MiddleText} from '../parts/MiddleText'
import {StatusMark} from '../parts/StatusMark'
import {AllLabels, Labels} from './Labels'
import {termOf} from './terms'
import s from './DataTable.module.css'

export interface Row {
    key: string
    name: string
    namespace?: string
    href?: string
    mark?: Mark
    /**
     * Why it is not well. It stands below the name
     */
    why?: string
    cells: string[]
    /**
     * When it was made
     */
    at?: string
    /**
     * To delete this one, and not another one of the same name
     */
    uid?: string
    labels?: Readonly<Record<string, string>>
    /**
     * Nothing can be done with it, so it cannot be chosen
     */
    fixed?: true
    /**
     * Where a list has workloads of several kinds
     */
    kind?: WorkloadKind
}

export interface Column {
    name: string
    code?: boolean
    /**
     * Not there where there is little room
     */
    wide?: boolean
    /**
     * What stands in the cell, where a text is not enough. The text of the cell is what one looks for and sorts by. It has to stay the same
     * function
     */
    draw?: (row: Row) => ReactNode
}

interface Sort {
    /**
     * -2: the name, -1: the age, otherwise the cell
     */
    by: number
    down: boolean
}

/**
 * The least a column gets, in letters, and how wide a letter is at most
 */
const LEAST: number = 9
const LEAST_NAME: number = 22
const LEAST_LABELS: number = 22
const LETTER: number = 8.2

const NAME: number = -2
const AGE: number = -1

const NONE: ReadonlySet<string> = new Set()

const natural: Intl.Collator = new Intl.Collator('en', {numeric: true, sensitivity: 'base'})

/**
 * How wide a column wants to be, in characters, from what stands in it
 */
function widthOf(rows: Row[], text: (row: Row) => string, title: string): number {
    const lengths: number[] = rows.slice(0, 200).map((row: Row) => lengthOf(text(row))).sort((one: number, other: number) => one - other)
    const longest: number = lengths.at(-1) ?? 0
    //One long name does not take the room of all others
    return Math.min(34, Math.max(lengthOf(title) + 2, longest <= 16 ? longest + 1 : lengths[Math.floor(lengths.length * .9)], 4))
}

/**
 * A Chinese character is as wide as two letters
 */
const lengthOf = (text: string): number => text.length + (text.match(/[\u2e80-\u9fff\uff00-\uff60]/g)?.length ?? 0)

const Line = memo(function Line({row, columns, spaced, aged, marked, labelled, onLabels, acts, chosen, onChoose}: { row: Row, columns: Column[], spaced: boolean, aged: boolean, marked: boolean, labelled?: number, onLabels?: (row: Row, at: Element) => void, acts?: (row: Row) => ReactNode, chosen?: boolean, onChoose?: (key: string, chosen: boolean) => void }) {
    const {t} = useWords()
    const name: ReactNode = <span className={s.name}>{row.mark ? <StatusMark mark={row.mark} size={14}/> : marked ? <i aria-hidden/> : null}<span>{row.href ? <Link href={row.href}><MiddleText text={row.name}/></Link> : <MiddleText text={row.name}/>}{row.why ? <small data-mark={row.mark}>{row.why}</small> : null}</span></span>
    return (
        <div role="row" className={s.row} data-chosen={chosen || undefined}>
            {onChoose ? <span role="cell" className={s.choose}>{row.fixed ? null : <Box label={row.name} value={!!chosen} onChange={(next: boolean) => onChoose(row.key, next)}/>}</span> : null}
            <span role="rowheader">{name}</span>
            {spaced ? <span role="cell" className={s.space} data-name="">{row.namespace}</span> : null}
            {columns.map(({name: title, code, draw}: Column, i: number) => draw ? <span key={title} role="cell" data-name={title} data-drawn="">{draw(row)}</span>
                : <span key={title} role="cell" data-name={title} data-code={code || undefined} title={row.cells[i]?.length > 24 ? row.cells[i] : undefined}>{row.cells[i]}</span>)}
            {labelled ? <span role="cell" className={s.labels} data-name={t.object.labels}>{row.labels ? <Labels labels={row.labels} most={labelled} onAll={(at: Element) => onLabels!(row, at)}/> : null}</span> : null}
            {aged ? <span role="cell" className={s.age}>{row.at ? <Age at={row.at}/> : null}</span> : null}
            {acts ? <span role="cell" className={s.acts}>{acts(row)}</span> : null}
        </div>
    )
})

/**
 * Many things of one kind, one line each: to look through, to sort, to find one by any of its words
 */
export function DataTable({label, columns, rows, spaced = false, aged = true, latest = false, labelled = false, bare, title, tools, acts, many = 2, choice, empty}: {
    label: string
    /**
     * In a panel that has a surface already: the lines go from edge to edge of it
     */
    bare?: boolean
    columns: Column[]
    rows: Row[]
    /**
     * Whether they are of several namespaces
     */
    spaced?: boolean
    aged?: boolean
    /**
     * The youngest first, until somebody sorts them
     */
    latest?: boolean
    /**
     * With a column for the labels: the page has to have the Selectors above it, as a click on a label writes there
     */
    labelled?: boolean
    /**
     * Of the first column, when it is not the name
     */
    title?: string
    tools?: ReactNode
    /**
     * What can be done with one, at the end of its line. It has to stay the same function
     */
    acts?: (row: Row) => ReactNode
    /**
     * How many buttons that are at most
     */
    many?: number
    /**
     * What can be done with several at once. With it each line has a box
     * @param clear forget which were chosen, once it is done
     */
    choice?: (rows: Row[], clear: () => void) => ReactNode
    empty: ReactNode
}) {
    const {t} = useWords()
    const {size, short} = useScreen()
    const narrow: boolean = size === 'compact' && !short
    const field = useRef<HTMLInputElement>(null)
    const [text, setText] = useState<string>('')
    const [sort, setSort] = useState<Sort>({by: latest ? AGE : NAME, down: false})
    const wanted: string = useDeferredValue(text).trim().toLowerCase()
    useKey('/', () => field.current?.focus())
    const [room, setRoom] = useState<number>(Infinity)
    const measure = useCallback((element: HTMLElement | null) => {
        if (!element) return
        const observer: ResizeObserver = new ResizeObserver(() => setRoom(element.clientWidth))
        observer.observe(element)
        return () => observer.disconnect()
    }, [])
    const widths: number[] = useMemo(() => columns.map(({name}: Column, i: number) => widthOf(rows, (row: Row) => row.cells[i] ?? '', titleOf(name, t.lists.columns))), [columns, rows.length > 0, t]) // eslint-disable-line react-hooks/exhaustive-deps
    const shown: number[] = columns.flatMap(({wide}: Column, i: number) => wide && (size === 'compact' || size === 'medium' || spaced && size === 'regular') ? [] : [i])
    //The last columns say least: they go where there is no room for all
    const needed = (): number => (choice ? 38 : 0) + (acts ? 14 + 36 * many : 0) + LETTER * ((aged ? 9 : 0) + (labelled ? LEAST_LABELS : 0) + (spaced ? 12 : 0) + LEAST_NAME + shown.reduce((sum: number, i: number) => sum + Math.min(widths[i], LEAST), 0)) + 14 * (shown.length + 2) + 32
    while (!narrow && shown.length > 1 && needed() > room) shown.pop()
    const used: Column[] = useMemo(() => shown.map((i: number) => ({...columns[i], name: titleOf(columns[i].name, t.lists.columns)})), [columns, shown.join(), t]) // eslint-disable-line react-hooks/exhaustive-deps
    const found: Row[] = useMemo(() => {
        const words: string[] = wanted.split(/\s+/).filter(Boolean)
        const fitting: Row[] = words.length ? rows.filter((row: Row) => {
            const all: string = [row.name, row.namespace, row.why, ...row.cells, ...labelled ? Object.entries(row.labels ?? {}).map(([key, value]) => termOf(key, value)) : []].join(' ').toLowerCase()
            return words.every((word: string) => all.includes(word))
        }) : rows
        const of = (row: Row): string => sort.by === NAME ? `${row.name} ${row.namespace ?? ''}` : sort.by === AGE ? row.at ?? '' : row.cells[sort.by] ?? ''
        //The youngest has the latest time
        const sign: number = (sort.down ? -1 : 1) * (sort.by === AGE ? -1 : 1)
        return fitting.toSorted((one: Row, other: Row) => sign * natural.compare(of(one), of(other)) || natural.compare(one.key, other.key))
    }, [rows, wanted, sort, labelled])
    const given: Row[] = useMemo(() => shown.length === columns.length ? found : found.map((row: Row) => ({...row, cells: shown.map((i: number) => row.cells[i])})), [found, columns, shown.join()]) // eslint-disable-line react-hooks/exhaustive-deps
    const template: string = useMemo(() => {
        const part = (chars: number, least: number): string => `minmax(${Math.min(chars, least)}ch, ${chars}fr)`
        return [
            ...choice ? ['24px'] : [], part(Math.max(20, widthOf(rows, (row: Row) => row.name, '')) + 4, LEAST_NAME), ...spaced ? [part(widthOf(rows, (row: Row) => row.namespace ?? '', t.namespaces.title), 12)] : [],
            ...shown.map((i: number) => part(widths[i], LEAST)), ...labelled ? [part(38, LEAST_LABELS)] : [], ...aged ? ['9ch'] : [], ...acts ? [`${36 * many}px`] : []
        ].join(' ')
        // Once for the first rows there are: the columns do not move while one reads
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [columns, spaced, labelled, rows.length > 0, shown.join(), !acts, many, !choice, t])
    const [asked, setAsked] = useState<{ row: Row, at: Element }>()
    const onLabels = useCallback((row: Row, at: Element) => setAsked({row, at}), [])
    const most: number | undefined = labelled ? size === 'ultra' ? 3 : 2 : undefined
    const [chosen, setChosen] = useState<ReadonlySet<string>>(NONE)
    const choose = useCallback((key: string, next: boolean): void => setChosen((before: ReadonlySet<string>) => {
        const all: Set<string> = new Set(before)
        if (next) all.add(key)
        else all.delete(key)
        return all
    }), [])
    //What is gone cannot be chosen any more, also when another one of its name comes
    useEffect(() => setChosen((before: ReadonlySet<string>) => {
        if (!before.size) return before
        const there: ReadonlySet<string> = new Set(rows.map(({key}: Row) => key))
        const left: string[] = [...before].filter((key: string) => there.has(key))
        return left.length === before.size ? before : new Set(left)
    }), [rows])
    const picked: Row[] = useMemo(() => choice && chosen.size ? rows.filter(({key}: Row) => chosen.has(key)) : [], [rows, chosen, !choice]) // eslint-disable-line react-hooks/exhaustive-deps
    const clear = useCallback(() => setChosen(NONE), [])
    const free: Row[] = useMemo(() => found.filter(({fixed}: Row) => !fixed), [found])
    const all: boolean = free.length > 0 && free.every(({key}: Row) => chosen.has(key))
    //Those that are looked for: what the filter hides is neither chosen nor left out
    const chooseAll = (next: boolean): void => setChosen((before: ReadonlySet<string>) => {
        const keys: ReadonlySet<string> = new Set(free.map(({key}: Row) => key))
        return next ? new Set([...before, ...keys]) : new Set([...before].filter((key: string) => !keys.has(key)))
    })
    const marked: boolean = rows.some(({mark}: Row) => mark)
    const head = (by: number, name: string): ReactNode => (
        <span key={name} role="columnheader" aria-sort={sort.by === by ? sort.down ? 'descending' : 'ascending' : undefined}>
            <button type="button" className="ctl" onClick={() => setSort({by, down: sort.by === by && !sort.down})}>{name}{sort.by === by ? sort.down ? <ArrowDown size={13} aria-hidden/> : <ArrowUp size={13} aria-hidden/> : null}</button>
        </span>
    )
    return (
        <div className={s.frame} data-bare={bare || undefined} ref={measure}>
            <div className={s.tools}>
                <SearchField className={s.filter} aria-label={t.overview.filter} value={text} onChange={setText}>
                    <Search size={15} strokeWidth={1.75} aria-hidden/>
                    <Input ref={field} placeholder={t.lists.filter}/>
                    {text ? <IconPush icon={X} size={14} label={t.overview.clear} slot={null} onPress={() => setText('')}/> : null}
                </SearchField>
                <span className="num" role="status">{!rows.length ? '' : wanted ? `${found.length} / ${rows.length}` : t.lists.count(rows.length)}</span>
                {tools}
            </div>
            {!rows.length ? empty : !found.length ? <p className={s.nothing}>{t.overview.nothingFits}</p> : (
                <div role="table" aria-label={label} aria-rowcount={found.length + 1} className={s.table} data-narrow={narrow || undefined} style={{'--columns': template} as object}>
                    {narrow ? null : <div role="row" className={s.head}>{choice ? <span role="columnheader" className={s.choose}><Box label={t.lists.chooseAll} value={all} some={!all && free.some(({key}: Row) => chosen.has(key))} onChange={chooseAll}/></span> : null}{head(NAME, title ?? t.lists.name)}{spaced ? <span role="columnheader">{t.namespaces.title}</span> : null}{used.map(({name}: Column, i: number) => head(shown[i], name))}{labelled ? <span role="columnheader">{t.object.labels}</span> : null}{aged ? head(AGE, t.lists.age) : null}{acts ? <span role="columnheader"><span className="only-read">{t.lists.acts}</span></span> : null}</div>}
                    {given.map((row: Row) => <Line key={row.key} row={row} columns={used} spaced={spaced} aged={aged} marked={marked} labelled={most} onLabels={onLabels} acts={acts} {...choice ? {chosen: chosen.has(row.key), onChoose: choose} : {}}/>)}
                </div>
            )}
            <Pop triggerRef={{current: asked?.at ?? null}} isOpen={!!asked} onOpenChange={(open: boolean) => open || setAsked(undefined)}><Dialog aria-label={t.object.labels} className={s.dialog}>{asked?.row.labels ? <AllLabels labels={asked.row.labels} onDone={() => setAsked(undefined)}/> : null}</Dialog></Pop>
            {/* Below the lines, so that none of them moves away under the pointer when the first one is chosen */}
            {choice && picked.length ? <div className={cx('glass-over', s.picked)} role="group" aria-label={t.lists.chosen(picked.length)}><b role="status">{t.lists.chosen(picked.length)}</b>{choice(picked, clear)}{narrow && !all ? <Push look="quiet" onPress={() => chooseAll(true)}>{t.lists.chooseAll}</Push> : null}<Push look="quiet" onPress={clear}>{t.lists.unchoose}</Push></div> : null}
        </div>
    )
}

/**
 * The API names its columns in English. The common ones have a word of their own
 */
export const titleOf = (name: string, words: Record<string, string>): string => words[name] ?? name
