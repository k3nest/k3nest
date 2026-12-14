'use client'

import type {Layout, WorkloadKind} from 'shared/health'
import {useLayout} from '../data/store'
import {useWords} from '../i18n'
import {nameOfLayer} from '../overview/layers'
import {Check} from '../parts/Check'
import {Field} from '../parts/Field'
import {Select} from '../parts/Select'
import {Stepper} from '../parts/Stepper'
import {kept, type BasicDraft, type Bundle} from './model'
import {Group, Pairs, type PartProps} from './parts'
import s from './EditPage.module.css'

/**
 * What it is, how many of it there are, and how it is found
 */
export function BasicPart({draft, change, wrong, namespace, kind, bundle, scaled}: PartProps & { kind: WorkloadKind, bundle: Bundle, scaled: boolean }) {
    const {t} = useWords()
    const layout: Layout = useLayout(namespace)
    const {basic} = draft
    const set = (next: Partial<BasicDraft>): void => change({basic: {...basic, ...next}})
    const known: string[] = layout.layers.map(({id}) => id)
    const layers: string[] = basic.layer && !known.includes(basic.layer) ? [...known, basic.layer] : known
    const {name, labels, annotations} = bundle.workload.metadata
    return (
        <div className={s.groups}>
            <Group title={t.editor.parts.basic}>
                <dl className={s.fixed}><dt>{t.editor.kind}</dt><dd>{t.kind[kind]} <small>{kind}</small></dd><dt>{t.editor.name}</dt><dd><code>{name}</code></dd><dt>{t.editor.namespace}</dt><dd><code>{namespace}</code></dd></dl>
                <div className={s.two}>
                    {kind === 'Deployment' || kind === 'StatefulSet' ? <Stepper label={t.editor.replicas} value={basic.replicas} onChange={(replicas: number) => set({replicas})} min={0} max={500} stacked/> : null}
                    <Select label={t.editor.layer} value={basic.layer} onChange={(layer: string) => set({layer})} options={[{id: '', text: t.change.noLayer}, ...layers.map((id: string) => ({id, text: nameOfLayer(id, layout.layers, t)}))]}/>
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
            <Group title={t.editor.labels}><Pairs value={basic.labels} onChange={(next) => set({labels: next})} wrong={wrong} which="labels" system={kept(labels)}/></Group>
            <Group title={t.editor.annotations}><Pairs value={basic.annotations} onChange={(next) => set({annotations: next})} wrong={wrong} which="annotations" system={kept(annotations)}/></Group>
        </div>
    )
}
