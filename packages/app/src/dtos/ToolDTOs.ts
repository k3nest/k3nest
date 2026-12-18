import {DTO} from 'lakutata'
import {Expect} from 'lakutata/decorator/dto'

//The descriptions are read by an AI. It may send a number or a truth value as text, so those are not strict

const NAME: RegExp = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/

const namespace = (): ReturnType<typeof DTO.String> => DTO.String().pattern(NAME).description('The namespace')

const path = (): ReturnType<typeof DTO.String> => DTO.String().max(2000).pattern(/^\/(api|apis|version|openapi)(\/|$)/)

const dryRun = (): ReturnType<typeof DTO.Boolean> => DTO.Boolean().strict(false).default(false).description('true: only try it, nothing is changed. Do this first when you are not sure')

export class KubeReadDTO extends DTO {
    @Expect(path().required().description('A path of the Kubernetes API without a query: a list such as /apis/apps/v1/namespaces/shop/deployments or /api/v1/nodes, one object such as /api/v1/namespaces/shop/pods/web-1, or /apis and /apis/apps/v1 for the kinds there are. Secrets are listed by namespace, and their values are hidden'))
    public path: string

    @Expect(DTO.String().max(1000).optional().description('For a list: app=web,tier!=db'))
    public labelSelector?: string

    @Expect(DTO.String().max(1000).optional().description('For a list: status.phase=Failed, or for events involvedObject.name=web-1'))
    public fieldSelector?: string

    @Expect(DTO.Number().strict(false).integer().min(1).max(1000).default(200).description('For a list: how many at most'))
    public limit: number

    @Expect(DTO.String().valid('auto', 'table', 'yaml').default('auto').description('auto: a list as a table as kubectl prints it, one object as YAML. yaml: also a list whole, which is long'))
    public as: 'auto' | 'table' | 'yaml'
}

export class KubeApplyDTO extends DTO {
    @Expect(DTO.String().max(300000).required().description('One or more objects as YAML, with --- between them. Each says its apiVersion, kind, name and namespace'))
    public yaml: string

    @Expect(DTO.Boolean().strict(false).default(false).description('true: also overwrite fields that something else manages, such as Helm or an autoscaler. Only after it was refused with a conflict, and when that is what the person wants'))
    public force: boolean

    @Expect(dryRun())
    public dryRun: boolean
}

export class KubePatchDTO extends DTO {
    @Expect(path().required().description('The path of one object, such as /apis/apps/v1/namespaces/shop/deployments/web, or of its subresource scale'))
    public path: string

    @Expect(DTO.String().max(200000).required().description('The patch as JSON. To restart a workload, set the annotation kubectl.kubernetes.io/restartedAt of spec.template.metadata to the time now'))
    public patch: string

    @Expect(DTO.String().valid('strategic', 'merge', 'json').default('strategic').description('strategic: lists such as containers are merged by name (not for custom resources). merge: lists are replaced. json: a list of operations'))
    public type: 'strategic' | 'merge' | 'json'

    @Expect(dryRun())
    public dryRun: boolean
}

export class KubeDeleteDTO extends DTO {
    @Expect(path().required().description('The path of one object'))
    public path: string

    @Expect(dryRun())
    public dryRun: boolean
}

export class PodDTO extends DTO {
    @Expect(namespace().required())
    public namespace: string

    @Expect(DTO.String().pattern(NAME).required().description('The name of the pod'))
    public pod: string

    @Expect(DTO.String().pattern(NAME).optional().description('The container, where the pod has several'))
    public container?: string
}

export class PodLogsDTO extends PodDTO {
    @Expect(DTO.Boolean().strict(false).default(false).description('true: of the container before its last restart, which says why it ended'))
    public previous: boolean

    @Expect(DTO.Number().strict(false).integer().min(1).max(5000).default(200).description('How many of the last lines'))
    public lines: number

    @Expect(DTO.Number().strict(false).integer().min(1).optional().description('Only the last so many seconds'))
    public sinceSeconds?: number

    @Expect(DTO.String().max(200).optional().description('Only lines with this text, whatever its case. It is looked for in the last lines'))
    public contains?: string
}

export class PodExecDTO extends PodDTO {
    @Expect(DTO.Array(DTO.String().max(8000).allow('')).min(1).max(100).required().description('The command and its arguments, one each. For a shell: ["sh", "-c", "ls /data | head"]. There is no input and no terminal'))
    public command: string[]

    @Expect(DTO.Number().strict(false).integer().min(1).max(90).default(30).description('How long to wait for its end. It goes on in the container after that'))
    public seconds: number
}

export class NamespaceStatusDTO extends DTO {
    @Expect(namespace().required())
    public namespace: string
}

export class UsageToolDTO extends DTO {
    @Expect(namespace().optional().description('The pods of this namespace. Without it: the nodes'))
    public namespace?: string
}

export class NodeToolDTO extends DTO {
    @Expect(DTO.String().pattern(NAME).required().description('The name of the node'))
    public name: string
}

export class OperationToolDTO extends DTO {
    @Expect(DTO.String().pattern(/^[a-z0-9]{8,16}$/).required().description('The id of the operation'))
    public id: string
}
