"""
Maintenance service for cleanup and file monitoring operations
"""

import os
import itertools
import json
import threading
import time
import logging
import hashlib
from collections import deque
from datetime import datetime, timezone, timedelta
from typing import Dict, List, Optional
import uuid

from celery import states
from celery.exceptions import TimeoutError as CeleryTimeoutError
from sqlalchemy import text, or_, func, false
from pixelprobe.media_checker import (PixelProbe, load_exclusions_with_patterns,
                                      _read_with_timeout, FileReadTimeoutError)
from pixelprobe.models import (db, ScanResult, ScanSchedule, CleanupState,
                               CleanupFileDecision, FileChangesState, ScanReport,
                               LogEntry, AppConfig, ScanConfiguration)
from pixelprobe.services.notification_service import dispatch_event
from pixelprobe.services.scan_engine import finalize_scan
from pixelprobe.utils.helpers import (ProgressTracker, env_int, env_float,
                                      classify_path_existence, mark_operation_error,
                                      PATH_ABSENT, PATH_UNKNOWN)
from pixelprobe.utils.integrity import adopt_bitrot_baseline
from pixelprobe.constants import CONFIG_LOG_RETENTION_DAYS
from pixelprobe.utils.paths import is_path_excluded, is_path_under, like_prefix
from pixelprobe.utils.mounts import mount_matches_baseline
from pixelprobe.utils.security import PathTraversalError, get_allowed_scan_paths, validate_directory_path
from pixelprobe.progress_utils import (
    update_file_changes_progress_redis,
    clear_file_changes_progress_redis,
)

logger = logging.getLogger(__name__)


# Integrity-scan task timeout. Tasks whose results have not arrived within this
# many seconds are considered orphaned (worker died, broker lost the message,
# etc.) and dropped from the active set so the producer loop can keep moving.
# Override via the INTEGRITY_TASK_TIMEOUT_SECS environment variable.
#
# Default is 3h (was 30m): the hash task reads the WHOLE file, and PixelProbe
# scans files up to ~55GB. On slow/contended storage a 55GB sequential read can
# exceed 30 minutes, so a too-low timeout abandons (skips) the very largest files
# mid-hash. 3h covers ~55GB down to ~5MB/s; with the 5000-slot concurrency cap a
# few genuinely-dead tasks holding slots this long is harmless.
INTEGRITY_TASK_TIMEOUT_SECS = int(
    os.environ.get('INTEGRITY_TASK_TIMEOUT_SECS', 10800)
)

# Cleanup existence-check task timeout. These tasks stat() one path (~ms), so a
# task pending this long is lost (worker died, broker dropped it, result
# unreadable) and is abandoned as unverifiable - never deleted - so the
# producer loop cannot pin at max concurrency and spin forever.
CLEANUP_TASK_TIMEOUT_SECS = env_int('CLEANUP_TASK_TIMEOUT_SECS', 600, floor=60)

# Bounds on the orphan cleanup's confirmation: how long one filesystem read may
# take before it counts as no answer, and how many directories a held-back
# reason may name before it is summarised (it is stored in a 1000-character
# column and shown in a notification).
_PROBE_STAT_TIMEOUT_SECS = 15
_HOLD_REASON_DIRS = 3
# How much of a parent directory to read when asking whether the library above a
# vanished folder is still mounted, and how many of its files to look up.
_PROBE_LISTING_ENTRIES = 50
_PROBE_SAMPLE_FILES = 5
_CLEANUP_REPORT_PREVIEW = 100

# Consecutive stable-hash integrity checks (plus a clean rescan) required
# before a bitrot flag auto-expires and the stable content becomes the new
# baseline. Override via the BITROT_STABLE_CHECKS_TO_EXPIRE environment
# variable.
BITROT_STABLE_CHECKS_TO_EXPIRE = env_int('BITROT_STABLE_CHECKS_TO_EXPIRE', 2, floor=1)


def _size_tier(size_bytes):
    """Concurrency tier for a file size; must match the MAX_CONCURRENT_* gating."""
    if size_bytes < 10 * 1024 * 1024:
        return 'small'
    if size_bytes < 100 * 1024 * 1024:
        return 'medium'
    if size_bytes < 1024 * 1024 * 1024:
        return 'large'
    return 'huge'


def forget_task_result(task):
    """Delete a consumed result from the backend (best-effort).

    Results otherwise live for result_expires (24h): a full-library run leaves
    1M+ result keys in Redis, driving the noeviction store toward its memory
    cap - observed live as every broker/backend op slowing ~100x once ~1M
    files had been processed.
    """
    try:
        task.forget()
    except Exception:
        pass


def abandon_if_stuck(task_info, timeout_secs, label):
    """Revoke and drop a dispatched task whose result never arrived.

    Returns True when the task was abandoned (worker died, broker dropped the
    message, or its result is unreadable); callers count it as unverifiable
    work - never as a deletion candidate.
    """
    age = time.monotonic() - task_info.get('submitted_at', 0)
    if age <= timeout_secs:
        return False
    task = task_info['task']
    logger.warning("Abandoning stuck %s task id=%s path=%s age=%.0fs",
                   label, task.id, task_info.get('path'), age)
    try:
        task.revoke(terminate=False)
    except Exception:
        pass
    forget_task_result(task)
    return True


def safe_task_ready(task, max_retries=5, base_delay=1.0):
    """
    Safely check if a Celery task is ready with enhanced retry logic for Redis connection errors.

    v2.5.54: Enhanced with exponential backoff and connection pool reset.
    When Redis connection pool gets corrupted, all connections are bad.
    This wrapper resets the pool on first failure and uses exponential backoff.

    Celery's task.ready() uses its internal Redis connection which can get reset.
    This wrapper adds retry logic to handle transient connection failures.

    Args:
        task: Celery AsyncResult object
        max_retries: Number of retry attempts (default 5 for longer recovery window)
        base_delay: Base delay between retries in seconds (exponential backoff)

    Returns:
        bool: True if task is ready, False if not ready or on persistent error
    """
    import redis
    from pixelprobe.progress_utils import reset_redis_pool

    for attempt in range(max_retries):
        try:
            return task.ready()
        except (redis.ConnectionError, redis.TimeoutError, ConnectionResetError, AttributeError) as e:
            # Reset connection pool on first failure to get fresh connections
            if attempt == 0:
                reset_redis_pool()

            if attempt < max_retries - 1:
                delay = base_delay * (attempt + 1)  # Exponential backoff: 1s, 2s, 3s, 4s
                logger.warning(f"Redis error checking task status (attempt {attempt + 1}/{max_retries}), retrying in {delay}s: {type(e).__name__}: {e}")
                time.sleep(delay)
            else:
                logger.error(f"Failed to check task status after {max_retries} attempts: {type(e).__name__}: {e}")
                # Return False to keep task in active list and retry later
                return False
        except Exception as e:
            logger.error(f"Unexpected error checking task status: {type(e).__name__}: {e}")
            return False
    return False


def safe_task_get(task, timeout=1, max_retries=5, base_delay=1.0):
    """Get a completed task's result without AsyncResult.get().

    get() on the Redis backend subscribes to the task's result pub/sub channel
    even when the result is already stored, and these producer loops never
    read that socket; task.state/task.result poll the stored meta instead
    (served from the AsyncResult cache after the ready() gate).

    Mirrors get() semantics: returns the result on SUCCESS, raises the stored
    exception on FAILURE/REVOKED, raises celery TimeoutError if not ready
    within `timeout` seconds. Redis connection errors are retried with
    exponential backoff and a pool reset, as before.
    """
    import redis
    from pixelprobe.progress_utils import reset_redis_pool

    for attempt in range(max_retries):
        try:
            deadline = time.monotonic() + timeout
            while True:
                status = task.state
                if status in states.PROPAGATE_STATES:
                    result = task.result
                    if isinstance(result, Exception):
                        raise result
                    raise RuntimeError(f"Task {task.id} {status}: {result}")
                if status in states.READY_STATES:
                    return task.result
                if time.monotonic() >= deadline:
                    raise CeleryTimeoutError(
                        f"Task {task.id} result not ready after {timeout}s")
                time.sleep(0.1)
        except (redis.ConnectionError, redis.TimeoutError, ConnectionResetError, AttributeError) as e:
            # Reset connection pool on first failure to get fresh connections
            if attempt == 0:
                reset_redis_pool()

            if attempt < max_retries - 1:
                delay = base_delay * (attempt + 1)  # Exponential backoff: 1s, 2s, 3s, 4s
                logger.warning(f"Redis error getting task result (attempt {attempt + 1}/{max_retries}), retrying in {delay}s: {type(e).__name__}: {e}")
                time.sleep(delay)
            else:
                logger.error(f"Failed to get task result after {max_retries} attempts: {type(e).__name__}: {e}")
                raise


def _path_scope_conditions(scan_roots):
    """SQL conditions matching only rows inside the supplied directory roots."""
    return [or_(ScanResult.file_path == root,
                ScanResult.file_path.like(like_prefix(root), escape='\\'))
            for root in scan_roots]


def _path_exclusion_conditions(excluded_paths):
    """SQL conditions for literal excluded directories and * / ? path globs."""
    conditions = []
    for excluded_path in excluded_paths:
        if '*' not in excluded_path and '?' not in excluded_path:
            conditions.append(or_(
                ScanResult.file_path == excluded_path,
                ScanResult.file_path.like(like_prefix(excluded_path), escape='\\'),
            ))
            continue

        pieces = []
        for character in excluded_path:
            if character == '*':
                pieces.append('%')
            elif character == '?':
                pieces.append('_')
            elif character in ('%', '_', '\\'):
                pieces.append('\\' + character)
            else:
                pieces.append(character)
        like_pattern = ''.join(pieces)
        conditions.append(or_(
            ScanResult.file_path.like(like_pattern, escape='\\'),
            ScanResult.file_path.like(like_pattern.rstrip('/') + '/%', escape='\\'),
        ))
    return conditions


def _filename_pattern_like(pattern):
    """Translate the portable fnmatch subset used for excluded filenames."""
    pieces = []
    for character in pattern:
        if character == '*':
            pieces.append('%')
        elif character == '?':
            pieces.append('_')
        elif character in ('%', '_', '\\'):
            pieces.append('\\' + character)
        elif character in ('[', ']'):
            return None
        else:
            pieces.append(character)
    return ''.join(pieces)


def validate_maintenance_scan_roots(scan_roots):
    """Canonicalize roots and reject inaccessible or excluded directories."""
    if not isinstance(scan_roots, list) or not scan_roots:
        raise ValueError('scan_roots must be a non-empty list of directories')

    excluded_paths, _extensions, _patterns = load_exclusions_with_patterns()
    validated_roots = []
    for root in scan_roots:
        if not isinstance(root, str):
            raise ValueError('scan_roots must contain only directory paths')
        canonical = validate_directory_path(root)
        if any(is_path_excluded(canonical, _normalize_excluded_path(excluded))
               for excluded in excluded_paths):
            raise PathTraversalError(f'Scan root is excluded: {root}')
        if canonical not in validated_roots:
            validated_roots.append(canonical)
    return validated_roots


def _normalize_excluded_path(path):
    if '*' in path or '?' in path:
        return path
    return os.path.realpath(os.path.abspath(path))


def required_mounts_available(paths=None):
    """Check approved mount baselines for the requested maintenance scope."""
    configs = ScanConfiguration.query.filter_by(is_active=True, require_mount=True).all()
    targets = [os.path.realpath(path) for path in paths] if paths else None
    for config in configs:
        config_path = os.path.realpath(config.path)
        if targets and not any(is_path_under(target, config_path) for target in targets):
            continue
        matched, _ = mount_matches_baseline(
            config_path, config.mount_filesystem_type, config.mount_source, config.mount_root)
        if not matched:
            return False
    return True


def _apply_maintenance_scope(query, file_paths=None, scan_roots=None,
                             excluded_paths=None, excluded_extensions=None,
                             excluded_patterns=None):
    """Apply exact-file or directory-root scope without sibling overmatching."""
    if file_paths:
        return query.filter(ScanResult.file_path.in_(file_paths))

    if scan_roots is not None:
        if not scan_roots:
            return query.filter(false())
        query = query.filter(or_(*_path_scope_conditions(scan_roots)))
    if excluded_paths:
        query = query.filter(~or_(*_path_exclusion_conditions(excluded_paths)))
    if excluded_extensions:
        for extension in excluded_extensions:
            escaped_extension = (extension.lower().replace('\\', '\\\\')
                                 .replace('%', '\\%').replace('_', '\\_'))
            query = query.filter(~func.lower(ScanResult.file_path).like(
                '%' + escaped_extension, escape='\\'))
    if excluded_patterns:
        for pattern in excluded_patterns:
            like_pattern = _filename_pattern_like(pattern)
            if like_pattern is not None:
                query = query.filter(~ScanResult.file_path.like(
                    '%/' + like_pattern, escape='\\'))
    return query


def fetch_cleanup_batch(file_paths, scan_roots, excluded_paths, after_id,
                        batch_size, max_id=None, excluded_extensions=None,
                        excluded_patterns=None):
    """Fetch one bounded, keyset-paged cleanup candidate batch."""
    query = _apply_maintenance_scope(
        ScanResult.query.with_entities(ScanResult.id, ScanResult.file_path),
        file_paths=file_paths, scan_roots=scan_roots,
        excluded_paths=excluded_paths, excluded_extensions=excluded_extensions,
        excluded_patterns=excluded_patterns,
    )
    if after_id is not None:
        query = query.filter(ScanResult.id > after_id)
    if max_id is not None:
        query = query.filter(ScanResult.id <= max_id)
    return query.order_by(ScanResult.id.asc()).limit(batch_size).all()


def fetch_integrity_batch(file_paths, run_watermark, excluded_ids, batch_size,
                          largest_first=False, scan_roots=None,
                          excluded_paths=None, excluded_extensions=None,
                          excluded_patterns=None):
    """Fetch the stalest slice of the integrity queue as plain dicts.

    Queue order: never-checked files first (NULL last_integrity_check_date),
    then oldest check date, id as tiebreak. Rows stamped at or after
    run_watermark were already processed by this run and are skipped (the
    table never empties, so fetch-until-empty alone would loop forever).
    excluded_ids covers rows the ordering cannot exclude: in-flight tasks and
    rows whose timestamp write failed, neither of which have a committed
    fresh timestamp yet.

    Returned dicts are sorted smallest-first by default: small files backfill
    the wide small-file concurrency slots while the few large-file slots
    grind. Budgeted runs pass largest_first=True so big files start hashing
    early in the window instead of at the deadline.
    Plain dicts (not ORM rows) are immune to session expiration during the
    long-running producer loop and to concurrent row deletion (v2.5.61).
    """
    query = db.session.query(
        ScanResult.id,
        ScanResult.file_path,
        ScanResult.file_hash,
        ScanResult.file_size,
        ScanResult.last_modified,
        ScanResult.mtime_baseline_utc,
        ScanResult.bitrot_suspected,
        ScanResult.bitrot_candidate_hash
    ).filter(
        or_(
            func.coalesce(ScanResult.last_integrity_attempt_at,
                          ScanResult.last_integrity_check_date).is_(None),
            func.coalesce(ScanResult.last_integrity_attempt_at,
                          ScanResult.last_integrity_check_date) < run_watermark
        )
    )
    query = _apply_maintenance_scope(
        query, file_paths=file_paths, scan_roots=scan_roots,
        excluded_paths=excluded_paths, excluded_extensions=excluded_extensions,
        excluded_patterns=excluded_patterns,
    )
    if excluded_ids:
        query = query.filter(ScanResult.id.notin_(excluded_ids))
    rows = query.order_by(
        # Flagged files jump the queue so auto-expire resolves in a few runs
        # instead of a few full sweep cycles.
        ScanResult.bitrot_suspected.desc(),
        func.coalesce(ScanResult.last_integrity_attempt_at,
                      ScanResult.last_integrity_check_date).asc().nullsfirst(),
        ScanResult.id.asc()
    ).limit(batch_size).all()
    batch = [
        {
            'id': r.id,
            'file_path': r.file_path,
            'file_hash': r.file_hash,
            'file_size': r.file_size,
            'last_modified': r.last_modified,
            'mtime_baseline_utc': r.mtime_baseline_utc,
            'bitrot_suspected': r.bitrot_suspected,
            'bitrot_candidate_hash': r.bitrot_candidate_hash
        }
        for r in rows
    ]
    batch.sort(key=lambda x: x['file_size'] if x['file_size'] else 0,
               reverse=largest_first)
    return batch


class MaintenanceService:
    """Service for maintenance operations like cleanup and file monitoring"""
    
    def __init__(self, database_uri: str):
        self.database_uri = database_uri
        self.cleanup_thread: Optional[threading.Thread] = None
        self.file_changes_thread: Optional[threading.Thread] = None
        
        # Cleanup state
        self.cleanup_state = {
            'is_running': False,
            'phase': 'idle',
            'files_processed': 0,
            'total_files': 0,
            'orphaned_found': 0,
            'progress_percentage': 0,
            'start_time': None,
            'cancel_requested': False
        }
        self.cleanup_lock = threading.Lock()
        
        # File changes state
        self.file_changes_state = {
            'is_running': False,
            'phase': 'idle',
            'files_processed': 0,
            'total_files': 0,
            'changes_found': 0,
            'corrupted_found': 0,
            'progress_percentage': 0,
            'start_time': None,
            'cancel_requested': False
        }
        self.file_changes_lock = threading.Lock()
    
    def start_cleanup(self) -> Dict:
        """Start cleanup of orphaned database entries"""
        from flask import current_app

        if self.cleanup_thread and self.cleanup_thread.is_alive():
            raise RuntimeError("Cleanup operation already in progress")

        # Reset state
        with self.cleanup_lock:
            self.cleanup_state.update({
                'is_running': True,
                'phase': 'starting',
                'files_processed': 0,
                'total_files': 0,
                'orphaned_found': 0,
                'progress_percentage': 0,
                'start_time': time.time(),
                'cancel_requested': False
            })

        # Create cleanup state in database - ensure we have app context
        try:
            cleanup_record = CleanupState(
                start_time=datetime.now(timezone.utc),
                is_active=True,
                phase='starting',
                phase_number=1
            )
            db.session.add(cleanup_record)
            db.session.commit()
            cleanup_id = cleanup_record.id
        except Exception as e:
            logger.error(f"Error creating cleanup record: {str(e)}")
            # If we can't create DB record, still start cleanup with a UUID
            cleanup_id = str(uuid.uuid4())

        # Get app instance for thread context
        app = current_app._get_current_object()

        # Start cleanup in background with app context
        self.cleanup_thread = threading.Thread(
            target=self._run_cleanup_with_context,
            args=(app, cleanup_id)
        )
        self.cleanup_thread.start()

        return {
            'message': 'Cleanup operation started',
            'cleanup_id': cleanup_id
        }
    
    def start_file_changes_check(self) -> Dict:
        """Start checking for file changes"""
        from flask import current_app

        if self.file_changes_thread and self.file_changes_thread.is_alive():
            raise RuntimeError("File changes check already in progress")

        # Create unique check ID
        check_id = str(uuid.uuid4())

        # Reset state
        with self.file_changes_lock:
            self.file_changes_state.update({
                'is_running': True,
                'phase': 'starting',
                'files_processed': 0,
                'total_files': 0,
                'changes_found': 0,
                'corrupted_found': 0,
                'progress_percentage': 0,
                'start_time': time.time(),
                'cancel_requested': False
            })

        # Create file changes state in database - ensure we have app context
        try:
            file_changes_record = FileChangesState(
                check_id=check_id,
                start_time=datetime.now(timezone.utc),
                is_active=True,
                phase='starting',
                phase_number=1
            )
            db.session.add(file_changes_record)
            db.session.commit()
        except Exception as e:
            logger.error(f"Error creating file changes record: {str(e)}")

        # Get app instance for thread context
        app = current_app._get_current_object()

        # Start file changes check in background with app context
        self.file_changes_thread = threading.Thread(
            target=self._run_file_changes_check_with_context,
            args=(app, check_id)
        )
        self.file_changes_thread.start()

        return {
            'message': 'File changes check started',
            'check_id': check_id
        }
    
    def get_cleanup_status(self) -> Dict:
        """Get current cleanup status"""
        with self.cleanup_lock:
            return self.cleanup_state.copy()
    
    def get_file_changes_status(self) -> Dict:
        """Get current file changes check status"""
        with self.file_changes_lock:
            return self.file_changes_state.copy()
    
    def cancel_cleanup(self) -> Dict:
        """Cancel the current cleanup operation"""
        cleanup_record = CleanupState.query.order_by(CleanupState.id.desc()).first()
        
        if cleanup_record and cleanup_record.is_active:
            if hasattr(cleanup_record, 'cancel_requested'):
                cleanup_record.cancel_requested = True
            cleanup_record.progress_message = 'Cancellation requested...'
            db.session.commit()
            
            with self.cleanup_lock:
                self.cleanup_state['cancel_requested'] = True
            
            return {'message': 'Cleanup cancellation requested'}
        else:
            raise RuntimeError("No active cleanup operation to cancel")
    
    def cancel_file_changes(self) -> Dict:
        """Cancel the current file changes check"""
        file_changes_record = FileChangesState.query.order_by(FileChangesState.id.desc()).first()
        
        if file_changes_record and file_changes_record.is_active:
            if hasattr(file_changes_record, 'cancel_requested'):
                file_changes_record.cancel_requested = True
            file_changes_record.progress_message = 'Cancellation requested...'
            db.session.commit()
            
            with self.file_changes_lock:
                self.file_changes_state['cancel_requested'] = True
            
            return {'message': 'File changes check cancellation requested'}
        else:
            raise RuntimeError("No active file changes check to cancel")
    
    def reset_cleanup_state(self) -> Dict:
        """Force reset cleanup state"""
        # Mark all active cleanups as failed
        active_cleanups = CleanupState.query.filter_by(is_active=True).all()
        for cleanup in active_cleanups:
            cleanup.is_active = False
            cleanup.phase = 'failed'
            cleanup.end_time = datetime.now(timezone.utc)
            cleanup.progress_message = 'Force reset by user'
        
        db.session.commit()
        
        # Reset in-memory state
        with self.cleanup_lock:
            self.cleanup_state.update({
                'is_running': False,
                'phase': 'idle',
                'files_processed': 0,
                'total_files': 0,
                'orphaned_found': 0,
                'progress_percentage': 0,
                'start_time': None,
                'cancel_requested': False
            })
        
        return {'message': 'Cleanup state reset successfully'}
    
    def _run_cleanup_with_context(self, app, cleanup_id):
        """Run cleanup with app context"""
        with app.app_context():
            self._run_cleanup(cleanup_id)

    def _run_file_changes_check_with_context(self, app, check_id):
        """Run file changes check with app context"""
        with app.app_context():
            self._run_file_changes_check(check_id)

    def _run_cleanup(self, cleanup_id, file_paths=None, scan_roots=None,
                     schedule_id=None, trust_unreadable_dirs=False):
        """Run the cleanup operation

        Args:
            cleanup_id: ID of the cleanup record
            file_paths: Optional list of specific file paths to check (if None, checks all files)
            scan_roots: Optional directory roots to check recursively. Unlike
                file_paths, roots include only records below their boundary.
            schedule_id: Optional schedule ID for healthcheck integration
            trust_unreadable_dirs: Delete records whose directory can no longer
                be read. Only an operator can tell a deleted folder from an
                unreachable one, so this says they have: never set it for a
                scheduled run.
        """
        # Store schedule_id for report creation
        self._cleanup_schedule_id = schedule_id
        try:
            if scan_roots is not None:
                scan_roots = validate_maintenance_scan_roots(scan_roots)
            cleanup_record = db.session.get(CleanupState, cleanup_id)
            if not cleanup_record:
                logger.error(f"Cleanup record not found: {cleanup_id}")
                return
            if not required_mounts_available(scan_roots if scan_roots is not None else file_paths):
                self._handle_cleanup_error(
                    cleanup_id, 'Required storage mount is unavailable or does not match its approved baseline')
                return

            # Phase 1: Scanning database
            cleanup_record.phase = 'scanning_database'
            cleanup_record.phase_number = 1

            # Count first, then keyset-page candidates below. Loading every
            # path in a library before dispatching work made a large cleanup
            # consume GBs of worker memory.
            excluded_paths = excluded_extensions = excluded_patterns = None
            if scan_roots is not None:
                paths, excluded_extensions, excluded_patterns = load_exclusions_with_patterns()
                excluded_paths = [_normalize_excluded_path(path) for path in paths]
            scoped_query = _apply_maintenance_scope(
                ScanResult.query, file_paths=file_paths, scan_roots=scan_roots,
                excluded_paths=excluded_paths, excluded_extensions=excluded_extensions,
                excluded_patterns=excluded_patterns,
            )
            if file_paths:
                cleanup_record.progress_message = f'Phase 1 of 3: Scanning {len(file_paths)} specific file(s) in database...'
                logger.info("Cleanup scoped to %s specific file(s)", len(file_paths))
            elif scan_roots is not None:
                cleanup_record.progress_message = f'Phase 1 of 3: Scanning records under {len(scan_roots)} scan root(s)...'
                logger.info("Cleanup scoped to %s scan root(s)", len(scan_roots))
            else:
                cleanup_record.progress_message = 'Phase 1 of 3: Scanning database entries...'
                logger.info("Cleanup scanning all database entries")
            db.session.commit()

            total_files = scoped_query.count()
            max_candidate_id = scoped_query.with_entities(func.max(ScanResult.id)).scalar()
            
            cleanup_record.total_files = total_files
            cleanup_record.phase_total = total_files
            db.session.commit()
            
            with self.cleanup_lock:
                self.cleanup_state['total_files'] = total_files
                self.cleanup_state['phase'] = 'scanning_database'
            
            # Phase 2: Checking files in parallel using Celery tasks
            cleanup_record.phase = 'checking_files'
            cleanup_record.phase_number = 2
            cleanup_record.progress_message = f'Phase 2 of 3: Checking 0 / {total_files:,} files on filesystem (0%)...'
            db.session.commit()

            logger.info(f"Starting Phase 2: Parallel file existence checking for {total_files} files")

            # Import task
            from pixelprobe.tasks import check_file_exists_task

            # Parallel checking with throttling (similar to file changes check)
            max_active_tasks = 5000  # Limit concurrent tasks
            active_tasks = []  # [{'task', 'path', 'submitted_at'}]
            candidate_batch_size = env_int('CLEANUP_BATCH_SIZE', 5000, floor=100)
            pending_results = deque()
            last_candidate_id = None
            candidates_exhausted = False
            total_files_processed = 0
            orphaned_found = 0
            pending_decisions = []
            unknown_count = 0  # Files we could not verify (mount down, IO error, etc.)
            files_abandoned = 0
            phase2_start_time = time.time()  # Track start time for ETA calculation
            last_heartbeat_time = time.time()

            def flush_pending_decisions():
                nonlocal pending_decisions
                if not pending_decisions:
                    return
                db.session.bulk_insert_mappings(CleanupFileDecision, pending_decisions)
                db.session.commit()
                pending_decisions = []

            def write_cleanup_progress():
                pct = int((total_files_processed / total_files * 100)) if total_files > 0 else 0

                elapsed_seconds = time.time() - phase2_start_time
                if total_files_processed > 0:
                    avg_time_per_file = elapsed_seconds / total_files_processed
                    eta_seconds = avg_time_per_file * (total_files - total_files_processed)
                    eta_hours = int(eta_seconds // 3600)
                    eta_minutes = int((eta_seconds % 3600) // 60)
                    if eta_hours > 0:
                        eta_str = f"{eta_hours}h {eta_minutes}m"
                    elif eta_minutes > 0:
                        eta_str = f"{eta_minutes}m"
                    else:
                        eta_str = "<1m"
                else:
                    eta_str = "calculating..."

                cleanup_record.files_processed = total_files_processed
                cleanup_record.phase_current = total_files_processed
                cleanup_record.orphaned_found = orphaned_found
                cleanup_record.progress_message = (
                    f'Phase 2 of 3: Checking {total_files_processed:,} / {total_files:,} files ({pct}%) - '
                    f'{orphaned_found} orphaned found, {len(active_tasks)} active tasks, ETA: {eta_str}'
                )
                db.session.commit()

                with self.cleanup_lock:
                    self.cleanup_state['files_processed'] = total_files_processed
                    self.cleanup_state['orphaned_found'] = orphaned_found

            while pending_results or not candidates_exhausted or active_tasks:
                if self._is_cancelled(cleanup_record):
                    logger.info("Cleanup cancelled during file checking")
                    break

                # Heartbeat every 10 s: the only progress writer for this loop
                # (a count-based write here misses bursts and floods commits;
                # the log line makes a stalled loop visible)
                current_time = time.time()
                if current_time - last_heartbeat_time >= 10:
                    write_cleanup_progress()
                    logger.info(
                        f"Cleanup progress: {total_files_processed}/{total_files} processed, "
                        f"{len(active_tasks)} active, {len(pending_results)} pending, "
                        f"{files_abandoned} abandoned"
                    )
                    last_heartbeat_time = current_time

                if not pending_results and not candidates_exhausted:
                    pending_results.extend(fetch_cleanup_batch(
                        file_paths, scan_roots, excluded_paths, last_candidate_id,
                        candidate_batch_size, max_id=max_candidate_id,
                        excluded_extensions=excluded_extensions,
                        excluded_patterns=excluded_patterns,
                    ))
                    if pending_results:
                        last_candidate_id = pending_results[-1].id
                    else:
                        candidates_exhausted = True

                # Submit new tasks while under the limit.
                while len(active_tasks) < max_active_tasks and pending_results:
                    result = pending_results.popleft()

                    # Submit file existence check task
                    task = check_file_exists_task.apply_async(
                        args=[result.id, result.file_path],
                        priority=6
                    )
                    active_tasks.append({
                        'task': task,
                        'path': result.file_path,
                        'submitted_at': time.monotonic(),
                    })

                # Collect completed tasks and free up slots
                still_active = []
                for task_info in active_tasks:
                    task = task_info['task']
                    if safe_task_ready(task):
                        try:
                            check_result = safe_task_get(task, timeout=1)
                            total_files_processed += 1

                            # Only a definitive 'absent' is an orphan. Anything
                            # else ('unknown' from a mount/IO error, or an
                            # unexpected/missing value) is skipped, never deleted
                            # -- defaulting to "skip" keeps the data-loss guard
                            # intact even if the result shape is unexpected.
                            status = check_result.get('status')
                            if status == 'absent':
                                pending_decisions.append({
                                    'cleanup_run_id': cleanup_record.cleanup_id,
                                    'scan_result_id': check_result['file_id'],
                                    'file_path': check_result['file_path'],
                                    'decision': 'pending',
                                    'created_at': datetime.now(timezone.utc),
                                })
                                orphaned_found += 1
                                if len(pending_decisions) >= candidate_batch_size:
                                    flush_pending_decisions()
                                logger.info(f"Found orphaned entry: {check_result['file_path']}")
                            elif status != 'exists':
                                unknown_count += 1
                                logger.warning(f"Skipping unverifiable entry (not deleting): {check_result['file_path']}")
                        except Exception as e:
                            logger.error(f"Error processing existence check result: {e}")
                            total_files_processed += 1
                        finally:
                            forget_task_result(task)
                    elif abandon_if_stuck(task_info, CLEANUP_TASK_TIMEOUT_SECS, 'existence-check'):
                        # Abandoned work counts as unverifiable - NEVER deleted
                        files_abandoned += 1
                        unknown_count += 1
                        total_files_processed += 1
                    else:
                        still_active.append(task_info)

                active_tasks = still_active

                # Always wait while work remains. The final submitted tasks used
                # to busy-poll because no undispatched rows remained.
                if active_tasks:
                    time.sleep(0.1)  # Brief sleep to avoid busy waiting

            flush_pending_decisions()

            # Final update
            cleanup_record.files_processed = total_files_processed
            cleanup_record.orphaned_found = orphaned_found
            db.session.commit()

            logger.info(f"Phase 2 complete: Checked {total_files_processed} files, "
                        f"found {orphaned_found} orphaned, {unknown_count} unverifiable (skipped), "
                        f"{files_abandoned} abandoned")

            if not required_mounts_available(scan_roots if scan_roots is not None else file_paths):
                self._handle_cleanup_error(
                    cleanup_id, 'Required storage mount is unavailable or does not match its approved baseline')
                self._create_cleanup_report(cleanup_record)
                return

            # Only rows whose absence could be confirmed may be deleted. A
            # trusted run is the operator answering for the rows the run before
            # it held; more unreadable rows than that means something else
            # changed, and their confirmation does not cover it.
            ceiling = self._trust_ceiling(cleanup_id) if trust_unreadable_dirs else None
            (eligible_count, unconfirmed_count, returned_count,
             hold_reason) = self._confirm_cleanup_decisions(
                 cleanup_record.cleanup_id, trust_unreadable_dirs=trust_unreadable_dirs,
                 batch_size=candidate_batch_size)
            if trust_unreadable_dirs and eligible_count > ceiling:
                msg = (f'Aborted: {eligible_count:,} records are missing a readable '
                       f'directory, more than the {ceiling:,} you confirmed, so storage may '
                       f'have gone offline since. No entries were deleted.')
                logger.error(msg)
                self._hold_eligible_cleanup_decisions(
                    cleanup_record.cleanup_id, 'trust_ceiling_exceeded')
                mark_operation_error(cleanup_record, msg)
                cleanup_record.progress_message = msg
                cleanup_record.records_kept = eligible_count + unconfirmed_count
                db.session.commit()
                # A run that deleted nothing still has to leave a record.
                self._create_cleanup_report(cleanup_record)
                with self.cleanup_lock:
                    self.cleanup_state['is_running'] = False
                    self.cleanup_state['phase'] = 'error'
                return

            # The count now means what the run will act on, so the completion
            # message and the report cannot claim the phase 2 figure.
            cleanup_record.orphaned_found = eligible_count
            cleanup_record.records_kept = unconfirmed_count
            db.session.commit()

            if returned_count:
                logger.warning(f"{returned_count:,} flagged file(s) are readable again since "
                               f"phase 2 and were left alone; storage may have flapped mid-run")
            if unconfirmed_count:
                logger.warning(f"Holding back {unconfirmed_count:,} flagged file(s): {hold_reason}")

            # Check if cancelled before proceeding to deletion phase
            if self._is_cancelled(cleanup_record):
                logger.info("Cleanup cancelled before deletion phase")
                cleanup_record.phase = 'cancelled'
                cleanup_record.progress_message = 'Cleanup cancelled by user'
                cleanup_record.is_active = False
                cleanup_record.end_time = datetime.now(timezone.utc)
                db.session.commit()
                
                with self.cleanup_lock:
                    self.cleanup_state['is_running'] = False
                    self.cleanup_state['phase'] = 'cancelled'
                self._create_cleanup_report(cleanup_record)
                return
            
            # Phase 3: Delete orphaned entries from database
            if eligible_count:
                cleanup_record.phase = 'deleting_entries'
                cleanup_record.phase_number = 3
                cleanup_record.progress_message = f'Phase 3 of 3: Removing {eligible_count} orphaned entries from database...'
                cleanup_record.total_files = eligible_count
                cleanup_record.phase_total = eligible_count
                cleanup_record.files_processed = 0
                cleanup_record.phase_current = 0
                db.session.commit()

                deleted_count = 0
                batch_size = 50
                last_decision_id = 0

                while True:
                    if self._is_cancelled(cleanup_record):
                        break

                    decisions = (CleanupFileDecision.query.filter(
                        CleanupFileDecision.cleanup_run_id == cleanup_record.cleanup_id,
                        CleanupFileDecision.decision == 'eligible',
                        CleanupFileDecision.id > last_decision_id,
                    ).order_by(CleanupFileDecision.id).limit(batch_size).all())
                    if not decisions:
                        break
                    last_decision_id = decisions[-1].id
                    decision_by_result = {decision.scan_result_id: decision for decision in decisions}
                    existing_ids = {row[0] for row in ScanResult.query.with_entities(ScanResult.id).filter(
                        ScanResult.id.in_(decision_by_result)).all()}
                    if existing_ids:
                        ScanResult.query.filter(ScanResult.id.in_(existing_ids)).delete(
                            synchronize_session=False)
                    now = datetime.now(timezone.utc)
                    for result_id, decision in decision_by_result.items():
                        if result_id in existing_ids:
                            decision.decision = 'deleted'
                            decision.reason = 'media_absent_confirmed'
                            deleted_count += 1
                            logger.info(f"Removed orphaned inventory entry: {decision.file_path}")
                        else:
                            decision.decision = 'held'
                            decision.reason = 'inventory_changed'
                        decision.decided_at = now

                    # Inventory deletion and its terminal decision share this commit.
                    db.session.commit()
                    
                    # Update progress
                    cleanup_record.files_processed = deleted_count
                    cleanup_record.phase_current = deleted_count
                    cleanup_record.current_file = f"Removed {deleted_count}/{eligible_count} inventory entries"
                    db.session.commit()
                    
                    with self.cleanup_lock:
                        self.cleanup_state['files_processed'] = deleted_count
                
                logger.info(f"Successfully removed {deleted_count} orphaned inventory entries")
            
            # Final commit
            db.session.commit()
            
            # Complete cleanup
            if self._is_cancelled(cleanup_record):
                cleanup_record.phase = 'cancelled'
                cleanup_record.progress_message = 'Cleanup cancelled by user'
            else:
                cleanup_record.phase = 'complete'
                # Rows held back are the operator's business: without them the
                # message reads as "nothing to do" for files still on the books.
                held = ((f' {unconfirmed_count:,} record(s) were kept because {hold_reason}.'
                         + self._outage_note(unconfirmed_count, total_files_processed))
                        if unconfirmed_count else '')
                returned_note = (f' {returned_count:,} flagged file(s) are readable again and '
                                 f'were left alone.') if returned_count else ''
                if eligible_count > 0:
                    cleanup_record.progress_message = (
                        f'Cleanup complete. Removed {deleted_count} orphaned inventory '
                        f'entries.{held}{returned_note}')
                elif unconfirmed_count or returned_count:
                    cleanup_record.progress_message = (
                        f'Cleanup complete. No entries could be confirmed as '
                        f'deleted.{held}{returned_note}')
                else:
                    cleanup_record.progress_message = 'Cleanup complete. No orphaned entries found.'
            
            cleanup_record.is_active = False
            cleanup_record.end_time = datetime.now(timezone.utc)
            db.session.commit()
            
            # Create scan report for cleanup operation. A cancelled run gets one
            # too: cancelling during phase 3 leaves rows already deleted, and
            # that has to be on the record.
            if cleanup_record.phase in ('complete', 'error', 'cancelled'):
                self._create_cleanup_report(cleanup_record)
            
            with self.cleanup_lock:
                self.cleanup_state['is_running'] = False
                self.cleanup_state['phase'] = cleanup_record.phase
                
        except Exception as e:
            logger.error(f"Error during cleanup: {e}", exc_info=True)  # Add stack trace
            self._handle_cleanup_error(cleanup_id, str(e))

            # Try to create error report
            try:
                cleanup_record = db.session.get(CleanupState, cleanup_id)
                if cleanup_record:
                    self._create_cleanup_report(cleanup_record)
            except Exception as report_error:
                logger.error(f"Failed to create error report: {report_error}")
    
    def _outage_note(self, unconfirmed_count, total_checked):
        """A warning to add to the run's message, or ''.

        Holding a few rows back is ordinary: the operator removed a folder along
        with its files. Holding back an implausible share of a run is what a
        storage outage looks like, and a run that says only "kept 40,000" buries
        that. Nothing is deleted on this path, so this reports rather than
        stops - stopping would also throw away the rows it did confirm.
        """
        floor = env_int('ORPHAN_CLEANUP_ABORT_FLOOR', 100, floor=1)
        max_fraction = env_float('ORPHAN_CLEANUP_MAX_DELETE_FRACTION', 0.5, floor=0.0, ceiling=1.0)
        if (total_checked > 0 and unconfirmed_count >= floor
                and (unconfirmed_count / total_checked) >= max_fraction):
            return (f' That is {unconfirmed_count / total_checked:.0%} of the files checked, '
                    f'which is what a storage outage looks like - check your mounts before '
                    f'confirming.')
        return ''

    def _trust_ceiling(self, cleanup_id):
        """How many records the run before this one kept.

        A confirmation answers for the rows that run held back. Re-sweeping the
        whole library under the same confirmation could meet a mount that has
        dropped since, so a trusted run that finds more unreadable rows than
        were confirmed stops instead.
        """
        previous = (CleanupState.query
                    .filter(CleanupState.id != cleanup_id)
                    .order_by(CleanupState.id.desc()).first())
        return (previous.records_kept or 0) if previous else 0

    def _confirm_cleanup_decisions(self, cleanup_run_id, trust_unreadable_dirs, batch_size):
        """Confirm absent candidates in keyset pages and retain every outcome."""
        eligible_count = unconfirmed_count = returned_count = 0
        held_dirs = set()
        occupied = {}
        last_id = 0
        while True:
            decisions = (CleanupFileDecision.query.filter(
                CleanupFileDecision.cleanup_run_id == cleanup_run_id,
                CleanupFileDecision.decision == 'pending',
                CleanupFileDecision.id > last_id,
            ).order_by(CleanupFileDecision.id).limit(batch_size).all())
            if not decisions:
                break
            last_id = decisions[-1].id
            now = datetime.now(timezone.utc)
            for decision in decisions:
                path = decision.file_path
                if self._classify(path) != PATH_ABSENT:
                    decision.decision = 'returned'
                    decision.reason = 'media_readable'
                    decision.decided_at = now
                    returned_count += 1
                    continue

                directory = os.path.dirname(path)
                if directory not in occupied:
                    occupied[directory] = (self._has_entries(directory)
                                           or self._library_answers(
                                               self._nearest_present_ancestor(directory)))
                if occupied[directory] or trust_unreadable_dirs:
                    decision.decision = 'eligible'
                    decision.reason = ('operator_trusted_unreadable_directory'
                                       if trust_unreadable_dirs and not occupied[directory]
                                       else 'media_absent_confirmed')
                    eligible_count += 1
                else:
                    decision.decision = 'held'
                    decision.reason = 'directory_unreadable_or_empty'
                    held_dirs.add(directory)
                    unconfirmed_count += 1
                decision.decided_at = now
            db.session.commit()
        return (eligible_count, unconfirmed_count, returned_count,
                self._describe_holds(held_dirs))

    def _hold_eligible_cleanup_decisions(self, cleanup_run_id, reason):
        """Turn a failed trusted confirmation into a durable held outcome."""
        (CleanupFileDecision.query.filter_by(cleanup_run_id=cleanup_run_id,
                                             decision='eligible')
         .update({'decision': 'held', 'reason': reason,
                  'decided_at': datetime.now(timezone.utc)},
                 synchronize_session=False))
        db.session.commit()

    def _cleanup_report_preview(self, cleanup_run_id):
        """Return a bounded report preview and the full durable decision count."""
        query = CleanupFileDecision.query.filter_by(cleanup_run_id=cleanup_run_id)
        total = query.count()
        preview = [row.file_path for row in query.order_by(CleanupFileDecision.id)
                   .limit(_CLEANUP_REPORT_PREVIEW).all()]
        return preview, total

    def _confirm_orphans(self, orphaned_files, trust_unreadable_dirs=False):
        """Split flagged rows into the ones safe to delete and the rest.

        A file reading as missing is not proof that it was deleted: an
        unreachable mount reports exactly the same thing, and deleting those
        rows is the one mistake this operation cannot take back. What settles it
        is reading the file's own directory and finding other files in it -
        something is there, so this storage is present and the file is not.

        A library that keeps one file per folder leaves nothing there to read,
        because deleting the film empties or removes its folder, so the question
        moves up a level: is the library above it still the library? Its parent
        answers that, and only when the database recognises a file inside one of
        the folders listed there. Leftovers written to an unmounted mountpoint
        would list too; rows the scanner recorded could not have come from them.

        Nothing above answers for a tree that has gone entirely. Those rows are
        kept and reported for the operator to confirm with trust_unreadable_dirs.

        Returns (deletable, unconfirmed, returned, reason): the entries to
        delete, the entries held back, the entries whose file is readable again,
        and why rows were held.
        """
        deletable, unconfirmed, returned, held_dirs = [], [], [], set()
        occupied = {}

        for entry in orphaned_files:
            path = entry['file_path']
            # Phase 2 can be hours old on a large library. A mount that dropped
            # during it and came back since would otherwise have every file it
            # holds deleted from the database. Anything short of a clean "not
            # there" keeps the row: an errno from a half-restored mount is not
            # evidence of deletion.
            if self._classify(path) != PATH_ABSENT:
                returned.append(entry)
                continue

            directory = os.path.dirname(path)
            if directory not in occupied:
                occupied[directory] = (self._has_entries(directory)
                                       or self._library_answers(
                                           self._nearest_present_ancestor(directory)))
            if occupied[directory] or trust_unreadable_dirs:
                deletable.append(entry)
            else:
                unconfirmed.append(entry)
                held_dirs.add(directory)

        return deletable, unconfirmed, returned, self._describe_holds(held_dirs)

    def _nearest_present_ancestor(self, directory, max_levels=16):
        """The first directory above a vanished folder that still exists.

        Deleting a whole podcast or show removes its media folders and the
        folder above them together, so the level directly above is just as
        gone. Walk up until something is present, never above the scan root
        that holds the path: evidence has to come from the same library. A
        timed-out stat is not an answer and stops the walk there, where
        sampling will fail and hold.
        """
        roots = [os.path.realpath(root) for root in get_allowed_scan_paths()]
        root = max((r for r in roots if is_path_under(directory, r)), key=len, default=None)
        current = os.path.dirname(directory)
        for _ in range(max_levels):
            parent = os.path.dirname(current)
            if parent == current or self._classify(current) != PATH_ABSENT:
                return current
            if root is not None and (current == root or not is_path_under(parent, root)):
                return current
            current = parent
        return current

    def _library_answers(self, directory, _seen=None):
        """Whether the library above a vanished folder is still mounted.

        Deleting the only file in a folder leaves nothing in it to read, and
        deleting the folder leaves nothing at all, so the evidence has to come
        from the level above: the rest of the library, still where it was. A
        listing alone will not do, since files written to a mountpoint while it
        was unmounted list just as well. One of the folders listed there has to
        hold a file this scanner recorded, which is the library answering rather
        than whatever was left behind on the mountpoint.
        """
        if _seen is None:
            _seen = {}
        if directory in _seen:
            return _seen[directory]
        _seen[directory] = False

        for candidate in self._sample_files_under(directory):
            if ScanResult.query.with_entities(ScanResult.id).filter(
                    ScanResult.file_path == candidate).first():
                _seen[directory] = True
                break
        return _seen[directory]

    def _sample_files_under(self, directory):
        """A few file paths taken from a directory's own listing."""
        def read():
            found = []
            with os.scandir(directory) as entries:
                for entry in itertools.islice(entries, _PROBE_LISTING_ENTRIES):
                    if entry.is_file(follow_symlinks=False):
                        found.append(entry.path)
                    elif entry.is_dir(follow_symlinks=False) and len(found) < _PROBE_SAMPLE_FILES:
                        with os.scandir(entry.path) as inner:
                            found.extend(child.path for child in
                                         itertools.islice(inner, _PROBE_SAMPLE_FILES)
                                         if child.is_file(follow_symlinks=False))
                    if len(found) >= _PROBE_SAMPLE_FILES:
                        break
            return found[:_PROBE_SAMPLE_FILES]

        try:
            return _read_with_timeout(read, _PROBE_STAT_TIMEOUT_SECS, directory,
                                      'cleanup library probe')
        except (FileReadTimeoutError, OSError):
            return []

    def _describe_holds(self, directories):
        """Name the directories rows were held for, bounded: the reason is
        stored in a 1000-character column and shown in a notification."""
        listed = sorted(directories)[:_HOLD_REASON_DIRS]
        more = len(directories) - len(listed)
        summary = '; '.join(listed) + (f'; and {more:,} more' if more > 0 else '')
        return (f'their directory is empty or unreadable, so it could not be told apart '
                f'from storage being offline ({summary})') if listed else ''

    def _classify(self, path):
        """Existence check bounded by a deadline.

        A hung (rather than absent) mount blocks stat in the kernel, and this
        runs in the thread holding the cleanup's database session. A timeout is
        PATH_UNKNOWN for the same reason a stat error is: it is not an answer.
        """
        try:
            return _read_with_timeout(lambda: classify_path_existence(path),
                                      _PROBE_STAT_TIMEOUT_SECS, path,
                                      'cleanup existence probe')
        except FileReadTimeoutError:
            return PATH_UNKNOWN

    def _has_entries(self, directory):
        """Whether a directory can be read and holds anything at all."""
        def read():
            with os.scandir(directory) as entries:
                return any(entries)
        try:
            return _read_with_timeout(read, _PROBE_STAT_TIMEOUT_SECS, directory,
                                      'cleanup directory probe')
        except (FileReadTimeoutError, OSError):
            return False

    def _create_cleanup_report(self, cleanup_record: CleanupState, orphaned_files_list=None):
        """Create a report for the cleanup operation"""
        try:
            # Calculate duration
            duration_seconds = None
            if cleanup_record.start_time and cleanup_record.end_time:
                duration_seconds = (cleanup_record.end_time - cleanup_record.start_time).total_seconds()

            # Get schedule_id for healthcheck integration
            schedule_id = getattr(self, '_cleanup_schedule_id', None)

            # Only phase 3 deletes, and there files_processed counts deletions.
            # A run that stopped earlier deleted nothing; one that stopped inside
            # phase 3 deleted whatever it got through, which is neither every
            # orphan it found nor, necessarily, none of them.
            deleted_count = ((cleanup_record.files_processed or 0)
                             if cleanup_record.phase_number == 3 else 0)

            preview, decision_total = self._cleanup_report_preview(cleanup_record.cleanup_id)
            if not decision_total and orphaned_files_list:
                preview = list(orphaned_files_list)[:_CLEANUP_REPORT_PREVIEW]
                decision_total = len(orphaned_files_list)

            # Create the report
            report = ScanReport(
                scan_type='cleanup',
                scan_id=f'scheduled_{schedule_id}' if schedule_id else None,
                cleanup_run_id=cleanup_record.cleanup_id,
                cleanup_details_total=decision_total,
                cleanup_details_truncated=decision_total > len(preview),
                start_time=cleanup_record.start_time,
                end_time=cleanup_record.end_time,
                duration_seconds=duration_seconds,
                status={'complete': 'completed', 'error': 'error'}.get(
                    cleanup_record.phase, 'cancelled'),
                # A crash records its reason as progress only.
                error_message=(cleanup_record.error_message
                               or (cleanup_record.progress_message
                                   if cleanup_record.phase == 'error' else None)),
                total_files_discovered=cleanup_record.total_files,
                files_scanned=cleanup_record.files_processed,
                orphaned_records_found=cleanup_record.orphaned_found,
                orphaned_records_deleted=deleted_count,
                created_at=datetime.now(timezone.utc)
            )

            # Legacy report consumers read this field. Keep only a bounded
            # preview: CleanupFileDecision is the complete audit trail.
            if preview:
                report.directories_scanned = json.dumps(preview)

            db.session.add(report)
            db.session.commit()

            logger.info(f"Created cleanup report {report.report_id} for cleanup operation")

            # Send healthcheck completion ping if this was a scheduled cleanup
            if schedule_id:
                try:
                    from pixelprobe.scheduler import MediaScheduler
                    MediaScheduler.send_healthcheck_completion(report.id)
                except Exception as hc_error:
                    logger.error(f"Failed to send healthcheck completion ping: {hc_error}")

            return report

        except Exception as e:
            logger.error(f"Failed to create cleanup report: {e}")
            # Don't fail the cleanup operation if report creation fails
            return None
    
    def _run_file_changes_check(self, check_id: str, file_paths=None,
                                scan_roots=None, schedule_id=None,
                                time_budget_minutes=None):
        """Run the file changes check operation

        Args:
            check_id: Unique ID for this check
            file_paths: Optional list of specific file paths to check (if None, checks all files)
            scan_roots: Optional directory roots to check recursively. Unlike
                file_paths, roots include only records below their boundary.
            schedule_id: Optional schedule ID for healthcheck integration
            time_budget_minutes: Optional soft deadline. When it expires, no
                new hash tasks are dispatched; in-flight tasks drain (still
                stamping last_integrity_check_date) and the run completes.
                The rolling queue resumes at the next run.
        """
        # Store schedule_id for report creation
        self._file_changes_schedule_id = schedule_id

        # Resolve the budget here, not in the HTTP route, so every entry point
        # (scheduler-triggered, manual API, service-level) honors a schedule's
        # configured budget. An explicit argument always wins.
        if time_budget_minutes is None and schedule_id:
            schedule = db.session.get(ScanSchedule, schedule_id)
            if schedule and schedule.time_budget_minutes:
                time_budget_minutes = schedule.time_budget_minutes
                logger.info(f"Using schedule {schedule_id} time budget: {time_budget_minutes} minutes")

        try:
            if scan_roots is not None:
                scan_roots = validate_maintenance_scan_roots(scan_roots)
            # Use READ COMMITTED isolation level to reduce lock contention
            # This allows reads to see committed data without holding locks
            db.session.execute(text("SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL READ COMMITTED"))
            logger.info("Set transaction isolation level to READ COMMITTED for file changes check")

            file_changes_record = FileChangesState.query.filter_by(check_id=check_id).first()
            if not file_changes_record:
                logger.error(f"File changes record not found: {check_id}")
                return
            if not required_mounts_available(scan_roots if scan_roots is not None else file_paths):
                self._handle_file_changes_error(
                    check_id, 'Required storage mount is unavailable or does not match its approved baseline')
                return

            # Keep track of changed files for the report
            self.changed_files_list = []

            # Phase 1: Starting
            file_changes_record.phase = 'starting'
            file_changes_record.phase_number = 1
            file_changes_record.phase_total = 1
            file_changes_record.phase_current = 0
            file_changes_record.integrity_attempted = 0
            file_changes_record.integrity_successful = 0
            file_changes_record.integrity_errors = 0
            file_changes_record.integrity_unavailable = 0

            excluded_paths = excluded_extensions = excluded_patterns = None
            paths, excluded_extensions, excluded_patterns = load_exclusions_with_patterns()
            excluded_paths = [_normalize_excluded_path(path) for path in paths]
            scoped_query = _apply_maintenance_scope(
                ScanResult.query, file_paths=file_paths, scan_roots=scan_roots,
                excluded_paths=excluded_paths, excluded_extensions=excluded_extensions,
                excluded_patterns=excluded_patterns,
            )
            # Get total count - either all files, exact paths, or roots.
            if file_paths:
                file_changes_record.progress_message = f'Phase 1 of 3: Starting file changes check for {len(file_paths)} specific file(s)...'
                db.session.commit()
                total_files = scoped_query.count()
                logger.info(f"File changes check scoped to {len(file_paths)} specific file(s), found {total_files} in database")
            elif scan_roots is not None:
                file_changes_record.progress_message = f'Phase 1 of 3: Starting file changes check under {len(scan_roots)} scan root(s)...'
                db.session.commit()
                total_files = scoped_query.count()
                logger.info(f"File changes check scoped to {len(scan_roots)} scan root(s), found {total_files} in database")
            else:
                file_changes_record.progress_message = 'Phase 1 of 3: Starting file changes check...'
                db.session.commit()
                total_files = ScanResult.query.count()
                logger.info(f"File changes check scanning all {total_files} files in database")

            file_changes_record.total_files = total_files
            file_changes_record.phase_current = 1
            db.session.commit()
            
            # Phase 2a: Dispatching parallel hash calculation tasks
            file_changes_record.phase = 'dispatching_tasks'
            file_changes_record.phase_number = 2
            file_changes_record.phase_total = total_files
            file_changes_record.phase_current = 0
            file_changes_record.files_processed = 0
            file_changes_record.progress_message = f'Phase 2a of 3: Queuing hash calculation tasks - 0 / {total_files:,} (0%)'
            file_changes_record.last_heartbeat = datetime.now(timezone.utc)
            db.session.commit()

            logger.info(f"Starting Phase 2a: parallel hash calculation for {total_files} files using Celery workers")

            # Imported here, not at module top: tasks.py pulls in the Celery
            # app (and on the worker path, the Flask app), which must not load
            # on service import
            from pixelprobe.tasks import calculate_file_hash_task

            # Track changed files for the report
            changed_files = []

            # Rolling integrity queue: instead of loading every row into
            # memory in one query (hundreds of MB at 1M+ files), the queue is
            # re-fetched in ordered batches, stalest first. Files are stamped
            # with last_integrity_check_date on ANY terminal outcome, pushing
            # them behind run_watermark, so a crashed or cancelled run resumes
            # where it left off by construction.
            batch_size = env_int('INTEGRITY_BATCH_SIZE', 10000, floor=100)
            failed_stamp_ids = set()
            timestamp_write_failures = 0
            dispatch_failures = 0
            run_watermark = datetime.now(timezone.utc)

            # Soft budget deadline: stops NEW dispatch only; in-flight tasks
            # drain to completion, so overshoot is bounded by the size-aware
            # concurrency slots. Budgeted runs dispatch largest-first within
            # each batch so a huge file is not started at the last minute.
            budget_deadline = None
            budget_expired = False
            if time_budget_minutes:
                budget_deadline = time.monotonic() + time_budget_minutes * 60
                logger.info(f"Integrity run budget: {time_budget_minutes} minutes")

            # CRITICAL FIX v2.4.60: Adaptive memory-aware task management
            # Problem: Files vary from 1KB to 40GB, systems vary in resources
            # Solution: Monitor Redis memory usage and adapt task submission dynamically

            # Get Redis memory info to determine safe limits
            # v2.5.51: Use robust Redis connection from progress_utils
            from pixelprobe.progress_utils import get_redis_info

            try:
                redis_info = get_redis_info('memory')

                if redis_info:
                    # Get max memory setting (0 means unlimited)
                    max_memory = int(redis_info.get('maxmemory', 0))
                    used_memory = int(redis_info.get('used_memory', 0))

                    if max_memory > 0:
                        # Calculate safe threshold (use 80% of max)
                        safe_memory = max_memory * 0.8
                        available_memory = safe_memory - used_memory

                        # Estimate memory per task (approximately 10KB per task in Redis)
                        memory_per_task = 10 * 1024
                        max_safe_tasks = max(100, int(available_memory / memory_per_task))
                    else:
                        # No limit set, use conservative default
                        max_safe_tasks = 5000

                    logger.info(f"Redis memory: {used_memory/1024/1024:.1f}MB used, "
                               f"max safe concurrent tasks: {max_safe_tasks}")
                else:
                    logger.warning("Could not get Redis memory info, using conservative limits")
                    max_safe_tasks = 1000
            except Exception as e:
                logger.warning(f"Could not get Redis memory info: {e}, using conservative limits")
                max_safe_tasks = 1000

            # Dynamic limits based on available resources
            # These will scale down proportionally if memory is limited
            MAX_CONCURRENT_SMALL = min(max_safe_tasks, int(os.environ.get('MAX_CONCURRENT_SMALL', '5000')))
            MAX_CONCURRENT_MEDIUM = min(max_safe_tasks // 10, int(os.environ.get('MAX_CONCURRENT_MEDIUM', '500')))
            MAX_CONCURRENT_LARGE = min(max_safe_tasks // 100, int(os.environ.get('MAX_CONCURRENT_LARGE', '50')))
            MAX_CONCURRENT_HUGE = min(max_safe_tasks // 1000, int(os.environ.get('MAX_CONCURRENT_HUGE', '5')))
            tier_limits = {'small': MAX_CONCURRENT_SMALL, 'medium': MAX_CONCURRENT_MEDIUM,
                           'large': MAX_CONCURRENT_LARGE, 'huge': MAX_CONCURRENT_HUGE}

            # Track active tasks
            active_tasks = []
            total_files_processed = 0
            files_queued = 0
            files_abandoned = 0
            integrity_attempted = 0
            integrity_successful = 0
            integrity_errors = 0
            integrity_unavailable = 0
            last_progress_update = 0
            last_heartbeat_time = time.time()

            logger.info(f"Processing {total_files} files with size-aware batching (queue batch size {batch_size})...")

            # Set initial progress to show we're starting
            file_changes_record.phase_current = 0
            file_changes_record.phase_total = total_files
            file_changes_record.files_processed = 0
            file_changes_record.progress_message = f'Phase 2 of 3: Starting to process {total_files:,} files...'
            db.session.commit()
            # Force a small delay to allow UI to see initial progress
            time.sleep(0.1)

            def write_progress_snapshot(set_heartbeat: bool):
                pct = int((total_files_processed / total_files * 100)) if total_files > 0 else 0
                msg = (
                    f'Processing files: {total_files_processed:,}/{total_files:,} ({pct}%) - '
                    f'{integrity_successful:,} verified, {integrity_errors:,} errors, '
                    f'{integrity_unavailable:,} unavailable, {len(active_tasks)} active tasks'
                )
                if set_heartbeat:
                    file_changes_record.last_heartbeat = datetime.now(timezone.utc)
                file_changes_record.phase_current = total_files_processed
                file_changes_record.files_processed = total_files_processed
                file_changes_record.integrity_attempted = integrity_attempted
                file_changes_record.integrity_successful = integrity_successful
                file_changes_record.integrity_errors = integrity_errors
                file_changes_record.integrity_unavailable = integrity_unavailable
                file_changes_record.progress_message = msg
                db.session.commit()
                update_file_changes_progress_redis(
                    check_id=check_id,
                    files_processed=total_files_processed,
                    total_files=total_files,
                    phase=file_changes_record.phase or '',
                    progress_message=msg,
                )

            # Terminal-outcome buffers, flushed in bulk before each queue
            # re-fetch and at the end of the run: two UPDATE statements per
            # flush instead of one SELECT + UPDATE per file (the dominant DB
            # chatter at 1M-file scale).
            stamp_ids = []    # attempted: rotate to the back of the queue
            success_ids = []  # only successful reads count as verified
            error_ids = []
            unavailable_ids = []
            seen_ids = []     # file was readable again -> restore file_exists
            rebaseline = []   # (id, mtime_iso): first check after the UTC fix

            def flush_stamps():
                # A row whose stamp fails would re-queue at the front forever,
                # so failed ids are excluded from further fetches and counted.
                nonlocal timestamp_write_failures
                if not (stamp_ids or success_ids or error_ids or unavailable_ids
                        or seen_ids or rebaseline):
                    return
                try:
                    if stamp_ids:
                        db.session.query(ScanResult).filter(
                            ScanResult.id.in_(stamp_ids)
                        ).update({'last_integrity_attempt_at': datetime.now(timezone.utc)},
                                 synchronize_session=False)
                    if success_ids:
                        db.session.query(ScanResult).filter(ScanResult.id.in_(success_ids)).update(
                            {'last_integrity_success_at': datetime.now(timezone.utc),
                             # Compatibility value is successful only.
                             'last_integrity_check_date': datetime.now(timezone.utc),
                             'last_integrity_outcome': 'success'}, synchronize_session=False)
                    if error_ids:
                        db.session.query(ScanResult).filter(ScanResult.id.in_(error_ids)).update(
                            {'last_integrity_outcome': 'error'}, synchronize_session=False)
                    if unavailable_ids:
                        db.session.query(ScanResult).filter(
                            ScanResult.id.in_(unavailable_ids)).update(
                                {'last_integrity_outcome': 'unreadable'},
                                synchronize_session=False)
                    if seen_ids:
                        # A file we just hashed exists, whatever a past run
                        # recorded (recovers rows stranded by a mount outage)
                        db.session.query(ScanResult).filter(
                            ScanResult.id.in_(seen_ids),
                            ScanResult.file_exists == False
                        ).update({'file_exists': True}, synchronize_session=False)
                    for file_id, mtime_iso in rebaseline:
                        # Hash matched but the stored mtime predates the UTC
                        # fix: refresh it so bitrot classification can trust
                        # this baseline from the next check onward.
                        file_record = db.session.get(ScanResult, file_id)
                        if file_record and not file_record.bitrot_suspected:
                            file_record.last_modified = datetime.fromisoformat(mtime_iso)
                            file_record.mtime_baseline_utc = True
                    db.session.commit()
                except Exception as e:
                    db.session.rollback()
                    timestamp_write_failures += len(stamp_ids)
                    failed_stamp_ids.update(stamp_ids)
                    logger.error(f"Failed to flush {len(stamp_ids)} integrity stamps: {e}")
                finally:
                    stamp_ids.clear()
                    success_ids.clear()
                    error_ids.clear()
                    unavailable_ids.clear()
                    seen_ids.clear()
                    rebaseline.clear()

            def fetch_next_batch():
                # Flush first so completed files' fresh timestamps are visible
                # to the ordering and they drop out of the queue front.
                flush_stamps()
                db.session.commit()
                in_flight = {t['id'] for t in active_tasks}
                return fetch_integrity_batch(
                    file_paths, run_watermark,
                    in_flight | failed_stamp_ids, batch_size,
                    largest_first=budget_deadline is not None,
                    scan_roots=scan_roots, excluded_paths=excluded_paths,
                    excluded_extensions=excluded_extensions,
                    excluded_patterns=excluded_patterns,
                )

            pending = []
            file_index = 0
            queue_exhausted = False
            # A refill is productive only after a dispatch, a completion, or a
            # failure-exclusion changed the queue; otherwise re-fetching would
            # return the same rows in a tight query loop (e.g. every size tier
            # saturated, or a broker outage failing every dispatch).
            refill_allowed = True
            while True:
                # Refill from the queue once the current batch is fully dispatched
                if file_index >= len(pending) and not queue_exhausted and refill_allowed:
                    pending = fetch_next_batch()
                    file_index = 0
                    refill_allowed = False
                    if not pending:
                        queue_exhausted = True

                if queue_exhausted and file_index >= len(pending) and not active_tasks:
                    break

                # Heartbeat every 10 s: write-through to PostgreSQL + Redis so the
                # UI sees motion even when the periodic-delta block below hasn't
                # fired in the current iteration. phase_total is invariant for
                # Phase 2 (set once at line ~816) so it's not repeated here.
                current_time = time.time()
                if current_time - last_heartbeat_time >= 10:
                    write_progress_snapshot(set_heartbeat=True)
                    logger.info(
                        f"Progress: {total_files_processed}/{total_files} processed, "
                        f"{len(active_tasks)} active, {len(pending) - file_index} remaining in batch, "
                        f"{files_abandoned} abandoned"
                    )
                    last_heartbeat_time = current_time

                # Check for cancellation
                if self._is_cancelled_file_changes(file_changes_record):
                    logger.info(f"Cancelled at {total_files_processed}/{total_files} files")
                    break

                # Budget deadline: stop dispatching, let in-flight tasks drain
                # (they still stamp timestamps), then complete normally.
                if budget_deadline and not budget_expired and time.monotonic() >= budget_deadline:
                    budget_expired = True
                    pending = []
                    file_index = 0
                    queue_exhausted = True
                    logger.info(
                        f"Integrity run budget of {time_budget_minutes} minutes reached at "
                        f"{total_files_processed}/{total_files} files; draining "
                        f"{len(active_tasks)} in-flight tasks"
                    )

                # Collect completed tasks and free up slots
                still_active = []
                for task_info in active_tasks:
                    task, file_size = task_info['task'], task_info['size']
                    if safe_task_ready(task):
                        try:
                            result = safe_task_get(task, timeout=1)
                            total_files_processed += 1
                            integrity_attempted += 1
                            refill_allowed = True

                            # Terminal outcome: rotate to the back of the queue
                            stamp_ids.append(result['file_id'])
                            if result.get('current_hash'):
                                success_ids.append(result['file_id'])
                                seen_ids.append(result['file_id'])
                                integrity_successful += 1
                                if (result['change_type'] == 'unchanged'
                                        and not task_info.get('mtime_trusted')
                                        and result.get('current_modified')):
                                    rebaseline.append((result['file_id'], result['current_modified']))
                            elif (result.get('outcome') == 'error'
                                  or result.get('change_type') == 'error'):
                                error_ids.append(result['file_id'])
                                integrity_errors += 1
                            else:
                                unavailable_ids.append(result['file_id'])
                                integrity_unavailable += 1

                            # For single file scans, update progress immediately so UI can see it
                            if total_files == 1:
                                file_changes_record.phase_current = total_files_processed
                                file_changes_record.phase_total = 1
                                file_changes_record.progress_message = f'Phase 2 of 3: Completed checking file'

                                # Also update ScanState for UI progress bar
                                try:
                                    from pixelprobe.models import ScanState
                                    scan_state = ScanState.query.filter_by(scan_id=check_id).first()
                                    if scan_state:
                                        scan_state.files_processed = 1
                                        scan_state.estimated_total = 1
                                        scan_state.progress_message = 'Integrity check complete'
                                        scan_state.phase = 'scanning'  # Use 'scanning' phase for proper UI display
                                        scan_state.current_file = result['file_path']
                                        logger.info(f"Updated ScanState for single file integrity check")
                                except Exception as e:
                                    logger.warning(f"Failed to update ScanState for single file integrity check: {e}")

                                db.session.commit()
                                logger.info(f"Single file integrity check complete: {result['file_path']}")

                            if result.get('changed'):
                                changed_files.append({
                                    'file_id': result['file_id'],
                                    'file_path': result['file_path'],
                                    'change_type': result['change_type'],
                                    'stored_hash': result['stored_hash'],
                                    'current_hash': result['current_hash'],
                                    'stored_modified': result.get('stored_modified'),
                                    'current_modified': result.get('current_modified'),
                                    'stored_size': result.get('stored_size'),
                                    'current_size': result.get('current_size')
                                })
                        except Exception as e:
                            logger.error(f"Error getting task result: {e}")
                            # Unreadable result is still a terminal outcome for
                            # this run - stamp it or it re-queues at the front.
                            if task_info.get('id') is not None:
                                stamp_ids.append(task_info['id'])
                                error_ids.append(task_info['id'])
                            total_files_processed += 1
                            integrity_attempted += 1
                            integrity_errors += 1
                            refill_allowed = True
                        finally:
                            forget_task_result(task)
                    elif abandon_if_stuck(task_info, INTEGRITY_TASK_TIMEOUT_SECS, 'integrity'):
                        files_abandoned += 1
                        if task_info.get('id') is not None:
                            stamp_ids.append(task_info['id'])
                            unavailable_ids.append(task_info['id'])
                        total_files_processed += 1
                        integrity_attempted += 1
                        integrity_unavailable += 1
                        refill_allowed = True
                    else:
                        still_active.append(task_info)
                active_tasks = still_active

                # Submit new tasks based on available slots
                while file_index < len(pending):
                    result = pending[file_index]

                    # Use file_size from DB (it's a BigInteger field, might be NULL)
                    file_size = result['file_size'] if result['file_size'] else 0

                    if file_size == 0:
                        # If size not in DB, use OS to check (more accurate than estimates)
                        try:
                            file_size = os.path.getsize(result['file_path'])
                        except:
                            # If file doesn't exist or can't access, estimate based on path
                            if 'thumbnail' in result['file_path'] or 'thumb' in result['file_path']:
                                file_size = 50 * 1024  # 50KB estimate for thumbnails
                            elif 'preview' in result['file_path']:
                                file_size = 500 * 1024  # 500KB for previews
                            else:
                                file_size = 10 * 1024 * 1024  # 10MB default

                    # Determine max concurrent based on file size
                    tier = _size_tier(file_size)
                    max_concurrent = tier_limits[tier]

                    # Count how many tasks of this size category are active
                    size_category_active = sum(1 for t in active_tasks
                                              if t['size'] // (100*1024*1024) == file_size // (100*1024*1024))

                    # Check if we can submit this task
                    if len(active_tasks) >= max_concurrent or size_category_active >= max_concurrent:
                        # This size tier is saturated: skip past it instead of
                        # head-of-line blocking the whole batch. Under the
                        # budgeted largest-first ordering the huge tier would
                        # otherwise cap the entire window at MAX_CONCURRENT_HUGE
                        # while thousands of small-file slots sit idle. Skipped
                        # files are never stamped, so later fetches return them.
                        file_index += 1
                        while (file_index < len(pending)
                               and _size_tier(pending[file_index]['file_size'] or 0) == tier):
                            file_index += 1
                        continue

                    # Submit the task
                    stored_modified_iso = result['last_modified'].isoformat() if result['last_modified'] else None
                    try:
                        task_result = calculate_file_hash_task.apply_async(
                            args=[result['id'], result['file_path'], result['file_hash'], stored_modified_iso,
                                  result['file_size'], bool(result['mtime_baseline_utc']),
                                  bool(result['bitrot_suspected']), result['bitrot_candidate_hash']]
                        )
                        active_tasks.append({
                            'task': task_result,
                            'id': result['id'],
                            'size': file_size,
                            'path': result['file_path'],
                            'mtime_trusted': bool(result['mtime_baseline_utc']),
                            'submitted_at': time.monotonic(),
                        })
                        files_queued += 1
                        file_index += 1
                        refill_allowed = True

                        # Update progress immediately when processing single files
                        if total_files == 1:
                            file_changes_record.progress_message = f'Phase 2 of 3: Processing {result["file_path"].split("/")[-1]}...'
                            db.session.commit()
                    except Exception as e:
                        logger.error(f"Error submitting task for {result['file_path']}: {e}")
                        if "maxmemory" in str(e):
                            logger.warning("Redis memory full, waiting for tasks to complete...")
                            break  # Wait for active tasks to complete
                        # Exclude from re-fetch: the rolling queue would
                        # otherwise return this row forever (e.g. broker
                        # outage), spinning the producer without progress.
                        failed_stamp_ids.add(result['id'])
                        dispatch_failures += 1
                        refill_allowed = True
                        file_index += 1  # Skip this file

                # If slots are full or the queue is draining, wait a bit
                if len(active_tasks) > 0 and (file_index < len(pending) or queue_exhausted):
                    time.sleep(0.1)  # Brief sleep to avoid busy waiting

                    # Update progress while waiting for single file
                    if total_files == 1:
                        file_changes_record.progress_message = f'Phase 2 of 3: Checking file for changes...'
                        file_changes_record.phase_current = 0
                        file_changes_record.phase_total = 1
                        db.session.commit()

                # Update progress periodically - every file for tiny sets, every 10 for small, every 100 for larger
                if total_files <= 10:
                    update_interval = 1  # Update after every file for 10 or fewer files
                elif total_files < 1000:
                    update_interval = 10
                else:
                    update_interval = 100

                # Delta-based check (not modulo): fires reliably even when the
                # producer batches thousands of task completions per outer-loop
                # iteration. Modulo would only match when the batch boundary
                # landed exactly on a multiple of update_interval, which at
                # 5000-active steady state almost never does.
                if total_files_processed > 0 and (
                    total_files_processed - last_progress_update >= update_interval or
                    total_files_processed == total_files
                ):
                    write_progress_snapshot(set_heartbeat=False)
                    last_progress_update = total_files_processed

            # Persist any buffered terminal outcomes before finalizing
            flush_stamps()

            # Final update
            file_changes_record.phase_current = total_files_processed
            file_changes_record.phase_total = total_files
            file_changes_record.integrity_attempted = integrity_attempted
            file_changes_record.integrity_successful = integrity_successful
            file_changes_record.integrity_errors = integrity_errors
            file_changes_record.integrity_unavailable = integrity_unavailable
            file_changes_record.progress_message = (
                f'Completed: {integrity_attempted:,} attempted, '
                f'{integrity_successful:,} verified, {integrity_errors:,} errors, '
                f'{integrity_unavailable:,} unavailable - {len(changed_files)} changes found'
            )
            db.session.commit()

            if timestamp_write_failures:
                logger.warning(
                    f"{timestamp_write_failures} last_integrity_check_date updates failed; "
                    f"affected files will re-queue at the front of the next run"
                )
            if dispatch_failures:
                logger.warning(
                    f"{dispatch_failures} files could not be dispatched (broker errors); "
                    f"they remain queued for the next run"
                )

            logger.info(f"Phase 2a complete: Processed {total_files_processed} files, found {len(changed_files)} changed files")

            # Store changed files for report generation
            self.changed_files_list = changed_files

            # Phase 3: Mark changed files for rescan (leverage parallel scanning)
            if changed_files and not self._is_cancelled_file_changes(file_changes_record):
                file_changes_record.phase = 'marking_for_rescan'
                file_changes_record.phase_number = 3
                file_changes_record.phase_total = len(changed_files)
                file_changes_record.phase_current = 0
                file_changes_record.progress_message = f'Phase 3 of 3: Marking {len(changed_files)} changed files as pending for rescan...'
                file_changes_record.last_heartbeat = datetime.now(timezone.utc)
                db.session.commit()

                logger.info(f"Starting Phase 3: Applying classification for {len(changed_files)} changed files")

                files_marked = 0
                modified_count = 0
                deleted_count = 0
                category_counts = {}
                flagged_paths = []
                last_heartbeat_time = time.time()

                for i, change_info in enumerate(changed_files):
                    # Heartbeat every 30 seconds
                    current_time = time.time()
                    if current_time - last_heartbeat_time >= 30:
                        file_changes_record.last_heartbeat = datetime.now(timezone.utc)
                        logger.info(f"Phase 3 heartbeat: {files_marked}/{len(changed_files)} files processed")
                        db.session.commit()
                        last_heartbeat_time = current_time

                    if self._is_cancelled_file_changes(file_changes_record):
                        break

                    file_changes_record.phase_current = i + 1

                    # Apply per-classification state transitions (rescan marking,
                    # bitrot flagging/expiry, deletion recording)
                    try:
                        file_record = None
                        if change_info.get('file_id') is not None:
                            file_record = db.session.get(ScanResult, change_info['file_id'])
                        if not file_record:
                            file_record = ScanResult.query.filter_by(file_path=change_info['file_path']).first()
                        if file_record:
                            category = self._apply_change_classification(file_record, change_info)
                            category_counts[category] = category_counts.get(category, 0) + 1
                            files_marked += 1
                            if category in ('bitrot_new', 'bitrot_active'):
                                flagged_paths.append(change_info['file_path'])

                            if category == 'deleted':
                                deleted_count += 1
                                logger.info(f"Recorded deleted file: {change_info['file_path']}")
                            elif category == 'modified':
                                modified_count += 1
                                logger.info(f"Marked modified file for rescan: {change_info['file_path']} (hash: {change_info['stored_hash'][:16]}... -> {change_info['current_hash'][:16]}...)")
                            else:
                                logger.info(f"Processed changed file: {change_info['file_path']} (type: {change_info['change_type']}, category: {category})")
                    except Exception as e:
                        logger.error(f"Error processing changed file {change_info['file_path']}: {e}")

                    # Commit every 10 files for real-time progress updates
                    if (i + 1) % 10 == 0:
                        file_changes_record.progress_message = f'Phase 3 of 3: Marked {files_marked}/{len(changed_files)} files as pending...'
                        db.session.commit()
                        logger.info(f"Phase 3: Marked {files_marked}/{len(changed_files)} files for rescan")

                # Final commit for remaining files and update counts
                file_changes_record.progress_message = f'Phase 3 of 3: Processed {files_marked}/{len(changed_files)} changed files'
                file_changes_record.changes_found = modified_count
                db.session.commit()
                logger.info(f"Phase 3 complete: Processed {files_marked} changed files "
                            f"({modified_count} modified, {deleted_count} deleted, "
                            f"categories: {category_counts}). Rescans run via parallel scan workers.")

                # After the final commit: a delivery-status rollback inside
                # dispatch_event can no longer clobber uncommitted flag state
                self._notify_bitrot_summary(flagged_paths)
            else:
                # No changes found - set counts to 0
                modified_count = 0
                deleted_count = 0
                category_counts = {}

            # Complete check
            if self._is_cancelled_file_changes(file_changes_record):
                file_changes_record.phase = 'cancelled'
                file_changes_record.progress_message = 'File changes check cancelled by user'
            else:
                file_changes_record.phase = 'complete'
                if budget_expired:
                    file_changes_record.progress_message = (
                        f'Budget reached: {integrity_attempted:,} of {total_files:,} files attempted '
                        f'this run ({integrity_successful:,} verified, {integrity_errors:,} errors, '
                        f'{integrity_unavailable:,} unavailable, {len(changed_files)} changed, {modified_count} modified, '
                        f'{deleted_count} deleted). Queue resumes at next run.'
                    )
                else:
                    file_changes_record.progress_message = (
                        f'Check complete. {integrity_attempted:,} files attempted: '
                        f'{integrity_successful:,} verified, {integrity_errors:,} errors, '
                        f'{integrity_unavailable:,} unavailable. Found {len(changed_files)} changed files '
                        f'({modified_count} modified, {deleted_count} deleted), '
                        f'{file_changes_record.corrupted_found} newly corrupted.'
                    )
                bitrot_flagged = (category_counts.get('bitrot_new', 0)
                                  + category_counts.get('bitrot_active', 0))
                if bitrot_flagged:
                    file_changes_record.progress_message += (
                        f' WARNING: {bitrot_flagged} file(s) flagged as suspected bitrot.'
                    )
                if timestamp_write_failures:
                    file_changes_record.progress_message += (
                        f' Warning: {timestamp_write_failures} integrity timestamp '
                        f'updates failed; those files re-queue first next run.'
                    )
                if dispatch_failures:
                    file_changes_record.progress_message += (
                        f' Warning: {dispatch_failures} files could not be dispatched '
                        f'(broker errors); they remain queued for the next run.'
                    )

            file_changes_record.is_active = False
            file_changes_record.end_time = datetime.now(timezone.utc)

            # Complete ScanState if this was a single file integrity check
            try:
                from pixelprobe.models import ScanState
                scan_state = ScanState.query.filter_by(scan_id=check_id).first()
                if (scan_state and scan_state.is_active
                        and file_changes_record.phase == 'complete'):
                    finalize_scan(scan_state)
                    logger.info(f"Completed ScanState for single file integrity check")
            except Exception as e:
                logger.warning(f"Failed to complete ScanState for single file integrity check: {e}")

            db.session.commit()
            clear_file_changes_progress_redis(check_id)

            # Create scan report for file changes operation
            # Always try to create a report even if there was an error, as long as we have some data
            if file_changes_record.phase in ('complete', 'error'):
                self._create_file_changes_report(file_changes_record, getattr(self, 'changed_files_list', []), deleted_count if changed_files else 0)

            with self.file_changes_lock:
                self.file_changes_state['is_running'] = False
                self.file_changes_state['phase'] = file_changes_record.phase
                
        except Exception as e:
            logger.error(f"Error during file changes check: {e}", exc_info=True)  # Add stack trace
            self._handle_file_changes_error(check_id, str(e))

            # Try to create error report
            try:
                file_changes_record = FileChangesState.query.filter_by(check_id=check_id).first()
                if file_changes_record:
                    self._create_file_changes_report(file_changes_record, getattr(self, 'changed_files_list', []))
            except Exception as report_error:
                logger.error(f"Failed to create error report: {report_error}")
    
    def _is_cancelled(self, cleanup_record: CleanupState) -> bool:
        """Check if cleanup has been cancelled"""
        try:
            # Force a fresh read from database
            db.session.expire(cleanup_record)
            db.session.refresh(cleanup_record)
            is_cancelled = getattr(cleanup_record, 'cancel_requested', False) or self.cleanup_state.get('cancel_requested', False)
            if is_cancelled:
                logger.info(f"Cleanup cancellation detected - DB: {cleanup_record.cancel_requested}, Memory: {self.cleanup_state.get('cancel_requested', False)}")
            return is_cancelled
        except Exception as e:
            logger.warning(f"Error checking cancel status from DB: {e}")
            return self.cleanup_state.get('cancel_requested', False)
    
    def _apply_change_classification(self, file_record, change_info):
        """Phase 3 state transitions for one changed file.

        Returns the counting category ('modified', 'deleted', 'bitrot_new',
        'bitrot_active', 'bitrot_stable', 'bitrot_expired',
        'bitrot_self_healed', 'other').
        """
        change_type = change_info['change_type']
        now = datetime.now(timezone.utc)

        if change_type == 'deleted':
            # Row deletion stays exclusively with orphan cleanup (its
            # mount-outage mass-delete guard is the single gate for
            # destructive action); the integrity check only records absence.
            file_record.file_exists = False
            return 'deleted'

        # The classification was computed at dispatch time; on budgeted runs
        # hours can pass before this applies. If the flag was cleared in the
        # meantime (manual accept, auto-expire), the queued bitrot-state
        # result is stale - do not resurrect state-machine fields.
        if change_type in ('bitrot_stable', 'bitrot_self_healed', 'bitrot_active') \
                and not file_record.bitrot_suspected:
            return 'other'

        if change_type == 'bitrot_suspected':
            file_record.bitrot_suspected = True
            # First detection date is permanent; re-detections refresh details only
            file_record.bitrot_detected_date = file_record.bitrot_detected_date or now
            file_record.bitrot_details = json.dumps({
                'stored_hash': change_info.get('stored_hash'),
                'current_hash': change_info.get('current_hash'),
                'stored_modified': change_info.get('stored_modified'),
                'current_modified': change_info.get('current_modified'),
                'stored_size': change_info.get('stored_size'),
                'current_size': change_info.get('current_size'),
                'detected': now.isoformat(),
            })
            file_record.bitrot_candidate_hash = change_info.get('current_hash')
            file_record.bitrot_stable_checks = 0
            file_record.scan_status = 'pending'  # rescan checks decodability
            return 'bitrot_new'

        if change_type == 'bitrot_active':
            # Content changed AGAIN while flagged: active rot. New stability
            # reference, counter restarts.
            file_record.bitrot_candidate_hash = change_info.get('current_hash')
            file_record.bitrot_stable_checks = 0
            file_record.scan_status = 'pending'
            return 'bitrot_active'

        if change_type == 'bitrot_stable':
            file_record.bitrot_stable_checks = (file_record.bitrot_stable_checks or 0) + 1
            rescan_clean = (file_record.scan_status == 'completed'
                            and file_record.is_corrupted is False)
            if (file_record.bitrot_stable_checks >= BITROT_STABLE_CHECKS_TO_EXPIRE
                    and rescan_clean and file_record.bitrot_candidate_hash):
                # Auto-expire: adopt the stable content as the new baseline.
                # Detection date/details stay - permanent record.
                mtime = None
                if change_info.get('current_modified'):
                    mtime = datetime.fromisoformat(change_info['current_modified'])
                adopt_bitrot_baseline(file_record, mtime)
                logger.info(f"Bitrot flag auto-expired for {file_record.file_path}: "
                            f"hash stable and rescan clean")
                return 'bitrot_expired'
            return 'bitrot_stable'

        if change_type == 'bitrot_self_healed':
            # Content matches the ORIGINAL baseline again: transient read
            # anomaly, not rot. Clear the flag, keep the detection record.
            file_record.bitrot_suspected = False
            file_record.bitrot_candidate_hash = None
            file_record.bitrot_stable_checks = 0
            logger.info(f"Bitrot flag cleared for {file_record.file_path}: "
                        f"content matches original baseline (self-healed)")
            return 'bitrot_self_healed'

        # 'modified', 'no_hash', 'error': rescan re-baselines via the scan path
        file_record.scan_status = 'pending'
        return 'modified' if change_type == 'modified' else 'other'

    def _notify_bitrot_summary(self, flagged_paths):
        """One aggregated bitrot_suspected notification per run (best-effort).

        Per-file dispatch would mean thousands of serial HTTP round-trips and
        mid-loop session commits in the dying-disk case this feature targets
        (a dispatch failure rollback would also discard uncommitted flag
        state). Called only after Phase 3's final commit.
        """
        if not flagged_paths:
            return
        try:
            shown = '\n'.join(flagged_paths[:10])
            if len(flagged_paths) > 10:
                shown += f'\n... and {len(flagged_paths) - 10} more'
            dispatch_event(
                'bitrot_suspected',
                f'Bitrot suspected on {len(flagged_paths)} file(s)',
                'Content hash changed while file modification time did not - '
                'possible silent corruption. Review the files, then accept '
                'their current state or restore from backup.\n' + shown,
                priority='high',
                additional_data={
                    'count': len(flagged_paths),
                    'file_paths': flagged_paths[:50],
                }
            )
        except Exception as e:
            logger.error(f"Failed to dispatch bitrot notification: {e}")

    def _is_cancelled_file_changes(self, record: FileChangesState) -> bool:
        """Check if file changes check has been cancelled"""
        try:
            # Force a fresh read from database
            db.session.expire(record)
            db.session.refresh(record)
            is_cancelled = getattr(record, 'cancel_requested', False) or self.file_changes_state.get('cancel_requested', False)
            if is_cancelled:
                logger.info(f"File changes cancellation detected - DB: {record.cancel_requested}, Memory: {self.file_changes_state.get('cancel_requested', False)}")
            return is_cancelled
        except Exception as e:
            logger.warning(f"Error checking cancel status from DB: {e}")
            return self.file_changes_state.get('cancel_requested', False)

    def _commit_with_retry(self, record, context_info, max_retries=3, is_batch=False):
        """Commit database changes with retry logic for deadlock handling"""
        for attempt in range(max_retries):
            try:
                db.session.commit()
                if attempt > 0:
                    logger.info(f"Commit succeeded on attempt {attempt + 1} (context: {context_info})")
                return
            except Exception as e:
                error_msg = str(e).lower()
                is_deadlock = 'deadlock' in error_msg or 'lock timeout' in error_msg or 'could not obtain lock' in error_msg

                if is_deadlock and attempt < max_retries - 1:
                    wait_time = (attempt + 1) * 2  # Exponential backoff: 2s, 4s, 6s
                    logger.warning(f"Deadlock detected on attempt {attempt + 1}, retrying in {wait_time}s (context: {context_info}): {e}")

                    # Rollback and wait before retry
                    try:
                        db.session.rollback()
                        time.sleep(wait_time)
                        # Refresh the record to get latest state
                        db.session.expire(record)
                        db.session.refresh(record)
                    except Exception as refresh_error:
                        logger.error(f"Error during rollback/refresh: {refresh_error}")
                        if attempt == max_retries - 1:
                            raise
                else:
                    # Not a deadlock or final attempt failed
                    logger.error(f"Error committing {'batch' if is_batch else 'progress'} at {context_info} (attempt {attempt + 1}/{max_retries}): {e}")
                    try:
                        db.session.rollback()
                        # Refresh to avoid working with stale data
                        if record:
                            db.session.expire(record)
                            record = db.session.merge(record)
                    except Exception as rollback_error:
                        logger.error(f"Failed to rollback after commit error: {rollback_error}")

                    if attempt == max_retries - 1:
                        raise
    
    def _handle_cleanup_error(self, cleanup_id: int, error_msg: str):
        """Handle cleanup error"""
        try:
            cleanup_record = db.session.get(CleanupState, cleanup_id)
            if cleanup_record:
                cleanup_record.phase = 'error'
                cleanup_record.is_active = False
                cleanup_record.end_time = datetime.now(timezone.utc)
                cleanup_record.error_message = error_msg
                cleanup_record.progress_message = f'Error: {error_msg}'
                db.session.commit()
        except:
            pass
        
        with self.cleanup_lock:
            self.cleanup_state['is_running'] = False
            self.cleanup_state['phase'] = 'error'
    
    def _handle_file_changes_error(self, check_id: str, error_msg: str):
        """Handle file changes check error"""
        try:
            record = FileChangesState.query.filter_by(check_id=check_id).first()
            if record:
                record.phase = 'error'
                record.is_active = False
                record.end_time = datetime.now(timezone.utc)
                record.error_message = error_msg
                record.progress_message = f'Error: {error_msg}'
                db.session.commit()
        except:
            pass
        
        with self.file_changes_lock:
            self.file_changes_state['is_running'] = False
            self.file_changes_state['phase'] = 'error'

    @staticmethod
    def cleanup_old_logs():
        """Delete log entries older than the configured retention period.

        Reads log_retention_days from AppConfig (default 30).
        Deletes in batches of 10k to avoid long-held locks.
        Called daily by the scheduler.
        """
        try:
            retention_days = 30
            config = AppConfig.query.filter_by(key=CONFIG_LOG_RETENTION_DAYS).first()
            if config and config.value:
                retention_days = int(config.value) if config.value.isdigit() else 30

            cutoff = datetime.now(timezone.utc) - timedelta(days=retention_days)
            total_deleted = 0
            batch_size = 10000

            # Delete in batches to avoid long-held locks that block the log handler
            while True:
                result = db.session.execute(
                    text("DELETE FROM log_entries WHERE id IN "
                         "(SELECT id FROM log_entries WHERE timestamp < :cutoff LIMIT :batch)"),
                    {'cutoff': cutoff, 'batch': batch_size}
                )
                batch_deleted = result.rowcount
                db.session.commit()
                total_deleted += batch_deleted
                if batch_deleted < batch_size:
                    break

            if total_deleted:
                logger.info(f"Log retention cleanup: deleted {total_deleted} log entries older than {retention_days} days")
            return total_deleted
        except Exception as e:
            logger.error(f"Log retention cleanup failed: {e}")
            try:
                db.session.rollback()
            except Exception:
                pass
            return 0

    def _create_file_changes_report(self, file_changes_record: FileChangesState, changed_files_list=None, deleted_files_count=0):
        """Create a scan report for file changes operation

        Args:
            file_changes_record: The FileChangesState record
            changed_files_list: List of changed files with hash comparison details
            deleted_files_count: Number of deleted/orphaned files found
        """
        try:
            # Calculate duration
            duration = None
            if file_changes_record.start_time and file_changes_record.end_time:
                duration = (file_changes_record.end_time - file_changes_record.start_time).total_seconds()

            # Get schedule_id for healthcheck integration
            schedule_id = getattr(self, '_file_changes_schedule_id', None)

            # Create scan report
            report = ScanReport(
                scan_type='file_changes',
                scan_id=f'scheduled_{schedule_id}' if schedule_id else None,
                start_time=file_changes_record.start_time,
                end_time=file_changes_record.end_time,
                duration_seconds=duration,
                total_files_discovered=file_changes_record.total_files,
                files_scanned=file_changes_record.files_processed,
                files_changed=file_changes_record.changes_found,
                files_corrupted_new=file_changes_record.corrupted_found,
                orphaned_records_found=deleted_files_count,
                status='completed' if file_changes_record.phase == 'complete' else file_changes_record.phase,
                error_message=file_changes_record.error_message
            )

            # Store the list of changed files with hash comparison details in directories_scanned field as JSON
            # This field is repurposed for file changes reports to store the changed files list with hash info
            if changed_files_list:
                report.directories_scanned = json.dumps(changed_files_list)

            db.session.add(report)
            db.session.commit()

            logger.info(
                f"Created file changes report {report.report_id}: "
                f"{report.files_changed} modified files, "
                f"{report.orphaned_records_found} deleted files"
            )

            # Send healthcheck completion ping if this was a scheduled file changes check
            if schedule_id:
                try:
                    from pixelprobe.scheduler import MediaScheduler
                    MediaScheduler.send_healthcheck_completion(report.id)
                except Exception as hc_error:
                    logger.error(f"Failed to send healthcheck completion ping: {hc_error}")

        except Exception as e:
            logger.error(f"Failed to create file changes report: {e}")
