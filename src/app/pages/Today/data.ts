import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import type {
  ChecklistItemTicked,
  ChecklistRunItemView,
  ChecklistTemplatesResponse,
  DayResponse,
  RecurringTasksResponse,
  TaskSaved,
  TaskView,
} from '../../../shared/api.ts'
import type { ChecklistTemplateInput, RecurringTaskInput, TaskInput } from '../../../shared/schemas.ts'
import type { IsoDate } from '../../../shared/time.ts'
import { api, type ApiRequestError } from '../../lib/api.ts'
import { itemKey, saveTick, taskKey } from './tickQueue.ts'

const TASKS = 'tasks'
export const todayKey = [TASKS, 'today'] as const
export const dayKey = (date: IsoDate) => [TASKS, 'day', date] as const
export const templatesKey = [TASKS, 'checklists'] as const
export const recurringKey = [TASKS, 'recurring'] as const

/** Today's checklists and tasks. Reading it also makes today's runs when the cron has not reached the day yet. */
export function useToday(enabled = true) {
  return useQuery({ queryKey: todayKey, queryFn: () => api<DayResponse>('/tasks/today'), enabled })
}

/** Any day, for a manager. Pass null to wait. */
export function useDay(date: IsoDate | null) {
  return useQuery({
    queryKey: dayKey(date ?? ''),
    queryFn: () => api<DayResponse>(`/tasks/day?date=${date}`),
    enabled: date !== null,
  })
}

export function useTemplates() {
  return useQuery({ queryKey: templatesKey, queryFn: () => api<ChecklistTemplatesResponse>('/tasks/checklists') })
}

export function useRecurring(enabled = true) {
  return useQuery({ queryKey: recurringKey, queryFn: () => api<RecurringTasksResponse>('/tasks/recurring'), enabled })
}

/**
 * Writes a saved item or task into every cached day that shows it. A read of
 * the day still on its way may have left the server before this save, as one
 * does on reconnect, so it is cancelled rather than let it land over the save.
 */
async function store(queryClient: QueryClient, change: { item: ChecklistRunItemView } | { task: TaskView }) {
  await queryClient.cancelQueries({ queryKey: [TASKS] })
  queryClient.setQueriesData<DayResponse>({ queryKey: [TASKS] }, (day) => {
    if (!day || !('locations' in day)) return day
    return {
      ...day,
      locations: day.locations.map((place) =>
        'item' in change
          ? { ...place, runs: place.runs.map((run) => ({ ...run, items: run.items.map((item) => (item.id === change.item.id ? change.item : item)) })) }
          : { ...place, tasks: place.tasks.map((task) => (task.id === change.task.id ? change.task : task)) },
      ),
    }
  })
}

/**
 * Ticks and unticks. The tick shows at once from the tick queue, and the
 * server's answer replaces it in the cached days when it arrives.
 */
export function useTicks(onRefused: (error: ApiRequestError) => void) {
  const queryClient = useQueryClient()
  const refused = (error: ApiRequestError) => {
    onRefused(error)
    void queryClient.invalidateQueries({ queryKey: [TASKS] })
  }
  return {
    tickItem: (id: string, done: boolean) =>
      saveTick(itemKey(id), done, {
        send: async (value) => {
          const { item } = await api<ChecklistItemTicked>(`/tasks/checklist-items/${id}`, { method: 'PUT', body: { done: value } })
          await store(queryClient, { item })
        },
        onRefused: refused,
      }),
    completeTask: (id: string, done: boolean) =>
      saveTick(taskKey(id), done, {
        send: async (value) => {
          const { task } = await api<TaskSaved>(`/tasks/${id}`, { method: 'PUT', body: { done: value } })
          await store(queryClient, { task })
        },
        onRefused: refused,
      }),
  }
}

/** Adds, removes and repeats tasks. Each refreshes every cached day when it is done. */
export function useTaskChanges() {
  const queryClient = useQueryClient()
  const refresh = () => queryClient.invalidateQueries({ queryKey: [TASKS] })
  return {
    add: useMutation({
      mutationFn: (input: TaskInput) => api<TaskSaved>('/tasks', { method: 'POST', body: input }),
      onSuccess: refresh,
    }),
    remove: useMutation({ mutationFn: (id: string) => api(`/tasks/${id}`, { method: 'DELETE' }), onSuccess: refresh }),
    repeat: useMutation({
      mutationFn: (input: RecurringTaskInput) => api<{ id: string }>('/tasks/recurring', { method: 'POST', body: input }),
      onSuccess: refresh,
    }),
    stopRepeating: useMutation({ mutationFn: (id: string) => api(`/tasks/recurring/${id}`, { method: 'DELETE' }), onSuccess: refresh }),
  }
}

export function useTemplateChanges() {
  const queryClient = useQueryClient()
  const refresh = () => queryClient.invalidateQueries({ queryKey: [TASKS] })
  return {
    save: useMutation({
      mutationFn: ({ id, input }: { id: string | null; input: ChecklistTemplateInput }) =>
        id ? api(`/tasks/checklists/${id}`, { method: 'PUT', body: input }) : api('/tasks/checklists', { method: 'POST', body: input }),
      onSuccess: refresh,
    }),
    remove: useMutation({ mutationFn: (id: string) => api(`/tasks/checklists/${id}`, { method: 'DELETE' }), onSuccess: refresh }),
  }
}
