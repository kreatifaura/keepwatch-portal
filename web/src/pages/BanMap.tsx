import { useEffect, useMemo, useRef, useState } from 'react'
import world from '../assets/ban-world.json'
import { num } from '../lib/format.ts'

const WIDTH = 1080
const HEIGHT = 510
const INK = '#68baff'
const ORIGIN = '#ffb65c'
type Coordinate = [longitude: number, latitude: number]

// The bundled Natural Earth data stores each point as a longitude/latitude pair.
const places = world.places as unknown as Record<string, Coordinate>
const outlines = world.outlines as Coordinate[][]
const names = new Intl.DisplayNames(['en'], { type: 'region' })
const destinations = Object.keys(places).sort((a, b) => countryName(a).localeCompare(countryName(b)))

function countryName(code: string) {
  return names.of(code) ?? code
}

function project([longitude, latitude]: Coordinate) {
  return { x: (longitude + 180) * WIDTH / 360, y: (85 - latitude) * HEIGHT / 150 }
}

function drawBase(context: CanvasRenderingContext2D) {
  context.fillStyle = '#08121f'
  context.fillRect(0, 0, WIDTH, HEIGHT)
  context.strokeStyle = '#152b40'
  context.beginPath()
  for (let longitude = -150; longitude <= 150; longitude += 30) {
    const { x } = project([longitude, 0])
    context.moveTo(x, 0)
    context.lineTo(x, HEIGHT)
  }
  for (let latitude = -60; latitude <= 60; latitude += 30) {
    const { y } = project([0, latitude])
    context.moveTo(0, y)
    context.lineTo(WIDTH, y)
  }
  context.stroke()
  context.fillStyle = '#132c42'
  context.strokeStyle = '#2e506a'
  for (const ring of outlines) {
    context.beginPath()
    ring.forEach((coordinate, index) => {
      const { x, y } = project(coordinate)
      if (index === 0) context.moveTo(x, y)
      else context.lineTo(x, y)
    })
    context.closePath()
    context.fill()
    context.stroke()
  }
}

function dot(context: CanvasRenderingContext2D, x: number, y: number, radius: number, color: string) {
  context.beginPath()
  context.arc(x, y, radius, 0, 2 * Math.PI)
  context.fillStyle = color
  context.fill()
}

function BanRoutes({ origins, destination }: {
  origins: [string, number][]
  destination: string
}) {
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const context = canvas.current?.getContext('2d')
    const base = document.createElement('canvas')
    base.width = WIDTH
    base.height = HEIGHT
    const background = base.getContext('2d')
    if (!context || !background) return
    drawBase(background)

    const destinationPoint = places[destination]
    if (!destinationPoint) return
    const target = project(destinationPoint)
    const routes = origins.flatMap(([code, count]) => {
      const origin = places[code]
      if (!origin || code === destination) return []
      const source = project(origin)
      return [{
        source,
        midpoint: {
          x: (source.x + target.x) / 2,
          y: Math.max(5, Math.min(source.y, target.y) - Math.min(125, Math.hypot(source.x - target.x, source.y - target.y) / 4)),
        },
        radius: Math.min(6, 2 + Math.log2(count)),
      }]
    })
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    function draw(time: number) {
      if (!context) return
      context.drawImage(base, 0, 0)
      routes.forEach(({ source, midpoint, radius }, index) => {
        context.beginPath()
        context.moveTo(source.x, source.y)
        context.quadraticCurveTo(midpoint.x, midpoint.y, target.x, target.y)
        context.strokeStyle = '#d7985299'
        context.lineWidth = 1.25
        context.stroke()
        dot(context, source.x, source.y, radius, ORIGIN)

        const t = motion.matches ? 0.76 : (time / 2300 + index * 0.137) % 1
        const u = 1 - t
        const x = u * u * source.x + 2 * u * t * midpoint.x + t * t * target.x
        const y = u * u * source.y + 2 * u * t * midpoint.y + t * t * target.y
        const angle = Math.atan2(u * (midpoint.y - source.y) + t * (target.y - midpoint.y),
          u * (midpoint.x - source.x) + t * (target.x - midpoint.x))
        context.save()
        context.translate(x, y)
        context.rotate(angle)
        context.fillStyle = ORIGIN
        context.beginPath()
        context.moveTo(8, 0)
        context.lineTo(-6, -4)
        context.lineTo(-3, 0)
        context.lineTo(-6, 4)
        context.closePath()
        context.fill()
        context.restore()
      })
      dot(context, target.x, target.y, 10, '#68baff40')
      dot(context, target.x, target.y, 4, INK)
      if (origins.some(([code]) => code === destination)) {
        context.strokeStyle = ORIGIN
        context.lineWidth = 2
        context.stroke()
      }
      if (!motion.matches && routes.length) frame = requestAnimationFrame(draw)
    }
    function restart() {
      cancelAnimationFrame(frame)
      draw(0)
    }
    restart()
    motion.addEventListener('change', restart)
    return () => {
      motion.removeEventListener('change', restart)
      cancelAnimationFrame(frame)
    }
  }, [origins, destination])

  return (
    <canvas ref={canvas} width={WIDTH} height={HEIGHT} className="h-auto w-full rounded-lg"
      role="img" aria-label={`Map of ban origin countries with arrows toward ${countryName(destination)}`} />
  )
}

export default function BanMap({ counts, host, open, onClose }: {
  counts: Record<string, number>
  host: string
  open: boolean
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [destination, setDestination] = useState('SG')
  const entries = useMemo(() => Object.entries(counts).filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1]), [counts])
  const origins = useMemo(() => entries.filter(([code]) => Object.hasOwn(places, code)), [entries])
  const unmapped = entries.filter(([code]) => !Object.hasOwn(places, code))
    .reduce((total, [, count]) => total + count, 0)

  useEffect(() => {
    if (open && dialog.current && !dialog.current.open) dialog.current.showModal()
  }, [open])

  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="ban-map-title"
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%_-_2rem)] max-w-[68rem] overflow-y-auto rounded-2xl border border-line bg-panel p-4 text-ink shadow-2xl backdrop:bg-black/55 sm:p-6">
      {open && <>
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="ban-map-title" className="text-xl font-semibold">Ban origins</h2>
            <p className="mt-1 text-sm text-muted">Approximate country locations from the latest ban snapshot. Arrows show direction to the selected destination.</p>
          </div>
          <form method="dialog">
            <button type="submit" className="min-h-10 rounded-lg border border-line px-4 text-sm">Close</button>
          </form>
        </div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3 text-sm">
          <label className="flex flex-wrap items-center gap-2">
            <span>Destination for {host}</span>
            <select value={destination} onChange={(event) => setDestination(event.target.value)}
              className="min-h-10 max-w-full rounded-lg border border-line bg-sunken px-3">
              {destinations.map((code) => <option key={code} value={code}>{countryName(code)}</option>)}
            </select>
          </label>
          <span className="text-muted">{num(origins.length)} mapped countries{unmapped > 0 && ` · ${num(unmapped)} bans without a map location`}</span>
        </div>
        <BanRoutes origins={origins} destination={destination} />
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-accent">Bans by country</summary>
          {entries.length ? (
            <ul className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {entries.map(([code, count]) => (
                <li key={code} className="flex justify-between gap-3 rounded-lg bg-sunken px-3 py-2">
                  <span>{/^[A-Z]{2}$/.test(code) ? countryName(code) : 'Unknown country'}</span>
                  <span className="font-mono">{num(count)}</span>
                </li>
              ))}
            </ul>
          ) : <p className="mt-2 text-muted">No bans in this snapshot.</p>}
        </details>
      </>}
    </dialog>
  )
}
