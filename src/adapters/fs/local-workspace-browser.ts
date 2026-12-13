import { existsSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import type { DirectoryEntry, DirectoryListing, WorkspaceBrowser } from '../../core'

const IGNORED_DIRS = new Set(['node_modules', '.git', '$RECYCLE.BIN', 'System Volume Information'])

export function listRootDirectories(): DirectoryEntry[] {
  const entries: DirectoryEntry[] = []
  const seen = new Set<string>()

  const pushUnique = (name: string, targetPath: string): void => {
    const normalized = resolve(targetPath)
    const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized
    if (seen.has(key) || !existsSync(normalized)) {
      return
    }
    seen.add(key)
    entries.push({ name, path: normalized })
  }

  pushUnique('Current', process.cwd())
  pushUnique('Home', homedir())

  if (process.platform === 'win32') {
    for (let code = 65; code <= 90; code += 1) {
      const drive = `${String.fromCharCode(code)}:\\`
      if (existsSync(drive)) {
        pushUnique(drive, drive)
      }
    }
  } else {
    pushUnique('/', '/')
  }

  return entries
}

export function listSubdirectories(targetPath?: string): DirectoryListing {
  const resolved = resolve(targetPath && targetPath.trim().length > 0 ? targetPath : homedir())
  const stat = statSync(resolved)

  if (!stat.isDirectory()) {
    throw new Error(`Not a directory: ${resolved}`)
  }

  const rawEntries = readdirSync(resolved, { withFileTypes: true })
  const entries: DirectoryEntry[] = []

  for (const dirent of rawEntries) {
    if (!dirent.isDirectory() || IGNORED_DIRS.has(dirent.name)) {
      continue
    }
    entries.push({ name: dirent.name, path: join(resolved, dirent.name) })
  }

  entries.sort((left, right) => left.name.localeCompare(right.name))

  const parentDir = dirname(resolved)
  const parent = parentDir !== resolved ? parentDir : null

  return {
    path: resolved,
    parent,
    entries
  }
}

export class LocalWorkspaceBrowser implements WorkspaceBrowser {
  listRoots(): DirectoryEntry[] {
    return listRootDirectories()
  }

  listDirectory(targetPath?: string): DirectoryListing {
    return listSubdirectories(targetPath)
  }
}
