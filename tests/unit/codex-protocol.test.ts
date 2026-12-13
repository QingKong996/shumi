import { describe, expect, it } from 'vitest'

import {
  buildCodexSettingFields,
  CODEX_APPROVAL_KEY,
  CODEX_CODEC,
  CODEX_SANDBOX_KEY,
  isWritableApprovalPolicy,
  parseApprovalPolicy,
  parseSandboxValue,
  sandboxModeToTurnPolicy
} from '../../src/adapters/codex/protocol-helpers'

describe('Codex protocol helpers', () => {
  it('encodes numeric/string request ids and decodes replies with error fallbacks', () => {
    expect(CODEX_CODEC.encodeRequest('7', 'model/list', { limit: 10 })).toEqual({
      id: 7,
      method: 'model/list',
      params: { limit: 10 }
    })
    expect(CODEX_CODEC.encodeRequest('abc', 'ping', undefined)).toEqual({
      id: 'abc',
      method: 'ping'
    })

    expect(CODEX_CODEC.decodeReply({ method: 'notification' })).toBeNull()
    expect(CODEX_CODEC.decodeReply({ id: 1, method: 'server/request' })).toBeNull()
    expect(CODEX_CODEC.decodeReply({ id: 1, result: { ok: 1 } })).toEqual({
      id: 1,
      result: { ok: 1 }
    })
    expect(CODEX_CODEC.decodeReply({ id: '2', error: { code: -32600, message: 'bad' } })).toEqual({
      id: '2',
      error: { code: -32600, message: 'bad' }
    })
    expect(CODEX_CODEC.decodeReply({ id: 3, error: {} })).toEqual({
      id: 3,
      error: { code: -32000, message: 'Codex app-server request failed' }
    })
  })

  it('parses structured wire approval policies and sandbox policy variants', () => {
    expect(parseApprovalPolicy('on-request')).toBe('on-request')
    expect(parseApprovalPolicy({ granular: { rules: true } })).toBe('granular')
    expect(parseApprovalPolicy({ other: true })).toBeNull()
    expect(parseApprovalPolicy('')).toBeNull()
    expect(parseApprovalPolicy(null)).toBeNull()

    expect(parseSandboxValue({ type: 'readOnly' })).toBe('read-only')
    expect(parseSandboxValue({ type: 'workspaceWrite' })).toBe('workspace-write')
    expect(parseSandboxValue({ type: 'dangerFullAccess' })).toBe('danger-full-access')
    expect(parseSandboxValue({ type: 'externalSandbox' })).toBe('external-sandbox')
    expect(parseSandboxValue({ type: 'custom' })).toBe('custom')
    expect(parseSandboxValue(123)).toBeNull()

    expect(sandboxModeToTurnPolicy('danger-full-access')).toEqual({ type: 'dangerFullAccess' })
    expect(sandboxModeToTurnPolicy('read-only')).toEqual({
      type: 'readOnly',
      networkAccess: false
    })
    expect(sandboxModeToTurnPolicy('workspace-write')).toEqual({
      type: 'workspaceWrite',
      writableRoots: [],
      networkAccess: false,
      excludeTmpdirEnvVar: false,
      excludeSlashTmp: false
    })
    expect(sandboxModeToTurnPolicy('external-sandbox')).toBeNull()

    expect(isWritableApprovalPolicy('on-request')).toBe(true)
    expect(isWritableApprovalPolicy('untrusted')).toBe(true)
    expect(isWritableApprovalPolicy('never')).toBe(true)
    expect(isWritableApprovalPolicy('granular')).toBe(false)
  })

  it('builds setting fields respecting harness requirements and preserving non-standard active values', () => {
    const unrestricted = buildCodexSettingFields({
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write'
    })
    expect(unrestricted).toHaveLength(2)
    expect(unrestricted[0]).toMatchObject({
      key: CODEX_APPROVAL_KEY,
      currentValue: 'on-request'
    })
    expect(unrestricted[0].options.map((o) => o.value)).toEqual([
      'untrusted',
      'on-request',
      'never'
    ])
    expect(unrestricted[1]).toMatchObject({
      key: CODEX_SANDBOX_KEY,
      currentValue: 'workspace-write'
    })
    expect(unrestricted[1].options.map((o) => o.value)).toEqual([
      'read-only',
      'workspace-write',
      'danger-full-access'
    ])

    const restricted = buildCodexSettingFields({
      approvalPolicy: 'granular',
      sandbox: 'external-sandbox',
      allowedApprovalPolicies: ['on-request', 'untrusted'],
      allowedSandboxModes: ['read-only']
    })
    expect(restricted[0].options.map((o) => o.value)).toEqual([
      'granular',
      'on-request',
      'untrusted'
    ])
    expect(restricted[1].options.map((o) => o.value)).toEqual(['external-sandbox', 'read-only'])
  })
})
