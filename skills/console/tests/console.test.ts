import { expect, test } from 'claude-code/testing'

test('no tool runs but the bus and skills', async ($, on) => {
  on('tool.call', () => ({ result: {} }))

  expect(await $.tool.call({ tool: 'Bash', command: 'ls' })).toHaveProperty('deny')
  expect(await $.tool.call({ tool: 'Read', file_path: '/etc/hosts' })).toHaveProperty('deny')
  expect(await $.tool.call({ tool: 'mcp__bus__send', type: 'read', body: {} } as never)).not.toHaveProperty('deny')
  expect(await $.tool.call({ tool: 'Skill', skill: 'coordinator-console:bus' } as never)).not.toHaveProperty('deny')
})
