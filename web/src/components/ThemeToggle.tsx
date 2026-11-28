import { setThemePref, useThemePref, type ThemePref } from '../lib/theme.ts'

const NEXT: Record<ThemePref, ThemePref> = { system: 'light', light: 'dark', dark: 'system' }
const LABEL: Record<ThemePref, string> = { system: 'System', light: 'Light', dark: 'Dark' }

const ICON: Record<ThemePref, string> = {
  system: 'M4 5h16v11H4zM9 20h6M12 16v4',
  light: 'M12 4V2M12 22v-2M4 12H2M22 12h-2M5.6 5.6 4.2 4.2M19.8 19.8l-1.4-1.4M5.6 18.4l-1.4 1.4M19.8 4.2l-1.4 1.4M12 8a4 4 0 100 8 4 4 0 000-8z',
  dark: 'M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z',
}

/** Cycles System → Light → Dark. `withLabel` shows the current choice as text. */
export function ThemeToggle({ withLabel = false }: { withLabel?: boolean }) {
  const pref = useThemePref()
  const next = NEXT[pref]
  return (
    <button
      type="button"
      onClick={() => setThemePref(next)}
      aria-label={`Theme: ${LABEL[pref]}. Switch to ${LABEL[next]}`}
      title={`Theme: ${LABEL[pref]} (click for ${LABEL[next]})`}
      className="inline-flex min-h-10 min-w-10 items-center justify-center gap-2 rounded-lg border border-line px-2.5 text-sm text-muted hover:text-ink"
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={ICON[pref]} />
      </svg>
      {withLabel && <span>{LABEL[pref]}</span>}
    </button>
  )
}
