import type { Config } from './config.ts'
import { displayTime } from './config.ts'
import { type DB, audit, kvGet, kvSet } from './db.ts'
import { lastAcceptedAt } from './store.ts'

export type Sender = (text: string) => Promise<boolean>

export function telegramSender(cfg: Config): Sender {
  const token = cfg.WATCH_TELEGRAM_BOT_TOKEN
  const chat = cfg.WATCH_TELEGRAM_CHAT_ID
  return async (text) => {
    if (!token || !chat) {
      console.warn('watch: Telegram not configured; alert not sent')
      return false
    }
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(10_000),
      })
      return res.ok
    } catch {
      console.warn('watch: Telegram delivery failed')
      return false
    }
  }
}


export interface WatchState {
  silent: boolean
  lastAcceptedAt: number | null
  silenceSeconds: number
}

export function watchState(db: DB, cfg: Config): WatchState {
  return {
    silent: kvGet(db, 'watch_alerted') === '1',
    lastAcceptedAt: lastAcceptedAt(db),
    silenceSeconds: cfg.WATCH_SILENCE_SECONDS,
  }
}

/**
 * One dead-man evaluation. Alerts once when the feed goes silent and once
 * when it resumes. `startedAt` gives a fresh deployment a grace period.
 */
export async function checkWatch(db: DB, cfg: Config, send: Sender, now: number, startedAt: number): Promise<void> {
  const last = lastAcceptedAt(db)
  const reference = last ?? startedAt
  const silentFor = now - reference
  const alerted = kvGet(db, 'watch_alerted') === '1'
  const host = cfg.FEED_HOST_ID

  if (silentFor > cfg.WATCH_SILENCE_SECONDS && !alerted) {
    const minutes = Math.round(silentFor / 60)
    const lastText = last ? `Last valid snapshot: ${displayTime(last, cfg)}.` : 'No valid snapshot received since the portal started.'
    const ok = await send(
      `⚠️ Keepwatch Watchdog — no valid snapshot from ${host} for ${minutes} min.\n${lastText}\n${host} may be down, cut off, or its feed stopped. Check it directly.`,
    )
    if (ok) {
      kvSet(db, 'watch_alerted', '1')
      audit(db, 'watch.silent', `${minutes} min`)
    }
    return
  }

  if (alerted && silentFor <= cfg.WATCH_SILENCE_SECONDS && last) {
    const ok = await send(`🟢 Keepwatch Watchdog — signed snapshots from ${host} resumed at ${displayTime(last, cfg)}.`)
    if (ok) {
      kvSet(db, 'watch_alerted', '0')
      audit(db, 'watch.resumed')
    }
  }
}
