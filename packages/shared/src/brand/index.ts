/**
 * The name and the mark that stand at the top left, in the tab of the browser and on the sign-in page. Whoever can open that page sees
 * them without signing in
 */
export interface Brand {
    name: string
    /**
     * An image as a data URL: PNG or SVG. Without it the mark of k3nest is shown
     */
    logo?: string
}

export const OWN_BRAND: Brand = {name: 'k3nest'}

export const BRAND_NAME: RegExp = /^(?=.*\S)[^\p{C}]{1,30}$/u

/**
 * The longest data URL. The pages make pictures smaller before they send them
 */
export const LOGO_LENGTH: number = 180_000

export const LOGO: RegExp = /^data:image\/(png|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/
