import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { encodePiSessionDirName, PiHarnessAdapter } from '../../src/adapters/pi'

const CURRENT_DIR = dirname(fileURLToPath(import.meta.url))

export type PiE2EFixture = {
  adapter: PiHarnessAdapter
  projectDir: string
  cleanup: () => void
}

export function createPiE2EFixture(): PiE2EFixture {
  const root = mkdtempSync(join(tmpdir(), 'shumi-pi-e2e-'))
  const projectDir = join(root, 'pi-lab')
  const sessionsRoot = join(root, 'sessions')
  const projectSessionsDir = join(sessionsRoot, encodePiSessionDirName(projectDir))
  mkdirSync(projectDir, { recursive: true })
  mkdirSync(projectSessionsDir, { recursive: true })

  const sessionFile = join(projectSessionsDir, '2026-12-13_pi-hist-1.jsonl')
  writeFileSync(
    sessionFile,
    [
      JSON.stringify({
        type: 'session',
        version: 3,
        id: 'pi-hist-1',
        timestamp: '2026-12-13T10:00:00.000Z',
        cwd: projectDir
      }),
      JSON.stringify({
        type: 'model_change',
        id: 'm1',
        parentId: null,
        timestamp: '2026-12-13T10:00:01.000Z',
        provider: 'deepseek',
        modelId: 'deepseek-v4-pro'
      }),
      JSON.stringify({
        type: 'thinking_level_change',
        id: 't1',
        parentId: 'm1',
        timestamp: '2026-12-13T10:00:02.000Z',
        thinkingLevel: 'high'
      }),
      JSON.stringify({
        type: 'message',
        id: 'u1',
        parentId: 't1',
        timestamp: '2026-12-13T10:00:03.000Z',
        message: { role: 'user', content: 'Audit Pi CLI adapter', timestamp: 1797156003000 }
      }),
      JSON.stringify({
        type: 'message',
        id: 'a1',
        parentId: 'u1',
        timestamp: '2026-12-13T10:00:04.000Z',
        message: {
          role: 'assistant',
          provider: 'deepseek',
          model: 'deepseek-v4-pro',
          content: [
            { type: 'thinking', thinking: 'Reviewing Pi RPC framing' },
            { type: 'text', text: 'Restored Pi session from disk' },
            {
              type: 'toolCall',
              id: 'pi-hist-edit-1',
              name: 'edit',
              arguments: {
                path: 'src/pi-history.ts',
                edits: [{ oldText: 'oldPi', newText: 'newPi' }]
              }
            }
          ],
          timestamp: 1797156004000
        }
      }),
      JSON.stringify({
        type: 'message',
        id: 'r1',
        parentId: 'a1',
        timestamp: '2026-12-13T10:00:05.000Z',
        message: {
          role: 'toolResult',
          toolCallId: 'pi-hist-edit-1',
          toolName: 'edit',
          content: [{ type: 'text', text: 'Edited src/pi-history.ts' }],
          details: {
            patch:
              '--- a/src/pi-history.ts\n+++ b/src/pi-history.ts\n@@ -1,1 +1,1 @@\n-const oldPi = 1\n+const newPi = 2\n'
          },
          isError: false,
          timestamp: 1797156005000
        }
      }),
      JSON.stringify({
        type: 'session_info',
        id: 'i1',
        parentId: 'r1',
        timestamp: '2026-12-13T10:01:00.000Z',
        name: 'Pi disk session'
      })
    ].join('\n'),
    'utf8'
  )

  const mockCliScript = resolve(CURRENT_DIR, 'mock-pi-cli.mjs')
  let executable: string
  if (process.platform === 'win32') {
    executable = join(root, 'pi.cmd')
    writeFileSync(
      executable,
      `@echo off\r\n"${process.execPath}" "${mockCliScript}" %*\r\n`,
      'utf8'
    )
  } else {
    executable = join(root, 'pi')
    writeFileSync(
      executable,
      `#!/bin/sh\nexec "${process.execPath}" "${mockCliScript}" "$@"\n`,
      'utf8'
    )
    chmodSync(executable, 0o755)
  }

  process.env.SHUMI_PI_PATH = executable
  process.env.PI_CODING_AGENT_SESSION_DIR = sessionsRoot

  return {
    adapter: new PiHarnessAdapter(),
    projectDir,
    cleanup: () => {
      rmSync(root, { recursive: true, force: true })
    }
  }
}
