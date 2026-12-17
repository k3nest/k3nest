'use client'

import {helmOf} from '../helm/asking'
import type {HelmTarget} from '../helm/model'
import {RunWindow} from '../helm/RunWindow'
import {useWords} from '../i18n'
import {useGo} from '../lib/Link'
import {tell} from '../shell/notice'
import {uninstalling} from './uninstalling'

/**
 * In minutes
 */
const TIMEOUT: number = 10

/**
 * Uninstall a controller, and go to the page Network when it is gone
 */
export default function UninstallWindow() {
    const {t} = useWords()
    const go = useGo()
    const target: HelmTarget | undefined = uninstalling.use()
    const close = (): void => uninstalling.set(undefined)
    if (!target) return null
    return <RunWindow title={t.helm.uninstallOf(target.release)} begin={() => helmOf().uninstall(target, TIMEOUT)} onClose={close} onDone={() => {
        close()
        tell(t.helm.uninstalled(target.release))
        go('/network/')
    }}/>
}
