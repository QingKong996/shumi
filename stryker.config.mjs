const shardDir = process.env.STRYKER_SHARD
  ? `reports/mutation/${process.env.STRYKER_SHARD}`
  : 'reports/mutation'

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  packageManager: 'npm',
  testRunner: 'vitest',
  plugins: ['@stryker-mutator/vitest-runner'],
  vitest: {
    configFile: 'vitest.config.ts'
  },
  coverageAnalysis: 'perTest',
  ignoreStatic: true,
  mutate: [
    'src/core/*.ts',
    '!src/core/index.ts',
    'src/core/engine/*.ts',
    '!src/core/engine/index.ts',
    'src/adapters/codex/protocol-helpers.ts',
    'src/adapters/codex/tool-*.ts',
    'src/adapters/codex/jsonl-rpc.ts',
    'src/adapters/codex/session*.ts',
    'src/adapters/pi/protocol-helpers.ts',
    'src/adapters/pi/tool-normalizer.ts',
    'src/adapters/pi/rpc-transport.ts',
    'src/adapters/pi/session*.ts',
    'src/web/lib/autoscroll.ts',
    'src/web/lib/chat-groups.ts',
    'src/web/lib/utils.ts'
  ],
  ignorePatterns: ['ref/**', 'dist/**', 'reports/**', 'playwright-report/**', 'test-results/**'],
  reporters: ['progress', 'clear-text', 'html', 'json'],
  htmlReporter: {
    fileName: `${shardDir}/index.html`
  },
  jsonReporter: {
    fileName: `${shardDir}/mutation.json`
  },
  thresholds: {
    high: 80,
    low: 60,
    break: null
  },
  concurrency: 2
}
