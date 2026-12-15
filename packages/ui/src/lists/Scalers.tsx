'use client'

import {useMemo, useState, type ReactNode} from 'react'
import {Inbox, Plus} from 'lucide-react'
import type {KubeObject, NamespaceOverview, WorkloadGroup, WorkloadView} from 'shared/health'
import type {Target} from '../change/orders'
import {useKindRight} from '../change/rights'
import {scalerOf, scalerView, type ScalerView} from '../change/scaler'
import {ScalerWindow} from '../change/ScalerWindow'
import s from '../change/ChangeWindow.module.css'
import {useNamespaces, usualNamespace} from '../create/where'
import {keyOfKind, KINDS, pathOfKind} from '../data/kinds'
import type {ListState} from '../data/list'
import {useList, useNamespace, useReachable} from '../data/store'
import {useWords, type Words} from '../i18n'
import {useGo} from '../lib/Link'
import {EmptyState} from '../overview/Empty'
import {Window} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {Select} from '../parts/Select'
import {objectHref} from '../shell/nav'
import {DataTable, type Column, type Row} from './DataTable'
import {NotYet} from './KindList'
import {ObjectActs} from './ObjectActs'
import {RemoveChosen} from './RemoveChosen'

const targetOf = ({metadata, spec}: KubeObject): Target => ({namespace: metadata.namespace ?? '', kind: spec?.scaleTargetRef?.kind, name: spec?.scaleTargetRef?.name})

/**
 * Whether the form is made for what it scales. Others are changed as YAML
 */
const isKnown = ({kind}: Target): boolean => kind === 'Deployment' || kind === 'StatefulSet'

/**
 * Change and delete an autoscaler, on its page or in its line of the list
 */
export function ScalerActs({object, line, onRemoved}: { object: KubeObject, line?: boolean, onRemoved?: () => void }) {
    const go = useGo()
    const [open, setOpen] = useState<boolean>(false)
    const target: Target = targetOf(object)
    const {name, namespace} = object.metadata
    return (
        <>
            <ObjectActs kind={KINDS.scalers} object={object} line={line} onRemoved={onRemoved} edit={() => isKnown(target) ? setOpen(true) : go(`${objectHref(keyOfKind(KINDS.scalers), namespace, name)}&tab=yaml`)}/>
            {open ? <ScalerWindow target={target} scaler={object} onClose={() => setOpen(false)}/> : null}
        </>
    )
}

/**
 * Who sets the number of replicas of what, by which measure, and what it comes to now
 */
export function Scalers({namespace}: { namespace: string | undefined }) {
    const words: Words = useWords()
    const {t} = words
    const state: ListState = useList({path: pathOfKind(KINDS.scalers, namespace)})
    const changes: boolean = useKindRight(KINDS.scalers, namespace, 'update')
    const removes: boolean = useKindRight(KINDS.scalers, namespace, 'delete')
    const columns: Column[] = useMemo(() => [{name: t.scalers.target}, {name: t.scalers.measures}, {name: t.scaler.min}, {name: t.scaler.max}, {name: t.scalers.now}], [t])
    const rows: Row[] = useMemo(() => (state.items ?? []).map((object: KubeObject): Row => {
        const view: ScalerView = scalerView(object)
        const {kind, name} = targetOf(object)
        const {metadata, status} = object
        return {
            key: `${metadata.namespace}/${metadata.name}`, name: metadata.name, namespace: metadata.namespace, uid: metadata.uid, at: metadata.creationTimestamp, href: objectHref(keyOfKind(KINDS.scalers), metadata.namespace, metadata.name),
            ...view.trouble ? {mark: 'warning' as const, why: t.scaler.trouble} : {mark: 'ok' as const},
            cells: [
                `${t.kind[kind] ?? kind} ${name}`,
                [...view.targets.map(({of, target, current}) => `${of === 'cpu' ? t.scaler.cpuShort : t.scaler.memoryShort} ${t.scaler.now(current === undefined ? '—' : String(current), target)}`), ...view.others ? [t.scalers.others(view.others)] : []].join(t.scalers.and),
                String(view.min), String(view.max), String(status?.currentReplicas ?? 0)
            ]
        }
    }), [state.items, t])
    const acts = useMemo(() => changes || removes ? (row: Row): ReactNode => {
        const object: KubeObject | undefined = state.items?.find(({metadata}: KubeObject) => metadata.name === row.name && metadata.namespace === row.namespace)
        return object ? <ScalerActs object={object} line/> : null
    } : undefined, [state.items, changes, removes])
    if (!state.items) return <NotYet state={state}/>
    return (
        <DataTable label={t.place.scalers} columns={columns} rows={rows} spaced={!namespace} acts={acts} choice={removes ? (chosen: Row[], clear: () => void) => <RemoveChosen rows={chosen} kind={KINDS.scalers} clear={clear}/> : undefined}
            empty={<EmptyState icon={Inbox} title={t.lists.none(t.place.scalers)}><p>{t.scalers.none}</p></EmptyState>}/>
    )
}

/**
 * Choose what shall be scaled. One that has an autoscaler already would only get a second one that fights with the first
 */
function Choosing({namespace: given, onClose, onTarget}: { namespace: string | undefined, onClose: () => void, onTarget: (target: Target) => void }) {
    const {t} = useWords()
    const namespaces: string[] = useNamespaces(false)
    const [place, setPlace] = useState<string>()
    const [chosen, setChosen] = useState<string>('')
    const namespace: string = given ?? usualNamespace(place, namespaces)
    const overview: NamespaceOverview | undefined | null = useNamespace(namespace, 'kind')
    const scalers: ListState = useList(namespace ? {path: pathOfKind(KINDS.scalers, namespace)} : undefined)
    const free: WorkloadView[] = (overview?.groups ?? []).flatMap((group: WorkloadGroup) => group.workloads).filter((one: WorkloadView) => isKnown(one) && !scalerOf(scalers.items, one))
    const one: WorkloadView | undefined = free.find(({kind, name}: WorkloadView) => `${kind}/${name}` === chosen)
    return (
        <Window open onClose={onClose} title={t.scalers.title} width={460} foot={<div className={s.foot}><Push onPress={onClose}>{t.action.cancel}</Push><Push look="main" isDisabled={!one || !scalers.items} onPress={() => one && onTarget({namespace, kind: one.kind, name: one.name})}>{t.create.next}</Push></div>}>
            <div className={s.body}>
                <p className={s.text}>{t.scalers.choose}</p>
                {given ? null : <Select label={t.editor.namespace} value={namespace} onChange={(next: string) => {
                    setPlace(next)
                    setChosen('')
                }} options={namespaces.map((id: string) => ({id, text: id}))}/>}
                <Select label={t.scalers.target} value={one ? chosen : ''} onChange={setChosen} note={overview && scalers.items && !free.length ? t.scalers.allHave : undefined}
                    options={[{id: '', text: t.editor.none}, ...free.map(({kind, name}: WorkloadView) => ({id: `${kind}/${name}`, text: `${t.kind[kind]} ${name}`}))]}/>
            </div>
        </Window>
    )
}

export function NewScaler({namespace, small}: { namespace: string | undefined, small: boolean }) {
    const {t} = useWords()
    const may: boolean = useKindRight(KINDS.scalers, namespace, 'create')
    const reachable: boolean = useReachable('cluster')
    const [step, setStep] = useState<Target | 'choose'>()
    const close = (): void => setStep(undefined)
    if (!may) return null
    return (
        <>
            {small ? <IconPush icon={Plus} size={20} label={t.scalers.title} isDisabled={!reachable} onPress={() => setStep('choose')}/> : <Push look="main" icon={Plus} isDisabled={!reachable} onPress={() => setStep('choose')}>{t.scalers.title}</Push>}
            {step === 'choose' ? <Choosing namespace={namespace} onClose={close} onTarget={setStep}/> : step ? <ScalerWindow target={step} onClose={close}/> : null}
        </>
    )
}
