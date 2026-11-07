import type { EngineInterface, Register } from 'claude-code'

/** The line the agent is given: never how many or from whom, since more may come before it reads. */
export const NOTICE = 'BUS: Messages are waiting. Read them with the bus send tool, type read.'
/** The Port's protocol, which the bus checks on every request. */
const PROTOCOL = '1'
/** How long the bus has to answer before the hook says nothing. */
const PATIENCE_MS = 1000

/** The newest Message the agent was told of, so each arrival is told once. */
let told = 0

/** The newest unread Message's id, or null when none waits, the bus is not known here, or it does not answer in time. */
async function newest($: EngineInterface): Promise<number | null> {
  const bus = await $.env.get('COORD_BUS')
  const token = await $.env.get('COORD_TOKEN')
  if (!bus || !token) return null
  const asked = $.http.fetch(new URL('/api/send', bus).href, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-Coordinator-Port': PROTOCOL },
    body: JSON.stringify({ type: 'waiting', body: {} }),
  })
  const r = await Promise.race([asked, $.clock.sleep(PATIENCE_MS).then(() => null)])
  if (!r?.ok) return null
  return (JSON.parse(r.text) as { newest: number | null }).newest
}

/** The notice, once for each new arrival; nothing when none came or the bus cannot say. */
async function notice($: EngineInterface): Promise<string[]> {
  try {
    const id = await newest($)
    if (!id || id <= told) return []
    told = id
    return [NOTICE]
  } catch {
    return []
  }
}

/**
 * Tells the agent, inside its own session, when bus Messages wait for it: with each prompt sent and after each tool call it
 * asks the bus for its newest unread Message and adds the notice once for each new arrival. It only adds context: it never
 * starts, blocks, or extends a turn.
 */
export const register: Register = on => {
  on('prompt.submit', async ($, e, next) => {
    const said = await notice($)
    return next(said.length ? { ...e, context: [...(e.context ?? []), ...said] } : e)
  })

  on('tool.call', async ($, e, next) => {
    const r = await next(e)
    if (!('result' in r)) return r
    const said = await notice($)
    return said.length ? { ...r, context: [...(r.context ?? []), ...said] } : r
  })
}
