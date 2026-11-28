import { useEffect, useRef } from 'react'
import * as echarts from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { GridComponent, MarkLineComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import type { Threshold } from '../lib/api.ts'
import { useTheme } from '../lib/theme.ts'
import { clock } from '../lib/format.ts'

echarts.use([LineChart, GridComponent, TooltipComponent, MarkLineComponent, CanvasRenderer])

function css(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

/** A metric over time with its warning/critical lines drawn on it. */
export function Chart({
  points,
  threshold,
  unit = '',
  height = 180,
  label,
  compact = false,
  from,
  to,
}: {
  points: { t: number; v: number }[]
  threshold?: Threshold
  unit?: string
  height?: number
  label: string
  compact?: boolean
  from?: number
  to?: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  const theme = useTheme()

  useEffect(() => {
    if (!ref.current) return
    const chart = echarts.init(ref.current, undefined, { renderer: 'canvas' })
    const ink = css('--muted')
    const line = css('--line')
    const marks = [
      threshold?.warning != null && { yAxis: threshold.warning, name: 'warning', lineStyle: { color: css('--warn'), type: 'dashed' } },
      threshold?.critical != null && { yAxis: threshold.critical, name: 'critical', lineStyle: { color: css('--crit'), type: 'dashed' } },
    ].filter(Boolean)

    chart.setOption({
      animation: false,
      grid: compact ? { left: 4, right: 4, top: 6, bottom: 6 } : { left: 44, right: 12, top: 12, bottom: 28 },
      tooltip: {
        trigger: 'axis',
        valueFormatter: (v: number) => `${v}${unit}`,
      },
      xAxis: {
        type: 'time',
        min: from != null ? from * 1000 : undefined,
        max: to != null ? to * 1000 : undefined,
        show: !compact,
        splitNumber: 4,
        axisLine: { lineStyle: { color: line } },
        axisLabel: {
          color: ink,
          hideOverlap: true,
          formatter: (v: number) => clock(v),
        },
      },
      yAxis: {
        type: 'value',
        show: !compact,
        splitLine: { lineStyle: { color: line } },
        axisLabel: { color: ink },
        max: threshold?.critical != null ? (v: { max: number }) => Math.ceil(Math.max(v.max, threshold.critical! * 1.1) / 10) * 10 : undefined,
      },
      series: [
        {
          type: 'line',
          name: label,
          showSymbol: points.length < 3,
          connectNulls: false,
          lineStyle: { width: 2, color: css('--accent') },
          itemStyle: { color: css('--accent') },
          data: points.map((p) => [p.t * 1000, p.v]),
          markLine: marks.length ? { symbol: 'none', silent: true, label: { show: false }, data: marks } : undefined,
        },
      ],
    })

    const observer = new ResizeObserver(() => chart.resize())
    observer.observe(ref.current)
    return () => {
      observer.disconnect()
      chart.dispose()
    }
  }, [points, threshold, unit, label, compact, from, to, theme])

  if (!points.length) {
    return (
      <div className="flex flex-col justify-center gap-2" style={{ height }}>
        <div className="hatch h-2 rounded" />
        <span className="text-xs text-muted">No history yet for {label.toLowerCase()}.</span>
      </div>
    )
  }

  return <div ref={ref} role="img" aria-label={`${label} over time`} style={{ height, width: '100%' }} />
}
