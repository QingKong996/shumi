import { describe, expect, it } from 'vitest'

import { HarnessRegistry, type HarnessAdapter } from '../../src/core'

function makeStubAdapter(id: string): HarnessAdapter {
  return {
    id,
    name: id.toUpperCase(),
    inspect: async () => ({
      id,
      name: id.toUpperCase(),
      available: true,
      executable: `/bin/${id}`,
      version: '1.0.0',
      cwd: null,
      models: [],
      currentSettings: { model: null, effort: null, values: {} },
      settingFields: []
    }),
    listSessions: async () => [],
    openSession: async () => {
      throw new Error('not implemented')
    }
  }
}

describe('HarnessRegistry', () => {
  it('registers, retrieves, lists, and requires adapters', () => {
    const registry = new HarnessRegistry()
    const codex = makeStubAdapter('codex')
    const pi = makeStubAdapter('pi')

    registry.register(codex)
    registry.register(pi)

    expect(registry.get('codex')).toBe(codex)
    expect(registry.get('missing')).toBeUndefined()
    expect(registry.require('pi')).toBe(pi)
    expect(registry.list()).toEqual([codex, pi])
  })

  it('throws on duplicate registration and missing required adapter', () => {
    const registry = new HarnessRegistry()
    registry.register(makeStubAdapter('codex'))

    expect(() => registry.register(makeStubAdapter('codex'))).toThrow(
      'Harness adapter "codex" is already registered'
    )
    expect(() => registry.require('unknown')).toThrow('Unknown harness adapter: unknown')
  })
})
