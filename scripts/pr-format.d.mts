export type CommitEntry = {
  sha: string
  subject: string
  body: string
}

export type FormatValidationResult = {
  ok: boolean
  violations: string[]
}

export function containsNonEnglishCjk(text: string): boolean
export function parseGitLogCommits(raw: string): CommitEntry[]
export function validateCommitMessages(commits: CommitEntry[]): FormatValidationResult
export function validatePrTitle(title: string | null | undefined): FormatValidationResult
export function validatePrBody(body: string | null | undefined): FormatValidationResult
