import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { BusView, IssueRow, SlotRow } from '../types'

const PLUGIN = 'coordinator-console'
const PANE = 'bus'
const EVERY_MS = 15_000
const SHOWN_ISSUES = 8
/** The console may use the bus and its skills, and nothing else, whatever else the engine offers it. */
const ALLOWED = new Set(['mcp__bus__send', 'Skill'])
const STATE_COLOR: Record<string, string> = { working: 'green', blocked: 'red', starting: 'yellow' }

// Change the tag when BusView's fields change: it declines what an earlier version stored.
const view = atom({ plugin: 'coordinator-console', key: 'view' } as const, null, { shape: 'view-1' })

async function send($: EngineInterface, type: string, body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const out = await $.mcp.call('bus', 'send', { type, body })
  const text = out.content.map(b => ('text' in b && typeof b.text === 'string' ? b.text : '')).join('')
  if (out.isError) throw new Error(text || `${type} failed`)
  return JSON.parse(text)
}

async function refresh($: EngineInterface): Promise<void> {
  try {
    const [slots, issues, history] = await Promise.all([
      send($, 'slots', { live: true }),
      send($, 'issues', { state: 'open' }),
      send($, 'history', { with: 'sean', unread: true, limit: 100 }),
    ])
    const inbox = (history.messages as { to: string; from: string }[]).filter(m => m.to === 'sean')
    const next: BusView = {
      slots: (slots.slots as SlotRow[]).map(s => ({ slot: s.slot, state: s.state, status: s.status })),
      issues: (issues.issues as (IssueRow & { title: string })[]).map(i => ({ issue: i.issue, title: i.title, holder: i.holder })),
      unread: inbox.length,
      senders: [...new Set(inbox.map(m => m.from))].sort(),
      at: new Date(await $.clock.now()).toISOString().slice(11, 16),
      error: null,
    }
    await update($, view, () => next)
    const working = next.slots.filter(s => s.state === 'working').length
    const blocked = next.slots.filter(s => s.state === 'blocked').length
    $.ui.status(
      `bus: ${working} working` + (blocked ? `, ${blocked} blocked` : '') + (next.unread ? `, ${next.unread} unread` : ''),
    )
  } catch (err) {
    await update($, view, old => ({
      ...(old ?? { slots: [], issues: [], unread: 0, senders: [], at: '' }),
      error: (err as Error).message,
    }))
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'bus-view', description: 'Show the coordinator bus in a pane' })
    $.clock.every(EVERY_MS, () => void refresh($))
    void refresh($)
    void $.ui.open({ id: PANE, title: 'Bus' })
    return next(e)
  })

  // A surface that joins later (the Claude app over Remote Control) gets the pane too, where it docks panes.
  on('session.attach', async ($, e, next) => {
    void refresh($)
    void $.ui.open({ id: PANE, title: 'Bus' })
    return next(e)
  })

  on('command.run', { command: 'bus-view' }, async $ => {
    await refresh($)
    await $.ui.open({ id: PANE, title: 'Bus' })
    return { text: 'Bus pane opened.' }
  })

  on('tool.call', ($, e, next) =>
    ALLOWED.has(String(e.tool)) ? next(e) : { deny: `The console uses only the bus and its skills; ${e.tool} is not one of them.` },
  ).catch(($, e, next) => (next.called ? next(e) : { deny: 'The console uses only the bus and its skills.' }))

  on('turn.complete', async ($, e, next) => {
    void refresh($)
    return next(e)
  })

  // One line above the prompt on every surface, the phone included, which docks no pane.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const shown = await read($, view)
    if (e.props.hasSurvey || !shown) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const working = shown.slots.filter(s => s.state === 'working').length
    const blocked = shown.slots.filter(s => s.state === 'blocked').length
    return (
      <Box>
        <Text dimColor>
          Bus: {shown.slots.length} running, {working} working{blocked ? `, ${blocked} blocked` : ''}, {shown.issues.length} open
          issues{shown.unread ? `, ${shown.unread} unread ` : ' '}
        </Text>
        {shown.unread > 0 && (
          <Button key="band-read" label="Read" onPress={() => void $.prompt.submit({ text: 'Read my inbox and tell me what it says.' })} />
        )}
        <Button key="band-bus" label="Bus" onPress={() => void $.ui.open({ id: PANE, title: 'Bus' })} />
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const shown = await read($, view)
    const ask = (text: string) => () => void $.prompt.fill({ text, mode: 'replace' })
    if (!shown) return <Text dimColor>Reading the bus…</Text>
    return (
      <Box flexDirection="column">
        <Box>
          <Text dimColor>Updated {shown.at} </Text>
          <Button key="refresh" label="Refresh" onPress={() => refresh($)} />
        </Box>
        {shown.error && <Text color="red">The bus: {shown.error}</Text>}
        {shown.unread > 0 && (
          <Box>
            <Text bold>{shown.unread} unread from {shown.senders.join(', ')} </Text>
            <Button key="read" label="Read" onPress={() => void $.prompt.submit({ text: 'Read my inbox and tell me what it says.' })} />
          </Box>
        )}
        <Text bold>Running ({shown.slots.length})</Text>
        {shown.slots.length === 0 && <Text dimColor>No agents running.</Text>}
        {shown.slots.map(s => (
          <Button key={`slot:${s.slot}`} plain onPress={ask(`What is ${s.slot} doing?`)}>
            <Text color={STATE_COLOR[s.state]}>{s.state}</Text> {s.slot}
            {s.status ? <Text dimColor> {s.status}</Text> : ''}
          </Button>
        ))}
        <Text bold>Open issues ({shown.issues.length})</Text>
        {shown.issues.slice(0, SHOWN_ISSUES).map(i => (
          <Button key={`issue:${i.issue}`} plain onPress={ask(`Tell me about ${i.issue}.`)}>
            {i.issue} <Text dimColor>{i.title}{i.holder ? ` (${i.holder})` : ''}</Text>
          </Button>
        ))}
      </Box>
    )
  })
}
