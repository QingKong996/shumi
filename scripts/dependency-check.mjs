import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { cruise } from 'dependency-cruiser'

export async function evaluateUnidirectionalDeps(rootDir, configPath = '.dependency-cruiser.mjs') {
  const fullConfigPath = resolve(rootDir, configPath)
  const imported = await import(pathToFileURL(fullConfigPath).href)
  const config = imported.default ?? imported

  const tsConfigFile = config.options?.tsConfig?.fileName
    ? resolve(rootDir, config.options.tsConfig.fileName)
    : null

  const result = await cruise(['src'], {
    baseDir: rootDir,
    validate: true,
    ruleSet: {
      forbidden: config.forbidden ?? []
    },
    doNotFollow: config.options?.doNotFollow ?? { path: 'node_modules' },
    tsPreCompilationDeps: config.options?.tsPreCompilationDeps ?? true,
    ...(tsConfigFile && existsSync(tsConfigFile) ? { tsConfig: { fileName: tsConfigFile } } : {}),
    enhancedResolveOptions: config.options?.enhancedResolveOptions
  })

  if (typeof result.output === 'string') {
    throw new Error('Unexpected string output from dependency-cruiser')
  }

  const violations = result.output.summary.violations
    .filter((v) => v.rule.severity === 'error')
    .map((v) => ({
      rule: v.rule.name,
      from: v.from,
      to: v.to,
      ...(v.cycle && v.cycle.length > 0 ? { cycle: v.cycle.map((step) => step.name) } : {})
    }))

  return {
    ok: violations.length === 0,
    totalModules: result.output.summary.totalCruised,
    totalDependencies: result.output.summary.totalDependenciesCruised,
    rulesChecked: (config.forbidden ?? []).length,
    violations
  }
}
