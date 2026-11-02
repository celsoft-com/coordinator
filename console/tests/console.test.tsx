import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'coordinator-console',
  component: 'Pane',
  requestId: 'bus',
  props: {
    title: 'Bus',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const BUS: Record<string, unknown> = {
  slots: { slots: [{ slot: 'acme/api@login', state: 'blocked', status: 'waiting on a permission' }] },
  issues: { issues: [{ issue: 'acme/api#fix-login', title: 'Fix login', holder: 'acme/api@login' }] },
  history: { messages: [{ from: 'acme/api@login', to: 'sean' }, { from: 'sean', to: 'acme/api@login' }] },
}

test('the pane shows what the bus says, on every surface', async ($, on) => {
  on('command.register', () => ({ value: { command: 'bus-view' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  mock.clock(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('mcp.call', (_, e) => {
    const type = (e.args as { type: string }).type
    return { value: { content: [{ type: 'text', text: JSON.stringify(BUS[type]) }], isError: false } }
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'bus-view', args: '' })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ key: 'slot:acme/api@login' })).toBeDefined()
    expect(await ui.find({ key: 'issue:acme/api#fix-login' })).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /unread/ }))?.text).toContain('1 unread from acme/api@login')
    await ui.unmount()
  }
})

test('the band above the prompt sums up the bus on every surface, the phone included', async ($, on) => {
  on('command.register', () => ({ value: { command: 'bus-view' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  mock.clock(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('mcp.call', (_, e) => {
    const type = (e.args as { type: string }).type
    return { value: { content: [{ type: 'text', text: JSON.stringify(BUS[type]) }], isError: false } }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'bus-view', args: '' })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({
      plugin: 'coordinator-console', component: 'AbovePrompt', requestId: 'band', surface,
      props: { hasSurvey: false, isWorking: false, maxRows: 3, bodyColumns: 80 },
    } as never)
    expect((await ui.find({ type: 'Text', text: /Bus:/ }))?.text).toContain('1 running, 0 working, 1 blocked, 1 open issues, 1 unread')
    expect(await ui.find({ key: 'band-read' })).toBeDefined()
    await ui.unmount()
  }
})

test('no tool runs but the bus and skills', async ($, on) => {
  on('tool.call', () => ({ result: {} }))

  expect(await $.tool.call({ tool: 'Bash', command: 'ls' })).toHaveProperty('deny')
  expect(await $.tool.call({ tool: 'mcp__bus__send', type: 'read', body: {} } as never)).not.toHaveProperty('deny')
})
