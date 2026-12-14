import {type Permission, PERMISSIONS} from 'shared/access'

/**
 * Everything an HTTP action can ask for: a permission; signedIn, for what concerns the person alone; public. An action that
 * asks for nothing is refused to everybody
 */
export type Requirement = Permission | 'signedIn' | 'public'

/**
 * The options of an action that asks for something: @POST('/api/nodes', NodeDTO, requires('nodes.add'))
 * @param requirement
 */
export function requires(requirement: Requirement): { groups: string[] } {
    return {groups: [requirement]}
}

/**
 * The groups the entrypoint knows: an action with another one stops the launch
 */
export const REQUIREMENTS: Readonly<Record<Requirement, string>> = {
    ...Object.fromEntries((Object.keys(PERMISSIONS) as Permission[]).map((permission: Permission): [Permission, string] => [permission, permission])) as Record<Permission, string>,
    signedIn: 'Signed in',
    public: 'Public'
}

/**
 * The choices that lead on, to what the operation does. The others lead back to how it was
 */
export const FORWARD: ReadonlySet<string> = new Set(['continue', 'retry', 'force'])
