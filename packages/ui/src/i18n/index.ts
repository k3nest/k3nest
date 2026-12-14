import {languageOf, useLook, type Language} from '../lib/look'
import {FORMATS, type Format} from './format'
import {en, type Messages} from './en'
import {zh} from './zh'
import {REASONS_EN, REASONS_ZH, type Texts} from './reasons'

export type {Messages} from './en'
export type {Format} from './format'

/**
 * Everything that is said to a person, in one language
 */
export interface Words {
    language: Language
    t: Messages
    format: Format
    reasons: Texts
}

const WORDS: Record<Language, Words> = {
    en: {language: 'en', t: en, format: FORMATS.en, reasons: REASONS_EN},
    zh: {language: 'zh', t: zh, format: FORMATS.zh, reasons: REASONS_ZH}
}

/**
 * The texts in the language of the person. No text stands in a component
 */
export function useWords(): Words {
    return WORDS[languageOf(useLook())]
}
