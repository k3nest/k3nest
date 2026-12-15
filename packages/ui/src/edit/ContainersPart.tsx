'use client'

import {useState, type ReactNode} from 'react'
import {ArrowDown, ArrowUp, Plus, Trash2} from 'lucide-react'
import {KINDS} from '../data/kinds'
import {useWords} from '../i18n'
import {NewKeep} from '../keep/KeepActions'
import {cx} from '../lib/cx'
import {Check} from '../parts/Check'
import {Field} from '../parts/Field'
import {IconPush, Push} from '../parts/Push'
import {Select} from '../parts/Select'
import {StatusMark} from '../parts/StatusMark'
import {Stepper} from '../parts/Stepper'
import {draftOf, hiddenIn, PROBES, type ContainerDraft, type Port, type ProbeDraft, type ProbeKind, type ProbeName, type Variable, type VariableKind, type VariableSource} from './container'
import type {ContainerEntry, MountEntry} from './model'
import {newKey, type Problems} from './objects'
import {Add, Cell, Drop, Group, Pick, Rows, Table, useNames, Wrong, type PartProps} from './parts'
import s from './EditPage.module.css'

function Probe({name, value, wrong, onChange}: { name: ProbeName, value: ProbeDraft, wrong: string | undefined, onChange: (value: ProbeDraft) => void }) {
    const {t} = useWords()
    const set = (change: Partial<ProbeDraft>): void => onChange({...value, ...change})
    const ways: ProbeKind[] = ['none', 'http', 'tcp', 'exec', ...value.kind === 'other' ? ['other' as const] : []]
    const number = (key: 'delay' | 'period' | 'timeout' | 'failures' | 'successes', label: string, min: number): ReactNode => <Stepper label={label} value={value[key]} onChange={(next: number) => set({[key]: next})} min={min} max={86_400} unit={key === 'failures' || key === 'successes' ? t.edit.times : t.edit.seconds} stacked/>
    return (
        <div className={s.probe}>
            <h4>{t.edit.probe[name]}<small>{t.edit.probeNote[name]}</small></h4>
            <div className={s.two}>
                <Select label={t.edit.way} value={value.kind} onChange={(kind: string) => set({kind: kind as ProbeKind})} options={ways.map((id: ProbeKind) => ({id, text: t.edit.ways[id]}))}/>
                {value.kind === 'http' || value.kind === 'tcp' ? <Field label={t.edit.portOrName} code value={value.port} onChange={(port: string) => set({port})} wrong={wrong}/> : null}
                {value.kind === 'http' ? <Field label={t.edit.path} code value={value.path} onChange={(path: string) => set({path})}/> : null}
            </div>
            {value.kind === 'exec' ? <Rows label={t.edit.probeCommand} value={value.command} onChange={(command: string[]) => set({command})} wrong={wrong}/> : null}
            {value.kind === 'none' || value.kind === 'other' ? null : (
                <div className={s.numbers}>{number('delay', t.edit.delay, 0)}{number('period', t.edit.period, 1)}{number('timeout', t.edit.timeout, 1)}{number('failures', t.edit.failures, 1)}{name === 'readinessProbe' ? number('successes', t.editor.successes, 1) : null}</div>
            )}
        </div>
    )
}

/**
 * The credentials for private registries: beside the image, as that is where one needs them
 */
function PullSecrets({value, onChange, namespace}: { value: string[], onChange: (value: string[]) => void, namespace: string }) {
    const {t} = useWords()
    const known: string[] = useNames(KINDS.secrets, namespace, 'type=kubernetes.io/dockerconfigjson')
    const free: string[] = known.filter((name: string) => !value.includes(name))
    return (
        <div className={s.inner}>
            <h4>{t.editor.pullSecrets}<small>{t.editor.pullSecretsNote}</small></h4>
            {value.length ? (
                <div className={s.secrets}>
                    {value.map((name: string, i: number) => (
                        <div key={i} className={s.row}>
                            <Pick label={t.editor.pullSecrets} value={name} options={[...new Set([name, ...free])].map((id: string) => ({id, text: id || t.editor.none}))} onChange={(next: string) => onChange(value.with(i, next))}/>
                            <Drop label={t.editor.dropRow(i + 1)} onPress={() => onChange(value.toSpliced(i, 1))}/>
                        </div>
                    ))}
                </div>
            ) : null}
            {known.length || value.length ? null : <p className={s.note}>{t.editor.noPullSecrets}</p>}
            <div className={s.add}>{known.length ? <Add disabled={!free.length} onPress={() => onChange([...value, free[0]])}>{t.editor.addSecret}</Add> : null}<NewKeep kind="Secret" form="registry" namespace={namespace} quiet onMade={(name: string) => onChange([...value, name])}/></div>
        </div>
    )
}

const SOURCES: readonly VariableKind[] = ['value', 'configMap', 'secret']

/**
 * One container, all of it
 */
function Container({entry, onChange, wrong, namespace, secrets, usual}: { entry: ContainerEntry, usual?: string, onChange: (next: Partial<ContainerEntry>) => void, wrong: (field: string) => string | undefined, namespace: string, secrets: ReactNode }) {
    const {t} = useWords()
    const {draft, origin, init, name} = entry
    const names: Record<'configMap' | 'secret', string[]> = {configMap: useNames(KINDS.configMaps, namespace), secret: useNames(KINDS.secrets, namespace)}
    const set = (next: Partial<ContainerDraft>): void => onChange({draft: {...draft, ...next}})
    const text = (key: 'cpuRequest' | 'cpuLimit' | 'memoryRequest' | 'memoryLimit', label: string, placeholder: string): ReactNode => <Field label={label} code value={draft[key]} onChange={(next: string) => set({[key]: next})} wrong={wrong(key)} placeholder={placeholder} autoComplete="off"/>
    const hidden: string[] = hiddenIn(origin)
    return (
        <div className={s.groups}>
            <Group title={init ? t.editor.init : t.editor.work} wide>
                <div className={s.image}>
                    <Field label={t.editor.name} code value={name} isReadOnly={!!origin} note={origin ? t.editor.fixed : undefined} placeholder={usual} onChange={(next: string) => onChange({name: next})} wrong={wrong('name')} autoComplete="off"/>
                    <Field label={t.edit.image} code value={draft.image} placeholder="nginx:1.29" onChange={(image: string) => set({image})} wrong={wrong('image')} autoComplete="off"/>
                    <Select label={t.edit.pull} value={draft.pull} onChange={(pull: string) => set({pull})} options={['', 'Always', 'IfNotPresent', 'Never'].filter((id: string) => id || !origin?.imagePullPolicy).map((id: string) => ({id, text: t.edit.pullOf[id]}))}/>
                </div>
                {secrets}
            </Group>
            <Group title={t.create.resources} note={t.create.resourcesNote}>
                <div className={s.two}>{text('cpuRequest', t.create.cpuRequest, '100m')}{text('cpuLimit', t.create.cpuLimit, '1')}{text('memoryRequest', t.create.memoryRequest, '128Mi')}{text('memoryLimit', t.create.memoryLimit, '512Mi')}</div>
            </Group>
            <Group title={t.edit.ports}>
                <Table>{draft.ports.map((port: Port, i: number) => (
                    <div key={i} className={s.port}>
                        <Cell label={t.edit.port} numeric value={port.port} wrong={!!wrong(`port.${i}`)} onChange={(next: string) => set({ports: draft.ports.with(i, {...port, port: next})})}/>
                        <Pick label={t.edit.protocol} value={port.protocol} options={['TCP', 'UDP', 'SCTP'].map((id: string) => ({id, text: id}))} onChange={(protocol: string) => set({ports: draft.ports.with(i, {...port, protocol})})}/>
                        <Cell label={t.edit.portName} value={port.name} onChange={(next: string) => set({ports: draft.ports.with(i, {...port, name: next})})}/>
                        <Drop label={t.edit.dropPort} onPress={() => set({ports: draft.ports.toSpliced(i, 1)})}/>
                        <Wrong>{wrong(`port.${i}`)}</Wrong>
                    </div>
                ))}</Table>
                <Add onPress={() => set({ports: [...draft.ports, {port: '', protocol: 'TCP', name: ''}]})}>{t.edit.addPort}</Add>
            </Group>
            <Group title={t.object.environment} wide>
                <Table>{draft.env.map((variable: Variable, i: number) => {
                    const put = (next: Partial<Variable>): void => set({env: draft.env.with(i, {...variable, ...next})})
                    const said: string | undefined = wrong(`env.${i}`)
                    return (
                        <div key={i} className={s.variable} data-kind={variable.kind}>
                            <Cell label={t.create.variable} value={variable.name} wrong={!!said} onChange={(next: string) => put({name: next})}/>
                            <Pick label={t.editor.source} value={variable.kind} options={[...SOURCES, ...variable.kind === 'other' ? ['other' as const] : []].map((id: VariableKind) => ({id, text: t.editor.sourceOf[id]}))} onChange={(kind: string) => put({kind: kind as VariableKind})}/>
                            {variable.kind === 'value' ? <Cell label={t.create.value} value={variable.value} onChange={(value: string) => put({value})}/>
                                : variable.kind === 'other' ? <code>{variable.origin?.valueFrom?.fieldRef?.fieldPath ?? variable.origin?.valueFrom?.resourceFieldRef?.resource ?? ''}</code>
                                    : <><Cell label={t.editor.from} value={variable.from} options={names[variable.kind]} onChange={(from: string) => put({from})}/><Cell label={t.editor.key} value={variable.key} onChange={(key: string) => put({key})}/></>}
                            <Drop label={t.create.drop(variable.name)} onPress={() => set({env: draft.env.toSpliced(i, 1)})}/>
                            <Wrong>{said}</Wrong>
                        </div>
                    )
                })}</Table>
                <div className={s.add}><Add onPress={() => set({env: [...draft.env, {name: '', kind: 'value', value: '', from: '', key: ''}]})}>{t.create.addVariable}</Add><NewKeep kind="ConfigMap" namespace={namespace} quiet onMade={() => undefined}/><NewKeep kind="Secret" namespace={namespace} quiet onMade={() => undefined}/></div>
                <div className={s.inner}>
                    <h4>{t.editor.sources}<small>{t.editor.sourcesNote}</small></h4>
                    <Table>{draft.sources.map((source: VariableSource, i: number) => {
                        const put = (next: Partial<VariableSource>): void => set({sources: draft.sources.with(i, {...source, ...next})})
                        return (
                            <div key={i} className={s.source}>
                                <Pick label={t.editor.source} value={source.kind} options={(['configMap', 'secret'] as const).map((id) => ({id, text: t.editor.sourceOf[id]}))} onChange={(kind: string) => put({kind: kind as VariableSource['kind']})}/>
                                <Cell label={t.editor.from} value={source.name} options={names[source.kind]} onChange={(next: string) => put({name: next})}/>
                                <Cell label={t.editor.prefix} value={source.prefix} onChange={(prefix: string) => put({prefix})}/>
                                <Drop label={t.editor.dropRow(i + 1)} onPress={() => set({sources: draft.sources.toSpliced(i, 1)})}/>
                            </div>
                        )
                    })}</Table>
                    <Add onPress={() => set({sources: [...draft.sources, {kind: 'configMap', name: '', prefix: ''}]})}>{t.editor.addSource}</Add>
                </div>
            </Group>
            <Group title={t.editor.process}>
                <Rows label={t.edit.command} note={t.edit.commandNote} value={draft.command} onChange={(command: string[]) => set({command})}/>
                <Rows label={t.edit.args} note={t.edit.argsNote} value={draft.args} onChange={(args: string[]) => set({args})}/>
                <Field label={t.editor.directory} code value={draft.directory} onChange={(directory: string) => set({directory})} placeholder="/app"/>
            </Group>
            <Group title={t.editor.security}>
                <Field label={t.editor.user} code value={draft.user} inputMode="numeric" onChange={(user: string) => set({user})} wrong={wrong('user')} placeholder={t.editor.byDefault}/>
                <Check label={t.editor.fixedRoot} value={draft.fixedRoot} onChange={(fixedRoot: boolean) => set({fixedRoot})}/>
                <Check label={t.editor.privileged} note={t.editor.privilegedNote} value={draft.privileged} onChange={(privileged: boolean) => set({privileged})}/>
            </Group>
            {init ? null : <Group title={t.edit.probes} wide><div className={s.probes}>{PROBES.map((each: ProbeName) => <Probe key={each} name={each} value={draft.probes[each]} wrong={wrong(each)} onChange={(value: ProbeDraft) => set({probes: {...draft.probes, [each]: value}})}/>)}</div></Group>}
            {hidden.length ? <p className={s.hidden}>{t.editor.hidden(hidden.join(', '))}</p> : null}
        </div>
    )
}

/**
 * The containers on the left, the chosen one beside them
 */
export function ContainersPart({draft, change, wrong, namespace, problems, workload}: PartProps & { problems: Problems, workload: string }) {
    const {t} = useWords()
    const {containers} = draft
    const [at, setAt] = useState<string | undefined>(() => (containers.find(({init}) => !init) ?? containers[0])?.key)
    const chosen: ContainerEntry | undefined = containers.find(({key}) => key === at) ?? containers[0]
    const ordered: ContainerEntry[] = [...containers.filter(({init}) => init), ...containers.filter(({init}) => !init)]
    const add = (init: boolean): void => {
        const key: string = newKey()
        change({containers: [...containers, {key, init, name: '', draft: draftOf({name: ''})}]})
        setAt(key)
    }
    const move = (entry: ContainerEntry, by: -1 | 1): void => {
        const inits: ContainerEntry[] = containers.filter(({init}) => init)
        const from: number = inits.indexOf(entry)
        const next: ContainerEntry[] = inits.toSpliced(from, 1).toSpliced(from + by, 0, entry)
        change({containers: [...next, ...containers.filter(({init}) => !init)]})
    }
    //The first one is called like the workload, unless somebody says otherwise
    const usual = (entry: ContainerEntry): string | undefined => !entry.origin && entry === containers.find(({init}) => !init) ? workload || undefined : undefined
    const inits: number = containers.filter(({init}) => init).length
    const works: number = containers.length - inits
    return (
        <div className={s.split}>
            <aside className={s.list}>
                <div className={s.adds}><Push small icon={Plus} onPress={() => add(false)}>{t.editor.addWork}</Push><Push small icon={Plus} onPress={() => add(true)}>{t.editor.addInit}</Push></div>
                <ul>
                    {ordered.map((entry: ContainerEntry, i: number) => {
                        const {key, init, name, draft: each} = entry
                        const bad: boolean = Object.keys(problems).some((field: string) => field.startsWith(`containers|${key}|`))
                        const last: boolean = !init && works === 1
                        return (
                            <li key={key} data-chosen={key === chosen?.key || undefined}>
                                <button type="button" className={cx('ctl', s.entry)} aria-pressed={key === chosen?.key} onClick={() => setAt(key)}>
                                    <small>{init ? t.editor.init : t.editor.work}</small>
                                    <b>{bad ? <StatusMark mark="failed" size={13} silent/> : null}{name || usual(entry) || '—'}</b>
                                    <span className="mono">{each.image}</span>
                                </button>
                                <span className={s.tools}>
                                    {init && inits > 1 ? <><IconPush icon={ArrowUp} size={15} label={t.editor.up} isDisabled={!i} onPress={() => move(entry, -1)}/><IconPush icon={ArrowDown} size={15} label={t.editor.down} isDisabled={i === inits - 1} onPress={() => move(entry, 1)}/></> : null}
                                    <IconPush icon={Trash2} size={15} label={last ? t.editor.lastContainer : t.editor.dropContainer(name)} isDisabled={last} onPress={() => change({containers: containers.filter((other: ContainerEntry) => other.key !== key), mounts: draft.mounts.filter((mount: MountEntry) => mount.container !== key)})}/>
                                </span>
                            </li>
                        )
                    })}
                </ul>
                {inits ? <p className={s.note}>{t.editor.initNote}</p> : null}
            </aside>
            {/* Another container is another form: nothing that was folded or chosen may stay */}
            {chosen ? <Container key={chosen.key} entry={chosen} usual={usual(chosen)} namespace={namespace} secrets={<PullSecrets value={draft.pullSecrets} onChange={(pullSecrets: string[]) => change({pullSecrets})} namespace={namespace}/>} wrong={(field: string) => wrong(chosen.key, field)} onChange={(next: Partial<ContainerEntry>) => change({containers: containers.map((entry: ContainerEntry) => entry.key === chosen.key ? {...entry, ...next} : entry)})}/> : null}
        </div>
    )
}
