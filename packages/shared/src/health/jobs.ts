import {conditionOf, createdOf, isoOf, timeOf, type Condition} from './kube.js'
import {nextRun, runsAt} from './cron.js'
import {because, type Judgement} from './reasons.js'
import type {Surroundings} from './surroundings.js'
import type {KubeObject, Mark, WorkloadView} from './types.js'
import {judgePods, troublesOf, type JudgedPod, type WorkloadJudgement} from './workloads.js'

const FAILURES: Record<string, string> = {BackoffLimitExceeded: 'tries', DeadlineExceeded: 'deadline'}

/**
 * A run of a CronJob, and its pods when they are loaded
 */
export interface Run {
    job: KubeObject
    pods: KubeObject[] | undefined
}

/**
 * Judge a Job. Its reasons have no ready and wanted: a job serves nobody while it runs
 * @param job
 * @param pods undefined when they are not loaded
 * @param around
 */
export function judgeJob(job: KubeObject, pods: KubeObject[] | undefined, around: Surroundings): WorkloadJudgement {
    const judged: JudgedPod[] = judgePods(pods ?? [], around)
    const {cause, other, nodes} = troublesOf(judged, 1, around)
    const say = (mark: Mark, {reason, since}: Judgement): WorkloadJudgement => ({mark: mark, reason: reason, since: since, lostNodes: nodes, other: other?.judgement})
    const started: string | undefined = job.status?.startTime ?? createdOf(job)
    const failure: Condition | undefined = conditionOf(job, 'Failed')
    const failed: number = job.status?.failed ?? 0
    if (failure?.status === 'True') {
        return say('failed', {
            mark: 'failed',
            reason: because('jobFailed', {failed: failed || undefined, cause: FAILURES[failure.reason ?? ''] ?? 'other'}, failure.message),
            since: failure.lastTransitionTime
        })
    }
    if (conditionOf(job, 'Complete')?.status === 'True') return {mark: 'ok', reason: because('completed'), lostNodes: []}
    if (job.spec?.suspend) return {mark: 'idle', reason: because('suspended'), lostNodes: []}
    if (cause?.judgement.mark === 'failed') return say('failed', cause.judgement)
    if (failed > 0) return say('warning', {mark: 'warning', reason: because('retrying', {failed: failed}), since: started})
    if (cause) return say('warning', cause.judgement)
    return say('progress', {mark: 'progress', reason: because('running'), since: started})
}

/**
 * Judge a CronJob, from its own status: how the last run ended is known without a list of Jobs
 * @param cronJob
 * @param active the runs that are not over, as far as they are loaded
 * @param around
 */
export function judgeCronJob(cronJob: KubeObject, active: Run[], around: Surroundings): WorkloadJudgement {
    const {spec, status} = cronJob
    if (spec?.suspend) return {mark: 'idle', reason: because('suspended'), lostNodes: []}
    if (status?.active?.length) {
        const runs: WorkloadJudgement[] = active.map(({job, pods}: Run): WorkloadJudgement => judgeJob(job, pods, around))
        const worst = (mark: Mark): WorkloadJudgement | undefined => runs.find((run: WorkloadJudgement): boolean => run.mark === mark)
        return worst('failed') ?? worst('warning') ?? worst('progress')
            ?? {mark: 'progress', reason: because('running'), since: status.lastScheduleTime, lostNodes: []}
    }
    const last: string | undefined = status?.lastScheduleTime
    if (last && !(timeOf(status.lastSuccessfulTime) >= timeOf(last))) {
        return {mark: 'failed', reason: because('lastRunFailed', {at: last}), since: last, lostNodes: []}
    }
    return {mark: 'ok', lostNodes: []}
}

/**
 * When a CronJob runs. Without a time zone of its own it follows the clock of the server, which nobody here can read: it is
 * taken for UTC when the last run was due at a time that fits that, and not told otherwise
 * @param cronJob
 * @param now
 */
export function scheduleOf(cronJob: KubeObject, now: number): NonNullable<WorkloadView['schedule']> {
    const expression: string = cronJob.spec?.schedule ?? ''
    const last: string | undefined = cronJob.status?.lastScheduleTime
    const zone: string | undefined = cronJob.spec?.timeZone ?? (last && runsAt(expression, 'UTC', timeOf(last)) ? 'UTC' : undefined)
    const next: number | undefined = zone && !cronJob.spec?.suspend ? nextRun(expression, zone, now) : undefined
    const schedule: NonNullable<WorkloadView['schedule']> = {expression: expression}
    if (last) schedule.last = last
    if (next !== undefined) schedule.next = isoOf(next)
    return schedule
}
