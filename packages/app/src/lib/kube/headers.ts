import {type Identity, operatorsOf, ROLE_GROUPS} from 'shared/access'
import {SYSTEM_NAMESPACES} from 'shared/credentials'
import {GatewayException} from '../../exceptions/GatewayException.js'

/**
 * In front of every name k3nest gives to Kubernetes: somebody called system:admin in the directory must not become that
 * one, nor a group system:masters
 */
const PREFIX: string = 'k3nest:'

/**
 * Who a request to Kubernetes is made for, as Kubernetes will know the person
 */
export interface Person {
    user: string
    uid?: string
    groups: readonly string[]
}

/**
 * Somebody who is signed in, as Kubernetes will know the person: in the group of the role, and as an operator in one for each
 * namespace that was given. Those mean nothing but where a binding of k3nest names them
 * @param identity
 */
export function personOf(identity: Identity): Person {
    return {user: `${PREFIX}${identity.name.normalize('NFC')}`, uid: identity.id, groups: [ROLE_GROUPS[identity.role], ...identity.role === 'operator' ? identity.namespaces.filter((name: string): boolean => !SYSTEM_NAMESPACES.includes(name)).map(operatorsOf) : []]}
}

/**
 * The bytes of a text in UTF-8, as Node.js takes them in a header. Kubernetes reads them as they are
 */
function headerValue(text: string): string {
    // eslint-disable-next-line no-control-regex
    if (!text.trim() || text !== text.trim() || text.length > 256 || /[\u0000-\u001f\u007f]/.test(text)) throw new GatewayException('E_KUBE_DENIED', 'This name cannot be given to Kubernetes')
    return Buffer.from(text, 'utf8').toString('latin1')
}

/**
 * The headers that make a request one of a person: the only place they are written. Each group has a header of its own.
 * Joined in one, they would be one group with a strange name, and without a user the request would be the one of the
 * gateway itself: neither gives an error
 * @param person
 */
export function impersonation(person: Person): Record<string, string | string[]> {
    for (const name of [person.user, ...person.groups]) if (!name.startsWith(PREFIX) || name === PREFIX) throw new TypeError('Only names of k3nest are given to Kubernetes')
    if (!person.groups.length) throw new TypeError('A person without a role has no access to Kubernetes')
    return {
        'Impersonate-User': headerValue(person.user),
        'Impersonate-Group': person.groups.map(headerValue),
        ...(person.uid ? {'Impersonate-Uid': headerValue(person.uid)} : {})
    }
}
