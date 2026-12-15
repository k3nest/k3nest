import {Controller, Result, type StatusResult} from 'lakutata/com/entrypoint'
import {DELETE, GET, POST, Prefix} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import type {HelmChart, HelmChartDetail, HelmRelease, HelmReleaseDetail, HelmRepository, HelmRun} from 'shared/helm'
import type {Audit} from '../components/Audit.js'
import type {Helm} from '../components/Helm.js'
import {
    HelmAboutDTO, HelmChartDTO, HelmInstallDTO, HelmOrderDTO, HelmReleaseDTO, HelmReleasesDTO, HelmRepositoryDTO, HelmRepositoryNameDTO, HelmRollbackDTO, HelmUninstallDTO
} from '../dtos/HelmDTOs.js'
import {type Person, personOf} from '../lib/kube/headers.js'
import {requires} from '../web/access.js'
import {CurrentSession} from '../web/CurrentSession.js'
import {Slots} from '../web/Slots.js'
import type {Session} from '../web/types.js'

/**
 * Each question is a program of its own, with up to 100 MB of memory
 */
const QUESTIONS: Slots = new Slots('helm', {person: 3, all: 4, reserved: 0})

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
        return this.limited((person: Person): Promise<HelmRelease[]> => this.helm.releases(person, namespace))
    }

    @GET('/releases/:namespace/:release', HelmReleaseDTO, requires('helm.manage'))
    public async release(target: HelmReleaseDTO): Promise<HelmReleaseDetail> {
        return this.limited((person: Person): Promise<HelmReleaseDetail> => this.helm.release(person, target))
    }

    /**
     * What somebody has typed for a release, passwords among it: not without an entry
     */
    @GET('/releases/:namespace/:release/values', HelmAboutDTO, requires('helm.manage'))
    public async values({revision, ...target}: HelmAboutDTO): Promise<string> {
        await this.noted('helm.values.read', target, revision)
        return this.limited((person: Person): Promise<string> => this.helm.about(person, 'values', target, revision))
    }

    @GET('/releases/:namespace/:release/manifest', HelmAboutDTO, requires('helm.manage'))
    public async manifest({revision, ...target}: HelmAboutDTO): Promise<string> {
        await this.noted('helm.manifest.read', target, revision)
        return this.limited((person: Person): Promise<string> => this.helm.about(person, 'manifest', target, revision))
    }

    @POST('/releases/try', HelmInstallDTO, requires('helm.manage'))
    public async tryInstall({values, ...order}: HelmInstallDTO): Promise<{ manifest: string, notes: string }> {
        return this.limited((person: Person): Promise<{ manifest: string, notes: string }> => this.helm.attempt(person, 'install', order, values))
    }

    @POST('/releases', HelmInstallDTO, requires('helm.manage'))
    public async install({values, ...order}: HelmInstallDTO): Promise<StatusResult> {
        return this.ordered((person: Person): HelmRun => this.helm.install(person, order, values))
    }

    @POST('/releases/:namespace/:release/try', HelmOrderDTO, requires('helm.manage'))
    public async tryUpgrade({values, ...order}: HelmOrderDTO): Promise<{ manifest: string, notes: string }> {
        return this.limited((person: Person): Promise<{ manifest: string, notes: string }> => this.helm.attempt(person, 'upgrade', order, values))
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
        return this.limited((person: Person): Promise<HelmChart[]> => this.helm.charts(person))
    }

    @GET('/charts/versions', HelmChartDTO, requires('helm.manage'))
    public async versions({chart}: HelmChartDTO): Promise<HelmChart[]> {
        return this.limited((person: Person): Promise<HelmChart[]> => this.helm.versions(person, chart))
    }

    @GET('/charts/details', HelmChartDTO, requires('helm.manage'))
    public async details({chart, version}: HelmChartDTO): Promise<HelmChartDetail> {
        return this.limited((person: Person): Promise<HelmChartDetail> => this.helm.chart(person, chart, version))
    }

    protected async limited<T>(question: (person: Person) => Promise<T>): Promise<T> {
        const session: Session = this.current.session
        const give: () => void = QUESTIONS.take(session)
        try {
            return await question(personOf(session.identity))
        } finally {
            give()
        }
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
