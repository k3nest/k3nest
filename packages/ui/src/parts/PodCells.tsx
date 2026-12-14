'use client'

import {memo} from 'react'
import {MARKS, type Mark, type PodView, type WorkloadView} from 'shared/health'
import s from './PodCells.module.css'

const MOST: number = 8

/**
 * One cell for each pod, which knows its node. Above eight a bar by share, the failed part first: a failure never hides
 * behind a number. While the pods are not loaded the numbers of the workload give the cells
 */
export const PodCells = memo(function PodCells({workload, large}: { workload: WorkloadView, large?: boolean }) {
    const {pods, wanted, ready} = workload
    const total: number = Math.max(pods.length, wanted)
    if (!total) return null
    if (total > MOST) {
        const counts: Partial<Record<Mark, number>> = {}
        for (const pod of pods) counts[pod.mark] = (counts[pod.mark] ?? 0) + 1
        if (!pods.length) {
            counts.ok = ready
            counts[workload.mark === 'ok' ? 'progress' : workload.mark] = wanted - ready
        }
        return (
            <span className={s.bar} data-large={large || undefined} aria-hidden>
                {MARKS.map((mark: Mark) => counts[mark] ? <i key={mark} data-cell={mark} style={{flexGrow: counts[mark]}}/> : null)}
            </span>
        )
    }
    const missing: number = Math.max(0, wanted - pods.length)
    return (
        <span className={s.cells} data-large={large || undefined} aria-hidden>
            {pods.map((pod: PodView) => <i key={pod.name} data-cell={pod.mark} data-node={pod.node}/>)}
            {Array.from({length: missing}, (_, i: number) => <i key={i} data-cell={!pods.length && i < ready ? 'ok' : 'missing'}/>)}
        </span>
    )
})
