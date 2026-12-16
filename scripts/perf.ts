/**
 * Runs one performance probe and fails when it is over budget.
 *
 *   npm run perf -- shell
 *
 * A probe lives in scripts/perf/ and is listed in `probes` below.
 */
import { auth } from './perf/auth.ts'
import { comms } from './perf/comms.ts'
import { hours } from './perf/hours.ts'
import { importProbe } from './perf/import.ts'
import { pin } from './perf/pin.ts'
import { pulse } from './perf/pulse.ts'
import { shell } from './perf/shell.ts'
import { sync } from './perf/sync.ts'
import type { Probe } from './perf/types.ts'
import { today } from './perf/today.ts'
import { trade } from './perf/trade.ts'
import { trend } from './perf/trend.ts'
import { week } from './perf/week.ts'

const probes: Probe[] = [shell, auth, week, comms, hours, today, trade, trend, pin, sync, importProbe, pulse]

const name = process.argv[2]
const probe = probes.find((candidate) => candidate.name === name)
if (!probe) {
  console.error(`Usage: npm run perf -- <probe>\nProbes: ${probes.map((candidate) => candidate.name).join(', ')}`)
  process.exit(2)
}

const measurements = await probe.run()
let over = false
for (const measurement of measurements) {
  const passed = measurement.value <= measurement.budget
  if (!measurement.informational) over ||= !passed
  console.log(
    `${measurement.informational ? 'INFO' : passed ? 'PASS' : 'FAIL'}  ${measurement.label}: ${measurement.value.toFixed(1)} ${measurement.unit} (budget ${measurement.budget} ${measurement.unit})`,
  )
  if (measurement.detail) console.log(`      ${measurement.detail}`)
}
process.exit(over ? 1 : 0)
