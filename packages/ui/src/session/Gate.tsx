'use client'

import {useEffect, useState, type ReactNode} from 'react'
import {usePathname} from 'next/navigation'
import {ModalOverlay, Modal} from 'react-aria-components/Modal'
import {Dialog} from 'react-aria-components/Dialog'
import {RefreshCw} from 'lucide-react'
import {reach} from '../api/http'
import {session, startSession, type SessionState} from '../api/session'
import {setSource} from '../data/store'
import {useWords} from '../i18n'
import {Client} from '../lib/client'
import {Shape, Shell} from '../shell/Shell'
import {Card} from './Card'
import {Confirm} from './Confirm'
import {Ends} from './Ends'
import {ChangePassword, FirstPassword} from './OwnPassword'
import {SignIn} from './SignIn'
import s from './Gate.module.css'

const upOf = ({up}: { up: boolean }): boolean => up

/**
 * The pages of the product: for who is signed in, and for nobody else
 */
export function Gate({children}: { children: ReactNode }) {
    const path: string = usePathname()
    //A one-time link is for somebody who cannot sign in
    const apart: boolean = path === '/enter/'
    return apart ? <Client>{children}</Client> : <Inside>{children}</Inside>
}

function Inside({children}: { children: ReactNode }) {
    const {t} = useWords()
    const at: SessionState = session.use()
    const up: boolean = reach.use(upOf)
    useEffect(() => startSession(), [])
    if (at.state === 'checking') return up ? <Shape/> : <Card title={t.sign.waiting} text={t.sign.waitingText}><RefreshCw className={s.turns} size={20} aria-hidden/></Card>
    if (at.state === 'out') return <SignIn setup={at.setup}/>
    const {view} = at
    if (view.mustChangePassword) return <FirstPassword name={view.identity.name}/>
    return (
        <>
            {at.state === 'in' ? <Ends view={view}/> : null}
            <Connected>{children}</Connected>
            <ChangePassword name={view.identity.name}/>
            <Confirm/>
            {/* Nobody who finds an idle screen may read it, and nothing below can be reached */}
            <ModalOverlay isOpen={at.state === 'covered'} isKeyboardDismissDisabled className={s.cover} data-cover>
                <Modal className={s.fill}><Dialog aria-label={t.sign.ended} className={s.fill}><SignIn setup={at.state === 'covered' ? at.setup : undefined} before={view.identity}/></Dialog></Modal>
            </ModalOverlay>
        </>
    )
}

/**
 * The source of the data comes with the first page that needs it
 */
function Connected({children}: { children: ReactNode }) {
    const [ready, setReady] = useState<boolean>(false)
    useEffect(() => {
        void import('../live/source').then(({live}) => {
            setSource(live())
            setReady(true)
        })
    }, [])
    return ready ? <Shell>{children}</Shell> : <Shape/>
}
