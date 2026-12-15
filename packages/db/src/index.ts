export const DB_PACKAGE_NAME = '@tango/db' as const

export {
  type CreateDatabaseOptions,
  createDatabase,
  DATABASE_TIME_ZONE,
  type Database,
  type DatabaseHandle,
  type DatabaseSchema,
  type DatabaseTransaction,
} from './client'
export {
  checkDatabaseReady,
  expectedTableNames,
  findMissingTables,
} from './health'
export {
  type CardContent,
  type CardListFilter,
  type CardRecord,
  type ContentRepository,
  type CreateDeckInput,
  createContentRepository,
  type DeckSummary,
  hashCardContent,
  normalizeDeckName,
  type PurgeTrashedResult,
  type TrashedCard,
  type TrashedDeck,
  type UpdateDeckInput,
} from './repositories/content-repository'
export {
  createPrincipalRepository,
  type GuestSessionRecord,
  type IdentityCompletionOutcome,
  type IdentityCompletionResult,
  IdentityMergeKeyConflictError,
  InvalidMergeTargetError,
  type MergeCandidate,
  type MergeUsersInput,
  type MergeUsersResult,
  type PrincipalRecord,
  type PrincipalRepository,
  type PurgeExpiredGuestsResult,
} from './repositories/principal-repository'
export {
  createRateLimitRepository,
  type RateLimitRepository,
} from './repositories/rate-limit-repository'
export {
  type AppliedSchedule,
  CardNotFoundError,
  type CountInput,
  type CreateSessionInput,
  createStudyRepository,
  type QueuedCard,
  type QueueInput,
  type Rating,
  type RemainingCounts,
  type ReviewOutcome,
  type ScheduleRow,
  type ScheduleSeed,
  type StudyRepository,
  StudyStateConflictError,
  type SubmitReviewInput,
  type UndoLastReviewInput,
  type UndoOutcome,
  UndoUnavailableError,
} from './repositories/study-repository'
export * as schema from './schema'
export type { IdentityMergeStatus, PrincipalKind } from './schema/principals'
