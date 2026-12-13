export type PrFlowOptions = {
  base: string
  title: string | null
  body: string | null
  bodyFile: string | null
  mergeMethod: 'squash' | 'merge' | 'rebase'
  deleteBranch: boolean
  skipCheck: boolean
  waitOnly: boolean
  validateOnly: boolean
  pollSeconds: number
  timeoutMinutes: number
  help: boolean
}

export type WorkflowRunSummary = {
  databaseId: number
  status: string
  conclusion: string | null
  workflowName: string
  event?: string
  url?: string
}

export function parsePrFlowArgs(argv: string[]): PrFlowOptions
export function assertFeatureBranch(branch: string, base: string): void
export function evaluateWorkflowRuns(runs: WorkflowRunSummary[]): {
  state: 'waiting' | 'running' | 'passed' | 'failed'
  failedRuns: WorkflowRunSummary[]
  activeRuns: WorkflowRunSummary[]
}
