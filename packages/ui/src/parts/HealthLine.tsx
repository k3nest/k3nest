'use client'

import {Button} from 'react-aria-components/Button'
import {Tooltip, TooltipTrigger} from 'react-aria-components/Tooltip'
import {MARKS, type Mark} from 'shared/health'
import {useWords} from '../i18n'
import s from './HealthLine.module.css'

/**
 * How everything stands, in one line: a part for each mark, the worst first. With onPick each part is a filter
 */
export function HealthLine({counts, picked, onPick, small}: { counts: Record<Mark, number>, picked?: Mark, onPick?: (mark: Mark) => void, small?: boolean }) {
    const {t} = useWords()
    const there: Mark[] = MARKS.filter((mark: Mark) => counts[mark] > 0)
    if (!onPick) {
        return (
            <span className={s.line} data-small={small || undefined} role="img" aria-label={there.map((mark: Mark) => `${t.mark[mark]} ${counts[mark]}`).join(', ')}>
                {there.map((mark: Mark) => <i key={mark} className={s.part} data-part={mark} style={{flexGrow: counts[mark]}}/>)}
            </span>
        )
    }
    return (
        <div className={s.line} role="group" aria-label={t.overview.health}>
            {there.map((mark: Mark) => (
                <TooltipTrigger key={mark} delay={200} closeDelay={0}>
                    <Button className={s.button} data-part={mark} data-picked={picked === mark || undefined} data-off={picked && picked !== mark || undefined}
                        style={{flexGrow: counts[mark]}} aria-pressed={picked === mark} aria-label={`${t.mark[mark]} ${counts[mark]}`} onPress={() => onPick(mark)}>
                        <i className={s.part} data-part={mark}/>
                    </Button>
                    <Tooltip className={s.tip} offset={2}>{t.mark[mark]} {counts[mark]}</Tooltip>
                </TooltipTrigger>
            ))}
        </div>
    )
}
