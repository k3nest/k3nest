'use client'

import {useEffect, useRef} from 'react'
import {EditorState} from '@codemirror/state'
import {EditorView} from '@codemirror/view'
import {useWords} from '../i18n'
import {yamlExtensions} from '../lists/editor'
import s from '../lists/YamlView.module.css'

/**
 * YAML to look at and to copy from
 */
export default function ReadOnly({text, label}: { text: string, label: string }) {
    const {language} = useWords()
    const place = useRef<HTMLDivElement>(null)
    useEffect(() => {
        const made: EditorView = new EditorView({
            parent: place.current!,
            state: EditorState.create({doc: text, extensions: [yamlExtensions(language), EditorState.readOnly.of(true), EditorView.contentAttributes.of({'aria-label': label, 'aria-readonly': 'true'})]})
        })
        return () => made.destroy()
    }, [text, label, language])
    return <div ref={place} className={s.code}/>
}
