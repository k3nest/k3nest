import type {Access, FoundUser, NewUser, UsersView} from 'shared/access'
import {api} from '../api/http'

/**
 * Who may open these pages, and what they may do
 */
export interface UsersApi {
    all(signal?: AbortSignal): Promise<UsersView>
    /**
     * Look for an account in the LDAP server outside
     */
    find(text: string, signal?: AbortSignal): Promise<FoundUser[]>
    add(user: NewUser): Promise<void>
    setAccess(id: string, access: Access): Promise<void>
    setPassword(id: string, password: string): Promise<void>
    remove(id: string): Promise<void>
}

const of = (id: string): string => `/api/users/${encodeURIComponent(id)}`

export const usersApi: UsersApi = {
    all: (signal) => api<UsersView>('/api/users', signal ? {signal} : {}),
    find: (text, signal) => api<FoundUser[]>(`/api/directory?text=${encodeURIComponent(text)}`, signal ? {signal} : {}),
    add: (user) => api('/api/users', {method: 'POST', body: user}),
    setAccess: (id, access) => api(`${of(id)}/access`, {method: 'PUT', body: access}),
    setPassword: (id, password) => api(`${of(id)}/password`, {method: 'POST', body: {password}}),
    remove: (id) => api(of(id), {method: 'DELETE'})
}
