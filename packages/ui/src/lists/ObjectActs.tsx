'use client'

import {Pencil, Trash2} from 'lucide-react'
import type {KubeObject} from 'shared/health'
import {isKept} from '../change/removal'
import {removing} from '../change/removing'
import {useKindRight} from '../change/rights'
import {KINDS, type Kind} from '../data/kinds'
import {useReachable} from '../data/store'
import type {Entering} from '../edit/entries'
import {useWords} from '../i18n'
import {useGo} from '../lib/Link'
import {IconPush, Push} from '../parts/Push'
import {entryHref} from '../shell/nav'

/**
 * Change and delete, on the page of an object or in its line of a list
 * @param edit nothing: it cannot be changed here
 */
export function ObjectActs({kind, object: {metadata: {name, namespace, uid}}, edit, line, onRemoved}: { kind: Kind, object: Pick<KubeObject, 'metadata'>, edit?: () => void, line?: boolean, onRemoved?: () => void }) {
    const {t} = useWords()
    const changes: boolean = useKindRight(kind, namespace, 'update')
    const removes: boolean = useKindRight(kind, namespace, 'delete') && !isKept(kind, name)
    const away: boolean = !useReachable('cluster')
    const remove = (): void => removing.set({all: [{kind, name, namespace, uid}], onDone: onRemoved})
    const called: string = t.removal.title(t.removal.kinds[kind.kind] ?? kind.kind, name)
    return (
        <>
            {changes && edit ? line ? <IconPush icon={Pencil} size={15} label={t.editor.title(name)} isDisabled={away} onPress={edit}/> : <Push icon={Pencil} isDisabled={away} onPress={edit}>{t.action.edit}</Push> : null}
            {removes ? line ? <IconPush icon={Trash2} size={15} label={called} isDisabled={away} onPress={remove}/> : <Push icon={Trash2} look="bad" isDisabled={away} onPress={remove}>{t.editor.drop}</Push> : null}
        </>
    )
}

/**
 * A Service, an Ingress or an HTTPRoute is changed on its own page
 */
export function EntryActs({kind, object, line, onRemoved}: { kind: Entering, object: Pick<KubeObject, 'metadata'>, line?: boolean, onRemoved?: () => void }) {
    const go = useGo()
    const {name, namespace} = object.metadata
    return <ObjectActs kind={{Service: KINDS.services, Ingress: KINDS.ingresses, HTTPRoute: KINDS.routes}[kind]} object={object} line={line} onRemoved={onRemoved} edit={() => go(entryHref(kind, namespace ?? '', name))}/>
}
