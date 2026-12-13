import type { HarnessAdapter, HarnessRegistryPort } from '../ports/harness'

export class HarnessRegistry implements HarnessRegistryPort {
  private readonly adapters = new Map<string, HarnessAdapter>()

  register(adapter: HarnessAdapter): void {
    if (this.adapters.has(adapter.id)) {
      throw new Error(`Harness adapter "${adapter.id}" is already registered`)
    }
    this.adapters.set(adapter.id, adapter)
  }

  get(id: string): HarnessAdapter | undefined {
    return this.adapters.get(id)
  }

  require(id: string): HarnessAdapter {
    const adapter = this.adapters.get(id)
    if (!adapter) {
      throw new Error(`Unknown harness adapter: ${id}`)
    }
    return adapter
  }

  list(): HarnessAdapter[] {
    return [...this.adapters.values()]
  }
}
