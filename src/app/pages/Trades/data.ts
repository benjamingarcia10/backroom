import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { TradeCoworkersResponse, TradeSaved, TradesResponse } from '../../../shared/api.ts'
import type { TradeAction } from '../../../shared/domain.ts'
import type { TradeOfferInput } from '../../../shared/schemas.ts'
import { api } from '../../lib/api.ts'

const TRADES = 'trades'
const listKey = [TRADES, 'list'] as const

/** The navigation count: offers the person can take, and for a manager the trades waiting for them. */
export const tradeBadge = {
  queryKey: [TRADES, 'count'],
  queryFn: () => api<{ count: number }>('/trades/count'),
} as const

/** Everything the trades page shows. Pass false while the trades module is off. */
export function useTrades(enabled = true) {
  return useQuery({ queryKey: listKey, queryFn: () => api<TradesResponse>('/trades'), enabled })
}

/** Coworkers free to work one of your shifts, for offering it by name. */
export function useCoworkers(shiftId: string | null) {
  return useQuery({
    queryKey: [TRADES, 'coworkers', shiftId],
    queryFn: () => api<TradeCoworkersResponse>(`/trades/shifts/${shiftId}/coworkers`),
    enabled: shiftId !== null,
  })
}

/**
 * Every step of a trade. An approval moves a shift, so the schedule, and the
 * hours under it, are read again too.
 */
export function useTradeMutations() {
  const queryClient = useQueryClient()
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: [TRADES] })
    void queryClient.invalidateQueries({ queryKey: ['schedule'] })
  }
  const offer = useMutation({
    mutationFn: (input: TradeOfferInput) => api<TradeSaved>('/trades', { method: 'POST', body: input }),
    onSettled: refresh,
  })
  const act = useMutation({
    mutationFn: ({ id, action, note, override }: { id: string; action: TradeAction; note?: string | null; override?: boolean }) =>
      api<TradeSaved>(`/trades/${id}/${action}`, {
        method: 'POST',
        body: action === 'approve' || action === 'decline' ? { note, override } : undefined,
      }),
    onSettled: refresh,
  })
  return { offer, act }
}
