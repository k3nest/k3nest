'use client'

import type {ReactNode} from 'react'
import {DEFAULT_LAYER, type Layout, type WorkloadKind} from 'shared/health'
import {useLayout} from '../data/store'
import {useWords} from '../i18n'
import {nameOfLayer} from '../overview/layers'
import {Check} from '../parts/Check'
import {Choice} from '../parts/Choice'
import {Field} from '../parts/Field'
import {Select} from '../parts/Select'
import {Stepper} from '../parts/Stepper'
import {CREATABLE, NAMED, type BasicDraft, type Bundle} from './model'
import {kept} from './objects'
import {Group, Pairs, type PartProps} from './parts'
import s from './EditPage.module.css'

/**
 * What can be chosen only as long as a workload is not there yet
 */
export interface Making {
    name: string
    /**
     * Where this person may make something
     */
    namespaces: string[]
    /**
     * The kind is settled: that of the original of a copy, or of the list one came from
     */
    fixed?: boolean
    onKind: (kind: WorkloadKind) => void
    onName: (name: string) => void
    onNamespace: (namespace: string) => void
}

/**
 * What it is, how many of it there are, and how it is found
 */
export function BasicPart({draft, change, wrong, namespace, kind, bundle, scaled, making}: PartProps & { kind: WorkloadKind, bundle: Bundle, scaled: boolean, making?: Making }) {
    const {t} = useWords()
    const layout: Layout = useLayout(namespace)
    const {basic} = draft
    const set = (next: Partial<BasicDraft>): void => change({basic: {...basic, ...next}})
    const known: string[] = layout.layers.map(({id}) => id).filter((id: string) => id !== DEFAULT_LAYER)
    const layers: string[] = basic.layer && !known.includes(basic.layer) ? [...known, basic.layer] : known
    const {name, labels, annotations} = bundle.workload.metadata
    const timed: boolean = kind === 'CronJob' || kind === 'Job'
    const number = (key: 'retries' | 'completions' | 'parallelism', label: string, usual: string): ReactNode => <Field label={label} code inputMode="numeric" value={basic[key]} placeholder={usual} onChange={(next: string) => set({[key]: next})} wrong={wrong(key, '')}/>
    return (
        <div className={s.groups}>
            <Group title={t.editor.parts.basic}>
                {making ? (
                    <>
                        {making.fixed ? <dl className={s.fixed}><dt>{t.editor.kind}</dt><dd>{t.kind[kind]} <small>{kind}</small></dd></dl> : <div className={s.kinds}><p className={s.label}>{t.editor.kind}</p><Choice<WorkloadKind> label={t.editor.kind} value={kind} onChange={making.onKind} options={CREATABLE.map((id: WorkloadKind) => ({id, text: t.kind[id]}))}/><p className={s.note}>{t.creation.kindNote[kind]}</p></div>}
                        <div className={s.two}>
                            <Field label={t.editor.name} code autoFocus autoComplete="off" value={making.name} onChange={making.onName} wrong={wrong('name', '')} note={t.editor.fixed}/>
                            <Select label={t.editor.namespace} value={namespace} onChange={making.onNamespace} wrong={wrong('namespace', '')} options={[...namespace && making.namespaces.includes(namespace) ? [] : [{id: namespace, text: namespace || t.editor.none}], ...making.namespaces.map((id: string) => ({id, text: id}))]}/>
                        </div>
                    </>
                ) : <dl className={s.fixed}><dt>{t.editor.kind}</dt><dd>{t.kind[kind]} <small>{kind}</small></dd><dt>{t.editor.name}</dt><dd><code>{name}</code></dd><dt>{t.editor.namespace}</dt><dd><code>{namespace}</code></dd></dl>}
                <Field label={t.editor.description} value={basic.description} maxLength={50} onChange={(description: string) => set({description})} note={t.editor.descriptionNote} autoComplete="off"/>
                <div className={s.two}>
                    {kind === 'Deployment' || kind === 'StatefulSet' ? <Stepper label={t.editor.replicas} value={basic.replicas} onChange={(replicas: number) => set({replicas})} min={0} max={500} stacked/> : null}
                    <Select label={t.editor.layer} value={basic.layer} onChange={(layer: string) => set({layer})} options={[{id: '', text: nameOfLayer(DEFAULT_LAYER, layout.layers, t)}, ...layers.map((id: string) => ({id, text: nameOfLayer(id, layout.layers, t)}))]}/>
                </div>
                {scaled ? <p className={s.note}>{t.editor.scaled}</p> : null}
            </Group>
            {kind === 'CronJob' ? (
                <Group title={t.editor.schedule}>
                    <div className={s.two}>
                        <Field label={t.editor.schedule} code value={basic.schedule} onChange={(schedule: string) => set({schedule})} note={t.editor.scheduleNote} wrong={wrong('schedule', '')}/>
                        <Field label={t.editor.zone} code value={basic.zone} placeholder="Asia/Shanghai" onChange={(zone: string) => set({zone})}/>
                        <Select label={t.editor.overlap} value={basic.overlap} onChange={(overlap: string) => set({overlap})} options={Object.entries(t.editor.overlapOf).map(([id, text]) => ({id, text}))}/>
                    </div>
                    <Check label={t.editor.suspended} value={basic.suspended} onChange={(suspended: boolean) => set({suspended})}/>
                </Group>
            ) : null}
            {timed ? (
                <Group title={t.editor.job}>
                    <div className={s.two}>
                        {number('completions', t.editor.completions, '1')}{number('parallelism', t.editor.parallelism, '1')}{number('retries', t.editor.retries, '6')}
                        <Select label={t.editor.restart} value={basic.restart} onChange={(restart: string) => set({restart})} options={['OnFailure', 'Never'].map((id: string) => ({id, text: t.editor.restartOf[id]}))}/>
                    </div>
                </Group>
            ) : null}
            <Group title={t.editor.labels} note={making ? t.creation.labelNote(`${NAMED}=${making.name.trim() || t.creation.nameOf}`) : undefined}><Pairs value={basic.labels} onChange={(next) => set({labels: next})} wrong={wrong} which="labels" system={kept(labels)}/></Group>
            <Group title={t.editor.annotations}><Pairs value={basic.annotations} onChange={(next) => set({annotations: next})} wrong={wrong} which="annotations" system={kept(annotations)}/></Group>
        </div>
    )
}
