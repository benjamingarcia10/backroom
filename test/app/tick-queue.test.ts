import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActingPerson } from '../../src/shared/api.ts'
import { ACTING_HEADER } from '../../src/shared/domain.ts'
import { api } from '../../src/app/lib/api.ts'
import { claimChange, keepsChangesFor, lastTurnEnded, setActing, setPinAsker, type Owner } from '../../src/app/lib/pinGate.ts'
import { createTickQueue, RETRY_MS, type TickQueue } from '../../src/app/pages/Today/tickQueue.ts'

const KEY = 'item:opening-1'
const MINUTE = 60_000

function person(personId: string, displayName: string): ActingPerson {
  return {
    personId,
    displayName,
    until: new Date(Date.now() + MINUTE).toISOString(),
    turnEnds: new Date(Date.now() + 20 * MINUTE).toISOString(),
  }
}

const teo = () => person('per-teo@example.com', 'Teo Example')
const priya = () => person('per-priya@example.com', 'Priya Example')

interface Sent {
  acting: string | null
  answer: (response: Response | Error) => Promise<void>
}

/** A network the test answers by hand, one request at a time. */
function network() {
  const sent: Sent[] = []
  vi.stubGlobal(
    'fetch',
    (_url: string, init: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        sent.push({
          acting: new Headers(init.headers).get(ACTING_HEADER),
          answer: async (response) => {
            if (response instanceof Error) reject(response)
            else resolve(response)
            await vi.advanceTimersByTimeAsync(0)
          },
        })
      }),
  )
  return sent
}

const ok = () => new Response(JSON.stringify({ item: {} }), { status: 200 })
const refusal = (status: number, code: string) => new Response(JSON.stringify({ error: { code, message: code } }), { status })
const offline = () => new TypeError('Failed to fetch')

let queue: TickQueue
let forget: () => void
let asked: number
const refused: Array<{ code: string; retried: boolean }> = []

function tick(owner: Owner) {
  queue.save(KEY, true, owner, {
    send: async (done, { actingAs }) => {
      await api('/tasks/checklist-items/opening-1', { method: 'PUT', body: { done }, actingAs })
    },
    onRefused: (error, retried) => refused.push({ code: error.code, retried }),
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  queue = createTickQueue()
  forget = keepsChangesFor(queue.dropOf)
  asked = 0
  refused.length = 0
  setPinAsker(async () => {
    asked += 1
    return null
  })
})

afterEach(() => {
  setActing(null)
  setPinAsker(null)
  forget()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('a tick on a shared device', () => {
  it('is sent under the person who tapped, and retried under them', async () => {
    const sent = network()
    setActing(teo())
    const owner = await claimChange()
    expect(owner).toEqual({ actingAs: teo().personId })
    tick(owner ?? { actingAs: null })

    await sent[0]?.answer(offline())
    expect(queue.snapshot().get(KEY)).toMatchObject({ status: 'failed', actingAs: teo().personId })

    await vi.advanceTimersByTimeAsync(RETRY_MS)
    expect(sent.map((request) => request.acting)).toEqual([teo().personId, teo().personId])
    await sent[1]?.answer(ok())
    expect(queue.snapshot().size).toBe(0)
  })

  it('is dropped when the turn passes to someone else, is never sent again, and the first person is told', async () => {
    const sent = network()
    setActing(teo())
    tick({ actingAs: teo().personId })
    await sent[0]?.answer(offline())

    setActing(priya())
    expect(queue.snapshot().size).toBe(0)
    expect(lastTurnEnded()).toEqual({ name: 'Teo Example', changes: 1, capped: false })

    await vi.advanceTimersByTimeAsync(RETRY_MS * 3)
    queue.retryFailed()
    expect(sent).toHaveLength(1)
    expect(asked).toBe(0)
  })

  it('ignores the answer to a tick already on its way when the turn ended', async () => {
    const sent = network()
    setActing(teo())
    tick({ actingAs: teo().personId })
    setActing(priya())
    expect(queue.snapshot().size).toBe(0)

    await sent[0]?.answer(refusal(409, 'acting_changed'))
    expect(queue.snapshot().size).toBe(0)
    expect(refused).toEqual([])
    await vi.advanceTimersByTimeAsync(RETRY_MS * 2)
    expect(sent).toHaveLength(1)
  })

  it('never opens the PIN prompt from a retry, even when the Worker asks for a PIN', async () => {
    const sent = network()
    setActing(teo())
    tick({ actingAs: teo().personId })
    await sent[0]?.answer(offline())

    await vi.advanceTimersByTimeAsync(RETRY_MS)
    await sent[1]?.answer(refusal(403, 'pin_required'))
    expect(asked).toBe(0)
    expect(queue.snapshot().size).toBe(0)
    expect(refused).toEqual([{ code: 'pin_required', retried: true }])
  })

  it('drops a failed tick when the turn ends with nobody after, and asks for no PIN', async () => {
    const sent = network()
    setActing(teo())
    tick({ actingAs: teo().personId })
    await sent[0]?.answer(offline())

    setActing(null)
    await vi.advanceTimersByTimeAsync(RETRY_MS * 3)
    expect(sent).toHaveLength(1)
    expect(asked).toBe(0)
    expect(lastTurnEnded()?.changes).toBe(1)
  })

  it('asks for a PIN at the tap when nobody is acting, and belongs to whoever entered it', async () => {
    setPinAsker(async () => {
      asked += 1
      setActing(priya())
      return priya()
    })
    expect(await claimChange()).toEqual({ actingAs: priya().personId })
    expect(asked).toBe(1)
  })

  it('refuses to send a change that names nobody', async () => {
    network()
    await expect(api('/tasks/checklist-items/opening-1', { method: 'PUT', body: { done: true } })).rejects.toThrow('names nobody')
  })

  it('says when a turn ran to its limit', async () => {
    const capped = { ...teo(), turnEnds: new Date(Date.now() + 1_000).toISOString(), until: new Date(Date.now() + 1_000).toISOString() }
    setActing(capped)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(lastTurnEnded()).toEqual({ name: 'Teo Example', changes: 0, capped: true })
  })
})

describe('a tick on a person’s own session', () => {
  it('names nobody, asks for no PIN, and is sent again until it lands', async () => {
    setPinAsker(null)
    const sent = network()
    const owner = await claimChange()
    expect(owner).toEqual({ actingAs: null })
    tick(owner ?? { actingAs: null })
    await sent[0]?.answer(offline())
    expect(queue.snapshot().get(KEY)?.status).toBe('failed')

    await vi.advanceTimersByTimeAsync(RETRY_MS)
    await sent[1]?.answer(ok())
    expect(sent.map((request) => request.acting)).toEqual([null, null])
    expect(queue.snapshot().size).toBe(0)
  })
})
