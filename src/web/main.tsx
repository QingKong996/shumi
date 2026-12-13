import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { createHttpWsShumiClient } from '@/adapters/http-ws-client'
import { ShumiClientProvider } from '@/context/shumi-client-context'
import { App } from './App'
import './styles/main.css'

const client = createHttpWsShumiClient()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ShumiClientProvider client={client}>
      <App />
    </ShumiClientProvider>
  </StrictMode>
)
