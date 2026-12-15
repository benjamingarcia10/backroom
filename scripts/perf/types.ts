export interface Measurement {
  label: string
  value: number
  unit: string
  /** The run fails when the value is above this. */
  budget: number
  detail?: string
  /** Reported against its budget without failing the run, for a number the local runtime cannot settle. */
  informational?: boolean
}

export interface Probe {
  name: string
  run(): Promise<Measurement[]>
}

export function median(values: number[]): number {
  if (values.length === 0) throw new Error('No samples to take a median of')
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const upper = sorted[middle] ?? 0
  return sorted.length % 2 === 1 ? upper : ((sorted[middle - 1] ?? 0) + upper) / 2
}
