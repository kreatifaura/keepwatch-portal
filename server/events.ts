type Listener = (event: { type: string; seq?: number }) => void

const listeners = new Set<Listener>()

export function subscribe(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function publish(event: { type: string; seq?: number }): void {
  for (const listener of listeners) {
    try {
      listener(event)
    } catch {
      // A broken stream must not affect ingest.
    }
  }
}
