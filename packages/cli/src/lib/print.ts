import type {Finding, NodeView, Operation, OperationStep, Plan, StepCode} from 'shared'
import {INSTALLATIONS, KINDS, STATES, STEPS, textOf} from './texts.js'

const LEVELS: Record<Finding['level'], string> = {ok: 'ok', note: 'note', warning: 'WARNING', loss: 'LOSS', blocker: 'NO'}

/**
 * Rows with the columns under each other
 */
export function table(rows: string[][]): string {
    const widths: number[] = rows.reduce((found: number[], row: string[]): number[] => row.map((cell: string, column: number): number => Math.max(found[column] ?? 0, cell.length)), [])
    return rows.map((row: string[]): string => row.map((cell: string, column: number): string => column === row.length - 1 ? cell : cell.padEnd(widths[column])).join('  ').trimEnd()).join('\n')
}

export function nodesTable(nodes: NodeView[]): string {
    return table([
        ['NAME', 'ROLE', 'ADDRESS', 'MACHINE', 'SIZE', 'K3S', 'KUBERNETES', ''],
        ...nodes.map(({name, role, address, machine, installation, kubernetes, operation, failure}: NodeView): string[] => [
            name,
            role,
            address,
            machine?.state ?? 'external',
            machine ? `${machine.cpus} CPU, ${machine.memory} MiB, ${machine.disk}` : '',
            INSTALLATIONS[installation],
            !kubernetes ? 'unknown' : !kubernetes.version ? 'not a member' : `${kubernetes.ready ? 'ready' : 'not ready'}${kubernetes.schedulable ? '' : ', takes no pods'} ${kubernetes.version}`,
            [failure && textOf(failure).split('\n')[0], operation && `operation ${operation}`].filter(Boolean).join('; ')
        ])
    ])
}

/**
 * The steps in words, with the point after which there is no way back
 */
function stepsText(steps: StepCode[]): string {
    return steps.map((code: StepCode): string => `${code === 'deleteDisk' ? '| no way back from here: ' : ''}${STEPS[code]}`).join(', ').replaceAll(', |', ' |')
}

/**
 * A plan, with what it would cost first
 * @param plan
 */
export function planText({findings, steps}: Plan): string {
    const lines: string[] = []
    for (const {level, items, allow, ...reason} of findings) {
        lines.push(`  ${LEVELS[level].padEnd(8)}${textOf(reason)}${allow ? `  [${allow}]` : ''}`)
        for (const {name, namespace, detail} of items ?? []) lines.push(`${' '.repeat(12)}${namespace ? `${namespace}/` : ''}${name}${detail ? ` (${textOf(detail)})` : ''}`)
    }
    return [...lines, `  steps   ${stepsText(steps)}`].join('\n')
}

/**
 * The keys of what a plan would destroy
 */
export function lossesOf({findings}: Plan): string[] {
    return findings.map(({allow}: Finding): string | undefined => allow).filter((key): key is string => !!key)
}

export function operationsTable(operations: Operation[]): string {
    return table([
        ['OPERATION', 'WHAT', 'NODE', 'STATE', 'STEP', 'SINCE', ''],
        ...operations.map((operation: Operation): string[] => {
            const {id, kind, node, state, createdAt} = operation
            const step: OperationStep | undefined = currentOf(operation)
            return [id, KINDS[kind], node ?? '', stateText(operation), step && !['succeeded', 'cancelled'].includes(state) ? STEPS[step.code] : '', createdAt.slice(0, 19).replace('T', ' '), whyOf(operation) ?? '']
        })
    ])
}

/**
 * The state of an operation, and whether it needs somebody
 */
function stateText({state, choices}: Operation): string {
    return `${STATES[state]}${choices?.length ? ', to decide' : ''}`
}

/**
 * The step an operation is in
 */
export function currentOf({steps}: Operation): OperationStep | undefined {
    return steps.find(({state}: OperationStep): boolean => !['done', 'skipped'].includes(state))
}

/**
 * Why an operation waits or has failed, in a line
 */
export function whyOf({error, waitingFor}: Operation): string | undefined {
    const reason = waitingFor ?? error
    return reason && textOf(reason).split('\n')[0]
}

export function stepText({code, state, startedAt, endedAt, progress, usualMs}: OperationStep): string {
    const seconds: number | undefined = startedAt ? Math.round(((endedAt ? Date.parse(endedAt) : Date.now()) - Date.parse(startedAt)) / 1000) : undefined
    const details: (string | undefined | false)[] = [
        seconds === undefined ? undefined : `${seconds} s`,
        state === 'running' && usualMs !== undefined && `usually ${Math.round(usualMs / 1000)} s`,
        progress && (progress.unit === 'pods'
            ? `${progress.done} of ${progress.total ?? '?'} pods`
            : `${Math.round(progress.done / 1048576)}${progress.total ? ` of ${Math.round(progress.total / 1048576)}` : ''} MiB`)
    ]
    const text: string = details.filter(Boolean).join(', ')
    if (state === 'pending' || state === 'skipped') return `${STEPS[code]}${state === 'skipped' ? ': not done' : ''}`
    return `${STEPS[code]}: ${state}${text ? ` (${text})` : ''}`
}

/**
 * What can be answered to an operation, as commands
 */
export function choicesText({id, choices = [], cancellable}: Operation): string | undefined {
    const all: string[] = [...new Set([...choices, ...(cancellable ? ['cancel'] : [])])]
    return all.length ? all.map((choice: string): string => `k3nest operation ${id} ${choice}`).join('\n') : undefined
}

export function operationText(operation: Operation): string {
    const {id, kind, node, state, steps, by, createdAt} = operation
    const why: string | undefined = whyOf(operation)
    const choices: string | undefined = choicesText(operation)
    return [
        `${id}: ${KINDS[kind]}${node ? ` ${node}` : ''}, ${stateText(operation)}, ordered ${by.kind === 'user' ? `by ${by.name || 'a person'}` : `by the ${by.kind}`} at ${createdAt.slice(0, 19).replace('T', ' ')}`,
        ...steps.map((step: OperationStep): string => `  ${step.limit ? '| ' : ''}${step.state === 'running' && state === 'interrupted' ? `${STEPS[step.code]}: interrupted` : stepText(step)}`),
        ...(why ? [why] : []),
        ...(choices ? ['What can be done:', ...choices.split('\n').map((line: string): string => `  ${line}`)] : [])
    ].join('\n')
}
