'use client'

import {useState, type ReactNode} from 'react'
import {ChevronRight, Plus, X} from 'lucide-react'
import type {Layout} from 'shared/health'
import {ingressPorts} from '../api/session'
import {useLayout} from '../data/store'
import {useWords} from '../i18n'
import {hrefOf} from '../lib/entry'
import {nameOfLayer} from '../overview/layers'
import {Choice} from '../parts/Choice'
import {Field} from '../parts/Field'
import {IconPush, Push} from '../parts/Push'
import {Select} from '../parts/Select'
import {Stepper} from '../parts/Stepper'
import type {AppDraft, Problem} from './app'
import s from './CreateWindow.module.css'

const untagged = (image: string): boolean => !!image.trim() && !/[:@][^/]+$/.test(image.trim())

/**
 * An application from an image: what nearly all need first, the rest folded
 */
export function AppForm({draft, onChange, problems, all, namespaces}: { draft: AppDraft, onChange: (draft: AppDraft) => void, problems: Record<string, Problem>, all: boolean, namespaces: ReactNode }) {
    const {t} = useWords()
    const ports = ingressPorts.use()
    const layout: Layout = useLayout(draft.namespace)
    //What is wrong is said once the person has left a field, or wants to go on
    const [left, setLeft] = useState<ReadonlySet<string>>(new Set())
    const [open, setOpen] = useState<boolean>(() => !!(draft.env.length || draft.cpuRequest || draft.cpuLimit || draft.memoryRequest || draft.memoryLimit || draft.mount || draft.layer))
    const set = <K extends keyof AppDraft>(key: K, value: AppDraft[K]): void => onChange({...draft, [key]: value})
    const wrong = (key: string): string | undefined => problems[key] && (all || left.has(key) && problems[key] !== 'required') ? t.create.problem[problems[key]] : undefined
    const text = (key: 'name' | 'image' | 'port' | 'host' | 'path' | 'cpuRequest' | 'cpuLimit' | 'memoryRequest' | 'memoryLimit' | 'mount', label: string, more: { placeholder?: string, note?: ReactNode, autoFocus?: boolean, inputMode?: 'numeric' } = {}): ReactNode => (
        <Field label={label} code value={draft[key]} onChange={(next: string) => set(key, next)} onBlur={() => setLeft(new Set([...left, key]))} wrong={wrong(key)} autoComplete="off" {...more}/>
    )
    const hidden: boolean = all && Object.keys(problems).some((key: string) => /^(env|cpu|memory|mount)/.test(key))
    return (
        <div className={s.form}>
            <div className={s.pair}>{namespaces}{text('name', t.create.name, {placeholder: 'web', autoFocus: true})}</div>
            {text('image', t.create.image, {placeholder: 'nginx:1.29', note: untagged(draft.image) ? t.create.untagged : undefined})}
            <div className={s.pair}>
                <Stepper label={t.change.replicas} value={draft.mount.trim() ? Math.min(1, draft.replicas) : draft.replicas} onChange={(next: number) => set('replicas', next)} min={0} max={draft.mount.trim() ? 1 : 100} stacked/>
                {text('port', t.create.port, {placeholder: '80', inputMode: 'numeric', note: t.create.portNote})}
            </div>
            <fieldset className={s.group}>
                <legend>{t.create.access}</legend>
                <Choice<AppDraft['access']> label={t.create.access} value={draft.access} onChange={(access) => set('access', access)} options={(['none', 'cluster', 'host'] as const).map((id) => ({id, text: t.create.accessOf[id]}))}/>
                <p className={s.note}>{t.create.accessNote[draft.access]}</p>
                {draft.access === 'host' ? (
                    <>
                        <div className={s.pair}>{text('host', t.create.host, {placeholder: 'app.example.com'})}{text('path', t.create.path, {placeholder: '/'})}</div>
                        {draft.host.trim() && !problems.host && !problems.path ? <p className={s.note}>{t.create.address}<code>{hrefOf({host: draft.host.trim(), path: draft.path.trim(), tls: false}, ports)}</code></p> : null}
                    </>
                ) : null}
            </fieldset>
            <details className={s.more} open={open || hidden} onToggle={(event) => setOpen(event.currentTarget.open)}>
                <summary><ChevronRight size={15} strokeWidth={2} aria-hidden/>{t.create.more}</summary>
                <div className={s.form}>
                    <fieldset className={s.group}>
                        <legend>{t.object.environment}</legend>
                        {draft.env.map(({name, value}, i: number) => (
                            <div key={i} className={s.variable}>
                                <input className={s.input} aria-label={t.create.variable} placeholder={t.create.variable} value={name} data-invalid={!!problems[`env.${i}`] && (all || left.has(`env.${i}`)) || undefined} autoComplete="off" autoCapitalize="none" spellCheck={false}
                                    onChange={(event) => set('env', draft.env.with(i, {name: event.target.value, value}))} onBlur={() => setLeft(new Set([...left, `env.${i}`]))}/>
                                <input className={s.input} aria-label={t.create.value} placeholder={t.create.value} value={value} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={(event) => set('env', draft.env.with(i, {name, value: event.target.value}))}/>
                                <IconPush icon={X} size={16} label={t.create.drop(name)} onPress={() => set('env', draft.env.toSpliced(i, 1))}/>
                                {problems[`env.${i}`] && (all || left.has(`env.${i}`)) ? <p className={s.wrong}>{t.create.problem[problems[`env.${i}`]]}</p> : null}
                            </div>
                        ))}
                        <div><Push small look="quiet" icon={Plus} onPress={() => set('env', [...draft.env, {name: '', value: ''}])}>{t.create.addVariable}</Push></div>
                    </fieldset>
                    <fieldset className={s.group}>
                        <legend>{t.create.resources}</legend>
                        <div className={s.four}>{text('cpuRequest', t.create.cpuRequest, {placeholder: '100m'})}{text('cpuLimit', t.create.cpuLimit, {placeholder: '1'})}{text('memoryRequest', t.create.memoryRequest, {placeholder: '128Mi'})}{text('memoryLimit', t.create.memoryLimit, {placeholder: '512Mi'})}</div>
                        <p className={s.note}>{t.create.resourcesNote}</p>
                    </fieldset>
                    <fieldset className={s.group}>
                        <legend>{t.create.data}</legend>
                        <div className={s.pair}>{text('mount', t.create.mount, {placeholder: '/data'})}{draft.mount.trim() ? <Stepper label={t.create.size} value={draft.size} onChange={(next: number) => set('size', next)} min={1} max={10_000} unit="GiB" stacked/> : null}</div>
                        <p className={s.note}>{t.create.dataNote}</p>
                    </fieldset>
                    <Select label={t.grouping.layer} value={draft.layer} onChange={(next: string) => set('layer', next)} options={[{id: '', text: t.change.noLayer}, ...layout.layers.map(({id}) => ({id, text: nameOfLayer(id, layout.layers, t)}))]}/>
                </div>
            </details>
        </div>
    )
}
