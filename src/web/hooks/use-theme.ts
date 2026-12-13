import { useEffect, useState } from 'react'

import { loadTheme, saveTheme, type ThemeMode } from '@/lib/storage'

export function useTheme(): {
  theme: ThemeMode
  cycleTheme: () => void
} {
  const [theme, setTheme] = useState<ThemeMode>(loadTheme)

  useEffect(() => {
    saveTheme(theme)
    const root = document.documentElement
    const media = window.matchMedia('(prefers-color-scheme: dark)')

    const apply = (): void => {
      const dark = theme === 'dark' || (theme === 'system' && media.matches)
      root.classList.toggle('dark', dark)
    }

    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [theme])

  const cycleTheme = (): void => {
    setTheme((prev) => (prev === 'system' ? 'light' : prev === 'light' ? 'dark' : 'system'))
  }

  return { theme, cycleTheme }
}
