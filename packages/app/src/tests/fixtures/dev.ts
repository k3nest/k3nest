import express, {type Express, type Request, type Response} from 'express'
import {Application, type ILogger, type Module} from 'lakutata'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import type {Role} from 'shared'
import type {SampleOptions} from 'shared/samples'
import type {Guard} from '../../web/Guard.js'
import type {Topics} from '../../web/Topics.js'
import {FakeKube, type Mode} from './kube/FakeKube.js'
import {fillSample} from './kube/samples.js'
import {API_PORT, BUILT, PORT, startPages} from './pages.js'
import {PlayedNodes, TROUBLES} from './PlayedNodes.js'
import {StandIn} from './StandIn.js'

/**
 * npm run dev:sample: the API and the pages without a cluster, for working on the UI: a change of a page is there at once, one of the
 * supervisor after a new start. BUILT=1 serves the pages as they were built. Kubernetes is a server that stands in for it,
 * with sample objects that change by themselves, and who asks is an administrator without signing in. SAMPLE_WORKLOADS and
 * SAMPLE_SCENE: how many workloads there are, and what is wrong with them
 *
 * While it runs, these addresses change what the UI sees, on the port after the next (8082):
 *  /dev/kube/<refuse, hang, unauthorized, notReady, up>   what becomes of the Kubernetes API
 *  /dev/role/<viewer, operator, administrator>            who asks, from the next request on
 *  /dev/nodes/<wait, interrupt, fail, end>                what becomes of the newest operation, or of the machine of a node
 *  /dev/sign-out                                          ends the session: what is open is closed
 */
const MODES: readonly Mode[] = ['up', 'refuse', 'hang', 'unauthorized', 'notReady']

const ROLES: readonly Role[] = ['viewer', 'operator', 'administrator']

/**
 * The build of the ui package
 */
const PAGES: string = fileURLToPath(new URL('../../../../ui/out', import.meta.url))

/**
 * How often something happens, in milliseconds
 */
const TICK: number = 4000

const directory: string = mkdtempSync(path.join(tmpdir(), 'k3nest-dev-'))
const kube: FakeKube = await new FakeKube().start()
const advance: () => void = fillSample(kube, {
    ...(process.env.SAMPLE_WORKLOADS ? {workloads: Number(process.env.SAMPLE_WORKLOADS)} : {}),
    ...(process.env.SAMPLE_SCENE ? {scene: process.env.SAMPLE_SCENE as SampleOptions['scene']} : {})
})
writeFileSync(path.join(directory, 'kubeconfig'), kube.kubeconfig, {mode: 0o600})
process.on('exit', (): void => rmSync(directory, {recursive: true, force: true}))

const standIn: StandIn = new StandIn()
standIn.anybody = standIn.open('administrator', 'developer')

const before = async (app: Express, module: Module): Promise<void> => {
    const told = (response: Response, text: string): void => void response.type('text/plain').send(`${text}\n`)
    app.get('/dev/kube/:mode', async (request: Request, response: Response): Promise<void> => {
        const mode: Mode | undefined = MODES.find((one: Mode): boolean => one === request.params.mode)
        if (mode) await kube.become(mode)
        told(response, `The Kubernetes API: ${kube.mode}. One of ${MODES.join(', ')}`)
    })
    app.get('/dev/role/:role', (request: Request, response: Response): void => {
        const role: Role | undefined = ROLES.find((one: Role): boolean => one === request.params.role)
        if (role) standIn.anybody = standIn.open(role, 'developer')
        told(response, `Who asks: ${standIn.anybody!.identity.role}. One of ${ROLES.join(', ')}`)
    })
    app.get('/dev/sign-out', (_request: Request, response: Response): void => {
        standIn.anybody?.end()
        told(response, 'The session has ended. /dev/role/administrator begins another one')
    })
    const played: PlayedNodes = new PlayedNodes(kube)
    played.install(await module.getObject<Guard>('guard'), await module.getObject<Topics>('topics'))
    app.get('/dev/nodes/:what', (request: Request, response: Response): void => {
        const what = TROUBLES.find((one): boolean => one === request.params.what)
        told(response, `${what && played.stir(what) ? 'Done' : 'Nothing to do it with'}. One of ${TROUBLES.join(', ')}`)
    })
}

Application
    .run(standIn.application({address: '127.0.0.1', port: kube.port, kubeconfig: path.join(directory, 'kubeconfig')}, {port: API_PORT, before: before, fallback: express.static(PAGES)}))
    .onLaunched((app: Application, log: ILogger): void => {
        setInterval(advance, TICK)
        startPages()
        log.info('%s runs without a cluster: the UI is on http://localhost:%d%s, everybody is an administrator, and Kubernetes is a stand-in', app.appName, PORT, BUILT ? ', as it was built' : ' and shows changes at once')
    })
    .onUncaughtException((error: Error, log: ILogger): void => log.error(error, 'Uncaught exception: %s', error.message))
    .onFatalException((error: Error, log: ILogger): void => log.error('It cannot start: %s', error.message))
