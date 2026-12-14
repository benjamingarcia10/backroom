import { execFile } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { promisify } from 'node:util'

const run = promisify(execFile)

interface ProcessRow {
  pid: number
  parent: number
  name: string
  cpuMs: number
}

async function windowsProcesses(): Promise<ProcessRow[]> {
  const { stdout } = await run(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,KernelModeTime,UserModeTime | ConvertTo-Json -Compress',
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  )
  const rows = JSON.parse(stdout) as Array<{
    ProcessId: number
    ParentProcessId: number
    Name: string
    KernelModeTime: number
    UserModeTime: number
  }>
  // Windows counts process time in units of 100 nanoseconds.
  return rows.map((row) => ({
    pid: row.ProcessId,
    parent: row.ParentProcessId,
    name: row.Name,
    cpuMs: (Number(row.KernelModeTime) + Number(row.UserModeTime)) / 10_000,
  }))
}

async function linuxProcesses(): Promise<ProcessRow[]> {
  const { stdout } = await run('getconf', ['CLK_TCK'])
  const ticksPerSecond = Number(stdout.trim()) || 100
  const rows: ProcessRow[] = []
  for (const entry of await readdir('/proc')) {
    if (!/^\d+$/.test(entry)) continue
    try {
      const stat = await readFile(`/proc/${entry}/stat`, 'utf8')
      // The name sits in brackets and may hold spaces, so the fields are counted from its closing bracket.
      const name = stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'))
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      rows.push({
        pid: Number(entry),
        parent: Number(fields[1]),
        name,
        cpuMs: ((Number(fields[11]) + Number(fields[12])) * 1000) / ticksPerSecond,
      })
    } catch {
      // The process ended between the listing and the read.
    }
  }
  return rows
}

async function psProcesses(): Promise<ProcessRow[]> {
  const { stdout } = await run('ps', ['-A', '-o', 'pid=,ppid=,cputime=,comm='])
  return stdout
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):([\d.]+)\s+(.*)$/.exec(line))
    .filter((match) => match !== null)
    .map((match) => ({
      pid: Number(match[1]),
      parent: Number(match[2]),
      name: match[7] ?? '',
      cpuMs:
        (Number(match[3] ?? 0) * 86_400 + Number(match[4] ?? 0) * 3600 + Number(match[5]) * 60 + Number(match[6])) * 1000,
    }))
}

/**
 * CPU time, in milliseconds, that the named processes below `rootPid` have
 * used since they started. Read it before and after a piece of work and
 * subtract, to learn what the work cost.
 */
export async function descendantCpuMs(rootPid: number, nameIncludes: string): Promise<number> {
  const rows =
    process.platform === 'win32'
      ? await windowsProcesses()
      : process.platform === 'linux'
        ? await linuxProcesses()
        : await psProcesses()
  const family = new Set([rootPid])
  let grew = true
  while (grew) {
    grew = false
    for (const row of rows) {
      if (family.has(row.parent) && !family.has(row.pid)) {
        family.add(row.pid)
        grew = true
      }
    }
  }
  const matching = rows.filter((row) => family.has(row.pid) && row.name.toLowerCase().includes(nameIncludes))
  if (matching.length === 0) throw new Error(`No "${nameIncludes}" process runs below process ${rootPid}`)
  return matching.reduce((total, row) => total + row.cpuMs, 0)
}
