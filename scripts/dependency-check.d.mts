export type DependencyViolation = {
  rule: string
  from: string
  to: string
  cycle?: string[]
}

export type UnidirectionalDepsReport = {
  ok: boolean
  totalModules: number
  totalDependencies: number
  rulesChecked: number
  violations: DependencyViolation[]
}

export function evaluateUnidirectionalDeps(
  rootDir: string,
  configPath?: string
): Promise<UnidirectionalDepsReport>
