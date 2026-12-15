'use client'

import {useEffect, useRef} from 'react'
import {defaultKeymap, history, historyKeymap} from '@codemirror/commands'
import {EditorState} from '@codemirror/state'
import {EditorView, keymap, placeholder} from '@codemirror/view'
import {useWords} from '../i18n'
import {yamlExtensions} from '../lists/editor'
import s from '../lists/YamlView.module.css'
import own from './CreateWindow.module.css'

/**
 * YAML to write or to paste. quiet: the page has other fields before it. The Tab key leaves it, as everywhere: who wants to go on with the keyboard is not caught
 */
export function YamlEditor({value, onChange, label, quiet, hint}: { value: string, onChange: (text: string) => void, label: string, quiet?: boolean, hint?: string }) {
    const {t, language} = useWords()
    const place = useRef<HTMLDivElement>(null)
    const changed = useRef<(text: string) => void>(onChange)
    useEffect(() => {
        changed.current = onChange
    }, [onChange])
    useEffect(() => {
        const made: EditorView = new EditorView({
            parent: place.current!,
            state: EditorState.create({
                doc: value,
                extensions: [
                    history(), keymap.of([...defaultKeymap, ...historyKeymap]), yamlExtensions(language), placeholder(hint ?? t.create.yamlHint), EditorState.tabSize.of(2),
                    EditorView.contentAttributes.of({'aria-label': label, spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off'}),
                    EditorView.updateListener.of((update) => update.docChanged && changed.current(update.state.doc.toString()))
                ]
            })
        })
        if (!quiet) made.focus()
        return () => made.destroy()
        // The text belongs to the editor once it is there
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [language])
    return <div className={own.editor}><div ref={place} className={s.code}/></div>
}
