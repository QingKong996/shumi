import { createContext, useContext, type ReactNode } from 'react'

import type { ShumiClient } from '@core/ports'

const ShumiClientContext = createContext<ShumiClient | null>(null)

type ShumiClientProviderProps = {
  client: ShumiClient
  children: ReactNode
}

export function ShumiClientProvider({ client, children }: ShumiClientProviderProps) {
  return <ShumiClientContext.Provider value={client}>{children}</ShumiClientContext.Provider>
}

export function useShumiClient(): ShumiClient {
  const client = useContext(ShumiClientContext)
  if (!client) {
    throw new Error('useShumiClient must be used inside ShumiClientProvider')
  }
  return client
}
