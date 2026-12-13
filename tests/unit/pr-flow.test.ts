import { describe, expect, it } from 'vitest'

import {
  assertFeatureBranch,
  evaluateWorkflowRuns,
  parsePrFlowArgs
} from '../../scripts/pr-flow.mjs'
import {
  parseGitLogCommits,
  validateCommitMessages,
  validatePrBody,
  validatePrTitle
} from '../../scripts/pr-format.mjs'

describe('pr-flow helpers and format validators', () => {
  it('parses CLI options and validates numeric flags', () => {
    expect(parsePrFlowArgs([])).toMatchObject({
      base: 'master',
      mergeMethod: 'squash',
      deleteBranch: true,
      skipCheck: false,
      waitOnly: false,
      validateOnly: false,
      pollSeconds: 10,
      timeoutMinutes: 30
    })

    expect(
      parsePrFlowArgs([
        '--base',
        'main',
        '--title',
        'feat: demo',
        '--body-file',
        'pr.md',
        '--rebase',
        '--no-delete-branch',
        '--skip-check',
        '--wait-only',
        '--validate-only',
        '--poll-seconds',
        '5',
        '--timeout-minutes',
        '15'
      ])
    ).toMatchObject({
      base: 'main',
      title: 'feat: demo',
      bodyFile: 'pr.md',
      mergeMethod: 'rebase',
      deleteBranch: false,
      skipCheck: true,
      waitOnly: true,
      validateOnly: true,
      pollSeconds: 5,
      timeoutMinutes: 15
    })

    expect(() => parsePrFlowArgs(['--unknown'])).toThrow('Unknown option')
    expect(() => parsePrFlowArgs(['--poll-seconds', '1'])).toThrow('Invalid --poll-seconds')
    expect(() => parsePrFlowArgs(['--title'])).toThrow('Missing value for --title')
  })

  it('rejects protected, detached, or base branches', () => {
    expect(() => assertFeatureBranch('master', 'master')).toThrow('protected')
    expect(() => assertFeatureBranch('main', 'master')).toThrow('protected')
    expect(() => assertFeatureBranch('HEAD', 'master')).toThrow('protected')
    expect(() => assertFeatureBranch('release', 'release')).toThrow('matches base')
    expect(() => assertFeatureBranch('feat/demo', 'master')).not.toThrow()
  })

  it('evaluates workflow run lifecycle states accurately', () => {
    expect(evaluateWorkflowRuns([]).state).toBe('waiting')

    expect(
      evaluateWorkflowRuns([
        {
          databaseId: 1,
          status: 'in_progress',
          conclusion: null,
          workflowName: 'CI',
          event: 'pull_request'
        }
      ]).state
    ).toBe('running')

    expect(
      evaluateWorkflowRuns([
        {
          databaseId: 1,
          status: 'completed',
          conclusion: 'success',
          workflowName: 'CI',
          event: 'pull_request'
        }
      ]).state
    ).toBe('passed')

    expect(
      evaluateWorkflowRuns([
        {
          databaseId: 1,
          status: 'completed',
          conclusion: 'failure',
          workflowName: 'CI',
          event: 'pull_request'
        }
      ]).state
    ).toBe('failed')
  })

  it('validates English Conventional Commits across parsed git log entries', () => {
    const rawLog = [
      'aaaaaaa\x1ffeat(core): add port interface\x1fBody details in English\x1e',
      'bbbbbbb\x1ffix!: reject invalid payload\x1f\x1e'
    ].join('\n')
    const commits = parseGitLogCommits(rawLog)
    expect(commits).toHaveLength(2)
    expect(validateCommitMessages(commits)).toEqual({ ok: true, violations: [] })

    expect(validateCommitMessages([]).ok).toBe(false)

    const bad = validateCommitMessages([
      { sha: '1111111', subject: 'update stuff', body: '' },
      { sha: '2222222', subject: 'feat: 修复问题', body: '' },
      { sha: '3333333', subject: 'chore: clean up', body: '包含中文说明' }
    ])
    expect(bad.ok).toBe(false)
    expect(bad.violations).toHaveLength(3)
  })

  it('validates English Conventional PR title and Why/What/How/Tests body sections', () => {
    expect(validatePrTitle('feat(ci): add automated PR flow')).toEqual({ ok: true, violations: [] })
    expect(validatePrTitle('Add feature').ok).toBe(false)
    expect(validatePrTitle('feat: 新增脚本').ok).toBe(false)

    const validBody = [
      '## Why',
      'Automate PR validation and merge.',
      '',
      '## What',
      '- Add scripts/pr-flow.mjs',
      '',
      '## How',
      'Ran npm run check:precommit.',
      '',
      '## Tests',
      '- tests/unit/pr-flow.test.ts'
    ].join('\n')
    expect(validatePrBody(validBody)).toEqual({ ok: true, violations: [] })

    expect(validatePrBody('## Why\nOnly one section').ok).toBe(false)
    expect(validatePrBody('## Why\n\n## What\nA\n## How\nB\n## Tests\nC').ok).toBe(false)
    expect(validatePrBody('## What\nA\n## Why\nB\n## How\nC\n## Tests\nD').ok).toBe(false)
    expect(validatePrBody('## Why\n原因\n## What\nA\n## How\nB\n## Tests\nC').ok).toBe(false)
  })
})
