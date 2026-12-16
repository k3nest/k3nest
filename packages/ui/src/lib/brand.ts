import {type Brand, BRAND_NAME, LOGO, LOGO_LENGTH, OWN_BRAND} from 'shared/brand'
import {api} from '../api/http'
import {store, type Store} from './store'

/**
 * Where the browser keeps the name and the mark: the next page has them at once, not only after it has asked
 */
const KEY: string = 'k3nest.brand.1'

/**
 * The longest side of a picture that is sent, in pixels: the mark is never drawn larger than a few dozen, on any screen
 */
const SIDES: readonly number[] = [256, 128, 64]

export const brand: Store<Brand> = store<Brand>(OWN_BRAND)

const isBrand = (value: Brand | null): value is Brand => !!value && BRAND_NAME.test(value.name) && (value.logo === undefined || LOGO.test(value.logo))

/**
 * Take another name and mark
 */
export function takeBrand(next: Brand): void {
    const before: Brand = brand.get()
    if (next.name !== before.name || next.logo !== before.logo) brand.set(next)
    try {
        localStorage.setItem(KEY, JSON.stringify(next))
    } catch {
        //Then the next page shows those of k3nest for a moment
    }
}

/**
 * Show those of this k3nest: what the browser remembers, then what there is now
 */
export function startBrand(): void {
    try {
        const kept: Brand | null = JSON.parse(localStorage.getItem(KEY) ?? 'null')
        if (isBrand(kept)) brand.set(kept)
    } catch {
        //As above
    }
    api<Brand>('/api/brand', {polling: true}).then((now: Brand) => isBrand(now) && takeBrand(now), () => undefined)
}

/**
 * The picture in the tab of the browser. The page comes with the one of k3nest: see app/layout.tsx
 */
export function drawTab({logo}: Brand): void {
    const link: HTMLLinkElement | null = document.querySelector('link[rel="icon"]')
    if (!link) return
    link.type = logo ? logo.slice('data:'.length, logo.indexOf(';')) : 'image/svg+xml'
    link.href = logo ?? '/icon.svg'
}

/**
 * A chosen file is no picture that can be a mark
 */
export class NoPicture extends Error {
}

function base64(text: string): string {
    const bytes: Uint8Array = new TextEncoder().encode(text)
    let binary: string = ''
    for (let i = 0; i < bytes.length; i += 4096) binary += String.fromCharCode(...bytes.subarray(i, i + 4096))
    return btoa(binary)
}

/**
 * Make the mark out of a file: an SVG as it is, and any other picture as a small PNG
 */
export async function logoOf(file: File): Promise<string> {
    if (file.type === 'image/svg+xml') {
        const text: string = await file.text()
        const logo: string = `data:image/svg+xml;base64,${base64(text)}`
        if (!/<svg[\s>]/.test(text) || logo.length > LOGO_LENGTH) throw new NoPicture()
        return logo
    }
    const picture: ImageBitmap = await createImageBitmap(file).catch(() => {
        throw new NoPicture()
    })
    try {
        for (const side of SIDES) {
            const scale: number = Math.min(1, side / Math.max(picture.width, picture.height))
            const canvas: HTMLCanvasElement = document.createElement('canvas')
            canvas.width = Math.max(1, Math.round(picture.width * scale))
            canvas.height = Math.max(1, Math.round(picture.height * scale))
            const pen: CanvasRenderingContext2D = canvas.getContext('2d')!
            pen.imageSmoothingQuality = 'high'
            pen.drawImage(picture, 0, 0, canvas.width, canvas.height)
            const logo: string = canvas.toDataURL('image/png')
            if (logo.length <= LOGO_LENGTH) return logo
        }
        throw new NoPicture()
    } finally {
        picture.close()
    }
}
