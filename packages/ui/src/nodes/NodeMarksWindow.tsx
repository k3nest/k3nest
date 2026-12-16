'use client'

import {useEffect, useMemo, useState} from 'react'
import type {NodeView, Reason} from 'shared'
import type {KubeObject} from 'shared/health'
import {reasonOf} from '../api/http'
import {orders} from '../data/store'
import {Add, Cell, Drop, Pairs, Pick, Table, Wrong} from '../edit/parts'
import {useWords} from '../i18n'
import {Window} from '../parts/Float'
import {Fold} from '../parts/Fold'
import {Push} from '../parts/Push'
import {Refused} from '../session/Card'
import {tell} from '../shell/notice'
import {EFFECTS, evictedBy, marksOf, nodePath, NODES, problemsOf, systemOf, withMarks, type NodeMarks, type Taint} from './marks'
import s from './NodeMarksWindow.module.css'

/**
 * The labels and the taints of a node: what workloads ask for, and what keeps them away. It is read when the window opens, and somebody
 * else's change in the meantime is not overwritten
 */
export function NodeMarksWindow({node, onClose}: { node: NodeView, onClose: () => void }) {
    const {t} = useWords()
    const [object, setObject] = useState<KubeObject>()
    const [marks, setMarks] = useState<NodeMarks>()
    const [pods, setPods] = useState<KubeObject[]>([])
    const [tried, setTried] = useState<boolean>(false)
    const [saving, setSaving] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    useEffect(() => {
        let wanted: boolean = true
        orders().read(nodePath(node.name)).then((read: KubeObject) => {
            if (!wanted) return
            setObject(read)
            setMarks(marksOf(read))
        }, (error: unknown) => wanted && setReason(reasonOf(error)))
        //Only to say whom a taint throws out
        orders().read(`/api/v1/pods?fieldSelector=spec.nodeName%3D${encodeURIComponent(node.name)}`).then((list: KubeObject) => wanted && setPods((list as unknown as { items?: KubeObject[] }).items ?? []), () => undefined)
        return () => {
            wanted = false
        }
    }, [node.name])
    const problems = useMemo(() => marks ? problemsOf(marks) : {}, [marks])
    const next: KubeObject | undefined = useMemo(() => object && marks && withMarks(object, marks), [object, marks])
    const changed: boolean = !!object && !!next && JSON.stringify([marksOf(object)]) !== JSON.stringify([marksOf(next)])
    const evicted: KubeObject[] = object && marks && !Object.keys(problems).length ? evictedBy(object, marks, pods) : []
    const said = (place: string): string | undefined => tried && problems[place] ? t.marks.wrong[problems[place]] : undefined
    const save = (): void => {
        setTried(true)
        if (!object || !next || Object.keys(problems).length) return
        setSaving(true)
        setReason(undefined)
        orders().manager!.alter(NODES, object, next).then(() => {
            tell(t.marks.saved(node.name))
            onClose()
        }, (error: unknown) => {
            setReason(reasonOf(error))
            setSaving(false)
        })
    }
    const system = object && systemOf(object)
    return (
        <Window open firm={saving || changed} onClose={onClose} title={t.marks.title(node.name)} width={760} foot={
            <div className={s.foot}><Push onPress={onClose}>{t.action.cancel}</Push><Push look={evicted.length ? 'danger' : 'main'} isPending={saving} isDisabled={!changed} onPress={save}>{evicted.length ? t.marks.saveAndEvict(evicted.length) : t.marks.save}</Push></div>
        }>
            {marks && system ? (
                <div className={s.form}>
                    <section>
                        <h3>{t.editor.labels}</h3>
                        <p>{t.marks.labelsNote}</p>
                        <Pairs value={marks.labels} onChange={(labels) => setMarks({...marks, labels})} wrong={(_which: string | number, place: string) => said(`labels.${place}`)} which="labels"/>
                        {system.labels.length ? <Fold title={t.marks.system(system.labels.length)} quiet><dl className={s.system}>{system.labels.map(([name, value]) => <div key={name}><dt><code>{name}</code></dt><dd><code>{value || '—'}</code></dd></div>)}</dl></Fold> : null}
                    </section>
                    <section>
                        <h3>{t.marks.taints}</h3>
                        <p>{t.marks.taintsNote}</p>
                        {marks.taints.length ? <Table>{marks.taints.map((taint: Required<Taint>, i: number) => {
                            const put = (change: Partial<Taint>): void => setMarks({...marks, taints: marks.taints.with(i, {...taint, ...change})})
                            return (
                                <div key={i} className={s.taint}>
                                    <Cell label={t.editor.key} value={taint.key} wrong={!!said(`taints.${i}`)} onChange={(key: string) => put({key})}/>
                                    <Cell label={t.editor.value} value={taint.value} onChange={(value: string) => put({value})}/>
                                    <Pick label={t.editor.effect} value={taint.effect} options={EFFECTS.map((id) => ({id, text: t.marks.effectOf[id]}))} onChange={(effect: string) => put({effect})}/>
                                    <Drop label={t.editor.dropRow(i + 1)} onPress={() => setMarks({...marks, taints: marks.taints.toSpliced(i, 1)})}/>
                                    <Wrong>{said(`taints.${i}`)}</Wrong>
                                </div>
                            )
                        })}</Table> : null}
                        <Add onPress={() => setMarks({...marks, taints: [...marks.taints, {key: '', value: '', effect: 'NoSchedule'}]})}>{t.marks.addTaint}</Add>
                        {system.taints.length ? <p>{t.marks.systemTaints(system.taints.map(({key, effect}: Taint) => `${key}:${effect}`).join(t.structure.comma))}</p> : null}
                        {evicted.length ? <div className={s.evicted} role="alert"><p>{t.marks.evicts(evicted.length)}</p><ul>{evicted.map(({metadata}: KubeObject) => <li key={`${metadata.namespace}/${metadata.name}`}><code>{metadata.namespace}/{metadata.name}</code></li>)}</ul></div> : null}
                    </section>
                    <Refused reason={reason}/>
                </div>
            ) : reason ? <Refused reason={reason}/> : <p role="status">{t.lists.reading}</p>}
        </Window>
    )
}
