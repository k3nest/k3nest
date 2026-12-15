'use client'

import {Trash2} from 'lucide-react'
import type {Removal} from '../change/removal'
import {removing} from '../change/removing'
import type {Kind} from '../data/kinds'
import {useReachable} from '../data/store'
import {useWords} from '../i18n'
import {Push} from '../parts/Push'
import type {Row} from './DataTable'

/**
 * Delete the lines that were chosen in a list
 * @param kind of all of them, or of each
 */
export function RemoveChosen({rows, kind, clear}: { rows: Row[], kind: Kind | ((row: Row) => Kind), clear: () => void }) {
    const {t} = useWords()
    const away: boolean = !useReachable('cluster')
    return <Push look="bad" icon={Trash2} isDisabled={away} onPress={() => removing.set({all: rows.map((row: Row): Removal => ({kind: typeof kind === 'function' ? kind(row) : kind, name: row.name, namespace: row.namespace, uid: row.uid})), onDone: clear})}>{t.editor.drop}</Push>
}
