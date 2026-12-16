import {defaultHighlightStyle, foldGutter, HighlightStyle, syntaxHighlighting} from '@codemirror/language'
import {yaml} from '@codemirror/lang-yaml'
import {highlightSelectionMatches, search, searchKeymap} from '@codemirror/search'
import {EditorState, type Extension} from '@codemirror/state'
import {drawSelection, EditorView, keymap, lineNumbers} from '@codemirror/view'
import {tags} from '@lezer/highlight'
import type {Language} from '../lib/look'

const COLOURS: HighlightStyle = HighlightStyle.define([
    {tag: [tags.propertyName, tags.definition(tags.propertyName)], color: 'var(--accent-text)'},
    {tag: [tags.string, tags.special(tags.string), tags.content], color: 'var(--text)'},
    {tag: [tags.number, tags.bool, tags.null, tags.atom], color: 'var(--progress-text)'},
    {tag: [tags.comment, tags.meta], color: 'var(--text-3)'},
    {tag: [tags.punctuation, tags.separator, tags.squareBracket, tags.brace], color: 'var(--text-2)'}
])

/**
 * What YAML looks like, to read and to write
 */
export const yamlExtensions = (language: Language): Extension[] => [
    lineNumbers(), foldGutter(), drawSelection(), highlightSelectionMatches(), search({top: true}), keymap.of(searchKeymap), yaml(), syntaxHighlighting(COLOURS), syntaxHighlighting(defaultHighlightStyle, {fallback: true}), EditorView.lineWrapping,
    EditorState.phrases.of(language === 'zh' ? {
        Find: '查找', next: '下一处', previous: '上一处', all: '全部选中', 'match case': '区分大小写', regexp: '正则表达式', 'by word': '全字匹配', close: '关闭',
        Replace: '替换为', replace: '替换', 'replace all': '全部替换', 'Go to line': '跳转到行', go: '跳转',
        //What a screen reader says
        'current match': '当前匹配项', 'on line': '位于行', 'replaced match on line $': '已替换第 $ 行的匹配项', 'replaced $ matches': '已替换 $ 个匹配项'
    } : {})
]
