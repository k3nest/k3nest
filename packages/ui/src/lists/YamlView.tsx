'use client'

import {useEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {defaultHighlightStyle, foldGutter, HighlightStyle, syntaxHighlighting} from '@codemirror/language'
import {yaml} from '@codemirror/lang-yaml'
import {highlightSelectionMatches, openSearchPanel, search, searchKeymap} from '@codemirror/search'
import {EditorState} from '@codemirror/state'
import {drawSelection, EditorView, keymap, lineNumbers} from '@codemirror/view'
import {tags} from '@lezer/highlight'
import {Check, Copy, Eye, EyeOff, Search} from 'lucide-react'
import type {KubeObject} from 'shared/health'
import {stringify} from 'yaml'
import {useWords, type Words} from '../i18n'
import {copyText} from '../lib/copy'
import {Push} from '../parts/Push'
import s from './YamlView.module.css'

/**
 * The order in which everybody writes and reads an object. The rest comes after it as it is
 */
const FIRST: readonly string[] = ['apiVersion', 'kind', 'metadata', 'type', 'spec', 'data', 'stringData', 'rules', 'status']

function textOf(object: KubeObject, managed: boolean): string {
    const {managedFields, ...metadata} = object.metadata as KubeObject['metadata'] & { managedFields?: unknown }
    const whole: Record<string, unknown> = {...object, metadata: managed && managedFields ? {...metadata, managedFields} : metadata}
    const rank = (key: string): number => FIRST.includes(key) ? FIRST.indexOf(key) : FIRST.length - 1.5
    return stringify(Object.fromEntries(Object.entries(whole).sort(([one], [other]) => rank(one) - rank(other))), {lineWidth: 0, aliasDuplicateObjects: false})
}

const COLOURS: HighlightStyle = HighlightStyle.define([
    {tag: [tags.propertyName, tags.definition(tags.propertyName)], color: 'var(--accent-text)'},
    {tag: [tags.string, tags.special(tags.string), tags.content], color: 'var(--text)'},
    {tag: [tags.number, tags.bool, tags.null, tags.atom], color: 'var(--progress-text)'},
    {tag: [tags.comment, tags.meta], color: 'var(--text-3)'},
    {tag: [tags.punctuation, tags.separator, tags.squareBracket, tags.brace], color: 'var(--text-2)'}
])

/**
 * An object as YAML, to read: the editor for changing it comes later, and will be the same one. Loaded when it is opened
 */
export function YamlView({object, name, above}: { object: KubeObject, name: string, above?: ReactNode }) {
    const words: Words = useWords()
    const {t, language} = words
    const place = useRef<HTMLDivElement>(null)
    const view = useRef<EditorView>(undefined)
    const [managed, setManaged] = useState<boolean>(false)
    const [copied, setCopied] = useState<boolean>(false)
    const has: boolean = 'managedFields' in object.metadata
    const text: string = useMemo(() => textOf(object, managed), [object, managed])
    useEffect(() => {
        const made: EditorView = new EditorView({
            parent: place.current!,
            state: EditorState.create({
                doc: '',
                extensions: [
                    lineNumbers(), foldGutter(), drawSelection(), highlightSelectionMatches(), search({top: true}), keymap.of(searchKeymap), yaml(), syntaxHighlighting(COLOURS), syntaxHighlighting(defaultHighlightStyle, {fallback: true}),
                    EditorState.readOnly.of(true), EditorView.contentAttributes.of({'aria-label': `YAML: ${name}`, 'aria-readonly': 'true'}), EditorView.lineWrapping,
                    EditorState.phrases.of(language === 'zh' ? {Find: '查找', next: '下一处', previous: '上一处', all: '全部选中', 'match case': '区分大小写', regexp: '正则', 'by word': '整词', close: '关闭'} : {})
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
        <div className={s.frame}>
            <div className={s.bar}>
                {above}
                <span className={s.right}>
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
        </div>
    )
}

export default YamlView
