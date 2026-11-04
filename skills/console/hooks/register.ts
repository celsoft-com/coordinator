import type { Register } from 'claude-code'

/** The console may use the bus and its skills, and nothing else, whatever else the engine offers it. */
const ALLOWED = new Set(['mcp__bus__send', 'Skill'])

export const register: Register = on => {
  on('tool.call', ($, e, next) =>
    ALLOWED.has(String(e.tool)) ? next(e) : { deny: `The console uses only the bus and its skills; ${e.tool} is not one of them.` },
  ).catch(($, e, next) => (next.called ? next(e) : { deny: 'The console uses only the bus and its skills.' }))
}
