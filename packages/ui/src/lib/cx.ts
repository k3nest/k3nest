/**
 * Class names, without the ones that do not apply
 */
export function cx(...names: (string | false | null | undefined)[]): string {
    let all: string = ''
    for (const name of names) if (name) all += all ? ` ${name}` : name
    return all
}
