/**
 * Judges the state of the cluster from the objects of Kubernetes, and makes the pages of it. Pure functions: they change
 * nothing, ask nobody, and give the same for the same objects and the same time, whatever the order of the objects.
 *
 * Who keeps only a part of each pod must keep all that is read here:
 *  metadata: name, namespace, uid, labels, ownerReferences, creationTimestamp, deletionTimestamp
 *  spec: nodeName, restartPolicy, volumes (persistentVolumeClaim), and of containers and initContainers the name, image,
 *   resources.limits.memory, startupProbe and restartPolicy
 *  status: phase, reason, message, startTime, conditions, containerStatuses, initContainerStatuses
 * Without the conditions every pod looks as if it were not ready
 */
export * from './types.js'
export {CHECK_NAMESPACE, namespaceOverview, clusterOverview, type ClusterOptions, type OverviewOptions} from './overview.js'
export {isPast, REASONS, reasonInfo, type Judgement, type ReasonCode, type ReasonInfo} from './reasons.js'
export {surroundings, type Surroundings} from './surroundings.js'
export {judgePod, podView} from './pods.js'
export {dutiesOf, judgeNode} from './nodes.js'
export {judgeClaim} from './claims.js'
export {belongings, judgeWorkload, tagOf, type Belongings, type JudgedWorkload} from './views.js'
export {workloadOf} from './workloads.js'
export {nextRun} from './cron.js'
export {quantityOf} from './kube.js'
export {groupsOf, isInstance, membersOf, NO_APPLICATION, type Running} from './grouping.js'
export {makerOf, type Maker} from './instances.js'
export {columnOf, DEFAULT_LAYER, DESCRIPTION, layerOf, layoutOf, LAYER_LABEL, LAYERS, LAYOUT_HOME, LAYOUT_KEY, LAYOUT_NAME, usualColumn, type Layer} from './layers.js'
export {endpointsView, type EndpointsView, type EndpointView} from './endpoints.js'
export {isDefaultIngressClass} from './classes.js'
export {judgeClass, judgeParents} from './entries.js'
export {allowsFrom, gatewayView, isOpen, routesThrough, takesHost, takesKind, takesSecurely, type GatewayState, type GatewayView, type ListenerView, type SecretName} from './gateways.js'
export {controllerOfClass, isCutOff, MIDDLEWARES, middlewaresOf, REDIRECTOR, redirectorOf, REDIRECTS, redirectsFor, refOfRedirector, TRAEFIK_CONTROLLER} from './redirects.js'
export {isMoot, reasonOfWarning} from './warnings.js'
