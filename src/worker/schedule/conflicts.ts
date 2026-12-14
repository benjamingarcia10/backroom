/**
 * Conflicts for the Worker. The check itself lives in
 * `src/shared/conflicts.ts`, so a page and a save can never disagree. Import
 * it from here in Worker code.
 */
export {
  conflictReason,
  findConflicts,
  shiftMeetsTimeOff,
  type ApprovedTimeOff,
  type AvailabilityRule,
  type Conflict,
  type ConflictContext,
  type ConflictKind,
  type ConflictShift,
} from '../../shared/conflicts.ts'
