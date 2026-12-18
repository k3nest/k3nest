import type {KubeObject} from './types.js'

const USUAL_CLASS: string = 'ingressclass.kubernetes.io/is-default-class'

/**
 * Whether it is the class of an Ingress that names none
 */
export const isDefaultIngressClass = ({metadata}: KubeObject): boolean => metadata.annotations?.[USUAL_CLASS] === 'true'
