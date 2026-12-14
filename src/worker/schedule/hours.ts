/**
 * Hours for the Worker. The arithmetic lives in `src/shared/schedule.ts`, so
 * a page and a report can never disagree. Import it from here in Worker code.
 */
export { minutesByDay, minutesByPerson, shiftMinutes, totalMinutes, type ShiftTimes } from '../../shared/schedule.ts'
