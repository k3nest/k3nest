const s = (count: number, one: string, many: string = `${one}s`): string => `${count} ${count === 1 ? one : many}`

/**
 * Everything the UI says in English. This catalogue gives the type: a text missing in another language does not compile
 */
export const en = {
    mark: {failed: 'Failed', warning: 'Look', unknown: 'Unknown', progress: 'In progress', ok: 'Healthy', idle: 'Stopped'},
    kind: {Deployment: 'Deployment', StatefulSet: 'StatefulSet', DaemonSet: 'DaemonSet', CronJob: 'CronJob', Job: 'Job'},
    kindShort: {Deployment: 'Deployments', StatefulSet: 'Stateful', DaemonSet: 'Daemons', CronJob: 'Cron jobs', Job: 'Jobs'},
    layer: {gateway: 'Gateway', web: 'Web', service: 'Services', middleware: 'Middleware', persistence: 'Data', monitoring: 'Monitoring', cloud: 'Outside', task: 'Jobs', other: 'No layer'},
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
        change: 'Change', create: 'New', logs: 'Logs', rollback: 'Roll back', restart: 'Restart', events: 'Events', node: 'Node', storage: 'Storage', open: 'Open', more: 'More', close: 'Close', cancel: 'Cancel', done: 'Done',
        less: 'Show fewer', copyName: 'Copy name', image: 'Change image', scale: 'Scale', start: 'Start', layer: 'Move to layer',
        logsOf: (name: string) => `Logs of ${name}`,
        moreOf: (name: string) => `More for ${name}`
    },
    later: {
        actions: 'In a later version',
        create: 'Creating comes in a later version. Until then: kubectl, with the file under Access',
        short: 'Later'
    },
    place: {
        overview: 'Overview', workloads: 'Workloads', pods: 'Pods', services: 'Services and entries', config: 'Config', storage: 'Storage', events: 'Events', cluster: 'Cluster resources',
        nodes: 'Nodes', access: 'Access', activity: 'Activity', settings: 'Settings', resources: 'Resources', search: 'Search'
    },
    shell: {
        navigation: 'Navigation', cluster: 'Cluster', base: 'Base', hide: 'Hide the sidebar', show: 'Show the sidebar', account: 'Account and look', nobody: 'Not signed in', signOut: 'Sign out', skip: 'To the content',
        operation: 'Running operation'
    },
    link: {
        title: 'Connections', live: 'Live', lost: 'Not live', you: 'This browser', connected: 'Connected', allNodes: 'All ready', someNodes: 'Some need a look',
        browser: 'The connection to k3nest is lost', api: 'The API server does not answer',
        starting: 'The cluster is starting', stopping: 'k3nest is stopping, and the machines with it',
        rights: (names: string) => `Operators can still change what is in ${names}, although an administrator has closed it. k3nest goes on trying to take the right away.`, everywhere: 'some namespaces', stay: 'Other pages cannot be opened until it is back',
        polling: 'Every 10 s', pollingText: 'This browser opens no live connection to k3nest, so everything is read again every 10 seconds, and logs cannot be followed. Mostly the certificate is not trusted on this device, or too many pages are open.',
        doing: {preparing: 'Getting ready', files: 'Downloading the system image and k3s', network: 'Making the network of the nodes', starting: 'Powering the machines on', installing: 'Installing k3s', waiting: 'Waiting until the nodes are ready', running: 'The nodes run, the API server is still to come'},
        until: (time: string) => `data as of ${time}`,
        trying: (span: string) => span ? `reconnecting (${span})` : 'reconnecting',
        back: (span: string) => `Connected again, it was away for ${span}`,
        look: (node: string) => `Look at ${node}`
    },
    overview: {
        total: (count: number) => s(count, 'workload'),
        workloads: (count: number) => s(count, 'workload'),
        needy: (count: number) => count === 1 ? '1 thing needs attention' : `${count} things need attention`,
        needyShort: (count: number) => count === 1 ? '1 needs attention' : `${count} need attention`,
        moving: (count: number) => `${count} in progress`,
        allWell: 'all healthy',
        wellToo: (count: number) => `${count} healthy`,
        health: 'How the workloads are',
        cpu: 'CPU', memory: 'Memory',
        all: 'All', needing: 'Needs attention', jobs: 'Jobs',
        filter: 'Filter', filterHint: 'Name, image, node', clear: 'Clear the filter', nothingFits: 'Nothing fits the filter', view: 'Filter and view',
        grouping: 'Group by', density: 'Density', arrange: 'Arrange into layers…',
        elsewhere: (count: number) => count === 1 ? '1 other namespace needs attention:' : `${count} other namespaces need attention:`,
        others: (count: number) => `and ${count} more`,
        noApplication: 'No application', hasEntry: 'has an entry', hasService: 'has a Service',
        loading: 'Loading the workloads'
    },
    attention: {
        title: 'Needs attention', solved: 'Healthy again',
        fresh: (count: number) => s(count, 'new problem'),
        rest: (count: number) => `${count} more`,
        affects: (count: number) => `touches ${s(count, 'workload')}`,
        changed: (time: string) => `changed at ${time}, just before`
    },
    facts: {
        title: 'Around the workloads', entries: 'Entries', changes: 'Recent changes', warnings: 'Warnings', claims: 'Storage', quota: 'Limits', loose: 'Pods on their own', anyNode: 'any node',
        noEntries: 'Nothing can be reached from outside', noChanges: 'No rollout in the last 24 hours', noWarnings: 'None in the last hour', noClaims: 'No volume claims', noTls: 'Not encrypted',
        unused: 'not used',
        usedBy: (names: string) => `used by ${names}`
    },
    workload: {
        pods: 'Pods', about: 'About', image: 'Image', entry: 'Entry', service: 'Service', inside: 'Inside the cluster only', noService: 'None', changed: 'Last rollout', noPods: 'No pods',
        noNode: 'no node yet', raw: 'Original message', gone: 'There is no such workload', goneText: 'It may have been deleted, or it has another name by now.', back: 'To the overview',
        inspector: (name: string) => `Inspector: ${name}`,
        restarts: (count: number) => s(count, 'restart'),
        lastRun: (time: string) => `last run ${time}`,
        nextRun: (time: string) => `next ${time}`,
        paused: 'Rollouts paused',
        tab: {run: 'Now', config: 'Config', logs: 'Logs', events: 'Events', yaml: 'YAML'}
    },
    arrange: {
        title: 'Arrange into layers', text: 'These are guesses, from the images, the names and the entries. Change what does not fit. A layer is a label on the workload itself: nothing is restarted.',
        submit: (count: number) => `Put ${s(count, 'workload')} into layers`,
        because: {image: 'known image', name: 'its name', ingress: 'an Ingress leads to it', storage: 'keeps data', everyNode: 'on every node', otherwise: 'nothing else known'}
    },
    missing: {
        title: (names: string, why: string) => `Could not be read: ${names} (${why}). What is missing here is unknown, not empty`,
        of: {
            deployments: 'Deployments', statefulSets: 'StatefulSets', daemonSets: 'DaemonSets', cronJobs: 'CronJobs', jobs: 'Jobs', namespaces: 'namespaces', nodes: 'nodes', pods: 'pods', services: 'Services',
            ingresses: 'Ingresses', claims: 'volume claims', warnings: 'events', podMetrics: 'CPU and memory', quotas: 'quotas'
        }
    },
    namespaces: {
        all: 'All namespaces', title: 'Namespaces', find: 'Find a namespace', none: 'No such namespace', ofSystem: 'System', empty: 'empty',
        system: (count: number) => `System (${count})`,
        picker: (name: string) => `Namespace: ${name}. Choose another`,
        changed: (ago: string) => `changed ${ago}`
    },
    empty: {
        title: (name: string) => `Nothing runs in ${name} yet`,
        text: 'This namespace has no workloads. These will be the ways to make one:',
        image: 'From an image', imageNote: 'Name, image, port: a form', yaml: 'From YAML', yamlNote: 'Paste it, see what would change, apply', chart: 'A Helm chart', chartNote: 'From a repository or a file',
        noNamespace: (name: string) => `There is no namespace ${name}`,
        noNamespaceText: 'It may have been deleted since you were here last.'
    },
    lens: {
        title: 'Look through a node', off: 'Off', nest: 'The nodes of this container',
        here: (count: number) => `${s(count, 'workload')} here`,
        only: (count: number) => `${count} of them nowhere else`
    },
    palette: {title: 'Find anything', hint: 'Workload, namespace, node, page', found: 'Found', pages: 'Pages', actions: 'Actions', theme: 'Switch light and dark', none: (text: string) => `Nothing found for “${text}”`},
    keys: {title: 'Keys', palette: 'Find anything', filter: 'Filter this page', move: 'Move on the map', look: 'Look at a workload', open: 'Open its page', actions: 'Actions', close: 'Close, clear the filter', keys: 'This list'},
    node: {
        ready: 'Ready', cordoned: 'Takes no new pods', notReady: 'Not ready', silent: 'Does not answer', off: 'The machine has ended', working: 'Being set up', leaving: 'Being removed', failed: 'Setup failed',
        failedButReady: 'Setup failed, but it is in the cluster and takes pods', unfinished: 'Setup failed, not started', apiGone: 'Unknown, the machine runs', external: 'External machine', pressed: 'Ready, but look', asking: 'Waits for your decision', unknown: 'Not in the cluster', starting: 'Being started'
    },
    segment: {
        image: 'System image', files: 'k3s files', network: 'Network', prepare: 'Prepare', power: 'Power on', copy: 'Copy k3s', wait: 'Wait for server', install: 'Install', ready: 'Ready',
        move: 'Move pods', off: 'Power off', leave: 'Leave cluster', erase: 'Delete disk'
    },
    track: {
        limit: 'No way back from here', slow: 'slower than usual',
        usual: (span: string) => `usually ${span}`,
        step: (at: number, of: number, name: string) => `${at}/${of} ${name}`,
        label: (name: string, at: number, of: number) => `Step ${at} of ${of}: ${name}`
    },
    operation: {
        'node.add': 'Add node', 'node.remove': 'Remove node', 'node.rebuild': 'Rebuild node', 'node.drain': 'Move pods away', 'node.start': 'Start node', 'cluster.create': 'Create the cluster'
    },
    operationDone: {
        'node.add': 'is ready', 'node.remove': 'is removed', 'node.rebuild': 'is ready again', 'node.drain': 'is empty', 'node.start': 'runs again', 'cluster.create': 'The cluster is ready'
    },
    operationFailed: {
        'node.add': 'could not be set up', 'node.remove': 'could not be removed', 'node.rebuild': 'could not be rebuilt', 'node.drain': 'could not be emptied', 'node.start': 'could not be started', 'cluster.create': 'The cluster could not be created'
    },
    operationState: {queued: 'waiting its turn', running: 'running', waiting: 'waits for you', interrupted: 'interrupted', cancelling: 'cancelling', succeeded: 'done', failed: 'failed', cancelled: 'cancelled'},
    nodes: {
        unknown: 'k3nest has not told about its nodes yet', unknownText: 'They appear here as soon as it does.',
        add: 'Add node', server: 'server', agent: 'agent', cards: 'Cards', rows: 'Table', inside: 'Virtual machines of this container', outside: 'External machines',
        summary: (ready: number, total: number) => ready === total ? `${s(total, 'node')}, all ready` : `${s(total, 'node')}, ${ready} ready`,
        cpus: (count: number) => s(count, 'core'),
        pods: (count: number) => s(count, 'pod'),
        address: 'Address', version: 'k3s', disk: 'Disk', role: 'Role', state: 'State', name: 'Name', machine: 'Machine', used: 'Used',
        console: 'Serial console', terminal: 'Terminal', remove: 'Remove…', rebuild: 'Destroy and rebuild…', drain: 'Move pods away…', details: 'Details',
        stopped: (step: string) => `Stopped at “${step}”`,
        started: (time: string) => `started ${time}`,
        machineOn: 'the machine still runs, its disk is untouched', machineOff: 'the machine was not started',
        lastLines: 'The last lines of the k3s log', noRetry: 'Nothing is tried again by itself. You can:', lastLine: 'Last line of the console',
        carries: 'Workloads here', gone: 'There is no such node', goneText: 'It may have been removed. Its record is under Activity.', back: 'To the nodes', history: 'What was done with it',
        outsideLater: 'Machines in your network or in a cloud will be added here too, over SSH and your own headscale. In a later version.'
    },
    adding: {
        title: 'Add node', here: 'Virtual machine here', hereNote: 'k3nest makes it, runs it and can destroy it', outside: 'External machine', outsideNote: 'Over SSH, through your own headscale. Later',
        count: 'How many', cpus: 'Cores', memory: 'Memory', disk: 'Disk', more: 'more', fewer: 'less',
        left: 'The host after that', names: (names: string) => `New: ${names}`, version: (version: string) => `k3s ${version}, the same as the server`,
        thin: 'Disks grow as they fill, so their sizes may add up to more than there is.',
        short: 'The host has not enough memory for that', tight: 'Little memory is left for the host',
        submit: (count: number) => count === 1 ? 'Add 1 node' : `Add ${count} nodes`,
        free: (value: string) => `${value} free`
    },
    removing: {
        title: (name: string) => `Remove ${name}`,
        lost: 'Lost for good', moved: 'Moves elsewhere', note: 'Good to know', stuck: 'May get in the way', steps: 'Steps',
        type: (name: string) => `Type ${name} to confirm`,
        submit: (name: string) => `Remove ${name} and its disk`,
        ticks: (count: number) => count === 1 ? '1 loss is not accepted yet' : `${count} losses are not accepted yet`,
        typeFirst: (name: string) => `Type ${name} first`,
        wayBack: 'Until the disk is deleted it can be taken back', looking: 'Looking at what is on it', password: 'Type your password first'
    },
    rebuilding: {
        title: (name: string) => `Destroy and rebuild ${name}`,
        lossText: 'Its disk is deleted and a new machine is made with the same sizes and the same name.',
        text: 'It never joined the cluster, so nothing on it is in use. Its disk is deleted and a new machine is made with the same sizes.',
        submit: (name: string) => `Destroy and rebuild ${name}`
    },
    activity: {title: 'Activity', running: 'Running', past: 'Earlier', none: 'Nothing is running', noneText: 'What takes a while stands here while it runs, and stays as a record: adding and removing nodes, rebuilding, moving pods away.', by: (name: string) => `by ${name}`, supervisor: 'k3nest', command: 'the k3nest command', cancel: 'Take back', steps: 'Steps', log: 'Log', noLog: 'Nothing has been written down yet', stopped: 'It goes on only when you say how. Nothing happens by itself.',
        choice: {continue: 'Go on', retry: 'Try again', restore: 'Put it back', force: 'Force it', cancel: 'Take back'},
        restoreText: 'What was done so far is undone.', forceText: {WAIT_BUDGET: 'These pods are deleted all the same, whatever their budgets say.', WAIT_PODS: 'They are left behind, and end with the machine.', WAIT_NEW_LOSSES: 'This is lost for good.', other: 'It goes on without waiting any more.'}},
    settings: {
        look: 'Look', theme: 'Theme', system: 'System', light: 'Light', dark: 'Dark', language: 'Language', transparency: 'Transparency', transparencyNote: 'Bars and menus let the page shine through', keys: 'Single keys',
        keysNote: 'Such as / for the filter and ? for the list of keys', about: 'About k3nest', licences: 'Licences of what is inside', logo: 'The logo is a stand-in, the final one is not decided',
        users: 'Users and roles', usersNote: 'Who may sign in, and what each one may do', certificate: 'Certificate', certificateNote: 'How to make your devices trust this page', tailnet: 'Headscale and DERP', tailnetNote: 'Your own servers, for external machines'
    },
    pages: {
        soon: 'Not built yet',
        access: 'The kubeconfig of the cluster, the addresses it can be reached at, and the ports that are forwarded.',
        console: 'The serial console of the machine, also when k3s does not work.',
        gone: 'There is no such page', goneText: 'The address may be from another version of k3nest.',
        until: 'Until then the overview shows how things are, and kubectl does the rest.'
    },
    change: {
        restart: (name: string) => `Restart ${name}`, scale: (name: string) => `Scale ${name}`, start: (name: string) => `Start ${name}`, image: (name: string) => `Change the image of ${name}`,
        rollBack: (name: string) => `Roll back ${name}`, layer: (name: string) => `Layer of ${name}`,
        restartText: 'The pods are replaced one after the other, with the same configuration.', restartOne: 'There is only one: it may be away for a moment.',
        restartNodes: 'The pods are replaced one node after the other, with the same configuration.',
        replicas: 'Replicas', now: (count: number) => `now ${count}`, toZero: (count: number) => `It stops, and serves no more. k3nest remembers ${count} for the day you start it again.`,
        imageOf: (name: string) => `Image of ${name}`, imageText: 'The pods are replaced one after the other. The new image is pulled first.', init: 'runs before the others',
        versions: 'Version', version: (number: number) => `Version ${number}`, present: 'now', same: 'The pods would be the same', noVersions: 'Kubernetes keeps no earlier version of it',
        rollBackText: 'What changes in the pods. They are replaced one after the other.', nothing: 'none', more: (count: number) => `and ${count} more`,
        noLayer: 'None', layerText: 'A label on the workload itself. Nothing is restarted.',
        goRestart: 'Restart', goScale: (count: number) => `Scale to ${count}`, goStop: 'Stop it', goStart: (count: number) => `Start ${count}`, goImage: 'Change', goRollBack: (number: number) => `Back to version ${number}`, goLayer: 'Save',
        paused: 'Its rollouts are paused: this has no effect until they go on.',
        keeper: {helm: (name: string) => `The Helm release ${name} made it: the next upgrade sets this back.`, owner: (name: string) => `${name} looks after it, and may set this back at once.`, autoscaler: (name: string) => `The autoscaler ${name} sets the number, and will change it again.`},
        conflict: 'Somebody else changed this in the meantime. Nothing was written.', seen: 'You saw', found: 'Now it is', again: 'Start from what is there now',
        surplus: 'More would change than that. Something in the cluster adds it:', anyway: 'Do it anyway',
        sent: 'It is on its way', done: 'Done', failed: 'It does not work as it is', background: 'It goes on when you close this.',
        reading: 'Reading what is there now', layered: (count: number, of: number) => `${count} of ${of} written`, notLayered: (count: number) => `${count} could not be written:`, readOnly: 'Read only', readOnlyText: 'Your role may look at this namespace, not change it'
    },
    logs: {
        which: 'Which pods', all: (count: number) => count === 1 ? '1 pod' : `All ${count} pods`, container: 'Container', previous: 'Run before', find: 'Find in the lines', before: 'The one before', next: 'The next one', only: 'Only these',
        pause: 'Hold still', follow: 'Follow', times: 'Times', wrap: 'Wrap lines', larger: 'Whole window', smaller: 'Back to the page', earlier: 'Earlier lines', begin: 'This is where it begins',
        fresh: (count: number) => count === 1 ? '1 new line' : `${count} new lines`, toEnd: 'To the end', none: 'Nothing has been written yet', silent: 'writes nothing right now, it is looked at again',
        limit: (count: number) => `Only the last ${count} lines are kept here. The whole log can be saved as a file`,
        some: (shown: number, of: number) => `${shown} of ${of} pods, as no more can be followed at once`,
        save: 'Save what is here', saveNote: 'The lines in this window, as a file', download: 'Save the whole log', downloadOf: (name: string) => `Save the whole log of ${name}`
    },
    lists: {
        reading: 'Reading', readingMany: (count: number) => `Reading, ${count} so far`, filter: 'Any word in a line', count: (count: number) => `${count}`, name: 'Name', age: 'Age',
        none: (kind: string) => `There is no ${kind} here`, noneText: 'Nothing of this kind has been made in this namespace.', noneAll: 'Nothing of this kind has been made.',
        secretsApart: 'Secrets are listed one namespace at a time', secretsApartText: 'Choose a namespace at the top.',
        columns: {} as Record<string, string>,
        kinds: 'Kinds of objects', ofCluster: 'Of the whole cluster', ofNamespaces: 'In namespaces', allKinds: (count: number) => `${count} kinds in this cluster`,
        owner: 'Belongs to', image: 'Image', node: 'Node', ready: 'Ready', restarts: 'Restarts', layer: 'Layer', state: 'State',
        events: {all: 'All', warnings: 'Warnings', last: 'Last seen', object: 'Object', what: 'What', count: 'Times', none: 'Nothing has happened in the last hour', noneText: 'Kubernetes keeps events for an hour.'}
    },
    object: {
        about: 'About', data: 'Content', events: 'Events', yaml: 'YAML', made: 'Made', labels: 'Labels', annotations: 'Annotations', namespace: 'Namespace', kind: 'Kind', conditions: 'Conditions', containers: 'Containers',
        none: 'none', empty: 'It holds nothing', copy: 'Copy', copied: 'Copied', find: 'Find', managed: 'Show managedFields', noManaged: 'Hide managedFields', binary: (size: string) => `Binary, ${size}`,
        secretText: 'The values stay in the cluster until you ask for them. k3nest writes down who reads a Secret.', reveal: 'Show the values', hide: 'Hide them', hidden: 'hidden', keys: (count: number) => s(count, 'key'), revealText: (span: string) => `They are taken off this page in ${span}`,
        changed: 'It has changed since', again: 'Read it again', gone: 'It does not exist any more',
        command: 'Command', args: 'Arguments', ports: 'Ports', requests: 'Asks for', limits: 'At most', environment: 'Environment', mounts: 'Volumes', from: (what: string) => `from ${what}`, pull: 'Pull', pod: 'Every pod'
    },
    broken: {title: 'This part could not be shown', chunk: 'A part of the page could not be loaded. k3nest may have been updated, or cannot be reached.', again: 'Try again', reload: 'Load the page again'},
    sign: {
        title: 'Sign in', name: 'User name', password: 'Password', go: 'Sign in', busy: 'Signing in', show: 'Show the password', hide: 'Hide the password', capsLock: 'Caps Lock is on',
        forgotten: 'First time here, or password forgotten?',
        forgottenText: 'Make a one-time link on the machine that runs the container. It makes the first administrator, sets a new password, or lets you in for an emergency:',
        command: 'docker exec <container> k3nest admin link',
        none: 'There is no administrator yet',
        broken: 'The accounts cannot be read. A one-time link still lets you in',
        ended: 'Your session has ended', endedText: (name: string) => `The page is still here for ${name}. Somebody else starts with a new one.`,
        certificate: 'The browser warns about the certificate?',
        certificateText: 'k3nest makes its own certificates. Once this device trusts the authority of k3nest, the warning is gone, and live data works on an iPhone too.',
        certificateGet: 'Download ca.crt',
        plain: 'This connection is not encrypted. Others on the network could read the password.',
        waiting: 'k3nest does not answer', waitingText: 'It is asked again every few seconds.'
    },
    enter: {
        title: 'One-time link', looking: 'Looking at the link', without: 'This page needs a one-time link', expires: (time: string) => `It works once, until ${time}.`,
        create: 'Make the first administrator', createGo: 'Make and sign in', password: 'Set a new password', passwordGo: 'Set and sign in', whose: 'Administrator',
        emergency: 'Go in without an account', emergencyText: 'An hour as administrator, for when nobody can sign in. It is written to the audit log.', emergencyGo: 'Go in for an hour', or: 'or',
        toSignIn: 'To the sign-in'
    },
    password: {
        next: 'New password', again: 'New password again', differ: 'The two are not the same', rule: 'At least 15 characters. A few words are easier to remember than symbols', current: 'Present password',
        change: 'Change password', changed: 'The password is changed. Your other sessions have ended', own: 'Choose a password of your own', ownText: 'This one was given to you by somebody else.',
        confirm: 'Your password', confirmText: 'This needs your password once more.', confirmNote: 'Not asked again for 10 minutes', confirmGo: 'Go on'
    },
    ends: {
        emergency: 'Emergency session', left: (span: string) => `${span} left`, end: 'End it',
        idle: (span: string) => `You have not done anything for a while: the session ends in ${span}`, stay: 'Go on',
        whole: (span: string) => `The session ends in ${span}. Sign in again after that`,
        outdated: 'k3nest has been updated', reload: 'Load the page again'
    }
}

export type Messages = typeof en
