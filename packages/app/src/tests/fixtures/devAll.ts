import {createServer} from 'node:http'
import {writeFileSync} from 'node:fs'
import type {Role} from 'shared'
import type {SampleOptions} from 'shared/samples'
import type {Accounts} from '../../components/Accounts.js'
import type {Sessions} from '../../components/Sessions.js'
import type {SignIn} from '../../components/SignIn.js'
import type {Guard} from '../../web/Guard.js'
import type {Topics} from '../../web/Topics.js'
import {FakeKube, type Mode} from './kube/FakeKube.js'
import {fillSample} from './kube/samples.js'
import {API_PORT, BUILT, PORT, startPages} from './pages.js'
import {PlayedNodes, TROUBLES} from './PlayedNodes.js'
import {newStorage, UI} from './UI.js'

/**
 * npm run dev:all: the whole management UI, with the sign-in, in front of the sample cluster. PORT, SAMPLE_WORKLOADS and
 * SAMPLE_SCENE as for npm run dev, SAMPLE_LAYERS=0: no workload has a layer yet. NOBODY=1: without accounts, as it is on the first start
 *
 * On the port after it, or SWITCH_PORT:
 *  /kube/<refuse, hang, unauthorized, notReady, up>   what becomes of the Kubernetes API
 *  /nodes/<wait, interrupt, fail, end>               what becomes of the newest operation, or of the machine of a node
 *  /link                                              makes a one-time link
 *  /end                                               ends all sessions
 */
const TICK: number = 4000

/**
 * Easy to type: nothing is behind it
 */
const PASSWORD: string = '12345678'

const ROLES: readonly Role[] = ['administrator', 'operator', 'viewer']

const storage: string = newStorage()
const kube: FakeKube = await new FakeKube().start()
const advance: () => void = fillSample(kube, {
    ...(process.env.SAMPLE_WORKLOADS ? {workloads: Number(process.env.SAMPLE_WORKLOADS)} : {}),
    ...(process.env.SAMPLE_SCENE ? {scene: process.env.SAMPLE_SCENE as SampleOptions['scene']} : {}),
    ...(process.env.SAMPLE_LAYERS === '0' ? {layers: false} : {})
})
writeFileSync(`${storage}/kubeconfig`, kube.kubeconfig, {mode: 0o600})
const ui: UI = await UI.launch({port: API_PORT, storage: storage, run: `${storage}/run`, kube: {address: '127.0.0.1', port: kube.port, kubeconfig: `${storage}/kubeconfig`}}, {accounts: {simplePasswords: true}, guard: {trustedProxies: ['127.0.0.1', '::1']}})
const played: PlayedNodes = new PlayedNodes(kube)
played.install(await ui.object<Guard>('guard'), await ui.object<Topics>('topics'))
const accounts: Accounts = await ui.object<Accounts>('accounts')
const sessions: Sessions = await ui.object<Sessions>('sessions')
const signIn: SignIn = await ui.object<SignIn>('signIn')
const people: string[] = []
if (!process.env.NOBODY) for (const role of ROLES) people.push((await accounts.create(role, PASSWORD, role, {mustChangePassword: false})).identity.id)
const link = (): string => `http://localhost:${PORT}/enter/#${signIn.createLink().secret}`
const say = (text: string): void => void process.stdout.write(`${text}\n`)
createServer((request, response): void => {
    const [, what, mode] = (request.url ?? '').split('/')
    if (what === 'kube') void kube.become(mode as Mode)
    if (what === 'nodes') played.stir(TROUBLES.find((one): boolean => one === mode) ?? 'wait')
    if (what === 'end') for (const id of people) sessions.endAllOf(id, 'signedOut')
    response.end(`${what === 'link' ? link() : 'done'}\n`)
}).listen(Number(process.env.SWITCH_PORT ?? PORT + 1), '127.0.0.1')
setInterval(advance, TICK)
startPages()
say(`The UI is on http://localhost:${PORT}${BUILT ? ', as it was built' : ' and shows changes at once'}. ${people.length ? `User names: ${ROLES.join(', ')}; password: ${PASSWORD}` : link()}`)
process.on('SIGINT', (): void => process.exit(0))
process.on('SIGTERM', (): void => process.exit(0))
