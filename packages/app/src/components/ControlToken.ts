import {Component, DTO} from 'lakutata'
import {Configurable} from 'lakutata/decorator/di'
import {constantTimeEqual, generateSecret} from 'lakutata/security'
import {mkdir, rename, writeFile} from 'node:fs/promises'
import path from 'node:path'

/**
 * What the k3nest command proves with that it may use the control channel: that it can read a file of root. Made anew at
 * each start. Being on the loopback protects nothing by itself, as any page open in a browser of the same machine can send
 * requests there
 */
export class ControlToken extends Component {
    @Configurable(DTO.String().required())
    protected readonly file: string

    readonly #token: string = generateSecret()

    protected async init(): Promise<void> {
        await mkdir(path.dirname(this.file), {recursive: true})
        await writeFile(`${this.file}.tmp`, this.#token, {mode: 0o600})
        await rename(`${this.file}.tmp`, this.file)
    }

    /**
     * Whether an Authorization header carries the token
     * @param authorization
     */
    public accepts(authorization: string | undefined): boolean {
        return constantTimeEqual(authorization ?? '', `Bearer ${this.#token}`)
    }
}
