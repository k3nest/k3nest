import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {parse} from 'yaml'
import type {KubeObject} from 'shared/health'
import {doorsOf, entryPortsOf, grantFor, hostProblem, installOrder, isChangedBeside, isOfK3s, isOver, newGateway, newSettings, portProblems, releaseOf, settingsOf, valuesWith, withHost, withoutListener, withPorts} from '../network/traefik.ts'

const balancer = (name: string, ports: number[]): KubeObject => ({metadata: {name, namespace: name}, spec: {type: 'LoadBalancer', ports: ports.map((port: number) => ({port}))}}) as unknown as KubeObject

describe('the settings of Traefik', () => {
    it('are those of a new one: both ports, one replica, and the Gateway is made by k3nest', () => {
        const {values, createNamespace, chart, release} = installOrder(newSettings(true), true)
        assert.deepEqual([chart, release, createNamespace], ['k3s/traefik', 'traefik', true])
        assert.deepEqual(parse(values), {ports: {web: {exposedPort: 80}, websecure: {exposedPort: 443}}, deployment: {replicas: 1}, providers: {kubernetesGateway: {enabled: true}}, gateway: {enabled: false}})
        assert.equal((parse(installOrder(newSettings(false), true).values) as object).hasOwnProperty('providers'), false, 'without the definitions nothing is said of it')
    })

    it('are put into the values there are, and nothing of those is lost', () => {
        const before: string = 'image:\n  tag: 3.7.19\nproviders:\n  kubernetesIngress:\n    publishedService:\n      enabled: true\nports:\n  web:\n    exposedPort: 80\n    nodePort: 31080\n  mqtt:\n    port: 1883\ntolerations:\n- key: a\n'
        const after = parse(valuesWith(before, {http: '880', https: '8443', replicas: 2, gateway: true}))
        assert.deepEqual(after, {
            image: {tag: '3.7.19'}, providers: {kubernetesIngress: {publishedService: {enabled: true}}, kubernetesGateway: {enabled: true}},
            ports: {web: {exposedPort: 880, nodePort: 31080}, mqtt: {port: 1883}, websecure: {exposedPort: 8443}}, tolerations: [{key: 'a'}], deployment: {replicas: 2}, gateway: {enabled: false}
        })
    })

    it('leave the Gateway of the chart to who has set it up', () => {
        const before: string = 'providers: {kubernetesGateway: {enabled: true}}\ngateway: {listeners: {web: {port: 8000}}}\n'
        assert.deepEqual((parse(valuesWith(before, newSettings(true))) as { gateway: object }).gateway, {listeners: {web: {port: 8000}}})
        assert.equal((parse(valuesWith(before, newSettings(false))) as { providers: { kubernetesGateway: { enabled: boolean } } }).providers.kubernetesGateway.enabled, false)
    })

    it('keep the Gateway the chart has made, when something else is changed', () => {
        const before: string = 'providers: {kubernetesGateway: {enabled: true}}\n'
        assert.equal('gateway' in (parse(valuesWith(before, {...newSettings(true), replicas: 2})) as object), false)
        assert.equal(isOfK3s({metadata: {name: 'traefik', labels: {'helm.sh/chart': 'traefik-42.4.101_up42.4.1'}}}), true)
        assert.equal(isOfK3s({metadata: {name: 'traefik', labels: {'helm.sh/chart': 'traefik-37.1.1'}}}), false, 'that of somebody else is not replaced')
    })

    it('are read from the Service, which somebody may have changed without Helm', () => {
        const service = {metadata: {name: 'traefik'}, spec: {ports: [{name: 'web', port: 880}, {name: 'websecure', port: 8443}]}} as unknown as KubeObject
        assert.deepEqual(settingsOf('deployment:\n  replicas: 3\n', service), {http: '880', https: '8443', replicas: 3, gateway: false})
        assert.deepEqual(settingsOf('', undefined), newSettings(false))
    })

    it('take no port a node needs, none of another Service, and not one twice', () => {
        const others: KubeObject[] = [balancer('mqtt', [1883]), balancer('traefik', [80, 443])]
        const own = {metadata: {name: 'traefik', namespace: 'traefik'}}
        assert.deepEqual(portProblems({http: '80', https: '443'}, others, own), {})
        assert.deepEqual(portProblems({http: '80', https: '1883'}, others), {http: {what: 'taken', by: 'traefik/traefik'}, https: {what: 'taken', by: 'mqtt/mqtt'}})
        assert.deepEqual(portProblems({http: '6443', https: '22'}, []), {http: {what: 'ofNodes'}, https: {what: 'ofNodes'}})
        assert.deepEqual(portProblems({http: '880', https: '880'}, []), {https: {what: 'twice'}})
        assert.deepEqual(portProblems({http: '', https: '70000'}, []), {http: {what: 'port'}, https: {what: 'port'}})
    })

    it('go into the Service first where somebody has changed it beside Helm', () => {
        const by = (...managers: string[]): KubeObject => ({metadata: {name: 'traefik', managedFields: managers.map((manager: string) => ({manager, fieldsV1: {'f:spec': {'f:ports': {}}}}))}, spec: {ports: [{name: 'web', port: 880, nodePort: 31377}, {name: 'websecure', port: 8443}, {name: 'mqtt', port: 1883}]}}) as unknown as KubeObject
        assert.deepEqual([isChangedBeside(by('helm')), isChangedBeside(by('helm', 'k3nest')), isChangedBeside(by())], [false, true, false])
        assert.deepEqual(withPorts(by(), {http: '80', https: '8443'}).spec!.ports, [{name: 'web', port: 80, nodePort: 31377}, {name: 'websecure', port: 8443}, {name: 'mqtt', port: 1883}])
    })

    it('belong to a release, where Helm has made it', () => {
        assert.deepEqual(releaseOf({metadata: {name: 'traefik', annotations: {'meta.helm.sh/release-name': 'traefik', 'meta.helm.sh/release-namespace': 'web'}}}), {release: 'traefik', namespace: 'web'})
        assert.equal(releaseOf({metadata: {name: 'nginx'}}), undefined)
    })
})

describe('the Gateway of k3nest', () => {
    const plain: KubeObject = newGateway('traefik', 'traefik', 8000)

    it('knows the ports inside Traefik by those it is open at', () => {
        const service = {metadata: {name: 'traefik'}, spec: {ports: [{name: 'web', port: 880, targetPort: 'web'}, {name: 'websecure', port: 8443, targetPort: 'websecure'}, {name: 'udp', port: 8443, targetPort: 'websecure', protocol: 'UDP'}, {name: 'direct', port: 1883, targetPort: 1884}, {name: 'lost', port: 9, targetPort: 'nowhere'}]}} as unknown as KubeObject
        const workload = {metadata: {name: 'traefik'}, spec: {template: {spec: {containers: [{ports: [{name: 'web', containerPort: 8000}, {name: 'websecure', containerPort: 8443}]}]}}}} as unknown as KubeObject
        assert.deepEqual(doorsOf(service, workload), [{name: 'web', inner: 8000, outer: 880}, {name: 'websecure', inner: 8443, outer: 8443}, {name: 'direct', inner: 1884, outer: 1883}])
        assert.deepEqual(doorsOf(undefined, undefined), [])
    })

    it('gets a listener for each certificate, with a name of its own', () => {
        const one: KubeObject = withHost(plain, {host: '*.Example.test', secret: {namespace: 'traefik', name: 'wild'}}, 8443)
        const two: KubeObject = withHost(one, {host: '', secret: {namespace: 'shop', name: 'own'}}, 8443)
        const listeners = two.spec!.listeners as Record<string, unknown>[]
        assert.deepEqual(listeners.map(({name, hostname}) => [name, hostname]), [['http', undefined], ['https-all-example.test', '*.example.test'], ['https', undefined]])
        assert.deepEqual(listeners[1].tls, {mode: 'Terminate', certificateRefs: [{group: '', kind: 'Secret', name: 'wild'}]})
        assert.deepEqual(listeners[2].tls, {mode: 'Terminate', certificateRefs: [{group: '', kind: 'Secret', name: 'own', namespace: 'shop'}]})
        assert.equal((plain.spec!.listeners as object[]).length, 1, 'what was read is not touched')
        assert.deepEqual(['example.test', '*.example.test', '', 'a b', 'https://a.test'].map((host: string) => hostProblem({host}, two)), [undefined, 'twice', 'twice', 'host', 'host'])
    })

    it('has TLS hosts as well, with the certificate here or with the application', () => {
        const ended: KubeObject = withHost(plain, {host: 'mqtt.test', way: 'terminate', secret: {namespace: 'shop', name: 'own'}}, 8443)
        const passed: KubeObject = withHost(ended, {host: '*.db.test', way: 'passthrough', secret: {namespace: 'shop', name: 'own'}}, 8443)
        const listeners = passed.spec!.listeners as Record<string, unknown>[]
        assert.deepEqual(listeners.slice(1).map(({name, protocol, port, tls}) => [name, protocol, port, tls]), [
            ['tls-mqtt.test', 'TLS', 8443, {mode: 'Terminate', certificateRefs: [{group: '', kind: 'Secret', name: 'own', namespace: 'shop'}]}], ['tls-all-db.test', 'TLS', 8443, {mode: 'Passthrough'}]
        ])
        //One port: the host is all that tells them apart
        assert.deepEqual([hostProblem({host: '', way: 'terminate'}, plain), hostProblem({host: 'mqtt.test'}, passed), hostProblem({host: 'other.test', way: 'passthrough'}, passed), hostProblem({host: 'mqtt.test'}, passed, 9443)], ['required', 'twice', undefined, undefined])
    })

    it('is allowed one certificate of another namespace, for as long as it names it', () => {
        const secret = {namespace: 'shop', name: 'own'}
        const grant: KubeObject = grantFor(plain, secret)
        assert.deepEqual([grant.metadata.namespace, grant.spec], ['shop', {from: [{group: 'gateway.networking.k8s.io', kind: 'Gateway', namespace: 'traefik'}], to: [{group: '', kind: 'Secret', name: 'own'}]}])
        const used: KubeObject = withHost(plain, {host: 'own.test', secret}, 8443)
        assert.deepEqual([isOver(grant, [used]), isOver(grant, [withoutListener(used, 'https-own.test')])], [false, true])
        //Another Gateway of the namespace may need it
        assert.equal(isOver(grant, [plain, {...used, metadata: {...used.metadata, name: 'second'}}]), false)
        assert.equal(isOver(grant, [{...used, metadata: {...used.metadata, namespace: 'elsewhere'}}]), true, 'it lets in those of one namespace only')
        assert.equal(isOver({...grant, metadata: {...grant.metadata, labels: {}}}, [plain]), false, 'that of somebody else stays')
    })
})

describe('the links to the applications', () => {
    const by = (name: string, release: string, rest: object = {}, annotations: object = {}): KubeObject => ({metadata: {name, annotations: {'meta.helm.sh/release-name': release, 'meta.helm.sh/release-namespace': release, ...annotations}}, ...rest})
    const ports = (...all: [string, number][]): object => ({spec: {ports: all.map(([name, port]) => ({name, port}))}})

    it('have the ports of the controller, those of the default class before others', () => {
        const traefik = by('traefik', 'traefik', ports(['web', 880], ['websecure', 8443]))
        const nginx = by('ingress-nginx-controller', 'ingress-nginx', ports(['http', 81], ['https', 444]))
        const classes = [by('nginx', 'ingress-nginx'), by('traefik', 'traefik', {}, {'ingressclass.kubernetes.io/is-default-class': 'true'})]
        assert.deepEqual(entryPortsOf(classes, [nginx, traefik]), {http: 880, https: 8443})
        assert.deepEqual(entryPortsOf(classes, [nginx]), {http: 81, https: 444})
        assert.deepEqual(entryPortsOf(classes, [by('x', 'other', ports(['web', 1]))]), {http: 80, https: 443})
        assert.deepEqual(entryPortsOf(undefined, undefined), {http: 80, https: 443})
    })
})
