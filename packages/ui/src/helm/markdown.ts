/**
 * What is needed of a document in Markdown, as remark reads it
 */
export interface Part {
    type: string
    value?: string
    children?: Part[]
    data?: { hProperties?: Record<string, string> }
}

/**
 * The tags people write into Markdown. What is none of them, such as <namespace>, is a word of the text that stands for something
 */
const TAGS: RegExp = /<\/?(a|b|blockquote|center|code|dd|details|div|dl|dt|em|h[1-6]|hr|i|img|kbd|li|ol|p|picture|pre|source|span|strong|sub|summary|sup|table|tbody|td|tfoot|th|thead|tr|u|ul)(\s[^>]*)?\/?>/gi

const BREAK: RegExp = /^<br\s*\/?>$/i

/**
 * The text in a piece of HTML. Nothing of it is ever drawn: the document comes from somebody else
 */
export const textOf = (html: string): string => html.replace(/<!--[\s\S]*?(-->|$)/g, '').replace(/<(script|style)\b[\s\S]*?(<\/\1>|$)/gi, '').replace(/<br\s*\/?>/gi, '\n').replace(TAGS, '').trim()

const wordsOf = ({value, children}: Part): string => value ?? children?.map(wordsOf).join('') ?? ''

/**
 * The name of a heading in a link to it, as GitHub makes it, and the documents expect
 */
export const slugOf = (heading: string): string => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-')

/**
 * Apart from what else is on the page
 */
const PREFIX: string = 'readme-'

/**
 * Where a link of a document leads: to another site, or to a heading of the document. One that is relative belongs to the place the chart
 * was made at, which nobody knows here
 */
export function targetOf(href: string | undefined): { outside: string } | { heading: string } | undefined {
    if (href && /^(https?:\/\/|mailto:)/i.test(href)) return {outside: href}
    if (!href?.startsWith('#') || href.length < 2) return undefined
    try {
        return {heading: PREFIX + decodeURIComponent(href.slice(1)).toLowerCase()}
    } catch {
        return undefined
    }
}

const INLINE: ReadonlySet<string> = new Set(['paragraph', 'heading', 'tableCell', 'emphasis', 'strong', 'delete', 'link'])

/**
 * Makes a document ready to be drawn: each heading gets a name that links find, and HTML becomes the text in it
 */
export function tidy(): (document: Part) => void {
    return (document: Part): void => {
        const names: Map<string, number> = new Map()
        const visit = (part: Part): void => {
            if (part.type === 'heading') {
                const slug: string = slugOf(wordsOf(part))
                const before: number = names.get(slug) ?? 0
                names.set(slug, before + 1)
                part.data = {...part.data, hProperties: {...part.data?.hProperties, id: `${PREFIX}${slug}${before ? `-${before}` : ''}`}}
            }
            part.children = part.children?.flatMap((child: Part): Part[] => {
                if (child.type !== 'html') return [child]
                if (BREAK.test(child.value ?? '')) return [{type: 'break'}]
                const text: string = textOf(child.value ?? '')
                if (!text) return []
                return INLINE.has(part.type) ? [{type: 'text', value: text}] : [{type: 'paragraph', children: [{type: 'text', value: text}]}]
            })
            part.children?.forEach(visit)
        }
        visit(document)
    }
}
