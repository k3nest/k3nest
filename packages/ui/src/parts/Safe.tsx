'use client'

import {Component, type ReactNode} from 'react'
import {Puzzle} from 'lucide-react'
import {useWords} from '../i18n'
import {EmptyState} from '../overview/Empty'
import {Push} from './Push'

function Broken({error, onAgain}: { error: Error, onAgain: () => void }) {
    const {t} = useWords()
    const chunk: boolean = error.name === 'ChunkLoadError' || /loading (css )?chunk|dynamically imported|importing a module/i.test(error.message)
    return (
        <EmptyState icon={Puzzle} title={t.broken.title}>
            <p>{chunk ? t.broken.chunk : <code>{error.message.slice(0, 300)}</code>}</p>
            <p><Push onPress={() => chunk ? location.reload() : onAgain()}>{chunk ? t.broken.reload : t.broken.again}</Push></p>
        </EmptyState>
    )
}

/**
 * What breaks in one part of a page stays there, and says so: without this the whole page would be gone
 */
export class Safe extends Component<{ children: ReactNode }, { error?: Error }> {
    public override state: { error?: Error } = {}

    public static getDerivedStateFromError(error: Error): { error: Error } {
        return {error}
    }

    public override render(): ReactNode {
        return this.state.error ? <Broken error={this.state.error} onAgain={() => this.setState({error: undefined})}/> : this.props.children
    }
}
