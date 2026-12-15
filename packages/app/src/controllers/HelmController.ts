import {Controller, Result, type StatusResult} from 'lakutata/com/entrypoint'
import {DELETE, GET, POST, Prefix} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import type {HelmChart, HelmChartDetail, HelmRelease, HelmReleaseDetail, HelmRepository, HelmRun} from 'shared/helm'
import type {Audit} from '../components/Audit.js'
import type {Asker, Helm} from '../components/Helm.js'
import {
    HelmAboutDTO, HelmChartDTO, HelmInstallDTO, HelmOrderDTO, HelmReleaseDTO, HelmReleasesDTO, HelmRepositoryDTO, HelmRepositoryNameDTO, HelmRollbackDTO, HelmUninstallDTO
} from '../dtos/HelmDTOs.js'
import {GatewayException} from '../exceptions/GatewayException.js'
import {Gate} from '../lib/gate.js'
import {type Person, personOf} from '../lib/kube/headers.js'
import {requires} from '../web/access.js'
import {CurrentSession} from '../web/CurrentSession.js'
import type {Session} from '../web/types.js'

const PLACES: number = 4

/**
 * Each question is a program of its own, with up to 100 MB of memory. One too many waits: a page asks several things, and a person
 * goes from page to page faster than helm answers on a slow machine
 */
const QUESTIONS: Gate = new Gate(PLACES, 24, 60000)

/**
 * Helm, for the administrators. Helm asks Kubernetes as the person, but past the gateway: what is done and what is read here has its
 * entries in the audit log from here. Neither values nor what helm says belongs into them
 */
@Prefix({route: '/api/helm'})
export class HelmController extends Controller {
    @Inject('helm')
    protected readonly helm: Helm

    @Inject('audit')
    protected readonly audit: Audit

    @Inject(CurrentSession)
    protected readonly current: CurrentSession

    @GET('/releases', HelmReleasesDTO, requires('helm.manage'))
    public async releases({namespace}: HelmReleasesDTO): Promise<HelmRelease[]> {
        return this.limited((asker: Asker): Promise<HelmRelease[]> => this.helm.releases(asker, namespace))
    }

    @GET('/releases/:namespace/:release', HelmReleaseDTO, requires('helm.manage'))
    public async release(target: HelmReleaseDTO): Promise<HelmReleaseDetail> {
        return this.limited((asker: Asker): Promise<HelmReleaseDetail> => this.helm.release(asker, target))
    }

    /**
     * What somebody has typed for a release, passwords among it: not without an entry
     */
    @GET('/releases/:namespace/:release/values', HelmAboutDTO, requires('helm.manage'))
    public async values({revision, ...target}: HelmAboutDTO): Promise<string> {
        await this.noted('helm.values.read', target, revision)
        return this.limited((asker: Asker): Promise<string> => this.helm.about(asker, 'values', target, revision))
    }

    @GET('/releases/:namespace/:release/manifest', HelmAboutDTO, requires('helm.manage'))
    public async manifest({revision, ...target}: HelmAboutDTO): Promise<string> {
        await this.noted('helm.manifest.read', target, revision)
        return this.limited((asker: Asker): Promise<string> => this.helm.about(asker, 'manifest', target, revision))
    }

    @POST('/releases/try', HelmInstallDTO, requires('helm.manage'))
    public async tryInstall({values, ...order}: HelmInstallDTO): Promise<{ manifest: string, notes: string }> {
        return this.limited((asker: Asker): Promise<{ manifest: string, notes: string }> => this.helm.attempt(asker, 'install', order, values))
    }

    @POST('/releases', HelmInstallDTO, requires('helm.manage'))
    public async install({values, ...order}: HelmInstallDTO): Promise<StatusResult> {
        return this.ordered((person: Person): HelmRun => this.helm.install(person, order, values))
    }

    @POST('/releases/:namespace/:release/try', HelmOrderDTO, requires('helm.manage'))
    public async tryUpgrade({values, ...order}: HelmOrderDTO): Promise<{ manifest: string, notes: string }> {
        return this.limited((asker: Asker): Promise<{ manifest: string, notes: string }> => this.helm.attempt(asker, 'upgrade', order, values))
    }

    @POST('/releases/:namespace/:release/upgrade', HelmOrderDTO, requires('helm.manage'))
    public async upgrade({values, ...order}: HelmOrderDTO): Promise<StatusResult> {
        return this.ordered((person: Person): HelmRun => this.helm.upgrade(person, order, values))
    }

    @POST('/releases/:namespace/:release/rollback', HelmRollbackDTO, requires('helm.manage'))
    public async rollback(order: HelmRollbackDTO): Promise<StatusResult> {
        return this.ordered((person: Person): HelmRun => this.helm.rollback(person, order), {revision: order.revision})
    }

    @POST('/releases/:namespace/:release/uninstall', HelmUninstallDTO, requires('helm.manage'))
    public async uninstall(order: HelmUninstallDTO): Promise<StatusResult> {
        return this.ordered((person: Person): HelmRun => this.helm.uninstall(person, order))
    }

    /**
     * What helm is doing, and what it did last
     */
    @GET('/runs', requires('helm.manage'))
    public async runs(): Promise<HelmRun[]> {
        return this.helm.runs
    }

    @GET('/repositories', requires('helm.manage'))
    public async repositories(): Promise<HelmRepository[]> {
        return this.helm.repositories()
    }

    @POST('/repositories', HelmRepositoryDTO, requires('helm.manage'))
    public async addRepository({name, url, user, password}: HelmRepositoryDTO): Promise<void> {
        const session: Session = this.current.session
        await this.limited((): Promise<void> => this.helm.addRepository(name, url, user && password ? {user: user, password: password} : undefined))
        this.audit.record({action: 'helm.repository.add', result: 'done', session: session, target: name, params: {url: url}})
    }

    @POST('/repositories/update', requires('helm.manage'))
    public async updateRepositories(): Promise<void> {
        await this.limited((): Promise<void> => this.helm.updateRepositories())
    }

    @DELETE('/repositories/:name', HelmRepositoryNameDTO, requires('helm.manage'))
    public async removeRepository({name}: HelmRepositoryNameDTO): Promise<void> {
        const session: Session = this.current.session
        await this.helm.removeRepository(name)
        this.audit.record({action: 'helm.repository.remove', result: 'done', session: session, target: name})
    }

    @GET('/charts', requires('helm.manage'))
    public async charts(): Promise<HelmChart[]> {
        return this.limited((asker: Asker): Promise<HelmChart[]> => this.helm.charts(asker))
    }

    @GET('/charts/versions', HelmChartDTO, requires('helm.manage'))
    public async versions({chart}: HelmChartDTO): Promise<HelmChart[]> {
        return this.limited((asker: Asker): Promise<HelmChart[]> => this.helm.versions(asker, chart))
    }

    @GET('/charts/details', HelmChartDTO, requires('helm.manage'))
    public async details({chart, version}: HelmChartDTO): Promise<HelmChartDetail> {
        return this.limited((asker: Asker): Promise<HelmChartDetail> => this.helm.chart(asker, chart, version))
    }

    /**
     * Ask once there is a place. The session is looked at only then: it may have ended meanwhile
     */
    protected async limited<T>(question: (asker: Asker) => Promise<T>): Promise<T> {
        const signal: AbortSignal | undefined = this.signal
        const answer: { value: T } | undefined = await QUESTIONS.pass(async (): Promise<{ value: T }> => ({value: await question({...personOf(this.current.session.identity), ...(signal ? {signal: signal} : {})})}), signal)
        if (!answer) throw new GatewayException('E_LIMIT', 'Too much is open at the same time: {what}', {what: 'helm', limit: PLACES})
        return answer.value
    }

    protected noted(action: string, {release, namespace}: HelmReleaseDTO, revision?: number): Promise<void> {
        return this.audit.confirm({action: action, result: 'done', session: this.current.session, target: `${namespace}/${release}`, ...(revision === undefined ? {} : {params: {revision: revision}})})
    }

    /**
     * Give an order. It is written down at once, as it goes on when nobody waits for it, and once more when it fails
     */
    protected ordered(order: (person: Person) => HelmRun, params: Record<string, number> = {}): StatusResult {
        const session: Session = this.current.session
        const run: HelmRun = order(personOf(session.identity))
        const {id, act, release, namespace, chart, version} = run
        const entry = {action: `helm.${act}`, session: session, target: `${namespace}/${release}`, params: {...params, ...(chart ? {chart: chart} : {}), ...(version ? {version: version} : {})}}
        this.audit.record({...entry, result: 'done'})
        void this.helm.over(id).then(({state, code}: HelmRun): void => {
            if (state === 'failed') this.audit.record({...entry, result: 'failed', ...(code ? {reason: code} : {})})
        })
        return Result.status(202, run)
    }
}
