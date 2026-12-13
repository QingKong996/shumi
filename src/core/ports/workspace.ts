import type { DirectoryEntry, DirectoryListing } from '../protocol'

export interface WorkspaceBrowser {
  listRoots(): DirectoryEntry[]
  listDirectory(targetPath?: string): DirectoryListing
}
