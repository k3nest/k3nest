import {DTO} from 'lakutata'
import {Expect} from 'lakutata/decorator/dto'
import type {Target, TicketKind} from '../web/types.js'

//Only lengths for what is secret: a pattern that does not match is answered with the value

/**
 * Longer than any password that is accepted: the rules for a new one say why not
 */
const PASSWORD: number = 1024

const USERNAME: number = 256

export class SignInDTO extends DTO {
    @Expect(DTO.String().max(USERNAME).required())
    public username: string

    @Expect(DTO.String().max(PASSWORD).required())
    public password: string
}

export class ConfirmDTO extends DTO {
    @Expect(DTO.String().max(PASSWORD).required())
    public password: string
}

export class ChangePasswordDTO extends DTO {
    @Expect(DTO.String().max(PASSWORD).required())
    public current: string

    @Expect(DTO.String().max(PASSWORD).required())
    public next: string
}

export class EnterDTO extends DTO {
    @Expect(DTO.String().max(100).required())
    public secret: string

    @Expect(DTO.String().valid('look', 'create', 'password', 'emergency').required())
    public action: 'look' | 'create' | 'password' | 'emergency'

    @Expect(DTO.String().max(USERNAME).default(''))
    public username: string

    @Expect(DTO.String().max(PASSWORD).default(''))
    public password: string
}

export class TicketDTO extends DTO {
    @Expect(DTO.String().valid('channel', 'download').required())
    public kind: TicketKind

    /**
     * Looked at by the handler of its type
     */
    @Expect(DTO.Object({type: DTO.String().max(50).required()}).unknown(true).required())
    public target: Target
}
