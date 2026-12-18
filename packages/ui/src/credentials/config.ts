/**
 * What the programs of an AI want to know, in the form most of them read: Claude Code, Cursor, Trae and others
 * @param address
 * @param secret
 */
export const configOf = (address: string, secret: string): string => JSON.stringify({mcpServers: {k3nest: {type: 'http', url: address, headers: {Authorization: `Bearer ${secret}`}}}}, undefined, 2)
