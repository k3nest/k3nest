type Labels = Readonly<Record<string, string>>

const KEY: string = '[A-Za-z0-9](?:[\\w./-]*[A-Za-z0-9])?'

/**
 * Stands in for the API, which reads the selectors otherwise: the ways kubectl knows, and a refusal for the rest
 */
export function testOf(selector: string): ((labels: Labels) => boolean) | undefined {
    const tests: ((labels: Labels) => boolean)[] = []
    for (const term of selector.split(/,(?![^(]*\))/).map((each: string) => each.trim()).filter(Boolean)) {
        const there: RegExpExecArray | null = new RegExp(`^(!?)\\s*(${KEY})$`).exec(term)
        const equal: RegExpExecArray | null = new RegExp(`^(${KEY})\\s*(=|==|!=)\\s*([\\w.-]*)$`).exec(term)
        const within: RegExpExecArray | null = new RegExp(`^(${KEY})\\s+(in|notin)\\s*\\(([\\w., -]*)\\)$`).exec(term)
        if (there) tests.push((labels: Labels) => Object.hasOwn(labels, there[2]) !== !!there[1])
        else if (equal) tests.push((labels: Labels) => (labels[equal[1]] === equal[3]) !== (equal[2] === '!='))
        else if (within) {
            const values: string[] = within[3].split(',').map((each: string) => each.trim())
            tests.push((labels: Labels) => values.includes(labels[within[1]]) !== (within[2] === 'notin'))
        } else return undefined
    }
    return (labels: Labels) => tests.every((test) => test(labels))
}
