import { useLayoutEffect, useRef, useState } from 'react'
import type { LogTrendPoint } from '../../../shared/api.ts'
import { addDays, daysBetween, formatDate, type IsoDate } from '../../../shared/time.ts'
import { formatNumber } from './format.ts'
import styles from './Log.module.css'

const HEIGHT = 240
const MARGIN = { top: 12, right: 8, bottom: 44, left: 56 }
const RADIUS = 4
const GAP = 2

/** A round step for the value axis: 1, 2 or 5 times a power of ten. */
function niceStep(span: number, ticks: number): number {
  const raw = span / ticks
  const power = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 5, 10].find((factor) => factor * power >= raw) ?? 10
  return step * power
}

/** A column whose top corners are rounded and whose foot sits square on the baseline. */
function columnPath(x: number, y: number, width: number, height: number): string {
  const r = Math.min(RADIUS, width / 2, height)
  return `M${x},${y + height}V${y + r}Q${x},${y} ${x + r},${y}H${x + width - r}Q${x + width},${y} ${x + width},${y + r}V${y + height}Z`
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(640)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(240, Math.round(entry?.contentRect.width ?? 640))))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return { ref, width }
}

export interface TrendChartProps {
  points: LogTrendPoint[]
  from: IsoDate
  to: IsoDate
  /** The value axis title, such as the field's name. */
  valueLabel: string
}

/**
 * A field's daily totals as columns, one slot per day of the range, so a day
 * with nothing logged shows as a gap rather than a zero. The table beside it
 * carries the same numbers for anyone who cannot see the chart.
 */
export function TrendChart({ points, from, to, valueLabel }: TrendChartProps) {
  const { ref, width } = useWidth()
  const [active, setActive] = useState<LogTrendPoint | null>(null)
  const days = daysBetween(from, to) + 1
  const plotWidth = width - MARGIN.left - MARGIN.right
  const plotHeight = HEIGHT - MARGIN.top - MARGIN.bottom
  const band = plotWidth / days

  const highest = Math.max(0, ...points.map((point) => point.total))
  const lowest = Math.min(0, ...points.map((point) => point.total))
  const step = niceStep(highest - lowest || 1, 4)
  const top = Math.ceil(highest / step) * step || step
  const bottom = Math.floor(lowest / step) * step
  const y = (value: number) => MARGIN.top + ((top - value) / (top - bottom)) * plotHeight
  const xOf = (date: IsoDate) => MARGIN.left + daysBetween(from, date) * band
  const ticks = Array.from({ length: Math.round((top - bottom) / step) + 1 }, (_, index) => bottom + index * step)
  const labelEvery = Math.max(1, Math.ceil(days / Math.max(2, Math.floor(plotWidth / 72))))
  const dateTicks = Array.from({ length: days }, (_, index) => index).filter((index) => index % labelEvery === 0)

  return (
    <div ref={ref} className={styles.plot}>
      <svg
        className={styles.chart}
        width={width}
        height={HEIGHT}
        viewBox={`0 0 ${width} ${HEIGHT}`}
        role="img"
        aria-label={`${valueLabel}, daily totals from ${formatDate(from, 'short')} to ${formatDate(to, 'short')}. ${points.length} ${points.length === 1 ? 'day has' : 'days have'} entries. The table below lists each one.`}
        onPointerLeave={() => setActive(null)}
      >
        {ticks.map((tick) => (
          <g key={tick}>
            <line className={tick === 0 ? styles.baseline : styles.gridLine} x1={MARGIN.left} x2={width - MARGIN.right} y1={y(tick)} y2={y(tick)} />
            <text className={styles.axisText} x={MARGIN.left - 8} y={y(tick)} dy="0.32em" textAnchor="end">
              {formatNumber(tick)}
            </text>
          </g>
        ))}
        {dateTicks.map((index) => (
          <text key={index} className={styles.axisText} x={MARGIN.left + index * band + band / 2} y={HEIGHT - MARGIN.bottom + 16} textAnchor="middle">
            {formatDate(addDays(from, index), 'short')}
          </text>
        ))}
        <text className={styles.axisTitle} x={MARGIN.left + plotWidth / 2} y={HEIGHT - 6} textAnchor="middle">
          Day
        </text>
        <text className={styles.axisTitle} transform={`translate(14 ${MARGIN.top + plotHeight / 2}) rotate(-90)`} textAnchor="middle">
          {valueLabel}, daily total
        </text>
        {points.map((point) => {
          const x = xOf(point.date)
          const barWidth = Math.max(1, band - GAP)
          const zero = y(0)
          const end = y(point.total)
          return (
            <g key={point.date} className={active?.date === point.date ? styles.active : undefined} data-testid="trend-bar" data-date={point.date} data-total={point.total}>
              <rect className={styles.hit} x={x} y={MARGIN.top} width={band} height={plotHeight} onPointerEnter={() => setActive(point)} onPointerDown={() => setActive(point)} />
              <path className={styles.bar} d={columnPath(x + GAP / 2, Math.min(zero, end), barWidth, Math.max(1, Math.abs(zero - end)))} />
            </g>
          )
        })}
      </svg>
      {active && (
        <div className={styles.tooltip} style={{ left: xOf(active.date) + band / 2, top: y(Math.max(0, active.total)) }}>
          <strong>{formatNumber(active.total)}</strong> on {formatDate(active.date, 'medium')}
          {active.entries > 1 && ` (${active.entries} entries)`}
        </div>
      )}
    </div>
  )
}
