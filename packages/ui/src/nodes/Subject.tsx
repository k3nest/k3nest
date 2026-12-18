import type {Operation} from 'shared'
import {keyOfKind, KINDS} from '../data/kinds'
import {Link} from '../lib/Link'
import {nodeHref, objectHref} from '../shell/nav'

/**
 * What an operation is about, where there is no room for a link
 */
export const subjectOf = ({node, claim}: Operation): string => claim ? claim.name : node ?? ''

/**
 * What an operation is about: a node, or a claim and the node its data goes to
 */
export function Subject({operation: {node, claim}}: { operation: Operation }) {
    if (claim) return <><Link href={objectHref(keyOfKind(KINDS.claims), claim.namespace, claim.name)}>{claim.name}</Link> <span>{node} → {claim.to}</span></>
    return node ? <Link href={nodeHref(node)}>{node}</Link> : null
}
