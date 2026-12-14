import type {HTTPServiceProxy} from 'lakutata/com/entrypoint'
import {setTimeout as sleep} from 'node:timers/promises'
import type {Operation} from 'shared'
import {choicesText, stepText, whyOf} from './print.js'
import {KINDS, STATES, STEPS} from './texts.js'

/**
 * How long the supervisor has to answer, in milliseconds. A plan asks Kubernetes several things, which takes its time on
 * software emulation
 */
export const TIMEOUT: number = 180000

const INTERVAL: number = 1000

/**
 * Watch operations until they are over, and write down what happens. Ending the command ends the watching, not the
 * operations
 * @param supervisor
 * @param operations
 * @param write
 */
export async function follow(supervisor: HTTPServiceProxy, operations: Operation[], write: (line: string) => void): Promise<void> {
    const failed: string[] = []
    await Promise.all(operations.map(async ({id, kind, node}: Operation): Promise<void> => {
        const told: Set<string> = new Set()
        const tell = (key: string, line: string): void => {
            if (told.has(key)) return
            told.add(key)
            write(`${node ?? KINDS[kind]}: ${line}`)
        }
        tell('id', `operation ${id}`)
        for (; ; await sleep(INTERVAL)) {
            const operation = await supervisor.invoke({cmd: 'operation', id: id}, TIMEOUT) as Operation
            const {state, steps, choices} = operation
            for (const step of steps) {
                if (step.state === 'running') tell(`${step.code} ${step.startedAt}`, `${STEPS[step.code]} ...`)
                else if (['done', 'failed'].includes(step.state)) tell(`${step.code} ${step.state} ${step.startedAt}`, stepText(step))
            }
            const why: string | undefined = whyOf(operation)
            if (why && state !== 'failed') tell(`${state} ${why}`, why)
            const open: boolean = !!choices?.length && ['waiting', 'failed', 'interrupted'].includes(state)
            if (open) tell(`${state} ${choices!.join()}`, `to decide:\n${choicesText(operation)}`)
            if (state === 'succeeded') return tell('end', STATES[state])
            if (state === 'cancelled' || state === 'failed' || state === 'interrupted') {
                tell('end', `${STATES[state]}${why ? `: ${why}` : ''}`)
                failed.push(`${node ?? KINDS[kind]}: ${STATES[state]}`)
                return
            }
        }
    }))
    if (failed.length) throw new Error(failed.join(', '))
}
