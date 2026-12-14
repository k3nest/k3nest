/**
 * Why a password is not accepted
 */
export type PasswordFault = 'tooShort' | 'tooLong' | 'containsName' | 'tooSimple'

export const PASSWORD_LENGTH: { min: number, max: number } = {min: 15, max: 128}

/**
 * What people type when a long password is asked for. What is left of a password without them has to be long enough to
 * matter
 */
const COMMON: readonly string[] = [
    'administrator', 'password', 'passwort', 'kubernetes', 'changeme', 'letmein', 'welcome', 'iloveyou', 'k3nest', 'admin',
    'root', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm', 'qwerty', 'abcdefghijklmnopqrstuvwxyz', 'abcdef', 'abc', '1234567890',
    '123456789', '12345678', '123456', '12345', '1234', '123', '0987654321', '987654321'
]

const LEFT: number = 8

/**
 * Judge a new password. No rules on kinds of characters, as they make passwords worse: only its length, and that it is not
 * one of those tried first
 * @param password
 * @param username
 */
export function passwordFault(password: string, username: string): PasswordFault | undefined {
    const length: number = [...password].length
    if (length < PASSWORD_LENGTH.min) return 'tooShort'
    if (length > PASSWORD_LENGTH.max) return 'tooLong'
    const text: string = password.normalize('NFC').toLowerCase()
    if (username.length > 2 && text.includes(username.toLowerCase())) return 'containsName'
    if (new Set(text).size < 5) return 'tooSimple'
    //The same few characters again and again
    if (/^(.{1,8}?)\1+$/su.test(text)) return 'tooSimple'
    const rest: string = COMMON.reduce((left: string, word: string): string => left.replaceAll(word, ''), text)
    if (rest.length < text.length && [...rest.replace(/[\s\d\p{P}\p{S}]/gu, '')].length < LEFT) return 'tooSimple'
    return undefined
}

/**
 * The form of a user name that is stored, compared, counted and logged. It has to be the same for all spellings that the
 * directory takes for the same name, or each of them would get its own guesses: the directory compares after NFKC, without the
 * case and without characters that nobody sees, which are refused here
 * @param typed
 * @returns undefined when it cannot be a name
 */
export function usernameOf(typed: string): string | undefined {
    if (/\p{Default_Ignorable_Code_Point}/u.test(typed)) return undefined
    const name: string = typed.normalize('NFKC').toLowerCase().normalize('NFKC')
    //emergency: how a session without an account is named in the cluster and in the audit log
    return /^[\p{L}\p{N}][\p{L}\p{M}\p{N}._@-]{0,62}$/u.test(name) && name !== 'emergency' ? name : undefined
}
