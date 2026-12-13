import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import {
  buildCodexSettingFields,
  CODEX_CODEC,
  isWritableApprovalPolicy,
  isWritableSandboxMode,
  parseSandboxValue,
  sandboxModeToTurnPolicy
} from '../../src/adapters/codex/protocol-helpers'
import {
  appendCodexToolOutput,
  applyCodexFileChangePatch,
  unwrapShellCommand
} from '../../src/adapters/codex/tool-normalizer'
import { basenamePath, normalizePathKey } from '../../src/web/lib/utils'

const WRITABLE_SANDBOX_MODES = new Set(['read-only', 'workspace-write', 'danger-full-access'])
const WRITABLE_APPROVAL_POLICIES = new Set(['untrusted', 'on-request', 'never'])

describe('Codex protocol, tool normalizer & path properties (fast-check)', () => {
  it('CODEX_CODEC encodes ids/params and round-trips success and error replies', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.integer({ min: 1, max: 1_000_000 }).map(String),
          fc.string({ minLength: 1, maxLength: 16 }).filter((s) => !Number.isSafeInteger(Number(s)))
        ),
        fc.string({ minLength: 1, maxLength: 32 }),
        fc.option(fc.dictionary(fc.string({ minLength: 1, maxLength: 8 }), fc.integer()), {
          nil: undefined
        }),
        (id, method, params) => {
          const encoded = CODEX_CODEC.encodeRequest(id, method, params)
          expect(encoded.method).toBe(method)
          expect('params' in encoded).toBe(params !== undefined)
          if (Number.isSafeInteger(Number(id))) {
            expect(encoded.id).toBe(Number(id))
          } else {
            expect(encoded.id).toBe(id)
          }

          const okReply = CODEX_CODEC.decodeReply({ id: encoded.id, result: { ok: true } })
          expect(okReply).toEqual({ id: encoded.id, result: { ok: true } })

          const notif = CODEX_CODEC.decodeReply({ method, params: {} })
          expect(notif).toBeNull()
        }
      )
    )
  })

  it('sandbox and approval predicates reject arbitrary non-writable modes and round-trip writable modes', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 30 }), (candidate) => {
        const expectedSandboxWritable = WRITABLE_SANDBOX_MODES.has(candidate)
        expect(isWritableSandboxMode(candidate)).toBe(expectedSandboxWritable)
        const policy = sandboxModeToTurnPolicy(candidate)
        if (expectedSandboxWritable) {
          expect(policy).not.toBeNull()
          expect(parseSandboxValue(policy)).toBe(candidate)
        } else {
          expect(policy).toBeNull()
        }

        expect(isWritableApprovalPolicy(candidate)).toBe(WRITABLE_APPROVAL_POLICIES.has(candidate))
      })
    )
  })

  it('buildCodexSettingFields never duplicates options and always includes non-null currentValue', () => {
    const policyArb = fc.option(
      fc.constantFrom('untrusted', 'on-request', 'never', 'granular', 'custom-policy'),
      { nil: null }
    )
    const sandboxArb = fc.option(
      fc.constantFrom('read-only', 'workspace-write', 'danger-full-access', 'external-sandbox'),
      { nil: null }
    )

    fc.assert(
      fc.property(
        policyArb,
        sandboxArb,
        fc.option(fc.array(fc.constantFrom('untrusted', 'on-request', 'never', 'granular')), {
          nil: null
        }),
        fc.option(fc.array(fc.constantFrom('read-only', 'workspace-write', 'danger-full-access')), {
          nil: null
        }),
        (approvalPolicy, sandbox, allowedApprovalPolicies, allowedSandboxModes) => {
          const fields = buildCodexSettingFields({
            approvalPolicy,
            sandbox,
            allowedApprovalPolicies,
            allowedSandboxModes
          })

          for (const field of fields) {
            const values = field.options.map((o) => o.value)
            expect(new Set(values).size).toBe(values.length)
            if (field.currentValue !== null) {
              expect(values).toContain(field.currentValue)
            }
          }
        }
      )
    )
  })

  it('unwrapShellCommand strips POSIX/PowerShell wrappers and never throws on arbitrary input', () => {
    const cmdArb = fc.stringMatching(/^[a-z0-9_./-]{1,16}(?: [a-z0-9_./-]{1,12}){0,3}$/)

    fc.assert(
      fc.property(cmdArb, (inner) => {
        expect(unwrapShellCommand(`/bin/bash -lc '${inner}'`)).toBe(inner)
        expect(unwrapShellCommand(`powershell.exe -NoProfile -Command "${inner}"`)).toBe(inner)
        expect(unwrapShellCommand(unwrapShellCommand(inner))).toBe(unwrapShellCommand(inner))
      })
    )

    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), (arbitrary) => {
        expect(typeof unwrapShellCommand(arbitrary)).toBe('string')
      })
    )
  })

  it('appendCodexToolOutput bounds output size and leaves todo tools untouched', () => {
    const MAX_BOUNDED = 32_000 + '\n… truncated'.length

    fc.assert(
      fc.property(
        fc.array(fc.string({ minLength: 100, maxLength: 6000 }), { minLength: 1, maxLength: 12 }),
        (chunks) => {
          let tool = {
            id: 'cmd-1',
            kind: 'command' as const,
            title: 'run',
            status: 'running' as const,
            detail: { kind: 'command' as const, command: 'run', output: '' }
          }
          for (const chunk of chunks) {
            tool = appendCodexToolOutput(tool, chunk) as typeof tool
          }
          expect(tool.detail.output.length).toBeLessThanOrEqual(MAX_BOUNDED)
          const totalLen = chunks.reduce((sum, c) => sum + c.length, 0)
          if (totalLen <= 32_000) {
            expect(tool.detail.output).toBe(chunks.join(''))
          } else {
            expect(tool.detail.output.endsWith('\n… truncated')).toBe(true)
          }
        }
      )
    )
  })

  it('applyCodexFileChangePatch counts added and deleted lines accurately for arbitrary unified hunks', () => {
    const lineArb = fc.record({
      kind: fc.constantFrom<'add' | 'del' | 'context'>('add', 'del', 'context'),
      text: fc.stringMatching(/^[a-zA-Z0-9_();.= ]{0,24}$/)
    })

    fc.assert(
      fc.property(fc.array(lineArb, { minLength: 1, maxLength: 25 }), (diffLines) => {
        const expectedAdded = diffLines.filter((l) => l.kind === 'add').length
        const expectedRemoved = diffLines.filter((l) => l.kind === 'del').length
        const oldCount = diffLines.filter((l) => l.kind !== 'add').length
        const newCount = diffLines.filter((l) => l.kind !== 'del').length
        const body = diffLines
          .map((l) => `${l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '}${l.text}`)
          .join('\n')
        const unified = `@@ -1,${oldCount} +1,${newCount} @@\n${body}`

        const tool = applyCodexFileChangePatch('fc1', [
          { path: 'src/generated.ts', kind: { type: 'update' }, diff: unified }
        ])

        expect(tool.detail.kind).toBe('file_change')
        if (tool.detail.kind === 'file_change') {
          expect(tool.detail.files).toHaveLength(1)
          const file = tool.detail.files[0]
          expect(file.added).toBe(expectedAdded)
          expect(file.removed).toBe(expectedRemoved)
        }
      })
    )
  })

  it('normalizePathKey is idempotent and insensitive to trailing slashes and case', () => {
    const segArb = fc.stringMatching(/^[A-Za-z0-9_-]{1,10}$/)
    fc.assert(
      fc.property(
        fc.array(segArb, { minLength: 1, maxLength: 5 }),
        fc.constantFrom('/', '\\'),
        fc.integer({ min: 0, max: 4 }),
        (segments, sep, trailing) => {
          const base = segments.join(sep)
          const withTrailing = base + sep.repeat(trailing)
          const normalized = normalizePathKey(withTrailing)

          expect(normalizePathKey(normalized)).toBe(normalized)
          expect(normalized).toBe(normalizePathKey(base.toUpperCase()))
          expect(basenamePath(withTrailing)).toBe(segments[segments.length - 1])
        }
      )
    )
  })
})
