export default {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true }
    },
    {
      name: 'core-no-outer-layers',
      severity: 'error',
      from: { path: '^src/core/' },
      to: { path: '^src/(adapters|server|web)/' }
    },
    {
      name: 'core-no-node-builtins',
      severity: 'error',
      from: { path: '^src/core/' },
      to: { dependencyTypes: ['core'] }
    },
    {
      name: 'core-no-runtime-frameworks',
      severity: 'error',
      from: { path: '^src/core/' },
      to: { path: '^node_modules/(hono|@hono/node-server|ws|pino|react|react-dom)/' }
    },
    {
      name: 'core-vendor-is-leaf',
      severity: 'error',
      from: { path: '^src/core/vendor/' },
      to: { path: '^src/', pathNot: '^src/core/vendor/' }
    },
    {
      name: 'core-protocol-unidirectional',
      severity: 'error',
      from: { path: '^src/core/protocol\\.ts$' },
      to: { path: '^src/', pathNot: '^src/core/(protocol\\.ts$|vendor/)' }
    },
    {
      name: 'core-session-state-unidirectional',
      severity: 'error',
      from: { path: '^src/core/session-state\\.ts$' },
      to: { path: '^src/', pathNot: '^src/core/(protocol\\.ts$|session-state\\.ts$|vendor/)' }
    },
    {
      name: 'core-ports-unidirectional',
      severity: 'error',
      from: { path: '^src/core/ports/' },
      to: { path: '^src/', pathNot: '^src/core/(ports/|protocol\\.ts$)' }
    },
    {
      name: 'core-engine-unidirectional',
      severity: 'error',
      from: { path: '^src/core/engine/' },
      to: {
        path: '^src/',
        pathNot: '^src/core/(engine/|ports/|protocol\\.ts$|session-state\\.ts$|vendor/)'
      }
    },
    {
      name: 'adapters-depend-only-on-core',
      severity: 'error',
      from: { path: '^src/adapters/' },
      to: { path: '^src/(server|web)/' }
    },
    {
      name: 'adapters-no-cross-adapter-imports',
      severity: 'error',
      from: { path: '^src/adapters/([^/]+)/' },
      to: { path: '^src/adapters/', pathNot: '^src/adapters/$1/' }
    },
    {
      name: 'server-app-ports-only',
      severity: 'error',
      from: { path: '^src/server/app\\.ts$' },
      to: { path: '^src/', pathNot: '^src/(core/ports/|core/protocol\\.ts$|server/app\\.ts$)' }
    },
    {
      name: 'no-import-composition-roots',
      severity: 'error',
      from: { path: '^src/' },
      to: { path: '^src/(server/index\\.ts|web/main\\.tsx)$' }
    },
    {
      name: 'web-no-backend-or-core-engine',
      severity: 'error',
      from: { path: '^src/web/' },
      to: { path: '^src/(adapters/|server/|core/engine/|core/index\\.ts$)' }
    },
    {
      name: 'web-lib-unidirectional',
      severity: 'error',
      from: { path: '^src/web/lib/' },
      to: { path: '^src/web/', pathNot: '^src/web/lib/' }
    },
    {
      name: 'web-context-unidirectional',
      severity: 'error',
      from: { path: '^src/web/context/' },
      to: { path: '^src/web/', pathNot: '^src/web/context/' }
    },
    {
      name: 'web-adapters-unidirectional',
      severity: 'error',
      from: { path: '^src/web/adapters/' },
      to: { path: '^src/web/', pathNot: '^src/web/(adapters|lib)/' }
    },
    {
      name: 'web-hooks-unidirectional',
      severity: 'error',
      from: { path: '^src/web/hooks/' },
      to: { path: '^src/web/', pathNot: '^src/web/(hooks|context|lib)/' }
    },
    {
      name: 'web-components-unidirectional',
      severity: 'error',
      from: { path: '^src/web/components/' },
      to: { path: '^src/web/', pathNot: '^src/web/(components|hooks|context|lib)/' }
    },
    {
      name: 'web-app-no-concrete-adapters',
      severity: 'error',
      from: { path: '^src/web/App\\.tsx$' },
      to: { path: '^src/web/adapters/' }
    }
  ],
  options: {
    doNotFollow: {
      path: 'node_modules'
    },
    tsPreCompilationDeps: true,
    tsConfig: {
      fileName: 'tsconfig.web.json'
    },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      mainFields: ['module', 'main', 'types', 'typings']
    }
  }
}
