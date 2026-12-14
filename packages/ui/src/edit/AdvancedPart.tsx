'use client'

import type {ReactNode} from 'react'
import type {KubeObject, WorkloadKind} from 'shared/health'
import {useWords} from '../i18n'
import {Check} from '../parts/Check'
import {Field} from '../parts/Field'
import {Select} from '../parts/Select'
import {hiddenInPod, kept, type AdvancedDraft, type TolerationEntry} from './model'
import {Add, Cell, Drop, Group, Pairs, Pick, Table, useNames, Wrong, type PartProps} from './parts'
import s from './EditPage.module.css'

const ACCOUNTS = {group: '', version: 'v1', resource: 'serviceaccounts', kind: 'ServiceAccount', namespaced: true} as const

/**
 * How it is updated, where it runs, and what holds for all of its containers
 */
export function AdvancedPart({draft, change, wrong, namespace, kind, template}: PartProps & { kind: WorkloadKind, template: KubeObject }) {
    const {t} = useWords()
    const {advanced} = draft
    const accounts: string[] = useNames(ACCOUNTS, namespace)
    const set = (next: Partial<AdvancedDraft>): void => change({advanced: {...advanced, ...next}})
    const text = (key: 'surge' | 'unavailable' | 'partition' | 'ready' | 'deadline' | 'history' | 'grace' | 'user' | 'group' | 'files', label: string, more: { note?: string, unit?: string } = {}): ReactNode => (
        <Field label={more.unit ? `${label}（${more.unit}）`.replace('（s）', ' (s)') : label} code value={advanced[key]} inputMode={key === 'surge' || key === 'unavailable' ? undefined : 'numeric'} onChange={(next: string) => set({[key]: next})} wrong={wrong(key, '')} note={more.note} placeholder={t.editor.byDefault}/>
    )
    const timed: boolean = kind === 'CronJob' || kind === 'Job'
    const strategies: string[] = kind === 'Deployment' ? ['RollingUpdate', 'Recreate'] : ['RollingUpdate', 'OnDelete']
    const rolling: boolean = advanced.strategy === 'RollingUpdate'
    const hidden: string[] = hiddenInPod(template)
    return (
        <div className={s.groups}>
            {timed ? null : (
                <Group title={t.editor.update} note={t.editor.strategyNote[advanced.strategy]}>
                    <div className={s.two}>
                        <Select label={t.editor.strategy} value={advanced.strategy} onChange={(strategy: string) => set({strategy})} options={strategies.map((id: string) => ({id, text: t.editor.strategyOf[id]}))}/>
                        {rolling && kind !== 'StatefulSet' ? <>{text('surge', t.editor.surge, {note: t.editor.amount})}{text('unavailable', t.editor.unavailable, {note: t.editor.amount})}</> : null}
                        {rolling && kind === 'StatefulSet' ? text('partition', t.editor.partition, {note: t.editor.partitionNote}) : null}
                        {text('ready', t.editor.ready, {unit: t.editor.seconds})}
                        {kind === 'Deployment' ? text('deadline', t.editor.deadline, {unit: t.editor.seconds}) : null}
                        {text('history', t.editor.history)}
                    </div>
                </Group>
            )}
            <Group title={t.editor.pod}>
                <div className={s.two}>
                    <Select label={t.editor.account} value={advanced.account} onChange={(account: string) => set({account})} options={[{id: '', text: t.editor.byDefault}, ...[...new Set([...accounts, ...advanced.account ? [advanced.account] : []])].map((id: string) => ({id, text: id}))]}/>
                    {text('grace', t.editor.grace, {unit: t.editor.seconds})}
                    <Select label={t.editor.dns} value={advanced.dns} onChange={(dns: string) => set({dns})} options={['ClusterFirst', 'ClusterFirstWithHostNet', 'Default', 'None'].filter((id: string) => id !== 'None' || advanced.dns === 'None').map((id: string) => ({id, text: id}))}/>
                </div>
                <Check label={t.editor.hostNetwork} note={t.editor.hostNetworkNote} value={advanced.hostNetwork} onChange={(hostNetwork: boolean) => set({hostNetwork})}/>
            </Group>
            <Group title={t.editor.scheduling}>
                <div className={s.inner}><h4>{t.editor.nodes}<small>{t.editor.nodesNote}</small></h4><Pairs value={advanced.nodes} onChange={(nodes) => set({nodes})} wrong={wrong} which="nodes"/></div>
                <div className={s.inner}>
                    <h4>{t.editor.tolerations}</h4>
                    <Table>{advanced.tolerations.map((each: TolerationEntry, i: number) => {
                        const put = (next: Partial<TolerationEntry>): void => set({tolerations: advanced.tolerations.with(i, {...each, ...next})})
                        const said: string | undefined = wrong('tolerations', String(i))
                        return (
                            <div key={i} className={s.toleration} data-timed={each.effect === 'NoExecute' || undefined}>
                                <Cell label={t.editor.key} value={each.key} wrong={!!said} onChange={(key: string) => put({key})}/>
                                <Pick label={t.editor.match} value={each.operator} options={Object.entries(t.editor.operatorOf).map(([id, name]) => ({id, text: name}))} onChange={(operator: string) => put({operator})}/>
                                <Cell label={t.editor.value} value={each.operator === 'Exists' ? '' : each.value} disabled={each.operator === 'Exists'} onChange={(value: string) => put({value})}/>
                                <Pick label={t.editor.effect} value={each.effect} options={[{id: '', text: t.editor.effectAll}, ...['NoSchedule', 'PreferNoSchedule', 'NoExecute'].map((id: string) => ({id, text: id}))]} onChange={(effect: string) => put({effect, ...effect === 'NoExecute' ? {} : {seconds: ''}})}/>
                                {each.effect === 'NoExecute' ? <Cell label={`${t.editor.tolerated} (${t.editor.seconds})`} numeric value={each.seconds} onChange={(seconds: string) => put({seconds})}/> : null}
                                <Drop label={t.editor.dropRow(i + 1)} onPress={() => set({tolerations: advanced.tolerations.toSpliced(i, 1)})}/>
                                <Wrong>{said}</Wrong>
                            </div>
                        )
                    })}</Table>
                    <Add onPress={() => set({tolerations: [...advanced.tolerations, {key: '', operator: 'Equal', value: '', effect: 'NoSchedule', seconds: ''}]})}>{t.editor.addToleration}</Add>
                </div>
            </Group>
            <Group title={t.editor.security}>
                <div className={s.two}>{text('user', t.editor.user)}{text('group', t.editor.group)}{text('files', t.editor.files)}</div>
                <Check label={t.editor.nonRoot} value={advanced.nonRoot} onChange={(nonRoot: boolean) => set({nonRoot})}/>
            </Group>
            <Group title={t.editor.podLabels} note={timed ? undefined : t.editor.selectorNote}><Pairs value={advanced.podLabels} onChange={(podLabels) => set({podLabels})} wrong={wrong} which="podLabels" system={kept(template.metadata?.labels)}/></Group>
            <Group title={t.editor.podAnnotations}><Pairs value={advanced.podAnnotations} onChange={(podAnnotations) => set({podAnnotations})} wrong={wrong} which="podAnnotations" system={kept(template.metadata?.annotations)}/></Group>
            {hidden.length ? <p className={s.hidden}>{t.editor.hidden(hidden.join(', '))}</p> : null}
        </div>
    )
}
