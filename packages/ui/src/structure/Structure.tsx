'use client'

import {useCallback, useEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {Cloud, Ellipsis, GripVertical, Link2, Plus, Server, SlidersHorizontal, Trash2, Undo2, Waypoints} from 'lucide-react'
import {Button} from 'react-aria-components/Button'
import {GridList, GridListItem} from 'react-aria-components/GridList'
import {isTextDropItem, useDragAndDrop} from 'react-aria-components/useDragAndDrop'
import type {NodeRole, NodeView, Operation, Permitted, StructureChange} from 'shared'
import {MARKS, type Mark} from 'shared/health'
import {outcomeOf} from 'shared/structure'
import type {NodeLoad, Snapshot} from '../data/model'
import {orders, useCanAdd, useNodes, useNodesKnown, useNodeStates, useOperations, usePermission, useReachable, useSnapshot, useStarting, useWanted} from '../data/store'
import {useOutside} from '../api/session'
import {useWords, type Words} from '../i18n'
import {setQuery, useQuery} from '../lib/address'
import {cx} from '../lib/cx'
import {useScreen} from '../lib/size'
import {Duties} from '../nodes/Duties'
import {usualDuties} from '../nodes/duty'
import {NodeCard, useNodeItems, type NodeProps} from '../nodes/NodeCard'
import {stateOf, summaryOf, type NodeState} from '../nodes/state'
import {NodeMarksWindow} from '../nodes/NodeMarksWindow'
import {NodeOrder, type OneOrder} from '../nodes/NodeOrder'
import {MenuPush, type Item} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {notice, tell} from '../shell/notice'
import {AddPiece, Resize, type WantedPiece} from './AddPiece'
import {Apply} from './Apply'
import {Connect} from './Connect'
import {Ranges} from './Ranges'
import {busyOf, changesOf, isNew, piecesOf, settled, sizeOf, undone, withRole, withSize, without, type Draft, type Piece, type Size} from './draft'
import {newId, plan} from './plan'
import s from './Structure.module.css'

const DRAGGED: string = 'application/x-k3nest-node'

const loadOf = (snapshot: Snapshot): Record<string, NodeLoad> => snapshot.load

/**
 * The size of a virtual machine in words
 */
export const sizeText = ({cpus, memory, disk}: Size, {t, format}: Words): string => `${t.nodes.cpus(cpus)} · ${t.adding.memory} ${format.bytes(memory * 2 ** 20)} · ${t.adding.disk} ${disk} GiB`

/**
 * The nodes, and for a moment the ones that have just gone, so that their card can close
 */
function useLingering(nodes: NodeView[]): { nodes: NodeView[], gone: ReadonlySet<string> } {
    const [state, setState] = useState<{ nodes: NodeView[], gone: NodeView[] }>({nodes, gone: []})
    if (state.nodes !== nodes) {
        const gone: NodeView[] = state.nodes.filter((node: NodeView) => !nodes.some((each: NodeView) => each.name === node.name))
        setState({nodes, gone: gone.length ? [...state.gone, ...gone] : state.gone})
    }
    useEffect(() => {
        if (!state.gone.length) return
        const timer = setTimeout(() => setState((before) => ({...before, gone: []})), 320)
        return () => clearTimeout(timer)
    }, [state.gone])
    return useMemo(() => {
        const gone: NodeView[] = state.gone.filter((node: NodeView) => !nodes.some((each: NodeView) => each.name === node.name))
        return {nodes: gone.length ? [...nodes, ...gone] : nodes, gone: new Set(gone.map(({name}: NodeView) => name))}
    }, [nodes, state.gone])
}

const tagOf = (draft: Draft, {t}: Words): string => draft.do === 'add' || draft.do === 'join' ? t.structure.tag.new : draft.do === 'role' ? t.structure.tag.role(draft.role) : draft.do === 'resize' ? t.structure.tag.size : t.structure.tag.leaving

/**
 * A change in a few words, for the bar: machines that are alike count together
 */
function summed(change: StructureChange, {t}: Words): string {
    switch (change.do) {
        case 'add':
            return t.structure.machines(change.count)
        case 'join':
            return t.structure.step.add(change.machine.name, change.machine.role)
        case 'role':
            return t.structure.step.role(change.node, change.role)
        case 'resize':
            return t.structure.step.resize(change.node)
        case 'remove':
            return t.structure.step.remove(change.node)
    }
}

function Tag({draft}: { draft: Draft }) {
    const words: Words = useWords()
    return <em className={s.tag} data-change={isNew(draft) ? 'new' : draft.do}>{tagOf(draft, words)}</em>
}

/**
 * What can be done with the cards: all of it only changes what is planned
 */
interface Doing {
    role(id: string, role: NodeRole): void
    size(id: string): void
    leave(id: string): void
    undo(id: string): void
    rebuild(node: NodeView): void
    recover(node: NodeView): void
    drain(node: NodeView): void
    marks(node: NodeView): void
}

/**
 * The menu of a card: what is planned for it first, then what is done at once
 */
function usePieceMenu({piece, doing, may}: { piece: Piece, doing: Doing, may: boolean }): { title?: string, items: Item[] }[] {
    const words: Words = useWords()
    const {t, reasons} = words
    const {id, node, draft} = piece
    const direct: Item[] = useNodeItems({node: node ?? NO_NODE, onRemove: () => undefined, onRebuild: doing.rebuild, onRecover: doing.recover, onDrain: doing.drain, onMarks: doing.marks})
    const why = (what: 'resize' | 'remove'): string | undefined => {
        const permitted = node?.can[what]
        return !permitted || permitted.allowed || !permitted.reason ? undefined : reasons.text(permitted.reason, words)
    }
    const planned = (what: 'resize' | 'remove', item: Item): Item => ({...item, off: !!why(what), note: why(what)})
    //While the cluster stands still nothing else here can be carried out
    const sections: { title?: string, items: Item[] }[] = node ? [{items: direct.filter((item: Item) => item.id === 'recover')}] : []
    if (may) {
        const back: Item[] = draft && !isNew(draft) ? [{id: 'undo', text: t.structure.undo, icon: Undo2, act: () => doing.undo(id)}] : []
        if (draft?.do === 'remove') return [...sections, {items: back}].filter(({items}) => items.length)
        const vm: boolean = node ? node.kind === 'vm' : draft?.do === 'add'
        sections.push({items: [
            ...back,
            ...vm ? [planned('resize', {id: 'size', text: t.structure.resize, icon: SlidersHorizontal, act: () => doing.size(id)})] : []
        ]})
    }
    //At once, and not planned: nothing of the structure changes
    if (node) sections.push({items: direct.filter((item: Item) => ['schedule', 'drain', 'marks'].includes(item.id))})
    if (node) sections.push({items: direct.filter((item: Item) => item.id === 'power' && !item.off)})
    sections.push({items: [
        ...node ? direct.filter((item: Item) => item.id === 'rebuild') : [],
        ...may ? [planned('remove', {id: 'remove', text: isNew(draft) ? t.structure.drop : t.structure.leave, icon: Trash2, bad: true, act: () => doing.leave(id)})] : []
    ]})
    return sections.filter(({items}) => items.length)
}

/**
 * A hook is called for every card: this stands for the node of one that is not there yet
 */
const NO_NODE: NodeView = {
    name: '', kind: 'vm', role: 'agent', architecture: 'x86_64', address: '', installation: 'waiting', machine: null, kubernetes: null, operation: null,
    can: {console: {allowed: false}, power: {allowed: false}, rebuild: {allowed: false}, remove: {allowed: true}, drain: {allowed: false}, role: {allowed: true}, resize: {allowed: true}, recover: {allowed: false}}
}

const nameOf = ({node, draft, number}: Piece, {t}: Words): string => node?.name ?? (draft?.do === 'join' ? draft.machine.name : t.structure.newVm(number))

function Card({piece, doing, may, propsOf}: { piece: Piece, doing: Doing, may: boolean, propsOf: (node: NodeView) => Omit<NodeProps, 'onRemove' | 'onRebuild' | 'onRecover' | 'onDrain' | 'onMarks'> }) {
    const words: Words = useWords()
    const {t} = words
    const {node, draft} = piece
    const name: string = nameOf(piece, words)
    const sections = usePieceMenu({piece, doing, may})
    //What is being done with a node is done first
    const still: boolean = !!node && !node.can.role.allowed
    const grip: ReactNode = may ? (
        //React Aria lets the pointer through the button, as it is the whole card that is dragged
        <span className={s.hold} data-still={still || undefined}><Button slot="drag" isDisabled={still} className={s.grip} aria-label={t.structure.drag(name)}><GripVertical size={15} strokeWidth={1.75} aria-hidden/></Button></span>
    ) : null
    const menu: ReactNode = sections.length ? <MenuPush label={t.action.moreOf(name)} placement="bottom end" trigger={<IconPush icon={Ellipsis} label={t.action.moreOf(name)} className={s.more}/>} sections={sections}/> : null
    if (node) return (
        <NodeCard {...propsOf(node)} onRemove={() => doing.leave(node.name)} onRebuild={doing.rebuild} onRecover={doing.recover} onDrain={doing.drain} onMarks={doing.marks} grip={grip} menu={menu} change={draft?.do} tag={draft ? <Tag draft={draft}/> : null}
            planned={draft?.do === 'resize' ? sizeText(draft.size, words) : undefined} becoming={draft?.do === 'role' ? draft.role : undefined}/>
    )
    const Icon = draft?.do === 'join' ? Cloud : Server
    return (
        <div className={s.fresh} data-outside={draft?.do === 'join' || undefined}>
            <header>{grip}<Icon size={18} strokeWidth={1.75} aria-hidden/><h3>{name}</h3>{draft ? <Tag draft={draft}/> : null}{menu}</header>
            <Duties duties={usualDuties(piece.role)}/>
            <p>{draft?.do === 'join' ? <><span>{t.machine.external}</span><code>{draft.machine.host}</code></> : draft?.do === 'add' ? <><span className="num">{sizeText(draft.size, words)}</span>{draft.lan ? <code>{draft.lan}</code> : null}</> : null}</p>
        </div>
    )
}

function Band({role, outside, pieces, all, doing, may, propsOf, onAdd}: { outside: boolean, role: NodeRole, pieces: readonly Piece[], all: readonly Piece[], doing: Doing, may: boolean, propsOf: (node: NodeView) => Omit<NodeProps, 'onRemove' | 'onRebuild' | 'onRecover' | 'onDrain' | 'onMarks'>, onAdd: () => void }) {
    const words: Words = useWords()
    const {t} = words
    const {dragAndDropHooks} = useDragAndDrop({
        isDisabled: !may,
        getItems: (keys) => [...keys].map((key) => ({[DRAGGED]: String(key), 'text/plain': String(key)})),
        acceptedDragTypes: [DRAGGED],
        getDropOperation: () => 'move',
        onRootDrop: ({items}) => {
            for (const item of items) if (isTextDropItem(item) && item.types.has(DRAGGED)) void item.getText(DRAGGED).then((id: string) => doing.role(id, role))
        }
    })
    return (
        <section className={s.band} data-role={role}>
            <header><h2>{t.structure.bands[role]}</h2><span className="num">{pieces.filter(({draft}: Piece) => draft?.do !== 'remove').length}</span>{outside ? null : <p>{`k3s ${role}`}</p>}</header>
            <GridList key={String(may)} aria-label={t.structure.bands[role]} layout="grid" className={s.shelf} items={pieces} dependencies={[pieces, may, propsOf]} dragAndDropHooks={may ? dragAndDropHooks : undefined}
                renderEmptyState={() => (
                    <span className={s.nothing}>
                        {!may ? t.structure.none : all.length ? t.structure.dropHere : t.structure.begin[role]}
                        {may && !all.length && role === 'server' ? <Push icon={Plus} onPress={onAdd}>{t.structure.addServer}</Push> : null}
                    </span>
                )}>
                {(piece: Piece) => <GridListItem id={piece.id} textValue={nameOf(piece, words)} className={s.holder}><Card piece={piece} doing={doing} may={may} propsOf={propsOf}/></GridListItem>}
            </GridList>
        </section>
    )
}

/**
 * The nodes of the cluster by what they are in it, and the place where that is changed: nodes come, go, and get another role or
 * another size. What a person does here is only a plan until it is looked at and applied, all of it together
 */
export function Structure() {
    const words: Words = useWords()
    const {t} = words
    const {size, short} = useScreen()
    const nodes: NodeView[] = useNodes()
    const known: boolean = useNodesKnown()
    const operations: Operation[] = useOperations()
    const starting: boolean = useStarting()
    const states: Map<string, NodeState> = useNodeStates()
    useWanted('nodes')
    const load: Record<string, NodeLoad> = useSnapshot(loadOf)
    const reachable: boolean = useReachable('nodes')
    //The machines of a cluster that k3nest did not make are not for it to change
    const outside: string | undefined = useOutside()
    const may: boolean = [useCanAdd(), usePermission('nodes.change'), usePermission('nodes.remove')].every(Boolean) && reachable && !outside
    const asked: boolean = useQuery('add') === '1'
    const made: readonly Draft[] = plan.use()
    const [adding, setAdding] = useState<WantedPiece>()
    const [sizing, setSizing] = useState<string>()
    const [looking, setLooking] = useState<boolean>(false)
    const [ordering, setOrdering] = useState<OneOrder>()
    const [marking, setMarking] = useState<NodeView>()
    const [ranging, setRanging] = useState<boolean>(false)
    const [connecting, setConnecting] = useState<boolean>(false)
    const lingering = useLingering(nodes)
    const drafts: Draft[] = useMemo(() => settled(made, nodes), [made, nodes])
    const pieces: Piece[] = useMemo(() => piecesOf(lingering.nodes, drafts), [lingering, drafts])
    const before = useRef<Set<string>>(undefined)
    if (known) before.current ??= new Set(nodes.map((node: NodeView) => node.name))
    //One node has one change: when another one takes its place, that is said
    const change = useCallback((id: string, how: (drafts: readonly Draft[]) => Draft[]) => {
        const all: Draft[] = settled(plan.get(), nodes)
        const changed: Draft[] = how(all)
        const [was, now]: (Draft | undefined)[] = [all, changed].map((drafts: Draft[]) => drafts.find((draft: Draft) => draft.id === id))
        if (was && now && was.do !== now.do) tell(words.t.structure.replaced(id, tagOf(was, words)))
        plan.set(changed)
    }, [nodes, words])
    //What means nothing any more goes, and that is said too
    useEffect(() => {
        if (!known || drafts.length === made.length) return
        const gone: string[] = made.filter((draft: Draft) => !drafts.includes(draft)).map(({id}: Draft) => id)
        plan.set(drafts)
        tell(t.structure.dropped(gone.join(t.structure.comma)))
    }, [known, made, drafts, t])
    const doing: Doing = useMemo(() => ({
        role: (id, role) => {
            const refused: Permitted | undefined = nodes.find(({name}: NodeView) => name === id)?.can.role
            //It was dropped, and stays where it was: that needs a word
            if (refused?.allowed === false) notice.set(refused.reason)
            else change(id, (all) => withRole(all, id, role, nodes))
        },
        size: setSizing,
        leave: (id) => change(id, (all) => without(all, id)),
        undo: (id) => change(id, (all) => undone(all, id)),
        rebuild: (node) => setOrdering({what: 'rebuild', node}),
        recover: (node) => setOrdering({what: 'recover', node}),
        drain: (node) => setOrdering({what: 'drain', node}),
        marks: setMarking
    }), [change, nodes])
    const propsOf = useCallback((node: NodeView): Omit<NodeProps, 'onRemove' | 'onRebuild' | 'onRecover' | 'onDrain' | 'onMarks'> => ({
        node, leaving: lingering.gone.has(node.name), state: states.get(node.name) ?? stateOf(node, undefined), load: load[node.name], fresh: !!before.current && !before.current.has(node.name),
        operation: operations.find((each: Operation) => each.id === node.operation && each.kind !== 'volume.move') ?? (node.installation === 'failed' ? operations.find((each: Operation) => each.node === node.name && each.state === 'failed') : undefined)
    }), [lingering, states, load, operations])
    const {servers, nodes: left} = outcomeOf(changesOf(drafts), nodes)
    const busy: string[] = busyOf(drafts, nodes)
    const changes: StructureChange[] = changesOf(drafts)
    const marks: Mark[] = [...states.values()].map((state: NodeState) => state.mark)
    const worst: Mark = MARKS.find((mark: Mark) => marks.includes(mark)) ?? 'ok'
    const wanted: WantedPiece | undefined = adding ?? (asked && may ? {role: servers ? 'agent' : 'server'} : undefined)
    const sized: Piece | undefined = pieces.find(({id}: Piece) => id === sizing)
    if (!known) return <p className={s.reading} role="status">{t.lists.reading}</p>
    return (
        <div className={s.page}>
            <header className={s.header}>
                <p className={s.sentence} role="status">{nodes.length ? <><StatusMark mark={worst} size={16} silent/>{summaryOf(nodes, words, starting)}</> : outside ? t.lists.reading : t.structure.empty}</p>
                {may ? (
                    <span className={s.right}>
                        {nodes.length || drafts.length || !orders().connect ? null : <Push icon={Link2} onPress={() => setConnecting(true)}>{t.connect.title}</Push>}
                        {nodes.length ? null : <Push icon={Waypoints} onPress={() => setRanging(true)}>{t.structure.rangesShort}</Push>}
                        {size === 'compact' && !short ? null : <Push look="main" icon={Plus} onPress={() => setAdding({role: servers ? 'agent' : 'server'})}>{t.nodes.add}</Push>}
                    </span>
                ) : null}
            </header>
            {outside ? <p className={s.dim}>{t.connect.connected(outside)}</p> : nodes.length || drafts.length ? null : <p className={s.dim}>{t.structure.emptyText}</p>}
            <div className={s.map}>
                {(['server', 'agent'] as const).map((role: NodeRole) => <Band key={role} role={role} outside={!!outside} pieces={pieces.filter((piece: Piece) => piece.role === role)} all={pieces} doing={doing} may={may} propsOf={propsOf} onAdd={() => setAdding({role})}/>)}
            </div>
            {drafts.length ? (
                <div className={cx(s.bar)} role="region" aria-label={t.structure.changes(drafts.length)}>
                    <span className={s.sum}><b className="num">{t.structure.changes(drafts.length)}</b>{left && !servers ? <span data-bad>{words.reasons.text({code: 'NO_SERVER_LEFT'}, words)}</span> : busy.length ? <span data-bad>{t.structure.busy(busy.join(t.structure.comma))}</span> : <span>{changes.map((one: StructureChange) => summed(one, words)).join(t.structure.comma)}</span>}</span>
                    <Push look="quiet" onPress={() => plan.set([])}>{t.structure.undoAll}</Push>
                    <Push look="main" isDisabled={!may || !!left && !servers || busy.length > 0} onPress={() => setLooking(true)}>{nodes.length ? t.structure.look : t.structure.lookNew}</Push>
                </div>
            ) : null}
            {wanted ? <AddPiece key={JSON.stringify(wanted)} wanted={wanted} taken={pieces.map((piece: Piece) => nameOf(piece, words))} given={[...nodes.flatMap(({lan}: NodeView) => lan ? [lan.address] : []), ...drafts.flatMap((draft: Draft) => draft.do === 'add' && draft.lan ? [draft.lan] : [])]} planned={servers > 0} onClose={() => {
                setAdding(undefined)
                if (asked) setQuery({add: undefined})
            }} onAdd={(added) => {
                change('', (all) => [...all, ...added.map((one): Draft => ({...one, id: newId()} as Draft))])
                setAdding(undefined)
                if (asked) setQuery({add: undefined})
            }}/> : null}
            {sized ? <Resize name={nameOf(sized, words)} size={sized.draft?.do === 'resize' || sized.draft?.do === 'add' ? sized.draft.size : sizeOf(sized.node!)!} from={sized.node && sizeOf(sized.node)} onClose={() => setSizing(undefined)} onDone={(to: Size) => {
                change(sized.id, (all) => withSize(all, sized.id, to, nodes))
                setSizing(undefined)
            }}/> : null}
            {looking ? <Apply changes={changes} nodes={nodes} onClose={(done: boolean) => {
                setLooking(false)
                if (done) plan.set([])
            }}/> : null}
            {ranging ? <Ranges onClose={() => setRanging(false)}/> : null}
            {connecting ? <Connect onClose={() => setConnecting(false)}/> : null}
            <NodeOrder order={ordering} onClose={() => setOrdering(undefined)}/>
            {marking ? <NodeMarksWindow node={marking} onClose={() => setMarking(undefined)}/> : null}
        </div>
    )
}
