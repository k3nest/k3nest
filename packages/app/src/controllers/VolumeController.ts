import {MCPTool} from '@lakutata/mcp'
import {Controller, Result, type StatusResult} from 'lakutata/com/entrypoint'
import {POST, Prefix} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import type {Plan} from 'shared'
import type {Audit} from '../components/Audit.js'
import type {VolumeMoves} from '../components/VolumeMoves.js'
import {VolumeMoveDTO, VolumeMoveOrderDTO} from '../dtos/VolumeDTOs.js'
import {requires} from '../web/access.js'
import {CurrentSession} from '../web/CurrentSession.js'
import type {Guard} from '../web/Guard.js'
import {Slots} from '../web/Slots.js'
import type {Session} from '../web/types.js'

/**
 * A plan adds up what a directory takes, on the node that has it
 */
const PLANS: Slots = new Slots('moves', {person: 2, all: 4, reserved: 2})

const NEVER: AbortSignal = new AbortController().signal

/**
 * The volumes that are on the disk of one node
 */
@Prefix({route: '/api/volumes'})
export class VolumeController extends Controller {
    @Inject('volumeMoves')
    protected readonly moves: VolumeMoves

    @Inject('guard')
    protected readonly guard: Guard

    @Inject('audit')
    protected readonly audit: Audit

    @Inject(CurrentSession)
    protected readonly current: CurrentSession

    /**
     * What moving a claim to another node would do
     */
    @POST('/move/plan', VolumeMoveDTO, requires('volumes.move'))
    @MCPTool('plan_volume_move', VolumeMoveDTO, {description: 'What moving the data of a PersistentVolumeClaim on local-path storage to another node would do, and whether it can be done. Changes nothing', readOnly: true, ...requires('volumes.move')})
    public async plan({namespace, name, to}: VolumeMoveDTO): Promise<Plan> {
        const done: () => void = PLANS.take(this.current.session)
        return this.moves.plan(namespace, name, to, this.signal ?? NEVER).finally(done)
    }

    @POST('/move', VolumeMoveOrderDTO, requires('volumes.move'))
    @MCPTool('move_volume', VolumeMoveOrderDTO, {description: 'Move the data of a claim to another node, with the hash of its plan. The workloads that use it stop until it is done', destructive: true, ...requires('volumes.move')})
    public async move({namespace, name, to, plan}: VolumeMoveOrderDTO): Promise<StatusResult> {
        const session: Session = this.current.session
        const done: () => void = PLANS.take(session)
        const {id} = await this.moves.move(namespace, name, to, {
            by: {kind: 'user', name: session.identity.name}, plan: plan, allow: [],
            vouch: (): void => this.guard.permit(this.current.session, 'volumes.move', this.current.request)
        }, NEVER).finally(done)
        this.audit.record({action: 'volume.move', result: 'done', session: session, target: `${namespace}/${name}`, operation: id, params: {to: to}})
        return Result.status(202, {operation: id})
    }
}
