'use client'

import {Plus} from 'lucide-react'
import type {KubeObject} from 'shared/health'
import {useKindRight} from '../change/rights'
import {useReachable} from '../data/store'
import {useWords} from '../i18n'
import {ObjectActs} from '../lists/ObjectActs'
import {IconPush, Push} from '../parts/Push'
import {keeping, KEPT} from './keeping'
import type {Form, Keeping} from './model'

/**
 * Whether this person may do something with the ConfigMaps or the Secrets of a namespace; of all of them, an administrator may
 */
export const useKeepRight = (kind: Keeping, namespace: string | undefined, what: 'create' | 'update' | 'delete'): boolean => useKindRight(KEPT[kind], namespace, what)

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
 * Change and delete, on the page of one or in its line of a list
 */
export function KeepActions({kind, object, fixed, line, onRemoved}: { kind: Keeping, object: Pick<KubeObject, 'metadata'>, fixed?: boolean, line?: boolean, onRemoved?: () => void }) {
    const {name, namespace} = object.metadata
    return <ObjectActs kind={KEPT[kind]} object={object} line={line} onRemoved={onRemoved} edit={fixed ? undefined : () => keeping.set({kind, namespace, name})}/>
}
