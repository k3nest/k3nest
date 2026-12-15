'use client'

import type {WorkloadKind} from 'shared/health'
import {Trash2} from 'lucide-react'
import {KINDS} from '../data/kinds'
import {useWords} from '../i18n'
import {NewKeep} from '../keep/KeepActions'
import {Check} from '../parts/Check'
import {Field} from '../parts/Field'
import {MenuPush} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {Select} from '../parts/Select'
import {Stepper} from '../parts/Stepper'
import {claimName, sizeOf, storageOf, type ContainerEntry, type MountEntry, type VolumeEntry, type VolumeKind} from './model'
import {newKey} from './objects'
import {Add, Cell, Drop, Group, Pick, Table, useNames, Wrong, type PartProps} from './parts'
import s from './EditPage.module.css'

const ALWAYS: readonly VolumeKind[] = ['claim', 'newClaim', 'configMap', 'secret', 'emptyDir', 'hostPath']

/**
 * A name nobody has yet
 */
function freeName(base: string, taken: string[]): string {
    for (let i: number = 1; ; i++) {
        const name: string = i === 1 ? base : `${base}-${i}`
        if (!taken.includes(name)) return name
    }
}

/**
 * The volumes, each with where it comes from and where it is mounted
 */
export function StoragePart({draft, change, wrong, namespace, workload, fresh}: PartProps & { workload: { name: string, kind: WorkloadKind }, fresh: boolean }) {
    const {t} = useWords()
    //What each pod gets for itself can be said only before there are any
    const KINDS_OF: readonly VolumeKind[] = fresh && workload.kind === 'StatefulSet' ? ['newTemplate', ...ALWAYS] : ALWAYS
    const {volumes, mounts, containers} = draft
    const names: Partial<Record<VolumeKind, string[]>> = {claim: useNames(KINDS.claims, namespace), configMap: useNames(KINDS.configMaps, namespace), secret: useNames(KINDS.secrets, namespace)}
    //The name of a new workload may still change, and with it the one of the claim
    const nameOfClaim = (volume: string): string => fresh ? '' : freeName(`${workload.name}-${volume}`, names.claim ?? [])
    const put = (key: string, next: Partial<VolumeEntry>): void => change({volumes: volumes.map((volume: VolumeEntry) => volume.key === key ? {...volume, ...next} : volume)})
    const add = (kind: VolumeKind): void => {
        const key: string = newKey()
        const base: string = {claim: 'data', newClaim: 'data', configMap: 'config', secret: 'secret', emptyDir: 'tmp', hostPath: 'host', template: 'data', newTemplate: 'data', other: 'volume'}[kind]
        const name: string = freeName(base, volumes.map(({name}: VolumeEntry) => name))
        change({
            volumes: [...volumes, {key, name, kind, source: kind === 'newClaim' ? nameOfClaim(name) : '', size: 10}],
            //A volume that is mounted nowhere is of no use
            mounts: [...mounts, {container: (containers.find(({init}: ContainerEntry) => !init) ?? containers[0])?.key ?? '', volume: key, path: '', part: '', readOnly: kind === 'configMap' || kind === 'secret'}]
        })
    }
    return (
        <div className={s.storage}>
            <div className={s.head}><p className={s.note}>{t.editor.volumesNote}</p><MenuPush label={t.editor.addVolume} placement="bottom end" trigger={<Push look="main">{t.editor.addVolume}</Push>} sections={[{items: KINDS_OF.map((id: VolumeKind) => ({id, text: t.editor.volumeOf[id], act: () => add(id)}))}]}/></div>
            {volumes.length ? null : <p className={s.empty}>{t.editor.noVolumes}</p>}
            <div className={s.groups}>
                {volumes.map((volume: VolumeEntry) => {
                    const {key, name, kind, source, size, origin, claim} = volume
                    const fixed: boolean = kind === 'template' || kind === 'other'
                    const mine: number[] = mounts.flatMap((mount: MountEntry, i: number) => mount.volume === key ? [i] : [])
                    return (
                        <Group key={key} title={name || '—'} note={claim ? t.copying.volume[kind] : t.editor.volumeNote[kind]} aside={kind === 'template' ? null : <IconPush icon={Trash2} size={16} label={t.editor.dropVolume(name)} onPress={() => change({volumes: volumes.filter((other: VolumeEntry) => other.key !== key), mounts: mounts.filter((mount: MountEntry) => mount.volume !== key)})}/>}>
                            <div className={s.two}>
                                <Field label={t.editor.name} code value={name} isReadOnly={!!origin || fixed} onChange={(next: string) => put(key, {name: next})} wrong={wrong(key, 'name')}/>
                                {fixed ? <Field label={t.editor.kind} value={t.editor.volumeOf[kind]} isReadOnly/> : <Select label={t.editor.kind} value={kind} onChange={(next: string) => put(key, {kind: next as VolumeKind, claim: undefined, source: next === 'newClaim' ? nameOfClaim(name) : ''})} options={KINDS_OF.map((id: VolumeKind) => ({id, text: t.editor.volumeOf[id]}))}/>}
                                {kind === 'newClaim' ? <><Field label={t.editor.claim} code value={source} placeholder={claimName(workload.name, name)} onChange={(next: string) => put(key, {source: next})} wrong={wrong(key, 'source')}/><Stepper label={t.editor.size} value={size} onChange={(next: number) => put(key, {size: next})} min={1} max={10_000} unit="GiB" stacked/></>
                                    : kind === 'newTemplate' ? <Stepper label={t.editor.size} value={size} onChange={(next: number) => put(key, {size: next})} min={1} max={10_000} unit="GiB" stacked/>
                                        : kind === 'hostPath' ? <Field label={t.editor.path} code value={source} placeholder="/var/lib/data" onChange={(next: string) => put(key, {source: next})} wrong={wrong(key, 'source')}/>
                                        : kind === 'template' ? <Field label={t.editor.size} code value={source} isReadOnly/>
                                            : names[kind] ? <Select wrong={wrong(key, 'source')} label={kind === 'claim' ? t.editor.claim : t.editor.volumeOf[kind]} value={source} onChange={(next: string) => put(key, {source: next})} options={[...source && names[kind]!.includes(source) ? [] : [{id: source, text: source || t.editor.none}], ...names[kind]!.map((id: string) => ({id, text: id}))]}/> : null}
                            </div>
                            {claim && size === sizeOf(claim) && storageOf(claim) !== `${size}Gi` ? <p className={s.note}>{t.copying.size(storageOf(claim) ?? '')}</p> : null}
                            {kind === 'configMap' || kind === 'secret' ? <div><NewKeep kind={kind === 'secret' ? 'Secret' : 'ConfigMap'} namespace={namespace} quiet onMade={(name: string) => put(key, {source: name})}/></div> : null}
                            <div className={s.inner}>
                                <h4>{t.editor.mounts}</h4>
                                {mine.length ? null : <p className={s.note}>{t.editor.noMount}</p>}
                                <Table>{mine.map((i: number) => {
                                    const mount: MountEntry = mounts[i]
                                    const set = (next: Partial<MountEntry>): void => change({mounts: mounts.with(i, {...mount, ...next})})
                                    const said: string | undefined = wrong('mount', String(i))
                                    return (
                                        <div key={i} className={s.mount}>
                                            <Pick label={t.editor.container} value={mount.container} options={containers.map(({key: id, name: text}: ContainerEntry) => ({id, text: text || '—'}))} onChange={(container: string) => set({container, origin: undefined})}/>
                                            <Cell label={t.editor.mountPath} value={mount.path} wrong={!!said} onChange={(path: string) => set({path})}/>
                                            <Cell label={t.editor.subPath} value={mount.part} onChange={(part: string) => set({part})}/>
                                            <Check label={t.editor.readOnly} value={mount.readOnly} onChange={(readOnly: boolean) => set({readOnly})}/>
                                            <Drop label={t.editor.drop} onPress={() => change({mounts: mounts.toSpliced(i, 1)})}/>
                                            <Wrong>{said}</Wrong>
                                        </div>
                                    )
                                })}</Table>
                                <Add onPress={() => change({mounts: [...mounts, {container: containers.find(({init}: ContainerEntry) => !init)?.key ?? '', volume: key, path: '', part: '', readOnly: false}]})}>{t.editor.addMount}</Add>
                                {kind === 'claim' && origin ? <p className={s.note}>{t.editor.claimStays}</p> : null}
                            </div>
                        </Group>
                    )
                })}
            </div>
        </div>
    )
}
