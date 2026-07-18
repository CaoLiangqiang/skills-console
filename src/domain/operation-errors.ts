export type OperationErrorCode =
  | 'WRITE_LOCK_HELD'
  | 'WRITE_LOCK_TIMEOUT'
  | 'WRITE_LOCK_CORRUPT'
  | 'WRITE_LEASE_MISMATCH'
  | 'PROFILE_PLAN_STALE'
  | 'DOCTOR_PLAN_STALE'
  | 'OPERATION_PLAN_STALE'
  | 'REMOVE_SHARED_TARGET_CONFLICT'
  | 'REMOVE_GLOBAL_PROVENANCE_CONFLICT'
  | 'RESTORE_ALREADY_APPLIED'
  | 'SNAPSHOT_LEGACY_UNVERIFIED'
  | 'SNAPSHOT_UNSUPPORTED_SCHEMA'
  | 'SNAPSHOT_MALFORMED'
  | 'SNAPSHOT_NOT_FINALIZED'
  | 'RESTORE_CAPABILITY_UNSUPPORTED'
  | 'RESTORE_CONFLICT'
  | 'RESTORE_BACKUP_TAMPERED'
  | 'RESTORE_COMMIT_FAILED'
  | 'RESTORE_PATH_UNSAFE'
  | 'SNAPSHOT_CORRUPT';

export class OperationError extends Error {
  readonly code: OperationErrorCode;
  readonly details: Record<string, unknown> | undefined;

  constructor(
    code: OperationErrorCode,
    message: string,
    options: {cause?: unknown; details?: Record<string, unknown>} = {},
  ) {
    super(message, options.cause === undefined ? undefined : {cause: options.cause});
    this.name = 'OperationError';
    this.code = code;
    this.details = options.details;
  }
}
