import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src/web'),
      '@core': resolve(__dirname, 'src/core')
    }
  },
  test: {
    clearMocks: true,
    include: ['tests/unit/**/*.{test,spec}.{ts,tsx}', 'tests/property/**/*.{test,spec}.{ts,tsx}']
  }
})
