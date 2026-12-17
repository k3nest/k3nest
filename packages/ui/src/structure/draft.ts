import type {MachineOrder, NodeRole, NodeView, StructureChange} from 'shared'

/**
 * The size of a virtual machine. The memory in MiB, the disk in GiB
 */
export interface Size {
    cpus: number
    memory: number
    disk: number
}

/**
 * One change a person has put together on the page and not ordered yet. Its id is that of the node it is about, or one of its
 * own for a node that is not there yet. What enters a machine is kept in the memory of the page only
 */
export type Draft = { id: string } & (
    | { do: 'add', role: NodeRole, size: Size, lan?: string }
    | { do: 'join', machine: MachineOrder }
    | { do: 'role', role: NodeRole }
    | { do: 'resize', size: Size }
    | { do: 'remove' }
)

/**
 * A card on the page: a node as it is, as it will be, or both
 */
export interface Piece {
    id: string
    /**
     * The one it has once everything is done
     */
    role: NodeRole
    /**
     * Which of the new virtual machines it is, where there are several
     */
    number?: number
    node?: NodeView
    draft?: Draft
    /**
     * It closes: the node has just gone
     */
    closing?: boolean
}

export const gibibytesOf = (disk: string): number => {
    const [, value, unit] = /^(\d+)([MGT])/.exec(disk) ?? ['', '20', 'G']
    return Math.round(Number(value) * {M: 1 / 1024, G: 1, T: 1024}[unit as 'M' | 'G' | 'T'])
}

export const sizeOf = ({machine}: NodeView): Size | undefined => machine ? {cpus: machine.cpus, memory: machine.memory, disk: gibibytesOf(machine.disk)} : undefined

export const isNew = (draft: Draft | undefined): boolean => draft?.do === 'add' || draft?.do === 'join'

const roleOfDraft = (draft: Draft): NodeRole | undefined => draft.do === 'join' ? draft.machine.role : draft.do === 'add' || draft.do === 'role' ? draft.role : undefined

/**
 * The cards, in the order of their names: the nodes that are there, then the new ones
 */
export function piecesOf(nodes: readonly NodeView[], drafts: readonly Draft[]): Piece[] {
    const there: Piece[] = nodes.map((node: NodeView): Piece => {
        const draft: Draft | undefined = drafts.find(({id}: Draft) => id === node.name)
        return {id: node.name, node, role: draft && roleOfDraft(draft) || node.role, ...draft ? {draft} : {}}
    })
    const machines: Draft[] = drafts.filter((draft: Draft) => draft.do === 'add')
    return [
        ...there.toSorted((one: Piece, other: Piece) => one.id.localeCompare(other.id, undefined, {numeric: true})),
        ...drafts.filter(isNew).map((draft: Draft): Piece => ({id: draft.id, role: roleOfDraft(draft)!, draft, ...draft.do === 'add' && machines.length > 1 ? {number: machines.indexOf(draft) + 1} : {}}))
    ]
}

/**
 * The drafts without those that mean nothing any more: the node has gone, or has what was wanted
 */
export function settled(drafts: readonly Draft[], nodes: readonly NodeView[]): Draft[] {
    return drafts.filter((draft: Draft) => {
        if (isNew(draft)) return true
        const node: NodeView | undefined = nodes.find(({name}: NodeView) => name === draft.id)
        if (!node) return false
        if (draft.do === 'role') return node.role !== draft.role
        const size: Size | undefined = sizeOf(node)
        return draft.do !== 'resize' || !!size && (size.cpus !== draft.size.cpus || size.memory !== draft.size.memory || size.disk !== draft.size.disk)
    })
}

/**
 * The nodes something is being done with now: what is planned for them waits until that is over
 */
export function busyOf(drafts: readonly Draft[], nodes: readonly NodeView[]): string[] {
    return drafts.map(({id}: Draft) => id).filter((id: string) => !!nodes.find(({name}: NodeView) => name === id)?.operation)
}

/**
 * Give a node another role. One that is to be removed stays then, and one that gets back what it has is not changed
 */
export function withRole(drafts: readonly Draft[], id: string, role: NodeRole, nodes: readonly NodeView[]): Draft[] {
    const draft: Draft | undefined = drafts.find((each: Draft) => each.id === id)
    if (draft?.do === 'add') return drafts.map((each: Draft) => each === draft ? {...draft, role} : each)
    if (draft?.do === 'join') return drafts.map((each: Draft) => each === draft ? {...draft, machine: {...draft.machine, role}} : each)
    return settled([...drafts.filter((each: Draft) => each.id !== id), {id, do: 'role', role}], nodes)
}

const put = (drafts: readonly Draft[], draft: Draft): Draft[] => [...drafts.filter(({id}: Draft) => id !== draft.id), draft]

/**
 * Give a virtual machine another size, whether it is there already or not
 */
export function withSize(drafts: readonly Draft[], id: string, size: Size, nodes: readonly NodeView[]): Draft[] {
    const draft: Draft | undefined = drafts.find((each: Draft) => each.id === id)
    if (draft?.do === 'add') return drafts.map((each: Draft) => each === draft ? {...draft, size} : each)
    return settled(put(drafts, {id, do: 'resize', size}), nodes)
}

/**
 * Take a node away, or one that was only meant to be added
 */
export function without(drafts: readonly Draft[], id: string): Draft[] {
    return isNew(drafts.find((each: Draft) => each.id === id)) ? undone(drafts, id) : put(drafts, {id, do: 'remove'})
}

export const undone = (drafts: readonly Draft[], id: string): Draft[] => drafts.filter((each: Draft) => each.id !== id)

/**
 * The changes as the supervisor takes them. New virtual machines that are alike are one change
 */
export function changesOf(drafts: readonly Draft[]): StructureChange[] {
    const changes: StructureChange[] = []
    for (const draft of drafts) {
        if (draft.do === 'join') changes.push({do: 'join', machine: draft.machine})
        else if (draft.do === 'role') changes.push({do: 'role', node: draft.id, role: draft.role})
        else if (draft.do === 'remove') changes.push({do: 'remove', node: draft.id})
        else {
            const {cpus, memory, disk} = draft.size
            const size = {cpus, memory, disk: `${disk}G`}
            if (draft.do === 'resize') changes.push({do: 'resize', node: draft.id, ...size})
            else {
                //One with an address of its own is like no other
                const like = draft.lan ? undefined : changes.find((change: StructureChange) => change.do === 'add' && !change.lan && change.role === draft.role && change.cpus === cpus && change.memory === memory && change.disk === size.disk)
                if (like?.do === 'add') like.count++
                else changes.push({do: 'add', role: draft.role, count: 1, ...size, ...draft.lan ? {lan: draft.lan} : {}})
            }
        }
    }
    return changes
}
