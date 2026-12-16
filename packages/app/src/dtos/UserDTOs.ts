import {DTO} from 'lakutata'
import {Expect} from 'lakutata/decorator/dto'
import type {Role} from 'shared'

//Only lengths for what is secret or a name: a pattern that does not match is answered with the value

const PASSWORD: number = 1024

const NAMESPACE: RegExp = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/

/**
 * One group for each goes into the headers of every request to Kubernetes
 */
const MOST: number = 100

export class UserIdDTO extends DTO {
    @Expect(DTO.String().max(128).required())
    public id: string
}

export class UserAccessDTO extends UserIdDTO {
    @Expect(DTO.String().valid('viewer', 'operator', 'administrator').required())
    public role: Role

    @Expect(DTO.Array(DTO.String().pattern(NAMESPACE)).max(MOST).default([]))
    public namespaces: string[]
}

export class UserPasswordDTO extends UserIdDTO {
    @Expect(DTO.String().max(PASSWORD).required())
    public password: string
}

export class FindUserDTO extends DTO {
    @Expect(DTO.String().max(128).required())
    public text: string
}

export class NewUserDTO extends DTO {
    @Expect(DTO.String().max(256).required())
    public name: string

    @Expect(DTO.String().max(100).optional().allow(''))
    public displayName?: string

    @Expect(DTO.String().max(PASSWORD).optional())
    public password?: string

    @Expect(DTO.String().valid('viewer', 'operator', 'administrator').required())
    public role: Role

    @Expect(DTO.Array(DTO.String().pattern(NAMESPACE)).max(MOST).default([]))
    public namespaces: string[]
}
