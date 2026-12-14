'use client'

import {lazy, Suspense} from 'react'
import type {KubeObject, PodView} from 'shared/health'
import type {LogChoice} from '../logs/LogView'
import {useQuery} from '../lib/address'
import {readLog} from './steps'
import s from './PodLog.module.css'

const LogView = lazy(() => import('../logs/LogView').then(({LogView: view}) => ({default: view})))

/**
 * The log of one pod beside its details, where the screen is large enough for both. It stays in sight while the details go by
 */
export function PodLog({namespace, pod, object}: { namespace: string, pod: PodView, object: KubeObject }) {
    const given: string | undefined = useQuery('log')
    const wanted: Partial<LogChoice> = readLog(given)
    const mine: boolean = wanted.pod === pod.name
    return <div className={s.log}><Suspense fallback={null}><LogView key={`${pod.name}/${mine ? given : ''}`} namespace={namespace} pods={[pod]} objects={[object]} name={pod.name} first={mine ? wanted : undefined}/></Suspense></div>
}
