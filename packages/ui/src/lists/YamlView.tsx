'use client'

import {lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {openSearchPanel} from '@codemirror/search'
import {EditorState} from '@codemirror/state'
import {EditorView} from '@codemirror/view'
import {Check, Copy, Eye, EyeOff, Pencil, Search} from 'lucide-react'
import type {KubeObject} from 'shared/health'
import {pathOfKind, type Kind} from '../data/kinds'
import {orders, useReachable, useRight} from '../data/store'
import {useWords, type Words} from '../i18n'
import {OF_NONE} from '../data/model'
import {copyText} from '../lib/copy'
import {Push} from '../parts/Push'
import {textOf} from './text'
import {saying} from '../shell/notice'
import {yamlExtensions} from './editor'
import s from './YamlView.module.css'

const YamlEdit = lazy(() => import('./YamlEdit'))

/**
 * An object as YAML, to read. Loaded when it is opened
 * @param kind when it may be edited by who has the right to
 * @param fill whether it is as high as what it stands in, and scrolls: otherwise it is as long as its text
 */
export function YamlView({object, name, above, kind, fill, onSaved}: { object: KubeObject, name: string, above?: ReactNode, kind?: Kind, fill?: boolean, onSaved?: () => void }) {
    const words: Words = useWords()
    const {t, language} = words
    const place = useRef<HTMLDivElement>(null)
    const view = useRef<EditorView>(undefined)
    const [managed, setManaged] = useState<boolean>(false)
    const [copied, setCopied] = useState<boolean>(false)
    const has: boolean = 'managedFields' in object.metadata
    const namespace: string | undefined = object.metadata.namespace
    const may: boolean = useRight(kind ? namespace ?? OF_NONE : '', `update:${kind?.group ?? ''}/${kind?.resource ?? ''}`) && !!orders().manager
    const off: boolean = !useReachable('cluster')
    const [editing, setEditing] = useState<KubeObject>()
    const [reading, setReading] = useState<boolean>(false)
    //What is shown may be from a list, which keeps only a part of some objects: what is saved has to be whole
    const edit = (): void => {
        setReading(true)
        const read: Promise<void> = orders().read(pathOfKind(kind!, namespace, name)).then(setEditing).finally(() => setReading(false))
        saying(read)
    }
    const text: string = useMemo(() => textOf(object, managed), [object, managed])
    useEffect(() => {
        const made: EditorView = new EditorView({
            parent: place.current!,
            state: EditorState.create({
                doc: '',
                extensions: [
                    yamlExtensions(language), EditorState.readOnly.of(true), EditorView.contentAttributes.of({'aria-label': `YAML: ${name}`, 'aria-readonly': 'true'})
                ]
            })
        })
        view.current = made
        return () => made.destroy()
    }, [name, language])
    useEffect(() => {
        const editor: EditorView = view.current!
        if (editor.state.doc.toString() !== text) editor.dispatch({changes: {from: 0, to: editor.state.doc.length, insert: text}})
    }, [text, name, language])
    return (
        <div className={s.frame} data-fill={fill || undefined}>
            <div className={s.bar}>
                {above}
                <span className={s.right}>
                    {kind && may ? <Push small icon={Pencil} isDisabled={off} isPending={reading} onPress={edit}>{t.edit.yamlOpen}</Push> : null}
                    {has ? <Push small look="quiet" icon={managed ? EyeOff : Eye} onPress={() => setManaged(!managed)}>{managed ? t.object.noManaged : t.object.managed}</Push> : null}
                    <Push small look="quiet" icon={Search} onPress={() => view.current && openSearchPanel(view.current)}>{t.object.find}</Push>
                    <Push small look="quiet" icon={copied ? Check : Copy} onPress={() => void copyText(text).then((done: boolean) => {
                        if (!done) return
                        setCopied(true)
                        setTimeout(() => setCopied(false), 1600)
                    })}>{copied ? t.object.copied : t.object.copy}</Push>
                </span>
            </div>
            <div ref={place} className={s.code}/>
            {kind && editing ? <Suspense fallback={null}><YamlEdit object={editing} path={pathOfKind(kind, namespace, name)} onClose={() => setEditing(undefined)} onSaved={() => onSaved?.()}/></Suspense> : null}
        </div>
    )
}

export default YamlView
