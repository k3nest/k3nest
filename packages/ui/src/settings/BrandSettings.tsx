'use client'

import {useEffect, useState} from 'react'
import {ImageUp, Undo2} from 'lucide-react'
import {FileTrigger} from 'react-aria-components/FileTrigger'
import type {Reason} from 'shared'
import {type Brand, BRAND_NAME, OWN_BRAND} from 'shared/brand'
import {reasonOf} from '../api/http'
import {orders, usePermission} from '../data/store'
import {useWords} from '../i18n'
import {brand, logoOf, takeBrand} from '../lib/brand'
import {Field} from '../parts/Field'
import {Push} from '../parts/Push'
import {Refused} from '../session/Card'
import {Logo} from '../shell/Brand'
import {tell} from '../shell/notice'
import k from './K3sDownloads.module.css'
import s from './BrandSettings.module.css'

/**
 * The name and the mark at the top left, in the tab of the browser and on the sign-in page, for who may change them
 */
export function BrandSettings() {
    const {t} = useWords()
    const now: Brand = brand.use()
    const set = orders().setBrand
    const may: boolean = usePermission('settings.brand')
    const [name, setName] = useState<string>(now.name)
    const [logo, setLogo] = useState<string | undefined>(now.logo)
    const [saving, setSaving] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    useEffect(() => {
        setName(now.name)
        setLogo(now.logo)
    }, [now])
    if (!set || !may) return null
    const wrong: boolean = !BRAND_NAME.test(name)
    const same: boolean = name.trim() === now.name && logo === now.logo
    const usual: boolean = name.trim() === OWN_BRAND.name && !logo
    const choose = (files: FileList | null): void => {
        const file: File | undefined = files?.[0]
        if (!file) return
        setReason(undefined)
        logoOf(file).then(setLogo, () => setReason({code: 'E_LOGO'}))
    }
    const save = (): void => {
        setSaving(true)
        setReason(undefined)
        set({name: name.trim(), ...logo ? {logo} : {}}).then((saved: Brand) => {
            takeBrand(saved)
            tell(t.settings.brandSaved)
        }, (error: unknown) => setReason(reasonOf(error))).finally(() => setSaving(false))
    }
    return (
        <section>
            <h2>{t.settings.brand}</h2>
            <div className={k.form}>
                <Field label={t.settings.brandName} autoComplete="off" maxLength={30} value={name} onChange={setName} wrong={wrong ? t.settings.brandNameWrong : undefined}/>
                <div className={s.logo}>
                    <span className={s.label}>{t.settings.brandLogo}</span>
                    <div className={s.row}>
                        <span className={s.shown}><Logo logo={logo} size={40}/></span>
                        <FileTrigger acceptedFileTypes={['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml']} onSelect={choose}><Push icon={ImageUp}>{t.settings.brandChoose}</Push></FileTrigger>
                    </div>
                    <p>{t.settings.brandLogoNote}</p>
                </div>
                <p>{t.settings.brandNote}</p>
                <Refused reason={reason}/>
                <div className={k.foot}>
                    <Push icon={Undo2} isDisabled={usual || saving} onPress={() => {
                        setName(OWN_BRAND.name)
                        setLogo(undefined)
                        setReason(undefined)
                    }}>{t.settings.brandUsual}</Push>
                    <Push look="main" isPending={saving} isDisabled={same || wrong} onPress={save}>{t.settings.k3sSave}</Push>
                </div>
            </div>
        </section>
    )
}
