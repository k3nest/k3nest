import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {mkdir, readFile} from 'node:fs/promises'
import path from 'node:path'
import {type Brand, BRAND_NAME, LOGO, LOGO_LENGTH, OWN_BRAND} from 'shared/brand'
import {AccessException} from '../exceptions/AccessException.js'
import {writeDurably} from '../lib/durableFile.js'

const PNG: Buffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/**
 * Whether a data URL is the picture it says. It is only ever drawn as a picture, where no script in it runs: this keeps out what would
 * show nothing
 * @param logo
 */
export function isPicture(logo: string): boolean {
    if (logo.length > LOGO_LENGTH || !LOGO.test(logo)) return false
    const content: Buffer = Buffer.from(logo.slice(logo.indexOf(',') + 1), 'base64')
    return logo.startsWith('data:image/png') ? content.subarray(0, PNG.length).equals(PNG) : /<svg[\s>]/.test(content.toString('utf8'))
}

/**
 * The name and the mark of this k3nest (user's wish, 2026-12-16)
 */
export class Branding extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Configurable(DTO.String().required())
    protected readonly file: string

    #brand: Brand = OWN_BRAND

    protected async init(): Promise<void> {
        try {
            const {name, logo} = JSON.parse(await readFile(this.file, 'utf8')) as Brand
            if (BRAND_NAME.test(name)) this.#brand = {name: name, ...logo && isPicture(logo) ? {logo: logo} : {}}
        } catch (error) {
            //The mark of k3nest does as well
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.log.warn('The name and the mark cannot be read from %s: %s', this.file, (error as Error).message)
        }
    }

    public get brand(): Brand {
        return this.#brand
    }

    public async set({name, logo}: Brand): Promise<Brand> {
        if (logo && !isPicture(logo)) throw new AccessException('E_LOGO')
        const brand: Brand = {name: name.trim(), ...logo ? {logo: logo} : {}}
        await mkdir(path.dirname(this.file), {recursive: true, mode: 0o700})
        await writeDurably(this.file, JSON.stringify(brand))
        this.#brand = brand
        return brand
    }
}
