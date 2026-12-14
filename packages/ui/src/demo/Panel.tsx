'use client'

import {FlaskConical} from 'lucide-react'
import {Button} from 'react-aria-components/Button'
import {languageOf, setLook, useLook, type Theme} from '../lib/look'
import {cx} from '../lib/cx'
import {useWords} from '../i18n'
import {Choice} from '../parts/Choice'
import {PopTrigger} from '../parts/Float'
import {Push} from '../parts/Push'
import {change, useSetting, type Setting} from './setting'
import {demo as source} from './source'
import {TEXTS} from './texts'
import s from './Panel.module.css'

/**
 * Chooses what the demonstration shows. Not in the product
 */
export function Panel() {
    const {t, language} = useWords()
    const demo = TEXTS[language]
    const now: Setting = useSetting()
    const look = useLook()
    if (!now.panel) return null
    return (
        <div className={s.place}>
            <PopTrigger label={demo.title} placement="top start" className={s.pop} trigger={<Button className={cx('ctl', s.face)} aria-label={demo.open}><FlaskConical size={16} strokeWidth={1.75} aria-hidden/><span>{demo.title}</span></Button>}>
                <div className={s.panel}>
                    <p>{demo.note}</p>
                    <span>{demo.workloads}</span>
                    <Choice wide label={demo.workloads} value={String(now.n)} onChange={(n: string) => change({n: Number(n)})} options={['0', '5', '50', '300'].map((id: string) => ({id, text: id}))}/>
                    <span>{demo.scene}</span>
                    <Choice wide label={demo.scene} value={now.scene} onChange={(scene: Setting['scene']) => change({scene})} options={(['calm', 'usual', 'everything', 'lostNode'] as const).map((id) => ({id, text: demo[id]}))}/>
                    <span>{demo.layers}</span>
                    <Choice wide label={demo.layers} value={now.layers ? 'yes' : 'no'} onChange={(value: 'yes' | 'no') => change({layers: value === 'yes'})} options={[{id: 'yes', text: demo.yes}, {id: 'no', text: demo.no}]}/>
                    <span>{demo.live}</span>
                    <Choice wide label={demo.live} value={now.live ? 'on' : 'off'} onChange={(value: 'on' | 'off') => change({live: value === 'on'})} options={[{id: 'on', text: demo.on}, {id: 'off', text: demo.off}]}/>
                    <span>{demo.link}</span>
                    <Choice wide label={demo.link} value={now.link} onChange={(link: Setting['link']) => change({link})} options={(['up', 'browser', 'api'] as const).map((id) => ({id, text: demo[id]}))}/>
                    <span>{demo.decide}</span>
                    <span className={s.stir}>{(['wait', 'interrupt', 'fail'] as const).map((what) => <Push key={what} small onPress={() => source.stir(what)}>{demo[what]}</Push>)}</span>
                    <span>{t.settings.language}</span>
                    <Choice wide label={t.settings.language} value={languageOf(look)} onChange={(language) => setLook({language})} options={[{id: 'zh', text: '中文'}, {id: 'en', text: 'English'}]}/>
                    <span>{t.settings.theme}</span>
                    <Choice<Theme> wide label={t.settings.theme} value={look.theme} onChange={(theme: Theme) => setLook({theme})} options={[{id: 'system', text: t.settings.system}, {id: 'light', text: t.settings.light}, {id: 'dark', text: t.settings.dark}]}/>
                </div>
            </PopTrigger>
        </div>
    )
}
