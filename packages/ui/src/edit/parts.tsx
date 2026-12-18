'use client'

import {useMemo, type ReactNode} from 'react'
import {Plus, X} from 'lucide-react'
import type {KubeObject} from 'shared/health'
import {pathOfKind, type Kind} from '../data/kinds'
import type {ListState} from '../data/list'
import {useList} from '../data/store'
import {useWords} from '../i18n'
import {Combo} from '../parts/Combo'
import type {Option} from '../parts/Options'
import {IconPush, Push} from '../parts/Push'
import {Select} from '../parts/Select'
import {TextCell, type TextCellProps} from '../parts/TextCell'
import type {Draft} from './model'
import type {Pair, Part, Problems} from './objects'
import s from './EditPage.module.css'

/**
 * What a part of the editor gets: the draft, how to change it, and what is wrong in it
 */
export interface PartProps {
    draft: Draft
    change: (next: Partial<Draft>) => void
    /**
     * What is said of a field, when it has to be said now
     */
    wrong: (which: string | number, field: string) => string | undefined
    namespace: string
}

/**
 * What is empty is said once the person wants to save: before, every new row would begin with an error
 */
export function sayer(problems: Problems, words: Record<string, string>, all: boolean): (part: Part) => PartProps['wrong'] {
    return (part: Part) => (which, field) => {
        const problem = problems[`${part}|${which}|${field}`]
        return problem && (all || problem !== 'required') ? words[problem] : undefined
    }
}

/**
 * Fields that belong together, under a name
 */
export function Group({title, note, wide, fill, aside, children}: { title: string, note?: ReactNode, wide?: boolean, fill?: boolean, aside?: ReactNode, children: ReactNode }) {
    return (
        <section className={s.group} data-wide={wide || undefined} data-fill={fill || undefined}>
            <header><h3>{title}</h3>{aside}{note ? <p>{note}</p> : null}</header>
            {children}
        </section>
    )
}

/**
 * Rows of fields. What each column is stands above the first row, and on a phone above each field
 */
export function Table({children}: { children: ReactNode }) {
    return <div className={s.table}>{children}</div>
}

/**
 * A field in a row of a table. With options it proposes them, and takes anything else as well
 */
export function Cell({label, options, placeholder = label, ...rest}: TextCellProps & { options?: readonly string[] }) {
    return <span className={s.cell} data-label={label}>{options ? <Combo label={label} options={options} placeholder={placeholder} {...rest}/> : <TextCell label={label} placeholder={placeholder} {...rest}/>}</span>
}

export function Pick({label, ...rest}: { label: string, value: string, options: readonly Option[], onChange: (value: string) => void, disabled?: boolean, wrong?: string, placeholder?: string }) {
    return <span className={s.cell} data-label={label}><Select label={label} cell {...rest}/></span>
}

export function Drop({label, onPress}: { label: string, onPress: () => void }) {
    return <IconPush icon={X} size={16} label={label} onPress={onPress}/>
}

export function Add({children, onPress, disabled}: { children: ReactNode, onPress: () => void, disabled?: boolean }) {
    return <div><Push small look="quiet" icon={Plus} isDisabled={disabled} onPress={onPress}>{children}</Push></div>
}

export function Wrong({children}: { children: string | undefined }) {
    return children ? <p className={s.wrong}>{children}</p> : null
}

/**
 * Names with values: labels, annotations
 */
export function Pairs({value, onChange, wrong, which, system}: { value: Pair[], onChange: (value: Pair[]) => void, wrong: PartProps['wrong'], which: string, system?: number }) {
    const {t} = useWords()
    return (
        <>
            {value.length ? <Table>{value.map((pair: Pair, i: number) => {
                const said: string | undefined = wrong(which, String(i))
                return (
                    <div key={i} className={s.pair}>
                        <Cell label={t.editor.key} value={pair.name} wrong={!!said} onChange={(name: string) => onChange(value.with(i, {...pair, name}))}/>
                        <Cell label={t.editor.value} value={pair.value} onChange={(next: string) => onChange(value.with(i, {...pair, value: next}))}/>
                        <Drop label={t.editor.dropRow(i + 1)} onPress={() => onChange(value.toSpliced(i, 1))}/>
                        <Wrong>{said}</Wrong>
                    </div>
                )
            })}</Table> : null}
            <Wrong>{wrong(which, 'all')}</Wrong>
            <Add onPress={() => onChange([...value, {name: '', value: ''}])}>{t.editor.add}</Add>
            {system ? <p className={s.note}>{t.editor.keptBySystem(system)}</p> : null}
        </>
    )
}

/**
 * Words of a command, each in a row of its own: one may hold spaces, quotes and whole scripts, and nothing has to be escaped
 */
export function Rows({label, note, value, onChange, wrong}: { label: string, note?: string, value: string[], onChange: (value: string[]) => void, wrong?: string }) {
    const {t} = useWords()
    return (
        <div className={s.rows}>
            <p className={s.label}>{label}</p>
            {value.map((word: string, i: number) => (
                <div key={i} className={s.row}>
                    <TextCell label={`${label} ${t.edit.word(i + 1)}`} value={word} lines onChange={(next: string) => onChange(value.with(i, next))}/>
                    <Drop label={t.edit.dropWord(i + 1)} onPress={() => onChange(value.toSpliced(i, 1))}/>
                </div>
            ))}
            <Wrong>{wrong}</Wrong>
            <div className={s.add}><Add onPress={() => onChange([...value, ''])}>{t.edit.addWord}</Add>{note ? <span className={s.note}>{note}</span> : null}</div>
        </div>
    )
}

/**
 * The names of the objects of a kind, to choose from. Only names are asked for, so nothing is read of a Secret
 */
export function useNames(kind: Kind, namespace: string | undefined, fieldSelector?: string): string[] {
    const state: ListState = useList({path: pathOfKind(kind, namespace), table: true, ...fieldSelector ? {fieldSelector} : {}})
    return useMemo(() => (state.items ?? []).map(({metadata}: KubeObject) => metadata.name).sort(), [state.items])
}
