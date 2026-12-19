import type {NodeRole, Role} from 'shared'
import type {GatewayState, LayerColumn} from 'shared/health'
import type {HelmAct, HelmStatus} from 'shared/helm'
import type {Barrier} from '../storage/claims.ts'
import type {SnapshotState} from '../storage/snapshots.ts'
import type {SecurityLevel} from 'shared/security'
import {violationsEn} from './podSecurity.ts'

const s = (count: number, one: string, many: string = `${one}s`): string => `${count} ${count === 1 ? one : many}`

/**
 * The roles of the nodes, in the terms of Kubernetes: k3s calls them server and agent
 */
const ROLES: Readonly<Record<NodeRole, string>> = {server: 'Control plane node', agent: 'Worker node'}

/**
 * Everything the UI says in English. This catalogue gives the type: a text missing in another language does not compile
 */
export const en = {
    mark: {failed: 'Failing', warning: 'Warning', unknown: 'Unknown', progress: 'In progress', ok: 'Healthy', idle: 'Stopped'},
    kind: {Deployment: 'Deployment', StatefulSet: 'StatefulSet', DaemonSet: 'DaemonSet', CronJob: 'CronJob', Job: 'Job'},
    kindShort: {Deployment: 'Deployments', StatefulSet: 'Stateful', DaemonSet: 'Daemons', CronJob: 'Cron jobs', Job: 'Jobs'},
    layer: {gateway: 'Gateway', web: 'Web', service: 'Services', middleware: 'Middleware', persistence: 'Data', monitoring: 'Monitoring', cloud: 'Outside', task: 'Jobs', other: 'Default layer'},
    grouping: {layer: 'Layer', application: 'Application', kind: 'Kind'},
    groupingNote: {layer: 'A map of the application, from the way in to the data', application: 'By the label of the application', kind: 'Deployments, stateful, daemons, jobs'},
    density: {tiles: 'Tiles', compact: 'Compact', folded: 'Folded'},
    densityNote: {tiles: 'Two lines each, up to 60', compact: 'One line each, up to 150', folded: 'One line a group; what is wrong stays in sight'},
    serving: {
        some: (ready: number, wanted: number) => ready < wanted ? `${ready}/${wanted} still serving` : `${ready}/${wanted} serving`,
        none: 'none running'
    },
    role: {viewer: 'Viewer', operator: 'Operator', administrator: 'Administrator'},
    action: {
        change: 'Change', copy: 'Copy workload', export: 'Export', logs: 'Logs', rollback: 'Roll back', restart: 'Restart', events: 'Events', node: 'Node', storage: 'Storage', open: 'Details', more: 'More', close: 'Close', cancel: 'Cancel', done: 'Done',
        less: 'Show fewer', edit: 'Edit', pause: 'Pause updates', resume: 'Resume updates', autoscale: 'Autoscaling', remove: 'Delete', copyName: 'Copy name', copied: 'Name copied', image: 'Change image', scale: 'Scale', start: 'Start', layer: 'Move to layer',
        logsOf: (name: string) => `Logs of ${name}`,
        moreOf: (name: string) => `More for ${name}`
    },
    place: {
        overview: 'Overview', workloads: 'Workloads', pods: 'Pods', services: 'Services and routes', scalers: 'Autoscaling', config: 'Config', storage: 'Volume claims', events: 'Events', cluster: 'Cluster', volumes: 'Storage', kinds: 'Cluster resources', helm: 'Helm', network: 'Network', customs: 'Custom resources', addons: 'Add-ons', credentials: 'Credentials', users: 'Users and permissions',
        nodes: 'Nodes', activity: 'Activity', settings: 'Settings', resources: 'Resources', search: 'Search'
    },
    sub: {
        Deployment: 'Deployments', StatefulSet: 'StatefulSets', DaemonSet: 'DaemonSets', CronJob: 'CronJobs', Job: 'Jobs', Other: 'Other kinds',
        nodeList: 'Structure', tailnet: 'Network for external nodes',
        ingressClasses: 'Ingress classes', gateways: 'Gateways', ports: 'Ports in use', drivers: 'Storage drivers', storageClasses: 'Storage classes', persistentVolumes: 'Persistent volumes',
        releases: 'Installed', charts: 'Charts', repositories: 'Repositories',
        services: 'Services', routes: 'Gateway routes', ingresses: 'Ingresses', policies: 'Network policies', configMaps: 'ConfigMaps', secrets: 'Secrets'
    },
    shell: {
        navigation: 'Navigation', cluster: 'Cluster', base: 'System', hide: 'Hide the sidebar', show: 'Show the sidebar', account: 'Account and appearance', nobody: 'Not signed in', signOut: 'Sign out', skip: 'Skip to content',
        operation: 'Running operation'
    },
    link: {
        title: 'Connection', live: 'Live', lost: 'Connection trouble', you: 'This browser', connected: 'Connected', allNodes: 'All ready', someNodes: 'Some nodes have problems',
        browser: 'The connection to K3Nest is lost', api: 'The API server is not available',
        starting: 'The cluster is starting', stopping: 'K3Nest is stopping, the virtual machines will shut down',
        stay: 'Other pages are unavailable until the connection is restored',
        polling: 'Every 10 s', pollingText: 'This browser cannot establish a live connection to K3Nest. Data is refreshed every 10 seconds and logs cannot be followed. Possible causes: a reverse proxy does not forward WebSocket connections, this device does not trust the certificate of K3Nest, or too many pages are open.',
        doing: {preparing: 'Preparing', files: 'Downloading the system image and k3s', network: 'Creating the node network', starting: 'Starting the virtual machines', installing: 'Installing k3s', waiting: 'Waiting for the nodes to become ready', running: 'The nodes are running, waiting for the API server'},
        until: (time: string) => `data as of ${time}`,
        trying: (span: string) => span ? `reconnecting (${span})` : 'reconnecting',
        back: (span: string) => `Connection restored after ${span}`,
        look: 'Show the nodes'
    },
    overview: {
        total: (count: number) => s(count, 'workload'),
        workloads: (count: number) => s(count, 'workload'),
        needy: (count: number) => count === 1 ? '1 needs attention' : `${count} need attention`,
        needyShort: (count: number) => count === 1 ? '1 needs attention' : `${count} need attention`,
        moving: (count: number) => `${count} in progress`,
        allWell: 'all healthy',
        wellToo: (count: number) => `${count} healthy`,
        health: 'Workload status',
        cpu: 'CPU', memory: 'Memory',
        all: 'All', needing: 'Needs attention', jobs: 'Jobs', instances: 'Other kinds',
        filter: 'Filter', filterHint: 'Name, image, node', clear: 'Clear the filter', nothingFits: 'No results match the filter', view: 'Filter and view',
        grouping: 'Group by', density: 'Density',
        ofMark: (count: number, mark: string) => `${count} ${mark.toLowerCase()}`,
        elsewhere: (count: number) => count === 1 ? '1 other namespace needs attention:' : `${count} other namespaces need attention:`,
        others: (count: number) => `and ${count} more`,
        noApplication: 'No application',
        loading: 'Loading the workloads'
    },
    attention: {
        title: 'Needs attention', solved: 'Recovered',
        fresh: (count: number) => s(count, 'new item'),
        rest: (count: number) => `${count} more`,
        affects: (count: number) => `affects ${s(count, 'workload')}`,
        changed: (time: string) => `after the change at ${time}`
    },
    facts: {warnings: 'Warnings', anyNode: 'any node', usedBy: (names: string) => `used by ${names}`},
    workload: {
        pods: 'Pods', about: 'About', image: 'Image', entry: 'Entry', service: 'Service', inside: 'Cluster-internal only', noService: 'None', changed: 'Last rollout', noPods: 'No pods',
        noNode: 'not assigned', raw: 'Original message', gone: 'Workload not found', goneText: 'The workload may have been deleted or renamed.', back: 'Back to the overview',
        restarts: (count: number) => s(count, 'restart'),
        lastRun: (time: string) => `last run ${time}`,
        nextRun: (time: string) => `next ${time}`,
        paused: 'Rollouts paused',
        tab: {terminal: 'Terminal', run: 'Status', config: 'Config', logs: 'Logs', events: 'Events', yaml: 'YAML'}
    },
    scaler: {
        title: 'Autoscaling', off: 'Off', set: 'Set up', range: (min: number, max: number) => `${min}–${max} replicas`, min: 'Minimum replicas', max: 'Maximum replicas', by: 'Scale by', cpu: 'CPU utilisation target', memory: 'Memory utilisation target', cpuShort: 'CPU', memoryShort: 'Memory',
        share: '%', shareNote: 'Utilisation is the use in percent of the resource requests, on average over all pods.', none: 'Off', use: 'On', others: (count: number) => `${count} other ${count === 1 ? 'metric stays' : 'metrics stay'} as configured.`,
        missing: (what: string, names: string) => `These containers have no ${what} request, so the utilisation cannot be calculated and autoscaling has no effect: ${names}`, goEdit: 'Set resource requests', save: 'Save', saved: 'Autoscaling has been saved', remove: 'Turn off autoscaling', removed: 'Autoscaling is off, the number of replicas stays',
        wrong: {order: 'The maximum must not be less than the minimum', none: 'Select at least one metric', share: 'Enter a whole number greater than 0'}, trouble: 'Autoscaling has no effect', text: 'The number of replicas is adjusted by utilisation within this range. A number set by hand is overridden.', now: (now: string, target: number) => `${now} / ${target}%`
    },
    running: {
        replicas: 'Replicas', ready: (ready: number, wanted: number) => `${wanted} wanted, ${ready} ready`, adjust: 'Change', cpu: 'CPU usage', memory: 'Memory usage', request: (value: string) => `request ${value}`, limit: (value: string) => `limit ${value}`, unset: 'No requests or limits', partly: 'not all containers', unknown: 'No data',
        versions: 'Revisions', version: (number: number) => `Revision ${number}`, present: 'current', rollBack: 'Roll back', rollBackTo: (number: number) => `Roll back to revision ${number}`, all: (count: number) => `Show all ${count} revisions`, few: 'Show fewer', pods: (ready: number, all: number) => `${ready}/${all}`, paused: 'Updates are paused'
    },
    editor: {
        title: (name: string) => `Edit ${name}`, parts: {basic: 'General', containers: 'Containers', storage: 'Storage', advanced: 'Advanced', network: 'Services and routes'},
        save: 'Save', cancel: 'Cancel', unchanged: 'Nothing has been changed', changed: (count: number) => count === 1 ? '1 change' : `${count} changes`, wrong: (count: number) => count === 1 ? '1 field has to be corrected first' : `${count} fields have to be corrected first`, hidden: (names: string) => `These settings are not shown here and stay as they are: ${names}. They can be edited as YAML.`, fixed: 'Cannot be changed later', add: 'Add', drop: 'Delete', dropRow: (number: number) => `Delete row ${number}`, none: 'Not set', on: 'On', byDefault: 'Default',
        sections: 'Parts', description: 'Description', descriptionNote: 'What it is called or what it is for, 50 characters at most.', job: 'Job', completions: 'Completions', parallelism: 'Pods at a time', retries: 'Retries', restart: 'When a container fails', restartOf: {OnFailure: 'Restart it in its pod', Never: 'Try again in a new pod'} as Record<string, string>,
        name: 'Name', value: 'Value', key: 'Key', kind: 'Kind', namespace: 'Namespace', replicas: 'Replicas', scaled: 'Autoscaling is on for this workload and overrides the number set here.', layer: 'Layer', labels: 'Labels', annotations: 'Annotations', keptBySystem: (count: number) => `${count} more are written by the system and not shown here.`,
        schedule: 'Schedule', scheduleNote: 'A cron expression: 0 3 * * * is every day at 3:00.', zone: 'Time zone', overlap: 'Concurrency', overlapOf: {Allow: 'Run side by side', Forbid: 'Skip while one runs', Replace: 'Replace the running one'} as Record<string, string>, suspended: 'Suspend the schedule',
        work: 'Container', init: 'Init container', addWork: 'Add a container', addInit: 'Add an init container', up: 'Move up', down: 'Move down', dropContainer: (name: string) => `Delete container ${name}`, lastContainer: 'At least one container is needed', initNote: 'Init containers run one after the other. The others start once all of them have succeeded.',
        directory: 'Working directory', process: 'Command and arguments', source: 'Source', sourceOf: {value: 'Value', configMap: 'ConfigMap', secret: 'Secret', other: 'Other (kept as it is)'} as Record<string, string>, from: 'Name of the resource', sources: 'Import all keys', sourcesNote: 'Every key of a ConfigMap or a Secret becomes a variable.', prefix: 'Prefix of the names', addSource: 'Add an import',
        security: 'Security', user: 'User ID', group: 'Group ID', privileged: 'Privileged', privilegedNote: 'The container can use all devices of the node, as root of the node can.', fixedRoot: 'Read-only root file system', successes: 'Successes needed',
        volumes: 'Volumes', volumesNote: 'A volume is used once it is mounted at a path of a container.', addVolume: 'Add a volume', noVolumes: 'No volumes', volumeOf: {claim: 'Existing claim', newClaim: 'New claim', configMap: 'ConfigMap', secret: 'Secret', emptyDir: 'Temporary directory', hostPath: 'Directory of the node', template: 'Claim template', newTemplate: 'Claim template', other: 'Other kind (kept as it is)'} as Record<string, string>,
        volumeNote: {claim: 'A persistent volume claim of this namespace.', newClaim: 'A new claim is made when saving, with the default storage class of the cluster.', configMap: 'The configuration appears as files in the container.', secret: 'The keys appear as files in the container.', emptyDir: 'The data goes away with the pod.', hostPath: 'The data is on the node, and not there for a pod on another one.', template: 'Each pod has a claim of its own. It cannot be changed later.', newTemplate: 'A claim for each pod, of the default storage class. Cannot be changed later.', other: ''} as Record<string, string>,
        claim: 'Claim', size: 'Size', path: 'Path on the node', mounts: 'Mounted at', addMount: 'Add a mount', container: 'Container', mountPath: 'Path in the container', subPath: 'Sub path', readOnly: 'Read-only', noMount: 'Not mounted anywhere yet', dropVolume: (name: string) => `Delete volume ${name}`, claimStays: 'It is only taken from the workload. The claim and its data stay.',
        update: 'Updates', strategy: 'Strategy', strategyOf: {RollingUpdate: 'Rolling update', Recreate: 'Recreate', OnDelete: 'When deleted by hand'} as Record<string, string>, strategyNote: {RollingUpdate: 'The pods are replaced one by one, and the service goes on.', Recreate: 'All old pods are stopped before new ones are made: the service is interrupted.', OnDelete: 'A pod gets the new configuration once it is deleted by hand.'} as Record<string, string>,
        surge: 'Pods above the number', unavailable: 'Pods that may be missing', partition: 'Partition', partitionNote: 'Only the pods with this number and higher ones are updated.', ready: 'Ready for at least', deadline: 'Progress deadline', history: 'Revisions kept', seconds: 's', amount: 'A number or a share: 1 or 25%',
        scheduling: 'Scheduling', nodes: 'Node selector', nodesNote: 'Only nodes with all of these labels are used.', tolerations: 'Tolerations', operatorOf: {Equal: 'Equals', Exists: 'Exists'} as Record<string, string>, effect: 'Effect', effectAll: 'All', tolerated: 'Tolerated for', addToleration: 'Add a toleration',
        pod: 'Pods', account: 'Service account', pullSecrets: 'Image pull secrets', pullSecretsNote: 'For images in private registries. They hold for all containers of this workload.', noPullSecrets: 'This namespace has no Secret for a registry (kubernetes.io/dockerconfigjson).', addSecret: 'Add a secret', grace: 'Termination grace period', dns: 'DNS policy', hostNetwork: 'Use the network of the node', hostNetworkNote: 'The pods use the network and the ports of the node directly.', files: 'File system group ID', nonRoot: 'Never run as root', podLabels: 'Labels of the pods', podAnnotations: 'Annotations of the pods', selectorNote: 'The labels of the selector cannot be changed or deleted.',
        services: 'Services', servicesNote: 'A lasting address for this workload.', addService: 'Add a Service', noServices: 'No Service leads to this workload', serviceKind: 'Type', serviceOf: {ClusterIP: 'Inside the cluster (ClusterIP)', Headless: 'Headless', NodePort: 'Node port (NodePort)', LoadBalancer: 'Load balancer (LoadBalancer)', ExternalName: 'External name (ExternalName)'} as Record<string, string>, headlessNote: 'No cluster IP: the name leads to the pods themselves.', sticky: 'Session affinity', stickyNote: 'Requests of one client go to the same pod.',
        portName: 'Port name', protocol: 'Protocol', port: 'Service port', target: 'Container port', nodePort: 'Node port', automatic: 'Automatic', addPort: 'Add a port', dropService: (name: string) => `Delete Service ${name}`,
        ingresses: 'Ingresses', ingressesNote: 'HTTP requests from outside go to a Service, by host and path.', addIngress: 'Add an Ingress', noIngresses: 'No Ingress leads to this workload', className: 'Ingress class', host: 'Host', anyHost: 'Empty: any host', addHost: 'Add a host', dropHost: 'Delete this host', route: 'Path', match: 'Match', matchOf: {Prefix: 'Prefix', Exact: 'Exact', ImplementationSpecific: 'As the controller decides'} as Record<string, string>, addPath: 'Add a path', otherBackend: 'Leads to another resource, kept as it is', tls: 'TLS certificates', tlsHosts: 'Hosts, separated by commas', tlsSecret: 'Secret of the certificate', tlsOthers: 'Other certificates', covered: 'A certificate under Other certificates covers this host.', redirectWhy: {controller: 'Redirects can be set here for Traefik and ingress-nginx only.', hosts: 'Possible once every host has HTTPS.', missing: 'The Traefik Middleware for redirects does not exist yet. It is created when an administrator turns a redirect on.'}, dropIngress: (name: string) => `Delete Ingress ${name}`, needsService: 'Add a Service first',
        review: 'Review the changes', checking: 'Checking', reviewText: 'Accepted by Kubernetes. Saving changes the following:', restarts: 'The pods are recreated as their update strategy says.', recreates: 'The strategy is to recreate: the service is interrupted during the update.', back: 'Back to the editor', saving: 'Saving', saved: 'Saved', partly: 'Some changes were not saved. What was saved stays.', what: {create: 'Create', change: 'Change', remove: 'Delete'}, conflict: 'This place was changed while it was being edited, and nothing was saved there. The changes have to be made again after reading.', reload: 'Read again and edit', leave: 'There are unsaved changes. They are lost when you leave.', discard: 'Discard the changes', refused: 'Kubernetes has refused this change',
        problem: {
            required: 'Required', name: 'Lower case letters, digits and hyphens only, at most 63', port: 'A port from 1 to 65535, or its name', quantity: 'Not a quantity, such as 500m, 1 or 256Mi', variable: 'Not a valid name', twice: 'There twice', mount: 'An absolute path that begins with /', number: 'A whole number', share: 'A whole number or a percentage', host: 'Not a valid host name', path: 'A path begins with /', nodePort: 'Node ports are from 30000 to 32767', unknownService: 'There is no such Service', noMount: 'Not mounted', selector: 'The labels of the selector cannot be changed or deleted', unportable: 'Lower case letters, digits and hyphens only, at most 15', call: 'Not a valid gRPC service or method name', either: 'With several matches, each needs a service or a method', loop: 'The target cannot be a host of this route, to avoid a redirect loop'
        }
    },
    edit: {
        container: 'Container', image: 'Image', pull: 'Image pull policy', pullOf: {'': 'Default', Always: 'Always', IfNotPresent: 'If not present', Never: 'Never'} as Record<string, string>, command: 'Command', commandNote: 'Replaces the ENTRYPOINT of the image, one argument per row.', args: 'Arguments', argsNote: 'Replaces the CMD of the image, one argument per row.',
        addWord: 'Add a row', dropWord: (number: number) => `Delete row ${number}`, word: (number: number) => `Row ${number}`, elsewhere: 'taken from another resource', ports: 'Container ports', addPort: 'Add a port', dropPort: 'Delete this port', port: 'Port', protocol: 'Protocol', portName: 'Name',
        probes: 'Health checks', probe: {livenessProbe: 'Liveness probe', readinessProbe: 'Readiness probe', startupProbe: 'Startup probe'}, probeNote: {livenessProbe: 'Restarts the container when it fails', readinessProbe: 'Sends no traffic to the pod while it fails', startupProbe: 'Holds back the other probes until it succeeds'},
        way: 'Check by', ways: {none: 'No check', http: 'HTTP request', tcp: 'TCP connection', exec: 'Command', other: 'Another way (kept as it is)'}, path: 'Path', portOrName: 'Port or its name', probeCommand: 'Command of the check', delay: 'Initial delay', period: 'Interval', timeout: 'Timeout', failures: 'Failures allowed', seconds: 's', times: '×',
        unchanged: 'Nothing has been changed', changed: (count: number) => count === 1 ? '1 change' : `${count} changes`, restarts: 'The pods are recreated after saving, as their update strategy says.', yaml: 'Volumes, scheduling and other settings can be edited as YAML.',
        yamlTitle: (name: string) => `Edit the YAML of ${name}`, yamlOpen: 'Edit YAML', next: 'Check and review', back: 'Back to the editor', save: 'Save', saved: 'Saved', checking: 'Checking', none: 'Nothing has changed', review: 'Accepted by Kubernetes. Saving changes the following:',
        fault: {syntax: (line: number | undefined, text: string) => `${line ? `Line ${line}: ` : ''}this is no valid YAML. ${text}`, other: 'The text must be one complete object', identity: 'apiVersion, kind, name and namespace cannot be changed'}, conflict: 'The object was changed while it was being edited, and nothing was saved. What has changed:', again: 'Edit the current object'
    },
    custom: {
        none: 'No custom resource types', noneText: 'The types of an operator appear here once it is installed. Operators are installed with Helm.', noneOthers: 'The types of an operator appear here once an administrator has installed it.', install: 'Browse charts', nothing: 'No custom resources in this namespace', nothingSeen: 'No custom resources of the types you may view in this namespace', refused: 'Types you may not view', hidden: 'You may not view the configuration of this resource. Only its pods are shown.',
        used: 'Types in use', others: 'Other types', create: (kind: string) => `Create ${kind}`, optional: (fields: string) => `These fields are required. Other fields of spec:\n${fields}`
    },
    network: {
        classes: 'Ingress classes', classesText: 'An ingress controller takes the HTTP and HTTPS requests from outside and passes them on as the Ingresses say. Each one has a class by which Ingresses choose it.', controller: 'Controller', usual: 'Default', used: 'Ingresses', yes: 'Yes', makeUsual: (name: string) => `Make ${name} the default`,
        noController: 'No ingress controller', noControllerText: 'Ingresses only work once there is one.', install: 'Install Traefik', installText: 'Traefik takes the requests from outside and passes them on to the applications. It comes with k3s and is installed without the internet.',
        settings: 'Settings', settingsOf: 'Settings of Traefik', httpPort: 'HTTP port', httpsPort: 'HTTPS port', portsOpen: 'Both ports are opened on every node.', replicas: 'Replicas', gatewayApi: 'Use the Gateway API', gatewayApiNote: 'For Gateway routes. A Gateway is created where there is none. Switched off, the routes there are stop working. Ingresses are not affected.',
        portWrong: {port: 'Enter a port from 1 to 65535', ofNodes: 'The nodes use this port themselves', twice: 'Not the same as the HTTP port'} as Record<'port' | 'ofNodes' | 'twice', string>, portTaken: (by: string) => `The Service ${by} has this port`,
        installed: 'Traefik is installed', settingsSaved: 'The settings of Traefik are saved',
        doors: 'Ports', noDoors: 'No open ports', usedBy: 'Routes through this controller', usedByNone: 'None', howTo: (name: string) => `Choose the class ${name} for an Ingress, and let its host resolve to one of the addresses above that are reached from outside.`,
        uninstallText: 'Applications that are reached through this controller can no longer be reached from outside. Ingresses, Gateway routes and Gateways stay, and work again once it is installed again.',
        gateways: 'Gateways', gatewaysText: 'A Gateway says at which ports the cluster is open, for which hosts and with which certificates. Gateway routes use it.', anyHost: 'Any host', certificate: 'Certificate', routes: 'Routes and workloads', noRoutes: 'No routes', createRoute: 'Create a route', createRouteFor: (host: string) => `Create a route: ${host}`, moreRoutes: (count: number) => `Show ${count} more`, fewerRoutes: 'Show fewer', serviceGone: (name: string) => `Service ${name} does not exist`, toHttps: 'Redirected to HTTPS', allHosts: 'all hosts',
        gatewayState: {ready: 'Ready', waiting: 'Waiting for its controller', orphaned: 'No controller looks after it. Install one that takes the Gateway API, or switch that on in the settings of Traefik.', refused: 'Its controller could not put this into effect', certificateMissing: 'The certificate is missing or not valid', certificateForbidden: 'Not allowed to use a certificate of another namespace: there is no ReferenceGrant', conflict: 'In conflict with another setting of this Gateway'} as Record<GatewayState, string>,
        addHost: 'Add a host', wayOf: {https: 'HTTPS', terminate: 'TLS, decrypted by the Gateway', passthrough: 'TLS, passed through'}, wayNote: {https: 'The Gateway decrypts, and HTTP and gRPC routes lead the requests on.', terminate: 'The Gateway decrypts, and TLS routes lead the connections on. For applications that do not speak HTTP.', passthrough: 'The Gateway does not decrypt: the application has the certificate. TLS routes lead the connections on.'}, hostNoteTls: '*. at the beginning stands for all hosts of a domain.', hostNote: 'Empty for any host. *. at the beginning stands for all hosts of a domain.', hostWrong: {host: 'Not a valid host', twice: 'This host is there already', required: 'Required'}, certificateIn: 'Namespace of the certificate', certificateNote: 'A Secret of the type TLS', noCertificates: 'There is no Secret of the type TLS in this namespace. Create one on the page Config of this namespace.', noCertificatesMake: 'There is no Secret of the type TLS in this namespace. Create one with New certificate.', newCertificate: 'New certificate', chooseCertificate: 'Choose a certificate', hostAdded: (host: string) => `Host added: ${host}`,
        dropHost: (host: string) => `Remove the host ${host}`, dropHostText: 'Encrypted access by this host ends at once.', dropHostKept: 'The Secret with the certificate stays.',
        without: 'There is no Gateway yet: Gateway routes have no effect.', noGateway: 'No Gateway', noGatewayText: 'Gateway routes only work once there is one.', makeGateway: 'Create a Gateway', gatewayMade: 'The Gateway is created', noApi: 'The Gateway API is not in use', noApiText: 'Switch it on in the settings of Traefik to use Gateway routes.', noControllerGateway: 'Install a controller that takes the Gateway API first, such as Traefik.', noDefinitions: 'The cluster has no definitions (CRDs) of the Gateway API. Install them first.', toSettings: 'Open the settings of Traefik', waiting: (count: number) => count === 1 ? '1 Ingress is waiting for a controller' : `${count} Ingresses are waiting for a controller`,
        ports: 'Ports in use', portsText: 'A Service of the type LoadBalancer or NodePort takes its ports on every node. Each port can be used by only one Service. Kubernetes usually assigns node ports (NodePort) to a LoadBalancer Service as well; they are listed separately.', everyNode: 'All nodes', port: 'Port', service: 'Service', addresses: 'Addresses of the nodes', taken: 'Waiting: the port may be taken', noPorts: 'No Service takes a port of the nodes', noPortsText: 'Ports appear here once an ingress controller is installed, or a Service of the type LoadBalancer or NodePort is created.',
        newPolicy: 'Create a NetworkPolicy', open: 'Open the page Network', untaken: 'No ingress controller has this class, so the Ingress will not work.', untakenNone: 'There is no ingress controller in the cluster, so the Ingress will not work.'
    },
    storage: {
        drivers: 'Storage drivers', driversText: 'A storage driver brings storage from outside the cluster, such as a NAS or a file share, to its storage classes. Its images are downloaded through the image cache of the container.',
        driverOf: {
            local: {name: 'Local directory', text: 'Data stays on the disk of the node the pod runs on, and only that node can use it.'},
            nfs: {name: 'NFS', text: 'Uses an existing NFS server, such as a NAS. Several nodes can read and write at once.'},
            smb: {name: 'SMB', text: 'Uses a Windows share or Samba (SMB/CIFS). Several nodes can read and write at once.'},
            longhorn: {name: 'Longhorn', text: 'Distributed block storage: each volume keeps a copy on several nodes, so a node can fail without losing data. The disks of the virtual machines are on one host, so this does not protect against a failing disk of the host. Longhorn recommends 4 GiB of memory per node.'}
        } as Record<'local' | 'nfs' | 'smb' | 'longhorn', { name: string, text: string }>,
        otherText: 'Another installed CSI driver.', builtIn: 'Comes with k3s', installed: 'Installed', notInstalled: 'Not installed', install: 'Install',
        classes: 'Storage classes', classesText: 'A persistent volume claim gets its volume from its storage class. Claims that name none use the default class.', noDriver: 'Install the NFS or SMB driver from the page Add-ons before creating a storage class for it.',
        provisioner: 'Provisioner', driver: 'Driver', usual: 'Default', reclaim: 'Reclaim policy', binding: 'Binding', expansion: 'Expandable', yes: 'Yes',
        reclaimOf: {Delete: 'Delete', Retain: 'Retain'} as Record<string, string>, bindingOf: {Immediate: 'Immediate', WaitForFirstConsumer: 'When a pod is scheduled'} as Record<string, string>,
        makeUsual: (name: string) => `Make ${name} the default`,
        newClass: 'Create a storage class', create: 'Create', made: (name: string) => `Storage class ${name} was created`,
        server: 'Server', serverNote: 'Host name or IP address of the NFS server, reachable from the nodes', share: 'Share', shareNote: 'The directory the server exports. Each volume gets a directory of its own in it', version: 'NFS version', versionNote: 'Only NFS 4.1 has been tried',
        source: 'Share address', sourceNote: 'In the form //server/share', user: 'User name', password: 'Password',
        credentialsNote: (name: string, namespace: string) => `The user name and password are kept in the Secret ${name} of the namespace ${namespace}.`,
        reclaimNote: 'Delete: the data goes with the claim. Retain: the data stays and has to be removed by hand.',
        expansionLabel: 'Allow expansion', expansionNote: 'Claims can be made larger afterwards.', usualLabel: 'Make it the default', usualNote: 'Claims that name no storage class will use this one.',
        volumes: 'Persistent volumes',
        wrong: {name: 'Lower-case letters, digits, dashes and dots, 63 characters at most', server: 'A host name or an IP address', share: 'A path that begins with /', source: 'An address in the form //server/share', user: 'Give the user name and the password'} as Record<'name' | 'server' | 'share' | 'source' | 'user', string>
    },
    addons: {
        text: 'Components that can be installed in the cluster, by kind. They are installed with Helm, with values filled in for this cluster, which can be seen and changed before anything is done; they are upgraded and uninstalled in Helm.',
        textOthers: 'Components that can be installed in the cluster, and whether they are. Administrators install them.',
        kinds: {ingress: 'Ingress controllers', storage: 'Storage drivers', snapshots: 'Volume snapshots', metrics: 'Resource metrics'} as Record<'ingress' | 'storage' | 'snapshots' | 'metrics', string>,
        kindText: {
            ingress: 'Takes HTTP and HTTPS requests from outside the cluster and passes them on as the Ingresses say.',
            storage: 'Gives storage outside the cluster, or the disks of the nodes, to persistent volume claims.',
            snapshots: 'Takes snapshots of persistent volume claims, from which new claims can be restored. NFS and Longhorn take them, SMB and the local directory do not. A snapshot stays on the same storage as its data, and is no backup.',
            metrics: 'Collects the current CPU and memory usage of nodes and pods. Usage on the pages, usage over time and autoscaling on CPU or memory depend on it.'
        } as Record<'ingress' | 'storage' | 'snapshots' | 'metrics', string>,
        of: {traefik: {name: 'Traefik', text: 'Comes with k3s, and is installed without the internet.'}, snapshots: {name: 'Snapshot controller', text: 'The definitions and the controller of volume snapshots. Snapshots stay when it is uninstalled.'}, metrics: {name: 'metrics-server', text: 'Included in k3s. Install it here if the cluster lacks it.'}} as Record<'traefik' | 'snapshots' | 'metrics', { name: string, text: string }>,
        manage: 'Manage in Helm', manageIt: 'Manage', go: 'Install it on the page Add-ons'
    },
    snapshots: {
        title: 'Snapshots', name: 'Name of the snapshot', take: 'Take a snapshot', takeOf: (claim: string) => `Take a snapshot of ${claim}`, takeGo: 'Take', taken: (name: string) => `Snapshot ${name} is being taken`, none: 'No snapshots yet',
        state: {ready: 'Ready', going: 'Being taken', failed: 'Failed', leaving: 'Being deleted'} as Record<SnapshotState, string>, of: (claim: string) => `Of ${claim}`, orphans: 'Snapshots whose claim was deleted',
        inClass: (name: string) => `It uses the snapshot class ${name}.`, newClass: (name: string) => `The storage driver has no snapshot class yet: ${name} is created along with the snapshot.`,
        restoreOf: (name: string) => `Restore from ${name}`, restoreGo: 'Restore', restored: (name: string) => `Claim ${name} was created from the snapshot`,
        restoreText: (source: string) => `A new claim is created with the data ${source} had when the snapshot was taken. Existing claims are not affected.`, exact: 'The same as the snapshot, and cannot be changed. The claim can be expanded after restoring if its storage class allows it.', gone: 'This snapshot is no longer available.', lost: 'No storage class with the driver of this snapshot was found, so it cannot be restored.'
    },
    helm: {
        parts: {releases: 'Installed', charts: 'Charts', repositories: 'Repositories'}, release: 'Release', chart: 'Chart', version: 'Chart version', appVersion: 'App version', revision: 'Revision', latest: 'Newest version', refresh: 'Refresh', updatedAt: 'Updated',
        status: {deployed: 'Deployed', failed: 'Failed', superseded: 'Superseded', uninstalled: 'Uninstalled', uninstalling: 'Uninstalling', 'pending-install': 'Installation not finished', 'pending-upgrade': 'Upgrade not finished', 'pending-rollback': 'Rollback not finished', unknown: 'Unknown'} as Record<HelmStatus, string>,
        act: {install: 'Installing', upgrade: 'Upgrading', rollback: 'Rolling back', uninstall: 'Uninstalling'} as Record<HelmAct, string>,
        noReleases: 'Nothing is installed with Helm', noReleasesText: 'Releases stand here once a chart is installed.', ofK3s: 'Managed by k3s', ofK3sText: 'A HelmChart object of k3s manages this release and reverts manual changes, so it cannot be upgraded, rolled back or uninstalled here.',
        noRepositories: 'No repositories', noRepositoriesText: 'Add a chart repository to browse and install its charts.', addRepository: 'Add a repository', add: 'Add', added: (name: string) => `Repository ${name} was added`, update: 'Update the indexes', updated: 'The indexes were updated',
        repositoryName: 'Name', repositoryNameNote: 'Its charts are called by it, such as jetstack/cert-manager', url: 'Address', urlNote: 'Read from the container of K3Nest. OCI registries need not be added: give the oci:// address when installing.', user: 'User name', userNote: 'For private repositories only', password: 'Password',
        removeRepository: (name: string) => `Remove repository ${name}`, removeRepositoryText: 'Installed releases stay as they are, but cannot be upgraded from it until it is added again.', removedRepository: (name: string) => `Repository ${name} was removed`,
        install: 'Install a chart', installOf: (name: string) => `Install ${name}`, upgrade: 'Upgrade', upgradeOf: (name: string) => `Upgrade ${name}`, installText: 'Choose a chart and its version, and set values where needed.', then: (chart: string) => `${chart} needs this chart first. Once it is installed, the form for ${chart} follows.`, needs: (chart: string, needed: string) => `${chart} needs the CustomResourceDefinitions of ${needed} in the cluster.`, needsGo: (needed: string) => `Install ${needed} first`, noIndex: 'Its index has not been read yet, so its charts cannot be used. Update the indexes.', now: (chart: string, version: string) => `Now ${chart} ${version}`,
        chartNote: 'A chart of a repository, or an oci:// address.', whichChart: (chart: string) => `A release does not say where its chart came from. Choose the repository that has ${chart}.`, newest: 'newest', appOf: (version: string) => `App version ${version}`, target: 'Where', newNamespace: (name: string) => `Namespace ${name} does not exist and is created`, willBeMade: '(is created)',
        timeout: 'Wait until ready for', minutes: 'min', undo: 'Roll back when it fails', undoNote: 'Returns to the present revision when the upgrade fails or takes too long.', undoInstall: 'Clean up when it fails', undoInstallNote: 'Deletes what was created when the installation fails or takes too long.',
        values: 'Values', valuesNote: 'Only what shall differ from the defaults.', valuesNoteUpgrade: 'All values set for this release. The upgrade uses exactly these.', valuesHint: 'For example:\nreplicaCount: 2', defaults: 'Reference', defaultValues: 'Default values', readme: 'Readme', noReadme: 'This chart has no readme', fetching: 'Fetching the chart', chooseFirst: 'Choose a chart to see its default values and its readme.',
        review: 'Accepted by Kubernetes. These resources are created.', reviewUpgrade: 'Accepted by Kubernetes. After the upgrade there are these resources.', resources: (count: number) => count === 1 ? '1 resource' : `${count} resources`, notes: 'Notes', installed: (name: string) => `${name} was installed`, upgraded: (name: string) => `${name} was upgraded`,
        going: 'Under way, waiting until everything is ready', goingNote: 'It goes on when this window is closed.', aside: 'Continue in the background', again: 'Try again', force: 'Overwrite and try again', forceNote: 'These fields were changed by other means since the installation. Overwriting sets them to what the chart says.',
        history: 'History', revisionOf: (revision: number) => `Revision ${revision}`, rollback: 'Roll back', rollbackTo: (revision: number) => `Roll back to revision ${revision}`, rollbackOf: (name: string, revision: number) => `Roll ${name} back to revision ${revision}`, rollbackText: (version: string) => `The chart (${version}) and the values of that revision are restored, as a new revision. Data on volumes is not.`, rolledBack: (name: string, revision: number) => `${name} was rolled back to revision ${revision}`,
        uninstall: 'Uninstall', uninstallOf: (name: string) => `Uninstall ${name}`, uninstallText: 'What this release created and its history are deleted. This cannot be undone. CustomResourceDefinitions in the crds directory of the chart and the volume claims of StatefulSets stay.', uninstalled: (name: string) => `${name} was uninstalled`,
        broken: 'The last change was broken off. Roll back to a revision that worked, or uninstall it and install it again.', failedLast: 'The last change failed', resourcesTab: 'Resources', show: {values: 'Show the values', manifest: 'Show the resources'}, shownNote: 'This may hold passwords. Every look at it is written into the audit log.', noValues: 'No values were set: all are the defaults.',
        wrong: {chart: 'Choose a chart of a repository, or give an oci:// address', version: 'Not a valid version', release: 'Lower-case letters, digits and dashes, 53 characters at most', namespace: 'Lower-case letters, digits and dashes, 63 characters at most', repository: 'Letters, digits, dashes and underscores only', url: 'An http:// or https:// address without a name and a password in it', user: 'Give both the user name and the password', several: 'One YAML document only', kind: 'YAML in the form "name: value"'}
    },
    icons: {
        title: 'Icons', of: (layer: string) => `Choose an icon for ${layer}`, find: 'Search icons', hint: 'Search icons: database, payment, cloud', count: (count: number) => count === 1 ? '1 icon' : `${count} icons`, none: 'No icon matches', loading: 'Loading the icons', without: 'No icon'
    },
    layers: {
        title: 'Customize layers', text: 'The overview shows the layers from top to bottom. Change their names, icons, positions and order, and drag workloads to other layers. Workloads without a layer stand in the default layer. A layer is stored as a label on the workload and triggers no restart.',
        name: 'Layer name', unnamed: 'Unnamed', add: 'Add a layer', up: (name: string) => `Move ${name} up`, down: (name: string) => `Move ${name} down`, drop: (name: string) => `Delete ${name}`, twice: 'This name is used twice',
        nothing: 'Drag workloads here', drag: (name: string) => `Drag ${name}`, move: 'Move to', moveTo: (name: string) => `Move ${name} to another layer`,
        scope: 'Applies to', scopeOf: {namespace: 'This namespace', cluster: 'All namespaces'},
        scopeNote: {namespace: (name: string) => `Names and order apply to ${name} only.`, cluster: 'The default for all namespaces. Those with layers of their own keep them.'},
        writes: (count: number) => count === 1 ? 'Saving updates the layer label of 1 workload' : `Saving updates the layer labels of ${count} workloads`, saving: 'Saving', reset: 'Restore the default layers', resetAll: 'Restore the built-in layers',
        vacant: 'No workloads', showVacant: 'Show empty layers', showVacantNote: 'Also those without workloads',
        column: 'Position', columnOf: {left: 'Left', middle: 'Middle', right: 'Right'} as Record<LayerColumn, string>, columnNote: 'The middle shows the layers a request passes, from top to bottom. At the sides stands what serves several of them. On a narrow screen all are below each other.'
    },
    missing: {
        title: (names: string, why: string) => `Could not be read: ${names} (${why}). Their status is unknown; this does not mean they do not exist.`,
        of: {
            deployments: 'Deployments', statefulSets: 'StatefulSets', daemonSets: 'DaemonSets', cronJobs: 'CronJobs', jobs: 'Jobs', namespaces: 'namespaces', nodes: 'nodes', pods: 'pods', services: 'Services',
            ingresses: 'Ingresses', routes: 'HTTP routes', grpcRoutes: 'gRPC routes', tlsRoutes: 'TLS routes', tcpRoutes: 'TCP routes', udpRoutes: 'UDP routes', gateways: 'Gateways', gatewayClasses: 'Gateway classes', redirectors: 'the Middleware for redirects to HTTPS', claims: 'volume claims', warnings: 'events', podMetrics: 'CPU and memory', quotas: 'quotas'
        }
    },
    namespaces: {
        title: 'Namespaces', find: 'Find a namespace', none: 'No matching namespace', ofSystem: 'System namespaces', empty: 'no workloads', here: 'current',
        system: (count: number) => `System namespaces (${count})`,
        picker: (name: string) => `Current namespace: ${name}. Click to switch`,
        changed: (ago: string) => `changed ${ago}`
    },
    empty: {
        title: (name: string) => `No workloads in ${name}`,
        text: 'Workloads appear here once an application is deployed.',
        noNamespace: (name: string) => `Namespace ${name} not found`,
        noNamespaceText: 'The namespace may have been deleted.'
    },
    lens: {
        title: 'View by node', off: 'Off', nest: 'Nodes in this container',
        here: (count: number) => `${s(count, 'workload')} on this node`,
        only: (count: number) => `${count} of them only here`
    },
    palette: {title: 'Search', hint: 'Search workloads, namespaces, nodes or pages', found: 'Results', pages: 'Pages', actions: 'Actions', theme: 'Switch between light and dark', none: (text: string) => `No results for “${text}”`},
    keys: {title: 'Keyboard shortcuts', palette: 'Open search', filter: 'Filter this page', move: 'Move in the overview', open: 'Open the details', actions: 'Open the actions menu', close: 'Close, or clear the filter', keys: 'Show this list'},
    node: {
        rebuilding: 'Rebuilding', ready: 'Ready', cordoned: 'Takes no new pods', notReady: 'Not ready', silent: 'Not responding', off: 'Virtual machine stopped', working: 'Installing', leaving: 'Removing', failed: 'Installation failed',
        failedButReady: 'Installation failed, but the node has joined the cluster and accepts pods', unfinished: 'Installation failed, virtual machine not started', apiGone: 'Status unknown, virtual machine running', unsure: 'Status unknown', external: 'External node', pressed: 'Ready, with warnings', asking: 'Awaiting confirmation', unknown: 'Not in the cluster', starting: 'Starting', returning: 'Waiting for it to reconnect', changing: 'Changing', draining: 'Being drained', recovering: 'Recovering the cluster', leftOut: 'No longer in the cluster'
    },
    connect: {
        title: 'Connect a cluster', go: 'Connect',
        text: 'Give the kubeconfig of an administrator of the cluster. Its workloads, services, storage and configuration can then be managed here; its nodes are only shown.',
        makes: 'The service account of K3Nest (kube-system/k3nest-gateway) and cluster roles and bindings whose names begin with k3nest: are created in that cluster.',
        connected: (address: string) => `Connected to ${address}. The machines of this cluster are not managed by K3Nest: only their status is shown.`
    },
    credentials: {
        title: 'kubectl and others (kubeconfig)', about: 'For tools such as kubectl, Lens or k9s to connect to the cluster. Each credential can be revoked on its own.',
        add: 'New credential', create: 'Create', none: 'No credentials yet',
        purpose: 'Purpose', purposeNote: 'Such as who or which tool uses it', right: 'Permission', length: 'Valid for', by: 'Created by', ends: 'Expires', over: 'Expired', everywhere: 'Whole cluster',
        rightOf: {administrator: 'Administrator', viewer: 'View the whole cluster', namespaceEditor: 'Edit one namespace', namespaceViewer: 'View one namespace'},
        rightNote: {administrator: 'Can do anything, including reading Secrets and deleting everything in the cluster.', viewer: 'Can view all namespaces, but not the content of Secrets.', namespaceEditor: 'Can change the workloads, services and configuration of this namespace, and read its Secrets. Where nothing is set yet, its pods get the baseline limit: no privileged containers, no directories of the node.', namespaceViewer: 'Can view this namespace, but not the content of Secrets.'},
        days: (count: number) => !count ? 'No expiry' : count === 365 ? '1 year' : count === 1 ? '1 day' : `${count} days`,
        address: 'Address of the API server', addressWrong: 'A host name or an IPv4 address, with a port if needed', addressNote: (port: number) => `Has to be reachable for whoever uses it. The container of K3Nest has to publish the port ${port}.`,
        way: 'Connection', direct: (server: string) => `Directly to ${server}`, through: 'Through the port of the K3Nest container', directNote: 'Port 6443 of this machine has to be reachable for whoever uses it.',
        made: (purpose: string) => `Credential for ${purpose}`, once: 'The kubeconfig is only available now. It cannot be obtained again after closing.', use: (command: string) => `Example: ${command}`, until: (time: string) => `Valid until ${time}`, untilRevoked: 'Valid until it is revoked',
        copy: 'Copy', copied: 'The kubeconfig has been copied', notCopied: 'It could not be copied: download the file', save: 'Download',
        revoke: 'Revoke', revokeOf: (purpose: string) => `Revoke ${purpose}`, revokeText: 'Tools that use this credential lose access to the cluster at once.', revoked: (purpose: string) => `${purpose} has been revoked`
    },
    tokens: {
        title: 'AI tools (MCP)', about: 'Lets AI tools such as Claude Code, Cursor and Trae look at the cluster and manage it over MCP. Each token stands for one account, and never may more than the account at the time. Secrets are read without their values.',
        add: 'Create token', none: 'No token yet', purposeNote: 'Such as the AI tool that uses it', account: 'Account', choose: 'Choose an account', accountNote: 'The AI tool acts as the chosen account, and stands in the audit log as this. Best is an account of its own with only the rights it needs.', used: 'Last used', never: 'Never',
        rightOf: {
            viewer: () => 'Can view all namespaces, and change nothing.', operator: (namespaces: string) => `Can view all namespaces, change what is in ${namespaces}, and start nodes.`, administrator: () => 'Can change and delete everything in the cluster, and run commands in containers. Adding and removing nodes, users and the like are only done in the pages of K3Nest.'
        } as Record<Role, (namespaces: string) => string>,
        without: 'Can view all namespaces, and start nodes. This account was given no namespace to change.', plain: 'This connection is not encrypted: others in the same network may read the token.',
        provider: 'What the AI tool reads, such as logs, manifests and the output of commands, goes to its provider, and may hold confidential information.',
        made: (purpose: string) => `The token of ${purpose}`, once: 'The token is shown only now. It cannot be had again once this is closed.', use: (address: string) => `“Copy configuration” gives JSON with the token in it. Add it to the MCP settings of the AI tool, and do not commit it to a repository. The address is ${address}, which the AI tool has to reach.`,
        copySecret: 'Copy token', copyConfig: 'Copy configuration', secretCopied: 'Token copied', configCopied: 'Configuration copied', notCopied: 'It could not be copied', revokeText: 'The AI tool that uses it has no access from then on. Operations it has started, such as moving a volume, go on.'
    },
    users: {
        about: 'Who may sign in to K3Nest, and what they may do.',
        aboutOutside: (servers: string) => `The accounts are those of the LDAP server (${servers}). K3Nest only keeps their permissions: accounts and passwords are changed on that server.`,
        add: 'New user', create: 'Create', addOutside: 'Add a user', addGo: 'Add', added: (name: string) => `${name} has been added`, none: 'No users yet',
        nameNote: 'Letters, digits and . _ - @, beginning with a letter or a digit. It is kept in lower case and cannot be changed later', displayName: 'Display name', displayNameNote: 'Optional', password: 'First password', passwordNote: 'At least 15 characters. It has to be changed at the first sign-in.',
        find: 'Find an account', findNote: 'Type a part of the user name or of the display name. At most 20 accounts are shown', nobody: 'No account matches', allKnown: 'The accounts found have been added already. Type more of the name to find others', other: 'Choose another',
        role: 'Role', namespaces: 'Namespaces that can be changed', everywhere: 'All', nowhere: 'None', self: 'This account', byFilter: (role: string) => `${role} (set by LDAP)`, without: 'No permissions', gone: 'There is no such namespace', noNamespaces: 'There is no namespace to choose', unreadable: 'The namespaces of the cluster cannot be read now',
        roleNote: {viewer: 'Can view all namespaces, but not the content of Secrets.', operator: 'Can view all namespaces, but the content of Secrets only in the chosen ones. Can change the chosen namespaces, start nodes and read their logs.', administrator: 'Can do anything, including managing nodes and users.'} as Record<Role, string>,
        namespacesNote: 'The workloads, Services, configuration and volume claims of the chosen namespaces can be changed, and their Secrets read and changed. Where nothing is set yet, their pods get the baseline limit: no privileged containers, no directories of the node.',
        changeOf: (name: string) => `Change the permissions of ${name}`, save: 'Save', changed: (name: string) => `The permissions of ${name} have been changed`, changeText: 'All sessions of this user end, and the user has to sign in again. Credentials this user has created go on working: revoke them under Credentials.',
        resetOf: (name: string) => `Reset the password of ${name}`, reset: 'Reset the password', wasReset: (name: string) => `The password of ${name} has been reset`, resetText: 'All sessions of this user end. The password has to be changed at the next sign-in.',
        removeOf: (name: string) => `Delete the user ${name}`, removed: (name: string) => `The user ${name} has been deleted`, removeText: 'The account and its permissions are deleted, and all its sessions end at once. Credentials this user has created go on working: revoke them under Credentials.',
        leaveOf: (name: string) => `Remove the user ${name}`, leave: 'Remove', left: (name: string) => `The user ${name} has been removed`, leaveText: 'The permissions of this user in K3Nest are removed, and all sessions end at once. The account on the LDAP server stays, and credentials this user has created go on working: revoke them under Credentials.'
    },
    security: {
        title: 'Security limit of pods', titleOf: (namespace: string) => `Security limit of the pods in ${namespace}`, menu: 'What pods may use of their node',
        about: 'Limits what the pods of this namespace may use of their node, for everybody. Without a limit, whoever may change this namespace can become root on a node with a pod, and control the whole cluster.',
        levelOf: {privileged: 'None', baseline: 'Baseline', restricted: 'Restricted'} as Record<SecurityLevel, string>,
        noteOf: {
            privileged: 'Allows privileged containers, directories of the node and its network.', baseline: 'Allows no privileged containers, no directories of the node, and neither its network nor its ports. Most applications are not affected.',
            restricted: 'Like the baseline, and containers also have to run as another user than root, without Linux capabilities. Many public images need other settings to run like this.'
        } as Record<SecurityLevel, string>,
        undecided: ' Nothing is set yet. The baseline is set once an operator or a credential may change the namespace, unless “None” is saved here.',
        unfit: (pods: string) => `These pods do not fit the limit. They go on running, but cannot start again: ${pods}`,
        save: 'Save', saved: (namespace: string) => `The security limit of ${namespace} was changed`,
        pod: (pod: string, why: readonly string[]) => `${pod} (${violationsEn(why)})`, others: (pod: string, count: number) => `${pod} and ${count} more`, semicolon: '; ',
        unlimited: (namespace: string) => `The pods in ${namespace} are not limited. Whoever may change it can become root on a node, and control the whole cluster.`,
        unfitIn: (namespace: string, pods: string) => `These pods in ${namespace} do not fit the limit, and cannot start again: ${pods}. As long as they run, whoever may change the namespace may be able to control their nodes through them.`,
        accounts: (namespace: string, names: readonly string[] | undefined) => `${names ? `The service account ${names.join(', ')}` : 'Every service account'} in ${namespace} has rights in the whole cluster. Whoever may change the namespace can use them.`
    },
    segment: {
        files: 'Download k3s', prepare: 'Make the virtual machine', power: 'Power on', copy: 'Copy k3s', wait: 'Wait for the control plane node', install: 'Install', ready: 'Wait until ready',
        move: 'Evict pods', off: 'Power off', leave: 'Leave cluster', erase: 'Delete disk',
        access: 'Access account', tailnet: 'Join the network', test: 'Pods reach each other', leaveTailnet: 'Leave the network', etcd: 'Leave etcd', role: 'Change role', resize: 'Change size', servers: 'Stop the other control plane nodes', reset: 'Reset etcd members', hostCopy: 'Copy headscale', hostInstall: 'Install headscale', hostJoin: 'Join the network',
        stopWork: 'Stop the workloads', newVolume: 'Make the new volume', copyData: 'Copy the data', compare: 'Compare the data', bind: 'Bind the new volume', startWork: 'Start the workloads', release: 'Delete the old volume'
    },
    track: {
        limit: 'The operation cannot be cancelled once this step has started',
        step: (at: number, of: number, name: string) => `${at}/${of} ${name}`,
        label: (name: string, at: number, of: number) => `Step ${at} of ${of}: ${name}`
    },
    operation: {
        'node.add': 'Add node', 'node.join': 'Add external node', 'node.remove': 'Remove node', 'node.rebuild': 'Rebuild node', 'node.role': 'Change role', 'node.resize': 'Change size', 'node.start': 'Start node', 'node.drain': 'Drain node', 'cluster.recover': 'Recover cluster', 'headscale.install': 'Install headscale', 'volume.move': 'Move volume'
    },
    operationDone: {
        'node.add': 'is ready', 'node.join': 'has joined', 'node.remove': 'is removed', 'node.rebuild': 'is rebuilt', 'node.role': 'has its new role', 'node.resize': 'has its new size', 'node.start': 'is started', 'node.drain': 'is drained', 'cluster.recover': 'has the cluster running again', 'headscale.install': 'headscale is installed', 'volume.move': 'is moved'
    },
    operationFailed: {
        'node.add': 'could not be added', 'node.join': 'could not be added', 'node.remove': 'could not be removed', 'node.rebuild': 'could not be rebuilt', 'node.role': 'could not change its role', 'node.resize': 'could not change its size', 'node.start': 'could not be started', 'node.drain': 'could not be drained', 'cluster.recover': 'could not recover the cluster', 'headscale.install': 'headscale could not be installed', 'volume.move': 'could not be moved'
    },
    operationState: {queued: 'queued', running: 'running', waiting: 'awaiting confirmation', interrupted: 'interrupted', cancelling: 'cancelling', succeeded: 'completed', failed: 'failed', cancelled: 'cancelled'},
    nodes: {
        unknownOf: (total: number) => `${s(total, 'node')}, status unknown`, startingOf: (total: number) => `${s(total, 'node')}, starting`, noHistory: 'No operations yet', add: 'Add node',
        summary: (ready: number, total: number) => ready === total ? `${s(total, 'node')}, all ready` : `${s(total, 'node')}, ${ready} ready`,
        cpus: (count: number) => s(count, 'core'),
        pods: (count: number) => s(count, 'pod'),
        addresses: {public: 'Public IP', lan: 'LAN IP', host: 'Host name', cluster: 'Internal IP'}, version: 'k3s version', disk: 'Disk', role: 'Role', roles: ROLES, duty: {controlPlane: 'Control plane', etcd: 'etcd', workloads: 'Workloads', tainted: 'Tainted'}, dutyNote: {controlPlane: 'Runs the API server, the scheduler and the controller manager', etcd: 'A member of etcd, which keeps the data of the cluster', workloads: 'Takes new pods', tainted: 'The node has a taint and takes only the pods that tolerate it'}, machine: 'Size',
        close: 'Stop scheduling', open: 'Resume scheduling', closed: (name: string) => `${name} takes no new pods; those it has go on`, opened: (name: string) => `${name} takes new pods again`, drain: 'Drain…', marks: 'Labels and taints…',
        remove: 'Remove', rebuild: 'Destroy and rebuild…', recover: 'Recover the cluster on this node…',
        stopped: (step: string) => `Stopped at “${step}”`,
        started: (time: string) => `started ${time}`,
        machineOn: 'virtual machine running, disk unchanged', machineOff: 'virtual machine not started',
        lastLines: 'End of the k3s log', noRetry: 'Nothing is tried again by itself: an administrator decides what is next.', lastLine: 'Latest console output',
        podsHere: 'Pods on this node', noPods: 'No pods on this node', carries: 'Workloads on this node', gone: 'Node not found', goneText: 'The node may have been removed. See Activity for its history.', back: 'Back to the structure'
    },
    lan: {
        set: 'Set', change: 'Change', save: 'Save', none: 'Not set', title: (name: string) => `LAN IP of ${name}`,
        text: 'Other devices in the local network reach the ports of this node at this address, those of Services of the types NodePort and LoadBalancer among them. The ports of SSH, the Kubernetes API, etcd, the kubelet and the network of the pods stay closed.',
        note: (subnets: string) => `An address of ${subnets} that nobody uses, outside of what the router gives out by itself. Leave it empty to use none.`,
        wrong: 'Enter an IPv4 address',
        ofNumber: (n: number) => `LAN IP of virtual machine ${n}`, twice: 'Another node has the same LAN IP',
        missing: 'Not available: the container of K3Nest is not in the local network',
        inactive: 'Not active: the container of K3Nest is not in this network',
        saved: (name: string, address: string) => `The LAN IP of ${name} is ${address}`, removed: (name: string) => `${name} uses no LAN IP any more`
    },
    tailnet: {
        title: 'Network for external nodes',
        status: 'State of the network',
        intro: 'Machines on your network or in the cloud can join the cluster as external nodes. They talk to the virtual machines through a Tailscale network that your own headscale control server manages; K3Nest uses neither the services nor the relays of Tailscale itself. The container joins that network as a router and offers the ranges of the virtual machines and their pods.',
        state: {off: 'Not set', joining: 'Joining', on: 'Joined', failed: 'Could not join'},
        server: 'Control server', version: 'headscale version', tag: 'Tag of the members', router: 'Router', address: 'Address in the network', online: 'Online', offline: 'Offline',
        routes: 'Offered ranges', approved: 'Approved', waiting: 'Waiting for approval', relays: 'Relays', official: 'Relay of Tailscale', noRelays: 'The relays are not known yet', keyExpires: 'API key valid until',
        notHere: 'This environment does not run the cluster: the container cannot be a router here.',
        ways: {install: 'Install headscale on a host', existing: 'Connect an existing headscale'}, install: 'Install and join', installTitle: 'Install headscale',
        installText: 'Installs headscale with its relay on a host of its own with a public IP address. No domain name is needed. It needs Ubuntu 22.04 or Debian 12, or later, has to let TCP 443 and UDP 3478 through, and is not used as a node of the cluster.',
        hostNote: 'A public IP address that the container and every external machine can reach', secretNote: 'Used only for this installation, then forgotten: it is neither kept nor written down',
        import: 'Import connection details', importNote: 'The file that another K3Nest has exported', authority: 'Root certificate (optional)', authorityThere: 'root certificate set', authorityNote: 'For a control server with a self-signed certificate, in PEM form.',
        export: 'Export connection details', exportTitle: 'Export connection details', exportText: 'Connects another K3Nest to the same headscale. The file holds a new API key, which can manage the whole network: keep it safe.', exportGo: 'Create and download', exported: 'The connection details have been downloaded',
        settings: 'Settings', change: 'Change the settings',
        url: 'Address of the control server', urlNote: 'Where headscale is reached, such as https://hs.example.org',
        name: 'Name of this K3Nest in the network', nameBySelf: 'Assigned automatically', nameNote: (name: string | undefined, kept: boolean) => ['Tells apart several K3Nest that share one headscale.', ...name ? [`The router is ${name}-router, and the members carry the tag tag:${name}.`] : [], kept ? 'Leave it empty to keep the present name.' : 'Leave it empty to have one assigned.'].join(' '), advanced: 'Advanced settings',
        held: (nodes: string) => `External nodes are still in the network (${nodes}), so it cannot be changed`,
        key: 'API key', keyNote: 'Made with headscale apikeys create on the host of headscale. It can do everything on the control server: K3Nest keeps it in the container only, and never shows, logs or sends it anywhere but to the control server.',
        keyKept: 'Leave empty to keep the saved key',
        wrong: {url: 'An address that begins with http:// or https://', name: 'Lowercase letters, digits and hyphens, beginning with a letter, 2 to 42 characters', key: 'This is not a key'},
        test: 'Test', tested: 'Result of the test', stale: 'The settings have changed: test them again', save: 'Save and join', saved: 'Saved: the container is joining the network',
        retry: 'Join again', retried: 'The container is joining the network again',
        forget: 'Leave the network…', forgetTitle: 'Leave the network for external nodes', forgetText: 'The container leaves the network, its routes and firewall rules go, and the saved settings and API key are deleted.', forgetSubmit: 'Leave the network', forgotten: 'The container has left the network for external nodes'
    },
    machine: {
        kind: 'Kind of node', vm: 'Virtual machine', external: 'External machine',
        needsNetwork: 'The network for external nodes is not ready: no machine can be added now.', toNetwork: 'Show the network',
        host: 'Address', hostNote: 'An IP address or host name the container reaches. It needs Ubuntu 22.04 or Debian 12, or later', port: 'SSH port',
        user: 'User', userNote: 'A user who may use sudo, or root', auth: 'Sign in with', password: 'Password', key: 'Private key', passphrase: 'Passphrase of the key', sudoPassword: 'Password for sudo',
        sudoNote: 'Where sudo asks for a password', secretNote: 'Used only to make the access account of K3Nest, then forgotten: it is neither kept nor written down',
        name: 'Name of the node', nameNote: 'Its name in the cluster. The host name of the machine does not change',
        wrong: {host: 'An IP address or a host name', port: 'A port from 1 to 65535', user: 'This is not a user name', password: 'The password is missing', key: 'Paste a private key in PEM or OpenSSH form', name: 'Lowercase letters, digits and hyphens, and not node followed by a number', taken: 'This name is taken'},
        next: 'Next', back: 'Back', same: 'The fingerprint matches',
        whoText: (address: string) => `${address} shows this host key. No password or key has been sent yet.`,
        algorithm: 'Algorithm', fingerprint: 'Fingerprint',
        compare: 'Run this command on the console of the machine and go on only if the fingerprint is the same. Another one means that this may be another machine.',
        checking: 'Signing in and looking at the machine, changing nothing',
        found: 'What was found',
        submit: (name: string) => name ? `Add ${name}` : 'Add',
        externalKind: 'External machine', system: 'Operating system'
    },
    structure: {
        rangesWill: (pods: string, services: string) => `Addresses: pods ${pods}, services ${services}. They cannot be changed once the cluster is created.`, end: 'Delete the cluster', applyAndRemove: (what: string) => `Apply and remove ${what}`, countOf: (count: number) => s(count, 'node'), machines: (count: number) => `Add ${s(count, 'virtual machine')}`, busy: (names: string) => `Something else is being done with ${names}: the changes can be applied after it`, dropped: (names: string) => `The change of ${names} means nothing any more and was dropped`, replaced: (name: string, was: string) => `The former change of ${name} (${was}) was replaced`, addServer: 'Add a control plane node', begin: {server: 'At least one control plane node is needed', agent: 'Optional, also later'}, bands: {server: 'Control plane nodes', agent: 'Worker nodes'},
        empty: 'There is no cluster yet', emptyText: 'Add nodes, at least one of them a control plane node, to create the cluster.', none: 'No nodes', dropHere: 'Drop a node here, or press “Add node”',
        newVm: (number?: number) => number ? `New virtual machine ${number}` : 'New virtual machine',
        drag: (name: string) => `Drag ${name}`, resize: 'Change its size…', resizeTitle: (name: string) => `Change the size of ${name}`, diskGrows: 'A disk can only grow.',
        leave: 'Remove', drop: 'Do not add it', undo: 'Undo this change', undoAll: 'Undo all', plan: 'Add to the plan', becomes: (size: string) => `becomes ${size}`,
        tag: {new: 'new', role: (role: NodeRole) => `becomes a ${ROLES[role].toLowerCase()}`, size: 'new size', leaving: 'to be removed'},
        changes: (count: number) => `${s(count, 'change')} not applied yet`, comma: ', ', look: 'Review and apply', lookNew: 'Review and create',
        applyTitle: 'Apply the changes', createTitle: 'Create the cluster', apply: 'Apply', create: 'Create', back: 'Back', checking: 'Checking the changes', ordered: 'The changes were ordered and are carried out one after the other',
        ranges: 'Addresses of the cluster', rangesShort: 'Addresses of the cluster', rangesFixed: 'They cannot be changed once the cluster is created.', rangesSaved: 'The addresses are saved', save: 'Save',
        rangeOf: {pods: 'Pods', services: 'Services', machines: 'Virtual machines'}, machinesNote: 'Set by NET_PREFIX, an environment variable of the container',
        rangeWrong: (example: string, from: number, to: number) => `A range with a prefix length of ${from} to ${to}, such as ${example}`,
        typeCount: (count: string) => `The changes of ${count} nodes lose data. Type ${count} to confirm`,
        step: {
            create: (name: string) => `Create the cluster on ${name}`, add: (names: string, role: NodeRole) => `Add ${names} (role: ${ROLES[role].toLowerCase()})`, role: (name: string, role: NodeRole) => `Make ${name} a ${ROLES[role].toLowerCase()}`,
            resize: (name: string) => `Change the size of ${name}`, remove: (name: string) => `Remove ${name}`, overSsh: (host: string) => `k3s is installed on ${host} over SSH`,
            machine: (size: string) => `A new virtual machine: ${size}`, sizes: (was: string, size: string) => `${was} becomes ${size}`, destroyed: 'It leaves the cluster, and its virtual machine is deleted with its disk', unregistered: 'It leaves the cluster and the network for external nodes'
        }
    },
    adding: {
        title: 'Add node',
        count: 'Count', cpus: 'Cores', memory: 'Memory', disk: 'Disk', more: 'more', fewer: 'less'
    },
    removing: {
        
        lost: 'Each of these has to be accepted', note: 'Notes', steps: 'Steps',
        type: (name: string) => `Type ${name} to confirm`,
        
        ticks: (count: number) => count === 1 ? '1 item is not confirmed' : `${count} items are not confirmed`,
        
        wayBack: (step: string) => `It cannot be cancelled once “${step}” has started`
    },
    rebuilding: {
        title: (name: string) => `Destroy and rebuild ${name}`,
        lossText: (_name: string) => 'The disk of this node is deleted. The node is then created again with the same size and name.',
        text: (_name: string) => 'The disk of the node is deleted, then it is made again with the same name and size.',
        submit: (name: string) => `Destroy and rebuild ${name}`, looking: 'Checking the resources on this node'
    },
    draining: {
        title: (name: string) => `Drain ${name}`,
        lossText: (name: string) => `${name} takes no new pods. Its pods are evicted, and their controllers make them again for other available nodes. Pods without a controller are deleted and not made again. The node takes no new pods until scheduling is resumed.`,
        text: (name: string) => `${name} takes no new pods. Its pods are evicted, and their controllers make them again for other available nodes. The node takes no new pods until scheduling is resumed.`,
        submit: (name: string) => `Drain ${name}`, looking: 'Looking at the pods of the node'
    },
    marks: {
        title: (name: string) => `Labels and taints of ${name}`, taints: 'Taints', addTaint: 'Add a taint', save: 'Save', saveAndEvict: (count: number) => `Save and evict ${count} ${count === 1 ? 'pod' : 'pods'}`,
        labelsNote: 'A workload can ask for nodes with certain labels.', taintsNote: 'Pods that do not tolerate a taint are not scheduled here.',
        effectOf: {NoSchedule: 'No scheduling', PreferNoSchedule: 'Avoid scheduling', NoExecute: 'No scheduling, and evict'} as Record<string, string>,
        system: (count: number) => `System labels (${count})`, systemTaints: (names: string) => `Taints of the system: ${names}`,
        evicts: (count: number) => `${count === 1 ? 'This pod is' : `These ${count} pods are`} evicted at once when you save:`, saved: (name: string) => `The labels and taints of ${name} are saved`,
        wrong: {invalid: 'The key or the value has a wrong form', system: 'This name belongs to the system', twice: 'More than once'} as Record<string, string>
    },
    recovering: {
        title: (name: string) => `Recover the cluster on ${name}`,
        lossText: (name: string) => `etcd has lost its majority, and the cluster has stopped responding. Do this only if no other control plane node can come back. The cluster then goes on with the etcd data on ${name}.`,
        text: (name: string) => `The cluster has stopped responding. ${name} becomes the only member of etcd, and the cluster goes on with the etcd data it has.`,
        submit: (name: string) => `Recover the cluster on ${name}`, looking: 'Checking the state of the cluster'
    },
    activity: {anyway: (what: string) => `${what} all the same`, title: 'Activity', running: 'Running', past: 'History', none: 'No operation is running', noneText: 'Operations that take time, such as adding, removing and rebuilding nodes and moving volumes, show their progress here and are kept as history.', by: (name: string) => `by ${name}`, supervisor: 'K3Nest', command: 'the K3Nest command', cancel: 'Undo', steps: 'Steps', log: 'Log', noLog: 'No log', stopped: 'The operation is paused and continues only once confirmed.',
        choice: {continue: 'Continue', retry: 'Retry', restore: 'Restore', force: 'Force', cancel: 'Undo'},
        restoreText: 'The steps completed so far are undone.', forceText: {WAIT_BUDGET: 'Ignores the PodDisruptionBudgets and deletes the pods above.', WAIT_PODS: 'Stops waiting for the pods and goes on with the next step.', WAIT_NEW_LOSSES: 'The data above is permanently lost.', WAIT_MOVE_START: 'The data on the former node is deleted for good.', other: 'Skips the wait and continues with the next steps.'}},
    settings: {
        brand: 'Name and logo', brandName: 'Name', brandNameWrong: 'Has to be 1 to 30 characters', brandLogo: 'Logo', brandChoose: 'Choose a picture', brandUsual: 'Restore the default', brandSaved: 'The name and the logo have been saved',
        brandLogoNote: 'PNG, JPEG, WebP or SVG. A square one fits best. Large PNG, JPEG and WebP pictures are made smaller; an SVG can have 130 KiB at most.',
        brandNote: 'They stand at the top left, in the tab of the browser and on the sign-in page. That page can be seen without signing in: nothing confidential belongs here.',
        look: 'Appearance', theme: 'Theme', system: 'System', light: 'Light', dark: 'Dark', language: 'Language', transparency: 'Transparency', transparencyNote: 'Navigation bars and menus are translucent', keys: 'Single-key shortcuts',
        k3s: 'Downloads of k3s', k3sGithub: 'GitHub', k3sMirror: 'Mirror in China', k3sCustom: 'Other address', k3sUrl: 'Address', k3sUrlNote: 'It needs the same files as the releases of k3s at GitHub, at <address>/<version>/<file>.', k3sUrlWrong: 'Enter an address that begins with http:// or https://, without a name and password',
        k3sNote: 'The files of k3s that K3Nest does not have yet are downloaded from here when a node is installed, and compared with the checksums published there. A change applies to new downloads, not to one that is running.', k3sSave: 'Save', k3sSaved: 'The source of k3s is saved',
        keysNote: 'For example / to filter and ? to list the shortcuts', about: 'About K3Nest', aboutText: 'A multi-node k3s cluster in a single container', licences: 'Third-party licences', licencesCount: (count: number) => `${count} packages`, licencesMain: 'Main components', licencesAll: 'All packages', licencesSystem: 'System components', licencesSystemNote: 'The full texts are in /usr/share/doc in the container.', licencesDownloaded: 'downloaded at the first start', licencesVarious: 'various licences', licencesLost: 'The list of licences could not be loaded'
    },
    pages: {
        gone: 'Page not found', goneText: 'Check that the address is correct.'
    },
    change: {
        restart: (name: string) => `Restart ${name}`, scale: (name: string) => `Scale ${name}`, start: (name: string) => `Start ${name}`, image: (name: string) => `Change the image of ${name}`,
        pause: (name: string) => `Pause the updates of ${name}`, resume: (name: string) => `Resume the updates of ${name}`, autoscale: (name: string) => `Autoscaling of ${name}`, remove: (name: string) => `Delete ${name}`,
        rollBack: (name: string) => `Roll back ${name}`, layer: (name: string) => `Layer of ${name}`,
        restartText: 'The pods are recreated with the same configuration, as their update strategy says.', restartOne: 'There is only 1 replica: the service may be briefly interrupted.',
        restartNodes: 'The pods of the nodes are recreated with the same configuration, as their update strategy says.',
        replicas: 'Replicas', now: (count: number) => `now ${count}`, toZero: (count: number) => `The workload stops and no longer serves requests. The current count of ${count} is kept for the next start.`,
        imageOf: (name: string) => `Image of ${name}`, imageText: 'The new image is pulled, and the pods are replaced as their update strategy says.', init: 'init container',
        versions: 'Revisions', version: (number: number) => `Version ${number}`, present: 'current', same: 'No change to the pods', noVersions: 'Kubernetes has no earlier version to roll back to',
        rollBackText: 'The pod configuration changes as follows, and the pods are replaced as their update strategy says.', nothing: 'none', more: (count: number) => `and ${count} more`,
        pauseText: 'While the updates are paused, changes to the pod configuration have no effect and the running pods stay as they are. They all take effect once the updates are resumed.', resumeText: 'The changes made to the pod configuration in the meantime take effect, and the pods are replaced as their update strategy says.',
        removeText: 'The workload and its pods are deleted. This cannot be undone.', removeStays: 'These related resources stay: Services, Gateway routes, Ingresses, ConfigMaps, Secrets, persistent volume claims and the autoscaler.', removeType: (name: string) => `Type ${name} to confirm`, removed: 'Deletion requested',
        layerText: 'A layer is stored as a label on the workload and triggers no restart.',
        goRestart: 'Restart', goScale: (count: number) => `Scale to ${count}`, goStop: 'Stop', goStart: (count: number) => `Start ${count}`, goImage: 'Apply', goPause: 'Pause', goResume: 'Resume', goRemove: 'Delete', goRollBack: (number: number) => `Roll back to version ${number}`, goLayer: 'Save',
        paused: 'Rollouts of this workload are paused. The change takes effect once they are resumed.',
        keeper: {helm: (name: string) => `This workload is managed by the Helm release ${name}. An upgrade with Helm conflicts with this change, or overwrites it.`, owner: (name: string) => `This workload is managed by ${name}, which may revert this change immediately.`, autoscaler: (name: string) => `The replica count is controlled by the autoscaler ${name}, which overwrites manual changes.`},
        conflict: 'The resource was modified in the meantime. Nothing was saved.', seen: 'Previous value', found: 'Current value', again: 'Edit from the current value',
        surplus: 'Other components of the cluster also introduce these changes:', anyway: 'Proceed anyway',
        sent: 'In progress', done: 'Completed', failed: 'Unhealthy after the change', background: 'The operation continues when this window is closed.',
        reading: 'Reading the current state', layered: (count: number, of: number) => `${count} of ${of} saved`, notLayered: (count: number) => `${count} could not be saved:`, readOnly: 'Read only', readOnlyText: 'Your role can view this namespace but not modify it'
    },
    create: {
        title: {yaml: 'Create from YAML', import: 'Import', namespace: 'Create a namespace'},
        about: {yaml: 'Several resources at once', import: 'From a YAML file, such as workloads exported from another namespace'},
        variable: 'Name', value: 'Value', addVariable: 'Add a variable', drop: (name: string) => name ? `Delete ${name}` : 'Delete this variable',
        resources: 'Resources', cpuRequest: 'CPU request', cpuLimit: 'CPU limit', memoryRequest: 'Memory request', memoryLimit: 'Memory limit', resourcesNote: 'Requests are used for scheduling, limits are the most it may use. Empty means not set.',
        namespaceName: 'Name of the namespace', defaultNamespace: 'Default namespace', defaultNamespaceNote: 'For resources that name none in the YAML',
        yamlHint: 'Paste or type YAML. Separate resources with ---',
        next: 'Next', back: 'Back', checking: 'Checking', go: 'Create', goAll: (count: number) => count === 1 ? 'Create 1 resource' : `Create ${count} resources`, again: 'Try again', making: 'Creating',
        reviewed: 'Kubernetes accepts these resources. They are created once you confirm.', stuck: 'Some of these resources cannot be created as they are. Go back and correct them.', nothingNew: 'All of these exist already.', partly: 'Some resources were not created. Those that were stay.',
        state: {new: 'will be created', later: 'needs another one of these, and is checked once that is there', made: 'created', exists: 'exists already and stays as it is'}, notMade: 'not created', taken: 'The name is taken', unknownKind: (kind: string) => `The cluster has no resource type ${kind}`,
        line: (line: number) => `Line ${line}: `, fault: {syntax: 'not valid YAML', noKind: 'apiVersion or kind is missing', noName: 'metadata.name is missing', empty: 'Enter some YAML', large: 'The files are larger than 8 MiB', unread: 'The file could not be read'},
        choose: 'Choose a file', chooseNote: '.yaml, .yml and .json, also several at once.', homes: (names: string) => `The resources in the file belong to: ${names}`, here: (name: string) => `Create all in ${name}`, own: 'Keep their namespaces',
        problem: {required: 'Required', name: 'Lower case letters, digits and hyphens, 63 characters at most'}
    },
    creation: {
        title: 'Create a workload', titleOf: (kind: string) => `Create a ${kind}`, text: 'The general part and the containers are needed, everything else is optional.', review: 'Review', open: 'Open the workload', made: (name: string) => `${name} was created`,
        wrong: (count: number) => count === 1 ? '1 field has to be corrected first' : `${count} fields have to be corrected first`, leave: 'What was filled in is lost.', discard: 'Discard', nameOf: '<name>', labelNote: (label: string) => `The label ${label} is added, and used as the selector.`,
        kindNote: {
            Deployment: 'For applications without a state of their own. Replicas come and go, updates roll.', StatefulSet: 'For applications with a state. Each pod has a fixed name and a volume of its own.', DaemonSet: 'One pod on each node, for example to collect logs.',
            CronJob: 'Runs a job by the clock.', Job: 'Runs once until it has succeeded. It starts as soon as it is created.'
        }
    },
    keep: {
        title: {ConfigMap: 'Create a ConfigMap', Secret: 'Create a Secret'}, newCredentials: 'Create credentials',
        form: {entries: 'Opaque', registry: 'Registry credentials', tls: 'TLS certificate'}, formNote: {entries: 'Any keys and values, such as the password of a database.', registry: 'To sign in at a private registry and pull images.', tls: 'A certificate with its key, for HTTPS in a route.'},
        data: 'Data', keyHint: 'Key, such as app.properties', add: 'Add an entry', paste: 'Paste .properties or .ini', pasteNote: 'One entry per line, as key=value. Comments and section names are left out, and a key that is there already gets the new value.', take: (count: number) => count === 1 ? 'Take 1 entry' : `Take ${count} entries`,
        server: 'Registry', serverNote: 'As it stands in the names of the images.', user: 'User name', password: 'Password', certificate: 'Certificate (tls.crt)', secretKey: 'Private key (tls.key)',
        fixed: 'Cannot be changed later', fix: 'Make it unchangeable', fixedNote: 'Neither its content nor this setting can be changed then. It can only be deleted and created again.', isFixed: 'It was set to be unchangeable, and can only be deleted and created again.', seen: 'These are the values of the Secret. That they were shown is recorded in the audit log.', same: 'Nothing was changed',
        leave: 'What was filled in is lost.', clash: 'Somebody has changed it in the meantime, so nothing was saved. Close this window and open it again.',
        problem: {required: 'Required', name: 'Lower case letters, digits, hyphens and dots, with a letter or digit at both ends', key: 'Letters, digits, hyphens, underscores and dots only', twice: 'The key is there twice', server: 'It cannot have spaces', pem: 'It has to be in PEM format', large: 'More than 1 MiB in all'}
    },
    entry: {
        title: {Service: 'Create a Service', HTTPRoute: 'Create an HTTP route', GRPCRoute: 'Create a gRPC route', TLSRoute: 'Create a TLS route', TCPRoute: 'Create a TCP route', UDPRoute: 'Create a UDP route', Ingress: 'Create an Ingress'}, text: {Service: 'Gives a set of pods an address that stays.', HTTPRoute: 'Leads HTTP requests from outside through a Gateway to Services, or redirects them to another address, by host and path.', GRPCRoute: 'Leads gRPC calls from outside the cluster through a Gateway to a Service, by host, service and method.', TLSRoute: 'Leads TLS connections from outside the cluster through a Gateway to a Service, by host. For applications that do not speak HTTP.', TCPRoute: 'Leads the TCP connections that arrive at a port of a Gateway to a Service.', UDPRoute: 'Leads the UDP packets that arrive at a port of a Gateway to a Service.', Ingress: 'Leads HTTP requests from outside to Services, by host and path.'},
        selector: 'Selector', selectorNote: 'Requests go to the pods that have all of these labels.', from: 'Take from a workload', fromNote: 'Fills in the labels and the ports of the workload.',
        matches: (count: number) => `${count} ${count === 1 ? 'pod matches' : 'pods match'} now`, matchesNone: 'No pod matches: the Service will lead nowhere.', early: 'Include pods that are not ready', earlyNote: 'Pods can be found by name before they are ready, for members of a cluster that look for each other.',
        rules: 'Rules', rulesNote: 'Requests are sent to a Service by their host and path.', clash: (address: string, by: string) => `${address} belongs to the route ${by} already. With two of them it is not certain which one gets the requests.`, anyAddress: 'Every host', other: 'Default backend', otherNote: 'Gets the requests that fit no rule. Optional.'
    },
    service: {
        ways: 'Addresses', inside: 'Inside the cluster', outside: 'From outside', leadsTo: 'Leads to', closed: (names: string) => `These nodes have no address in the local network, and are not reached from outside by one of their own: ${names}.`,
        backends: 'Backends', notReady: 'Not ready', noBackends: 'Nothing is behind this Service: requests to it fail. Check its selector and the pods.',
        leading: 'Routes to this Service', noLeading: 'None'
    },
    route: {
        kinds: {HTTPRoute: 'HTTP route', GRPCRoute: 'gRPC route', TLSRoute: 'TLS route', TCPRoute: 'TCP route', UDPRoute: 'UDP route'}, short: {HTTPRoute: 'HTTP', GRPCRoute: 'gRPC', TLSRoute: 'TLS', TCPRoute: 'TCP', UDPRoute: 'UDP'}, create: 'Create a Gateway route', hostOrPort: 'Host or port',
        gatewayWithout: (kind: string) => `This Gateway has no listener for ${kind}s: the route has no effect.`, listener: 'Port', noTls: (hosts: string) => `This Gateway has no TLS listener for ${hosts}: the route has no effect there. Add the host on the page Gateways, with TLS as the protocol.`,
        service: 'gRPC service', method: 'Method', anyService: 'All services', anyMethod: 'All methods', addCall: 'Add a match', callsNote: 'A call that fits any match of a rule goes to the backends of that rule. The name of a service has its package in front.',
        title: 'HTTP routes', note: 'Requests from outside go through a Gateway to a Service, by host and path.', add: 'Add an HTTP route', none: 'No HTTP route leads to this workload', drop: (name: string) => `Remove the HTTP route ${name}`,
        gatewayRefuses: 'This Gateway takes no routes from this namespace.', httpsThere: 'The Gateway has a certificate for these hosts. To turn HTTPS off, remove them on the page Gateways; turn the redirect of a route off first.', httpsAdd: (host: string) => `Tick to choose a certificate for ${host}. The host and the certificate are added to the Gateway at once.`, httpsMissing: (hosts: string) => `The Gateway has no certificate for ${hosts}. Only an administrator can add one, on the page Gateways.`, redirect: 'Redirect HTTP to HTTPS', redirectOn: 'Requests over HTTP go to the same address over HTTPS.', redirectOff: 'Reachable over HTTP and HTTPS.', redirectApart: 'The hosts use different HTTPS ports of the Gateway, so HTTP cannot be redirected.', httpsOf: {off: 'Off', on: 'On', redirect: 'On, HTTP redirected'}, way: 'Way in', gateway: 'Gateway', gatewayLost: 'This Gateway does not exist or is not ready. The route will have no effect.', noGateway: 'The cluster has no Gateway. The route will have no effect.', hostsNote: 'Choose a host the Gateway has, or type one. Separate several hosts with commas. *. at the beginning stands for all hosts of a domain.', wildNote: '*. stands for all hosts of the domain. If the route is for one application only, replace * with a name, such as www.',
        rulesNote: 'A request that matches any path of a rule is handled by that rule.', does: 'Action', passOn: 'Forward to a Service', sendTo: 'Redirect to another address', target: 'Target host', sameScheme: 'Unchanged', usualPort: 'Default', lasting: 'Kind of redirect', lastingOf: {301: 'Permanent (301)', 302: 'Temporary (302)', 303: 'Temporary (303)', 307: 'Temporary (307)', 308: 'Permanent (308)'} as Record<string, string>, sendNote: 'The path and the query of the request are kept.', sendNoteQuery: 'The query of the request is kept.', sendNoteLasting: 'Browsers cache a permanent redirect: after it is changed or removed, those that have used it may still go to the former address.', rules: 'Rules', sendsTo: (to: string) => `Redirects to ${to}`, rule: (n: number) => `Rule ${n}`, dropRule: (n: number) => `Remove rule ${n}`, addRule: 'Add a rule', matchOf: {PathPrefix: 'Prefix', Exact: 'Exact', RegularExpression: 'Regular expression'} as Record<string, string>,
        addBackend: 'Add a backend', weight: 'Weight', weightNote: 'The traffic is shared out in proportion to the weights.', otherBackend: 'is in another namespace or no Service, and stays as it is'
    },
    copying: {
        title: (name: string) => `Copy ${name}`, text: (source: string) => `Creates a new workload that begins as ${source}. The original is not changed.`,
        labels: (pairs: string, name: string) => `The labels ${pairs}, by which the pods are selected, are replaced by app.kubernetes.io/name=${name}. The existing Services do not send requests to the new workload.`,
        claims: (names: string) => `The volume claims ${names} are not shared: new ones are made with the same settings, without the data.`, routes: (names: string) => `The HTTP routes ${names} are not copied, as one host and path cannot lead to two workloads. Add one under Services and routes if needed.`, ingresses: (names: string) => `The Ingresses ${names} are not copied, as one host and path cannot lead to two workloads. Add one under Services and routes if needed.`,
        volume: {newClaim: 'A new claim of the same class and access mode, without the data.', newTemplate: 'A claim of the same class and access mode for each pod. Cannot be changed later.'} as Record<string, string>,
        size: (size: string) => `It is as large as the original: ${size}. Once changed, the number entered counts.`,
        missing: (what: string) => `These are referred to, but are not in the namespace. Pods may not start: ${what}`
    },
    carry: {
        about: 'Save as a YAML file', title: 'Export workloads', text: 'Saves the selected workloads with what belongs to them as a YAML file, which can be imported into another namespace or cluster.', beside: 'Related resources', besideNote: 'The configuration and the storage they use, what leads to them, and their autoscalers.', nothing: 'Nothing belongs to the selected workloads.',
        kinds: {Service: 'Service', HTTPRoute: 'HTTP route', GRPCRoute: 'gRPC route', TLSRoute: 'TLS route', TCPRoute: 'TCP route', UDPRoute: 'UDP route', Ingress: 'Ingress', HorizontalPodAutoscaler: 'Autoscaler', PersistentVolumeClaim: 'Volume claim'} as Record<string, string>,
        left: 'Not included', secrets: 'Secrets are not written to the file. Create them in the target namespace:', accounts: 'Service accounts and their rights are not written to the file:', given: 'The namespace, cluster IPs and node ports are not written to the file: the target cluster assigns its own.', data: 'Of a volume claim only the settings are exported, not the data on the volume.',
        go: (count: number) => `Export ${count} ${count === 1 ? 'resource' : 'resources'}`, saved: (count: number) => `${count} ${count === 1 ? 'resource' : 'resources'} exported`, lost: (names: string) => `These are referred to, but do not exist, and were not exported: ${names}`,
        head: (namespace: string, time: string) => `Exported by K3Nest from the namespace ${namespace}, ${time}`, noSecrets: (names: string) => `Secrets that are not included: ${names}`, noAccounts: (names: string) => `Service accounts that are not included: ${names}`
    },
    images: {
        about: 'Several workloads at once', title: 'Change images', text: 'Change the images of several workloads and submit them together.', none: 'There is no workload here whose image can be changed', find: 'Filter', findHint: 'Name, container or image', picked: 'Only the selected workloads are shown.', all: 'Show all',
        same: (count: number) => `Apply to ${count} more with the same image`, undo: 'Undo', changed: (count: number, of: number) => `${count} ${count === 1 ? 'image' : 'images'} of ${of} ${of === 1 ? 'workload' : 'workloads'} changed`, reset: 'Undo all', go: 'Next', review: (count: number) => `Change the images of ${count} ${count === 1 ? 'workload' : 'workloads'}`, apply: 'Apply',
        wrong: 'An image has no spaces in its name. Go back and correct it.', paused: (names: string) => `Rollouts of these workloads are paused. The change takes effect once they are resumed: ${names}`
    },
    cluster: {
        usual: (name: string) => `${name} (default)`, figures: 'Cluster figures',
        share: (percent: number) => `${percent}% used`, without: (count: number) => `${s(count, 'node')} not counted`, roles: (servers: number, agents: number) => [servers ? s(servers, 'control plane node') : '', agents ? s(agents, 'worker node') : ''].filter(Boolean).join(', '),
        notReady: (count: number) => `${count} not ready`, volumesOf: (size: string) => `${size} in total`, noVolumes: 'No volumes',
        info: 'About the cluster', kubernetes: 'Kubernetes version', made: 'Created', architecture: 'Architecture', storageClass: 'Storage classes', none: 'None', ingressClass: 'Ingress classes', addons: 'Add-ons', noAddons: 'None installed',
        warnings: 'Latest warnings', noWarnings: 'No warnings', noOthers: 'No other warnings', operations: 'Latest operations', allOperations: 'Show all', allNamespaces: (count: number) => `Show all ${count} namespaces`
    },
    scalers: {
        title: 'Create an autoscaler', target: 'Scales', measures: 'Metrics (now / target)', now: 'Replicas now', and: ', ', others: (count: number) => `${count} more`, lost: 'What it scales may have been deleted. Delete the autoscaler, or change its target as YAML.', none: 'Autoscalers of workloads are shown here.',
        choose: 'Select the workload to scale.', allHave: 'There is no Deployment or StatefulSet without an autoscaler in this namespace.'
    },
    claim: {
        create: 'Create a volume claim', title: 'Storage', storageClass: 'Storage class', usual: (name: string) => `Default (${name})`, mode: 'Access mode', modeOf: {ReadWriteOnce: 'One node, read and write', ReadWriteMany: 'Many nodes, read and write', ReadOnlyMany: 'Many nodes, read only', ReadWriteOncePod: 'One pod, read and write'} as Record<string, string>,
        phase: 'Status', phaseOf: {Bound: 'Bound', Pending: 'Pending', Lost: 'Lost'} as Record<string, string>, leaving: 'Being deleted', capacity: 'Capacity', growing: (size: string) => `Being expanded to ${size}`, volume: 'Volume', usedBy: 'Used by', from: 'Data from', empty: 'None (empty volume)', snapshot: (name: string) => `Snapshot ${name}`,
        grow: 'Expand', growOf: (name: string) => `Expand ${name}`, sizeNow: (size: string) => `Its capacity is ${size} now.`, sizeNext: 'New capacity', growNote: 'The capacity cannot be reduced afterwards.', grown: (name: string, size: string) => `${name} is being expanded to ${size}`,
        move: 'Move', moveOf: (name: string) => `Move ${name}`, moveText: 'The data of the volume is copied to the target node. Once the workloads are ready there, the data on the current node is deleted.', at: 'Current node', moveTo: 'Target node', moveChoose: 'Choose a node', moveLooking: 'Checking', moveGo: 'Move', moving: (name: string, node: string) => `${name} is being moved to ${node}`,
        not: {
            noClass: () => 'The claim names no storage class, or its class no longer exists.', fixed: (name: string) => `The storage class ${name} does not allow expansion.`, driver: (name: string) => `The driver of the storage class ${name} does not support snapshots.`, absent: () => 'The snapshot controller is not installed.', unbound: () => 'The claim is not bound to a volume.', leaving: () => 'The claim is being deleted, so this is not possible.', shared: () => 'Only volumes of the type local-path, which are on the disk of one node, can be moved.', alone: () => 'The cluster has no other node that is available.', moving: () => 'The claim is being moved.',
            unknown: (name: string) => `The cluster has no snapshot class (VolumeSnapshotClass) for the storage class ${name}.`, administrator: (name: string) => `The cluster has no snapshot class for the storage class ${name} yet: an administrator has to take the first snapshot.`
        } as Record<Barrier, (storageClass: string) => string>,
        onlyOne: (name: string) => `The storage class ${name} keeps the data on one node and cannot serve several.`, noClass: 'The cluster has no default storage class: a claim that names none waits for ever.', later: 'The volume is made when a pod uses the claim for the first time. Until then it is pending.'
    },
    removal: {
        title: (kind: string, name: string) => `Delete ${kind ? `${kind} ` : ''}${name}`, titleAll: (kind: string, count: number) => `Delete ${count} ${kind === 'Workloads' ? 'workloads' : kind.endsWith('routes') ? kind : `${kind}${kind.endsWith('s') ? 'es' : 's'}`}`, list: 'What is deleted', typeCount: (count: string) => `Enter the number ${count} to confirm`,
        done: (name: string) => `${name} was deleted`, doneAll: (count: number) => `${count} resources were deleted`, plain: 'This cannot be undone.', custom: 'This cannot be undone. The operator in charge may also delete the pods, the volume claims and the data it has created for it.', workloads: 'The selected workloads and their pods are deleted. This cannot be undone.',
        kinds: {Service: 'Service', HTTPRoute: 'HTTP route', GRPCRoute: 'gRPC route', TLSRoute: 'TLS route', TCPRoute: 'TCP route', UDPRoute: 'UDP route', Ingress: 'Ingress', Gateway: 'Gateway', HorizontalPodAutoscaler: 'autoscaler', NetworkPolicy: 'network policy', VolumeSnapshot: 'volume snapshot', PersistentVolumeClaim: 'volume claim', Pod: 'pod', Namespace: 'namespace', StorageClass: 'StorageClass', PersistentVolume: 'volume', CustomResourceDefinition: 'CustomResourceDefinition'} as Record<string, string>,
        instances: (count: number) => count === 0 ? 'no objects of this kind' : count === 1 ? 'deletes 1 object of this kind as well' : `deletes ${count} objects of this kind as well`,
        text: {
            Service: 'This cannot be undone. Access by its name or address ends at once, and the routes and Ingresses that lead to it stop working.', HTTPRoute: 'This cannot be undone. Access from outside by its hosts and paths ends at once.', GRPCRoute: 'This cannot be undone. Access from outside by this route ends at once.', TLSRoute: 'This cannot be undone. Access from outside by this route ends at once.', TCPRoute: 'This cannot be undone. Access from outside by this route ends at once.', UDPRoute: 'This cannot be undone. Access from outside by this route ends at once.', Gateway: 'This cannot be undone. All routes through this Gateway stop working, and its host and certificate settings are deleted.', Ingress: 'This cannot be undone. Access from outside by its hosts and paths ends at once.', HorizontalPodAutoscaler: 'The number of replicas stays as it is and is no longer adjusted.',
            ConfigMap: 'This cannot be undone. Pods that refer to it will not start when they are made anew.', Secret: 'This cannot be undone. Pods that refer to it will not start when they are made anew.',
            PersistentVolumeClaim: 'The data may be lost for good: a storage class with the reclaim policy Delete deletes it too. A claim in use is deleted once its pods have stopped.',
            Namespace: 'Everything in the namespace is deleted with it: workloads, Services, configuration and volume claims. This cannot be undone.', StorageClass: 'Volumes that exist are not affected. New claims of this class get no volume.',
            PersistentVolume: 'This cannot be undone, and the data on the volume may be lost. A volume in use is deleted once it is released.', CustomResourceDefinition: 'All objects of this kind are deleted in every namespace. This cannot be undone. What depends on them may stop working.',
            Pod: 'Pods of a workload are made anew, others are not. The data in the containers and in temporary directories is lost, and requests in progress may fail.'
        } as Record<string, string>
    },
    logs: {
        which: 'Select pods', all: (count: number) => count === 1 ? '1 pod' : `All ${count} pods`, container: 'Container', previous: 'Previous run', find: 'Search the log', before: 'Previous match', next: 'Next match', only: 'Matching lines only',
        pause: 'Pause', follow: 'Follow', times: 'Timestamps', wrap: 'Wrap lines', larger: 'Maximize', smaller: 'Restore', earlier: 'Load earlier lines', begin: 'Start of the log',
        fresh: (count: number) => count === 1 ? '1 new line' : `${count} new lines`, toEnd: 'Jump to latest', none: 'No log output', silent: 'no output at the moment',
        limit: (count: number) => `Only the last ${count} lines are kept here. Download the log for all of it`,
        some: (shown: number, of: number) => `Following ${shown} of ${of} pods, the maximum at one time`,
        save: 'Download displayed lines', saveNote: 'Saves the lines shown here as a file', download: 'Download full log', downloadOf: (name: string) => `Download the full log of ${name}`
    },
    terminal: {
        title: 'Terminal', of: (name: string) => `Terminal of ${name}`, opening: 'Connecting', open: 'Connected', follows: 'Following', left: 'The password was not confirmed, so the terminal was not opened', exited: (code: number) => `The session has ended with exit code ${code}`,
        noShell: 'The image contains no shell, so no terminal can be opened', gone: 'The container is no longer running', unreachable: 'The node cannot be reached', failed: 'The terminal could not be started', lost: 'The connection was lost', again: 'Reconnect', paste: 'Paste', alone: 'Open in a new window', keys: 'Extra keys',
        serial: 'Serial log', serialText: 'The latest output of the serial line of this machine. It stays available when Kubernetes or the network is down, and is cleared at each start of the machine.', shellText: (user: string) => `You are signed in to the node as ${user} and can use sudo. Opening and closing a terminal is recorded in the audit log.`, start: 'Open a terminal',
        which: 'Select a container', none: 'No container is running', noneText: 'A terminal can only be opened in a running container.'
    },
    usage: {
        title: 'Usage over time', note: 'Recorded every 30 s and kept for 6 hours. Cleared when K3Nest restarts.', none: 'No history yet', unmeasured: 'Not measured', cpu: 'CPU', memory: 'Memory', request: 'Request', limit: 'Limit', capacity: 'Capacity',
        summary: (label: string, span: string, low: string, high: string, now: string) => `${label}, last ${span}: lowest ${low}, highest ${high}, now ${now}`
    },
    pod: {
        find: 'Filter by name, node or IP', detail: (name: string) => `Details of pod ${name}`, choose: 'Select a pod', page: 'Open on its own page', events: 'Related events', allEvents: 'Show all events', node: 'Node', ip: 'Pod IP', phase: 'Status', qos: 'QoS class', account: 'Service account', started: 'Started', owner: 'Workload',
        phases: {Pending: 'Pending', Running: 'Running', Succeeded: 'Succeeded', Failed: 'Failed', Unknown: 'Unknown'} as Record<string, string>, leaving: 'Terminating',
        running: 'Running', waiting: 'Waiting', ended: 'Terminated', notReady: 'Not ready', code: (code: number) => `exit code ${code}`, before: 'Last termination',
        containersReady: (ready: number, total: number) => `${ready}/${total} containers ready`, usage: 'Current usage', cpu: 'CPU', memory: 'Memory', settings: 'Configuration', previous: 'Previous run',
        remove: 'Delete pod', removeOf: (name: string) => `Delete pod ${name}`, removeGo: 'Delete',
        removeText: {again: (owner: string) => `This pod is managed by ${owner}. A new pod is created automatically once it is deleted.`, job: (owner: string) => `This pod is managed by ${owner}. A new pod is created if the job has not finished.`, never: 'This pod is not managed by any workload. It is not created again once it is deleted.'},
        removeNote: 'The data in the containers and in temporary directories is lost, and requests in progress may be interrupted.', removed: 'Deletion requested'
    },
    lists: {
        select: {
            title: 'Selectors', label: 'Label selector', field: 'Field selector', go: 'Apply', clear: (name: string) => `Clear: ${name}`, by: (label: string) => `Show only what has the label ${label}`, all: (count: number) => `Show all ${count} labels`, note: 'Choose a label to list only what has it.',
            none: 'Nothing matches', noneText: 'Check the label selector and the field selector.'
        },
        reading: 'Loading', readingMany: (count: number) => `Loading, ${count} so far`, filter: 'Filter by any column', count: (count: number) => `${count}`, name: 'Name', age: 'Age',
        none: (kind: string) => `No ${kind}`, noneText: 'This namespace has no resources of this type.', noOthers: 'No workloads of other kinds', noOthersText: 'Custom resources whose operator manages pods directly, such as a CloudNativePG Cluster, and standalone pods appear here.', noneAll: 'The cluster has no resources of this type.',
        columns: {} as Record<string, string>,
        kinds: 'Resource types', added: 'Custom resources', definitions: 'CustomResourceDefinitions', ofCluster: 'Cluster-scoped', ofNamespaces: 'Namespaced', allKinds: (count: number) => `${count} resource types in this cluster`,
        owner: 'Workload', image: 'Image', node: 'Node', wanted: 'Desired', serving: 'Ready', readyContainers: 'Ready', address: 'IP', description: 'Description', restarts: 'Restarts', layer: 'Layer', state: 'State',
        acts: 'Actions', chooseAll: 'Select all', chosen: (count: number) => `${count} selected`, unchoose: 'Clear selection', events: {all: 'All', warnings: 'Warnings', last: 'Last seen', object: 'Object', what: 'Message', count: 'Count', none: 'No events in the last hour', noneText: 'Kubernetes keeps events for one hour by default.'}
    },
    object: {
        about: 'About', data: 'Data', events: 'Events', yaml: 'YAML', made: 'Created', labels: 'Labels', annotations: 'Annotations', namespace: 'Namespace', kind: 'Kind', conditions: 'Conditions', containers: 'Containers',
        none: 'none', empty: 'No data', copy: 'Copy', copied: 'Copied', find: 'Find', managed: 'Show managedFields', noManaged: 'Hide managedFields', binary: (size: string) => `Binary, ${size}`,
        secretText: 'Values are hidden by default. Each time they are shown is recorded in the audit log.', reveal: 'Show values', hide: 'Hide', hidden: 'hidden', keys: (count: number) => s(count, 'key'), revealText: (span: string) => `Hidden again in ${span}`,
        changed: 'The object has changed since it was read', again: 'Reload', gone: 'The object no longer exists',
        command: 'Command', args: 'Arguments', ports: 'Ports', requests: 'Requests', limits: 'Limits', environment: 'Environment', mounts: 'Mounts', from: (what: string) => `from ${what}`, pull: 'Pull policy', pod: 'Per pod'
    },
    broken: {title: 'This part could not be shown', chunk: 'Part of the page could not be loaded. K3Nest may have been updated, or the connection was lost.', again: 'Retry', reload: 'Reload the page'},
    sign: {
        name: 'User name', password: 'Password', go: 'Sign in', busy: 'Signing in', show: 'Show the password', hide: 'Hide the password', capsLock: 'Caps Lock is on',
        none: 'No administrator has been appointed. See the K3Nest log for instructions.',
        broken: 'The accounts cannot be read. See the K3Nest log for instructions.',
        ended: 'Your session has ended', endedText: (name: string) => `Sign in again as ${name} to continue. Signing in with another account returns to the start page.`,
        plain: 'This connection is not encrypted. Others on the same network may intercept the password.',
        waiting: 'K3Nest does not respond', waitingText: 'Retrying automatically every few seconds.'
    },
    enter: {
        title: 'One-time link', looking: 'Verifying the link', without: 'Open this page with a one-time link', withoutText: 'The K3Nest log explains how to create one.', expires: (time: string) => `This link works once and is valid until ${time}.`,
        none: 'No administrator has been appointed. Sign in for an emergency, and appoint one under "Users and permissions".', password: 'Reset the password', passwordGo: 'Set and sign in', whose: 'Administrator',
        emergency: 'Emergency sign-in', emergencyText: 'Signs in as administrator for one hour without an account, for when no account can sign in. This is recorded in the audit log.', emergencyGo: 'Emergency sign-in', or: 'or',
        toSignIn: 'Go to sign-in'
    },
    password: {
        next: 'New password', again: 'Confirm new password', differ: 'The passwords do not match', rule: 'At least 15 characters. A phrase of several words is recommended', current: 'Current password',
        change: 'Change password', changed: 'The password is changed. Your other sessions have ended', own: 'Set a new password', ownText: 'The current password was set for you, or is the first one of K3Nest. Change it to continue.',
        confirm: 'Password', confirmText: 'This action requires your password.', confirmNote: 'Not required again for 10 minutes', confirmGo: 'Continue'
    },
    ends: {
        emergency: 'Emergency session', left: (span: string) => `${span} left`, end: 'End session',
        idle: (span: string) => `No recent activity: the session ends in ${span}`, stay: 'Stay signed in',
        whole: (span: string) => `The session expires in ${span}. You will need to sign in again`,
        outdated: 'K3Nest has been updated', reload: 'Reload the page'
    }
}

export type Messages = typeof en
