import {Exception} from 'lakutata'

/**
 * A step of an operation did not succeed. The code says what went wrong, for who reads it in any language; the message is
 * the original text
 */
export class StepException extends Exception {
    public errno: string

    /**
     * @param code such as E_COPY
     * @param template
     * @param params
     */
    public constructor(code: string, template: string, params: Record<string, string | number> = {}) {
        super(template, params)
        this.errno = code
    }
}
