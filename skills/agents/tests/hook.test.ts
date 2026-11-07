import { expect, mock, test } from 'claude-code/testing'
import { NOTICE } from '../hooks/register'

/** Answers the bus's waiting check with the newest unread id the test sets, and counts the asks. */
function bus(on: Parameters<Parameters<typeof test>[1]>[1], answer: () => number | null) {
  const asks: { url: string; body?: string }[] = []
  on('http.fetch', ((_$: unknown, e: { url: string; init?: { body?: string } }) => {
    asks.push({ url: e.url, body: e.init?.body })
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ newest: answer() }) } }
  }) as never)
  return asks
}

test('after a tool call, the agent is told once for each new arrival', async ($, on) => {
  mock.env(on, { COORD_BUS: 'http://127.0.0.1:9/', COORD_TOKEN: 'tok' })
  mock.clock(on)
  let newest: number | null = 10
  const asks = bus(on, () => newest)
  on('tool.call', () => ({ result: {} }))

  expect(await $.tool.call({ tool: 'Bash', command: 'ls' })).toHaveProperty('context', [NOTICE])
  expect(await $.tool.call({ tool: 'Bash', command: 'ls' })).not.toHaveProperty('context')
  newest = 12
  expect(await $.tool.call({ tool: 'Bash', command: 'ls' })).toHaveProperty('context', [NOTICE])
  newest = null
  expect(await $.tool.call({ tool: 'Bash', command: 'ls' })).not.toHaveProperty('context')
  expect(asks).toHaveLength(4)
  expect(asks[0]).toEqual({ url: 'http://127.0.0.1:9/api/send', body: JSON.stringify({ type: 'waiting', body: {} }) })
})

test('a prompt carries the notice when a new Message waits', async ($, on) => {
  mock.env(on, { COORD_BUS: 'http://127.0.0.1:9/', COORD_TOKEN: 'tok' })
  mock.clock(on)
  bus(on, () => 20)
  let context: readonly string[] | undefined
  on('prompt.submit', (_$, e) => {
    context = e.context
    return { text: e.text }
  })
  await $.prompt.submit({ text: 'go on' })
  expect(context).toEqual([NOTICE])
})

test('with no bus to ask, the hook says nothing', async ($, on) => {
  mock.env(on, {})
  on('tool.call', () => ({ result: {} }))
  expect(await $.tool.call({ tool: 'Bash', command: 'ls' })).not.toHaveProperty('context')
})

test('a bus that does not answer within a second is not waited for', async ($, on) => {
  mock.env(on, { COORD_BUS: 'http://127.0.0.1:9/', COORD_TOKEN: 'tok' })
  const clock = mock.clock(on)
  on('http.fetch', (() => new Promise(() => {})) as never)
  on('tool.call', () => ({ result: {} }))
  const call = $.tool.call({ tool: 'Bash', command: 'ls' })
  await clock.advance(1000)
  expect(await call).not.toHaveProperty('context')
})
