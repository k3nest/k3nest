import type {NamespaceSummary} from 'shared/health'

/**
 * Where somebody begins who has been nowhere yet, or whose namespace is gone: where something runs that people have put there
 */
export function usualOf(all: readonly NamespaceSummary[]): string | undefined {
    const own: NamespaceSummary[] = all.filter(({system}: NamespaceSummary) => !system)
    return (own.find(({total}: NamespaceSummary) => total > 0) ?? own.find(({name}: NamespaceSummary) => name === 'default') ?? own[0] ?? all[0])?.name
}
