'use client'

import {useState} from 'react'
import {Pencil, Plus, Trash2} from 'lucide-react'
import type {Reason} from 'shared'
import type {KubeObject} from 'shared/health'
import {reasonOf} from '../api/http'
import {isAdministrator} from '../create/where'
import type {Doing, Snapshot} from '../data/model'
import {orders, useReachable, useRight, useSnapshot} from '../data/store'
import {useWords, type Words} from '../i18n'
import {Window} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {tell} from '../shell/notice'
import {keeping, KEPT} from './keeping'
import type {Form, Keeping} from './model'
import s from './KeepWindow.module.css'

/**
 * Whether this person may do something with the ConfigMaps or the Secrets of a namespace; of all of them, an administrator may
 */
export function useKeepRight(kind: Keeping, namespace: string | undefined, what: 'create' | 'update' | 'delete'): boolean {
    const doing: Doing = `${what}:/${KEPT[kind].resource}`
    const right: boolean = useRight(namespace ?? '', doing)
    const administrator: boolean = useSnapshot(isAdministrator)
    return !!orders().manager && (namespace ? right : administrator)
}

const onlyLooks = (snapshot: Snapshot): boolean => snapshot.person?.role === 'viewer'

/**
 * Whether anything can be done with those of a list. Of all namespaces each line knows it for itself
 */
export function useKeepActs(kind: Keeping, namespace: string | undefined): boolean {
    const changes: boolean = useKeepRight(kind, namespace, 'update')
    const removes: boolean = useKeepRight(kind, namespace, 'delete')
    const looks: boolean = useSnapshot(onlyLooks)
    return namespace ? changes || removes : !!orders().manager && !looks
}

/**
 * Make a new one
 */
export function NewKeep({kind, namespace, small, quiet, form, onMade}: { kind: Keeping, namespace: string | undefined, small?: boolean, quiet?: boolean, form?: Form, onMade?: (name: string) => void }) {
    const {t} = useWords()
    const may: boolean = useKeepRight(kind, namespace, 'create')
    const reachable: boolean = useReachable('cluster')
    if (!may) return null
    const text: string = form ? t.keep.newCredentials : t.keep.title[kind]
    const open = (): void => keeping.set({kind, namespace, form, onMade})
    if (small) return <IconPush icon={Plus} size={20} label={text} isDisabled={!reachable} onPress={open}/>
    return <Push small={quiet} look={quiet ? 'quiet' : 'main'} icon={Plus} isDisabled={!reachable} onPress={open}>{text}</Push>
}

/**
 * The question before one is deleted: nothing brings it back
 */
export function RemoveKeep({kind, object, onClose, onDone}: { kind: Keeping, object: Pick<KubeObject, 'metadata'>, onClose: () => void, onDone?: () => void }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const {name, namespace} = object.metadata
    const remove = (): void => {
        setBusy(true)
        setReason(undefined)
        orders().manager!.remove(KEPT[kind], object).then(() => {
            tell(t.keep.removed(name))
            onClose()
            onDone?.()
        }, (error: unknown) => {
            setReason(reasonOf(error))
            setBusy(false)
        })
    }
    return (
        <Window open firm={busy} onClose={() => busy || onClose()} title={t.keep.remove(kind, name)} alert width={460} foot={<div className={s.foot}><Push onPress={onClose}>{t.action.cancel}</Push><Push look="danger" isPending={busy} onPress={remove}>{t.editor.drop}</Push></div>}>
            <div className={s.body}>
                <p>{t.keep.removeText(namespace ?? '')}</p>
                {reason ? <div className={s.refused} role="alert"><StatusMark mark="failed" size={15} silent/><p>{reasons.text(reason, words)}</p></div> : null}
            </div>
        </Window>
    )
}

/**
 * Change and delete, on the page of one or in its line of a list
 */
export function KeepActions({kind, object, fixed, line, onRemoved}: { kind: Keeping, object: Pick<KubeObject, 'metadata'>, fixed?: boolean, line?: boolean, onRemoved?: () => void }) {
    const {t} = useWords()
    const {name, namespace} = object.metadata
    const changes: boolean = useKeepRight(kind, namespace, 'update')
    const removes: boolean = useKeepRight(kind, namespace, 'delete')
    const away: boolean = !useReachable('cluster')
    const [removing, setRemoving] = useState<boolean>(false)
    const edit = (): void => keeping.set({kind, namespace, name})
    return (
        <>
            {changes && !fixed ? line ? <IconPush icon={Pencil} size={15} label={t.editor.title(name)} isDisabled={away} onPress={edit}/> : <Push icon={Pencil} isDisabled={away} onPress={edit}>{t.action.edit}</Push> : null}
            {removes ? line ? <IconPush icon={Trash2} size={15} label={t.keep.remove(kind, name)} isDisabled={away} onPress={() => setRemoving(true)}/> : <Push icon={Trash2} look="bad" isDisabled={away} onPress={() => setRemoving(true)}>{t.editor.drop}</Push> : null}
            {removing ? <RemoveKeep kind={kind} object={object} onClose={() => setRemoving(false)} onDone={onRemoved}/> : null}
        </>
    )
}
