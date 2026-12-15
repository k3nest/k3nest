import type {KubeObject} from 'shared/health'
import {textOf} from '../lists/text.ts'
import {cleaned} from './model.ts'

/**
 * The text of a file with objects, in an order in which they can be made
 * @param notes lines that are written above it
 */
export const fileOf = (objects: readonly KubeObject[], notes: readonly string[]): string =>
    `${notes.map((note: string) => `# ${note}\n`).join('')}${objects.map((object: KubeObject) => textOf(cleaned(object), false)).join('---\n')}`

const partsOf = (now: Date): string[] => [now.getFullYear(), now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes()].map((number: number) => String(number).padStart(2, '0'))

/**
 * The same in every language: 2026-12-14 21:05
 */
export function timeOf(now: Date): string {
    const [year, month, day, hour, minute] = partsOf(now)
    return `${year}-${month}-${day} ${hour}:${minute}`
}

/**
 * shop-20261214-2105.yaml
 */
export function nameOfFile(namespace: string, now: Date): string {
    const [year, month, day, hour, minute] = partsOf(now)
    return `${namespace}-${year}${month}${day}-${hour}${minute}.yaml`
}

/**
 * Let the browser save a text as a file
 */
export function saveText(name: string, text: string): void {
    const link: HTMLAnchorElement = document.createElement('a')
    const url: string = URL.createObjectURL(new Blob([text], {type: 'application/yaml'}))
    link.href = url
    link.download = name
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
