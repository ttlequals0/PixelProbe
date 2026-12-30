# How PixelProbe works

## Table of contents
1. [Overview](#overview)
2. [Layered architecture](#layered-architecture)
3. [Container architecture](#container-architecture)
4. [Celery queue system](#celery-queue-system)
5. [Scan lifecycle](#scan-lifecycle)
6. [Data flow](#data-flow)
7. [Validation pipeline](#validation-pipeline)
8. [Container interactions](#container-interactions)
9. [Scheduler and coordination](#scheduler-and-coordination)
10. [Logging and observability](#logging-and-observability)
11. [Failure recovery](#failure-recovery)
12. [Security](#security)
13. [Scaling and performance](#scaling-and-performance)
14. [Environment variables](#environment-variables)
15. [Deployment](#deployment)
16. [Technology stack](#technology-stack)
17. [Extension points](#extension-points)

## Overview

PixelProbe is a distributed media corruption detection system that runs as a set of Docker containers. It uses Celery for distributed task processing, Redis for message queuing, and PostgreSQL for persistent storage. The system distributes work across all available Celery workers, recovers automatically from failures, and has been tested with libraries of 1M+ files.

## Layered architecture

### System components

```
+----------------------------------------------------------------+
|                         Web Interface                          |
|                    (HTML/CSS/JavaScript)                       |
+----------------------------------------------------------------+
                                |
                                v
+----------------------------------------------------------------+
|                        Flask API Layer                         |
|          (Routes, Request Validation, Rate Limiting)           |
+----------------------------------------------------------------+
                                |
                    +-----------+-----------+
                    v                       v
+-------------------------+      +-------------------------+
|      Service Layer      |      |     Security Layer      |
|    (Business Logic)     |      |   (Auth, Validation)    |
+-------------------------+      +-------------------------+
                    |                       |
                    +-----------+-----------+
                                v
+----------------------------------------------------------------+
|                       Repository Layer                         |
|                    (Database Abstraction)                      |
+----------------------------------------------------------------+
                                |
                                v
+----------------------------------------------------------------+
|                      PostgreSQL Database                       |
|                 (Scan Results, Configurations)                 |
+----------------------------------------------------------------+
                                |
                +---------------+---------------+
                v               v               v
+---------------------+ +-------------+ +---------------------+
|    Celery Workers   | |    Redis    | |   Task Scheduler    |
|   (Parallel Tasks)  | |   (Queue)   | |    (APScheduler)    |
+---------------------+ +-------------+ +---------------------+
        |                                       |
        v                                       v
+---------------------+                 +---------------------+
|    Media Scanner    |                 |   Scheduled Scans   |
| (FFmpeg/ImageMagick)|                 |     (Cron-like)     |
+---------------------+                 +---------------------+
```

### Core design principles

1. **Separation of concerns**
   - Presentation: Web UI components
   - API: RESTful endpoints
   - Business Logic: Service layer
   - Data Access: Repository pattern
   - Security: Centralized validation and authentication

2. **Security first**
   - Input validation at every layer
   - Path traversal protection
   - Command injection prevention
   - Rate limiting
   - Audit logging

3. **Scalability**
   - Stateless API design
   - Parallel scanning support
   - Database connection pooling
   - Efficient file processing

### Presentation layer

**Location**: `templates/`, `static/`

**Responsibilities**:
- User interface rendering
- Progress updates via API polling
- Form validation
- API communication

**Key components**:
- `index.html`: Main application interface
- `static/js/app.js`: Client-side application logic (vanilla JavaScript)
- Hand-rolled CSS and JavaScript bundled by webpack 5
- Chart.js 4.4.0 and Font Awesome 6.4.0 loaded via CDN

### API layer

**Location**: `pixelprobe/api/`

**Responsibilities**:
- HTTP request handling
- Input validation
- Response formatting
- Rate limiting
- CORS handling

**Key modules**:
```
api/
+-- scan_routes.py          # Scanning operations
+-- scan_routes_parallel.py # Parallel scan endpoints
+-- scan_launch.py          # Shared scan-launch helper (validate, claim, dispatch)
+-- stats_routes.py         # Statistics and reports
+-- admin_routes.py         # Administrative functions
+-- auth_routes.py          # Login, users, API tokens
+-- export_routes.py        # Data export
+-- healthcheck_routes.py   # Healthcheck integration
+-- log_routes.py           # Log viewing and download
+-- notification_routes.py  # Notification providers/rules
+-- reports_routes.py       # Scan reports
+-- maintenance_routes.py   # Cleanup operations
```

### Service layer

**Location**: `pixelprobe/services/`

**Responsibilities**:
- Business logic implementation
- Data processing
- External tool integration
- Transaction coordination

**Key services**:
- `ScanService`: Orchestrates media scanning
- `StatsService`: Calculates statistics
- `MaintenanceService`: Database maintenance
- `NotificationService`: Notification provider dispatch and rule evaluation
- `HealthcheckService`: Outbound healthcheck pings for scheduled scans
- `scan_engine`: Celery-free core of the chunk-distributed scan engine (scan-slot claim, chunk building, finalization)
- `scan_reporting`: Scan report creation

### Security layer

**Location**: `pixelprobe/utils/security.py`

**Responsibilities**:
- Path validation
- Input sanitization
- Command injection prevention
- SSRF protection for outbound requests
- Audit logging
- Rate limiting implementation

**Key functions**:
- `validate_file_path()`: Prevents directory traversal
- `safe_subprocess_run()`: Safe command execution (no shell, argument validation)
- `validate_json_input()`: Input validation decorator
- `AuditLogger`: Security event logging
- `validate_outbound_host()` / `validate_safe_url()`: SSRF protection for outbound requests (private-IP blocking with a `TRUSTED_INTERNAL_HOSTS` allowlist)
- `ensure_cli_safe_path()`: Guards paths passed to CLI tools

### Repository layer

**Location**: `pixelprobe/repositories/`

**Responsibilities**:
- Database operations
- Query optimization
- Transaction management
- Data model mapping

**Key repositories** (all extend a generic `BaseRepository`):
- `ScanRepository`: Scan result operations
- `ScanStateRepository`: Scan state operations
- `ConfigurationRepository`: Configuration management
- `IgnoredPatternRepository`: Ignored error patterns
- `ScheduleRepository`: Scan schedules

### Data layer

**Technology**: PostgreSQL (required since v2.2.0)

**Models** (all in `pixelprobe/models.py`):
- `ScanResult`: File scan results
- `ScanConfiguration`: Directory configurations
- `IgnoredErrorPattern`: False positive patterns
- `Exclusion`: Excluded paths and extensions
- `ScanSchedule`: Scheduled scan configurations
- `ScanState`: Current scan status
- `ScanChunk`: Per-chunk progress for parallel scans
- `ScanRunRoot` / `ScanRunFile`: Immutable scan-run evidence
- `ScanTask`: Durable task ownership and dispatch intent
- `ScanReport`: Completed scan reports
- `CleanupState` / `FileChangesState`: Maintenance operation state
- `HealthcheckConfig`: Healthcheck ping configuration
- `User` / `APIToken`: Authentication
- `NotificationProvider` / `NotificationRule`: Notifications
- `ScanNotificationOutbox` / `ScanNotificationDelivery`: Durable notification delivery
- `SecurityAuditEvent`: Append-only security trail
- `LogEntry`: Persistent log storage with scan tagging
- `AppConfig`: Application-level key-value configuration

## Container architecture

```
+-----------------------------------------------------------------------------+
|                              Docker Network                                 |
|                                                                             |
|  +-----------------+       +-----------------+      +-----------------+    |
|  |                 |       |                 |      |                 |    |
|  |   Web App       |<----->|     Redis       |<---->|  Celery Worker  |    |
|  |   (Flask)       |       |   (Message      |      |     Pool        |    |
|  |   Port: 5000    |       |    Broker)      |      |   (4 workers)   |    |
|  |                 |       |   Port: 6379    |      |                 |    |
|  +--------+--------+       +-----------------+      +--------+--------+    |
|           |                                                  |             |
|           v                                                  v             |
|  +----------------------------------------------------------------------+  |
|  |                         PostgreSQL Database                          |  |
|  |                         Port: 5432                                   |  |
|  |                  (Persistent Storage for All Data)                   |  |
|  +----------------------------------------------------------------------+  |
|                                                                             |
|  +-----------------+                          +-----------------+          |
|  |   Media Files   |<-------------------------|   FFmpeg &      |          |
|  |   Volume Mount  |                          |   ImageMagick   |          |
|  |  /media:/media  |                          |   (In Workers)  |          |
|  +-----------------+                          +-----------------+          |
+-----------------------------------------------------------------------------+
```

### Container descriptions

#### 1. Web application container (`pixelprobe-app`)
- **Image**: `ttlequals0/pixelprobe:latest`
- **Purpose**: Serves the web UI and REST API
- **Responsibilities**:
  - Handle HTTP requests from users
  - Render web interface
  - Submit tasks to Celery queue
  - Query database for results
  - Manage user sessions
- **Key processes**:
  - Gunicorn WSGI server
  - Flask application
  - (Scheduler disabled: `SCHEDULER_ENABLED=false` keeps the web container out of the scheduler lock)

#### 2. Celery worker container (`celery-worker`)
- **Image**: `ttlequals0/pixelprobe:latest` (same image, different entry point)
- **Purpose**: Process background tasks in parallel
- **Responsibilities**:
  - Execute media scanning tasks
  - Process file discovery operations
  - Handle cleanup operations
  - Report progress to Redis
  - Run APScheduler for scheduled tasks. A Redis `SET NX` lock uses a per-process UUID and a 60-second TTL. A heartbeat extends the lease only after atomically confirming ownership.
- **Configuration**:
  - Started via `python celery_worker.py`, which consumes the `pixelprobe` queue with `--max-tasks-per-child 1000`, a 2GB `--max-memory-per-child` limit, and `--without-gossip/--without-mingle/--without-heartbeat`
  - Default: 4 concurrent workers
  - Configurable via `CELERY_CONCURRENCY` environment variable
- **Tools available**:
  - FFmpeg for video/audio analysis
  - ImageMagick for image analysis
  - Python PIL for additional image processing

#### 3. Redis container
- **Image**: `valkey/valkey:9-alpine`
- **Purpose**: Message broker and result backend
- **Responsibilities**:
  - Queue task messages
  - Store task results temporarily
  - Coordinate worker pool
- **Persistence**: Optional volume mount for data persistence

#### 4. PostgreSQL container
- **Image**: `postgres:18-alpine`
- **Purpose**: Primary data storage
- **Responsibilities**:
  - Store scan results
  - Maintain file metadata
  - Track scan history
  - Store user configurations
  - Manage scan state
- **Features**:
  - Connection pooling (5 base, 10 overflow, 15 max per process)
  - Automatic reconnection
  - Transaction support

## Celery queue system

### How Celery works in PixelProbe

```
User Request -> Flask App -> Celery Task -> Redis Queue -> Worker Pool -> Execution
                                |                              |
                            Task ID                    Progress Updates
                                |                              |
                          Return to User              Update Database
```

### Task types and queues

#### Main queue (`pixelprobe`)
All tasks use a single queue for simplicity and load balancing.

**Task types**:
- `parallel_scan_orchestrator`: Directory scan orchestration (discover -> chunk -> fan out)
- `discover_directory_task`: Parallel directory discovery (bulk-inserts pending rows)
- `process_chunk_task`: Process FCP path-range chunks (last chunk finalizes the scan)
- `scan_media_task`: Single-file scans + compatibility shim for queued directory scans
- `scan_files_task`: Selected-file batch rescans
- `check_file_exists_task`: File existence checks for cleanup
- `calculate_file_hash_task`: Hash recalculation for file-change or integrity checks
- `run_retention_cleanup`: Data retention cleanup
- `reload_schedules_task`: Signal schedule reload after creating, updating, or deleting schedules
- `health_check_task`: System health monitoring

### Task distribution strategy

1. **Chunk-based distribution**:
   - Files are divided into path-range chunks; chunk size adapts to scan size (<=100 files: single chunk, <=1,000: 100/chunk, <=10,000: 500/chunk, larger: 1,000/chunk)
   - Each chunk becomes an independent task
   - Workers pull chunks from the queue as they become available

2. **Worker pool management**:
   - Workers are stateless and interchangeable
   - Automatic retry on failure (3 attempts with exponential backoff: 30s, 60s, 120s)
   - `task_acks_late` + `task_reject_on_worker_lost` redeliver tasks lost to a worker crash

3. **Load balancing**:
   - Workers pull tasks from Redis when ready (pull model, not push)
   - `worker_prefetch_multiplier: 1` means each worker slot takes one task at a time, so long-running chunks never strand queued work behind a busy worker

## Scan lifecycle

A directory scan moves through the following steps:

**Step 0: Validate, then claim the scan slot.** The API validates the requested directories first (`pixelprobe/api/scan_launch.py`); any failure after a claim must release it. `claim_scan_slot()` (`pixelprobe/services/scan_engine.py`) then atomically claims the single scan slot with a `SELECT ... FOR UPDATE NOWAIT` row lock on `ScanState`. If another scan is active, or the row lock cannot be acquired, the request returns HTTP 409. On success, the orchestrator task is dispatched; if dispatch fails, the claim is released.

**Step 1: Discovery** (phase `discovering`). The orchestrator launches a single `discover_directory_task` per configured scan path. Each task walks its directory and bulk-inserts discovered media files as `pending` rows, returning counts only (never file lists). A root whose only walk errors are permission errors on subdirectories is marked `partial`: the readable members are still scanned, and the run finishes with an error so the coverage gap is visible. Any other walk error, a discovery timeout, a rejected root, or an unavailable root marks the root `incomplete`, `unavailable`, or `error`, and the scan aborts without scanning.

**Step 2: Chunking** (phase `adding`). `build_scan_chunks()` divides all pending rows into disjoint path-range chunks. Chunk size adapts to scan size:

| Total pending files | Chunk size   |
|---------------------|--------------|
| <= 100              | one chunk    |
| <= 1,000            | 100 files    |
| <= 10,000           | 500 files    |
| larger              | 1,000 files  |

**Step 3: Fan-out** (phase `scanning`). Celery task IDs for every chunk are pre-assigned and committed before dispatch. A fast worker cannot observe an unwritten owner ID, and cancellation checks always have the authoritative ID.

**Step 4: Chunk execution.** Each `process_chunk_task` bulk-claims pending rows in a single race-free statement. Ranges are disjoint by construction. The task validates files and commits progress in batches of 100 files.

**Step 5: Heartbeat.** Each chunk task (and each discovery task) runs a daemon heartbeat thread that bumps `ScanState.last_update` every `CHUNK_HEARTBEAT_INTERVAL_SECS` (default 120s). This keeps a scan busy on one large file (30-60+ minutes on a single movie) from being mistaken for a dead one by the stuck-scan sweeper.

**Step 6: Finalization.** The last chunk to finish finalizes the scan (totals, report, healthcheck ping) under a `ScanState` row lock. The stuck-scan sweeper acts as a backstop if the winning chunk dies between chunk-complete and finalize.

### Scan phases

Phase names are canonical in `pixelprobe/constants.py`:

| Phase          | Meaning                                        | Category |
|----------------|------------------------------------------------|----------|
| `idle`         | No scan running                                | Terminal |
| `initializing` | Scan slot claimed, orchestrator starting       | Active   |
| `discovering`  | Directory walk finding candidate files         | Active   |
| `adding`       | Building scan chunks from pending rows         | Active   |
| `scanning`     | Chunk tasks validating files                   | Active   |
| `completed`    | Scan finished normally                         | Terminal |
| `error`        | Scan ended with an error                       | Terminal |
| `crashed`      | Sweeper marked the scan dead                   | Terminal |
| `cancelled`    | User cancelled the scan                        | Terminal |

## Data flow

### Scan initiation flow
```
Web UI -> API Request -> Flask Route -> Scan Service -> Celery Task -> Redis
                                            |
                                    PostgreSQL (Create Scan State)
```

### Progress update flow
```
Chunk task -> PostgreSQL (scan_state + scan_chunks, every 100 files or 60s)
        | (mirrored on each write)
   Redis (scan_progress:{id}) -> API Poll -> Web UI
```

PostgreSQL is the source of truth for progress. Chunk tasks commit progress at batch boundaries, every 100 files, or at least every 60 seconds. They mirror each write to the `scan_progress:{id}` Redis hash with `HSET`. The scan-status API reads Redis first and falls back to the database. The web UI polls the API; there is no pub/sub channel.

### Result storage flow
```
Media File -> FFmpeg/ImageMagick -> Analysis Result -> PostgreSQL
                                          |
                                    Update Statistics
```

## Validation pipeline

Each file is validated in `pixelprobe/media_checker.py` (`PixelProbe.scan_file`):

1. **Format detection**: libmagic reads file metadata and MIME type with a read timeout. An unreadable file is skipped rather than hanging the scan. The file is routed to the matching checker.

2. **Data integrity** (all media types, before any decode): an interrupted download or copy leaves a file at its correct length with regions inside it that were never written. Two steps, and only the second decides:
   - Allocated blocks are compared against nominal size. This is a gate, not a verdict: filesystems with compression or dedup under-allocate healthy files as well, so it only decides which files are worth opening.
   - Files below the ratio are queried with `SEEK_HOLE` / `SEEK_DATA`, which reports the regions the filesystem never allocated. This reads no file data and costs a handful of seeks.

   A valid file can legitimately hold long runs of zero bytes, such as digital silence in PCM audio or flat color in an uncompressed image, and those bytes were written. Only a real hole means data is absent, and a byte-level test cannot tell the two apart.

   A file with unwritten regions is marked **corrupted**, and no decode runs. Decoding one produces freeze and frame-count findings that describe the gaps rather than the picture, which is why this check comes first. A filesystem that does not support sparse-region queries yields no verdict rather than a guess. Both thresholds are settings under System > Tunables.

3. **Images**: PIL verification (`Image.open` + `verify()` and a load test) followed by ImageMagick validation with `-regard-warnings` (warnings treated as errors). ImageMagick timeouts scale with file size.

4. **Audio**: ffprobe stream analysis - stream presence, codec, sample rate, channels, and duration checks.

5. **Video**: three passes plus staged deep analysis:
   - ffprobe metadata probe (stream presence, codec, duration)
   - Full remux validation: FFmpeg reads the entire file with `-map 0 -c copy -f null -` and aggressive error detection to validate container integrity across all streams
   - Enhanced corruption analysis, run for every video:
     - **Stage 1 - Frame integrity** (always, warning-only): a demux-only `ffprobe -count_packets` pass is compared against duration and framerate. A mismatch above 5% is confirmed with a full `-count_frames` decode before recording a warning. It is never a corruption verdict because container framerate metadata is unreliable on sparse-video and VFR files.
     - **Stage 2 - Temporal outlier detection** (files > 1GB): sampled decode windows checked for timing anomalies; can mark corrupt or warn
     - **Stage 3 - Multi-point sampling** (files > 5GB): decodes 10s samples at the beginning, middle, and end; never marks a file corrupted (seeking produces FFmpeg-version-dependent false positives); results are informational.
     - **Stage 4 - Strict error detection** (warnings only): `-err_detect crccheck+bitstream+buffer+explode` over the first 30 seconds; findings are container or muxing warnings, never corruption verdicts

6. **Freeze detection** (videos, separate pass): a full-decode pass through FFmpeg's `freezedetect` filter (with `blackdetect`) finds stretches where the picture stops changing. Finding a freeze is not the verdict because a held animation cel and a static title card also stop the picture. Each candidate is corroborated against the file itself:
   - Segments overlapping a black section are dropped first because a real freeze sticks on picture rather than on a fade.
   - A packet probe over the window (a handful of seeks, no decode): if the stream barely has packets where the clock kept running, the segment is **missing content**. The file is marked corrupted.
   - A decode of just the window: a flood of decoder errors means the picture held because no frames could be produced, which is a **decode failure** and also corruption.
   - A freeze with neither signal stopped on purpose and is discounted, with the reason in the transcript. The exception is a single event running past the uncorroborated minimum (default 60 seconds), which remains a warning so a source that recorded a genuinely stuck picture is not silent.

   Reported frozen time counts overlapping events once and is capped at the runtime. The whole pass can be switched off under System > Tunables.

7. **Dynamic timeouts**: FFmpeg validation timeouts use file size and duration, roughly 3 minutes per GB or about twice real time, capped at 2 hours. This avoids killing large files early or letting them hang indefinitely.

## Container interactions

### 1. Web app <-> Redis
- **Protocol**: Redis protocol (TCP)
- **Purpose**: Submit tasks, read mirrored scan progress
- **Redis holds exactly three things**:
  - Celery broker queues and result backend
  - The `scan_progress:{id}` progress mirror (a hash written with `HSET`)
  - The scheduler lock (`pixelprobe:scheduler:lock`)
- There is no general cache layer and no pub/sub.

### 2. Web app <-> PostgreSQL
- **Protocol**: PostgreSQL wire protocol
- **Purpose**: CRUD operations on data
- **Connection Pool**:
  - Base: 5 connections (`DB_POOL_SIZE`)
  - Max overflow: 10 connections (`DB_MAX_OVERFLOW`)
  - Total max: 15 connections per process
  - Recycle time: 3600 seconds

### 3. Celery workers <-> Redis
- **Protocol**: Redis protocol
- **Purpose**: Receive tasks, store results, write the progress mirror, hold the scheduler lock

### 4. Celery workers <-> PostgreSQL
- **Protocol**: PostgreSQL wire protocol
- **Purpose**: Store scan results
- **Connection Strategy**:
  - Each worker maintains its own connection
  - Connection pooling within worker
  - Automatic reconnection on failure

### 5. All containers <-> media volume
- **Type**: Docker volume mount
- **Mount Point**: `/media` in containers
- **Access**: Read-only for safety
- **Purpose**: Access media files for scanning

## Scheduler and coordination

### Scheduler lock

Exactly one process across all containers may run APScheduler. Ownership is claimed via Redis `SET NX` on `pixelprobe:scheduler:lock` with a 60-second TTL. The lock value contains a per-process UUID because hostname and PID are not reliable identities across containers. A heartbeat refreshes the TTL every 30 seconds with an atomic compare-and-expire script. It extends the TTL only while this process still holds the lock. A dead holder is recovered by TTL expiry, which standby processes pick up in their retry loop. Redis is required for scheduler ownership. If the lease is unavailable, dispatch remains paused until it is reacquired. `SCHEDULER_ENABLED=false` keeps a process out of the election entirely, as used for the web container in multi-container deployments.

### Scheduler jobs

The process holding the lock runs these jobs (plus any user-defined scan schedules):

| Job                     | Trigger            | Purpose                                             |
|-------------------------|--------------------|-----------------------------------------------------|
| `log_retention_cleanup` | cron, daily 03:00  | Delete old `LogEntry` rows per retention policy     |
| `data_retention_cleanup`| cron, daily 04:00  | Delete old data per retention policy                |
| `stuck_scan_checker`    | interval, 5 min    | Detect and revive or crash stuck scans                 |
| `db_schedule_sync`      | interval, 60s      | Re-sync saved schedules from the database via a fingerprint comparison, so a schedule created, updated, or deleted in gunicorn workers takes effect without a restart |

### Startup migration coordination

Database migrations run at startup under a PostgreSQL advisory lock (`pg_try_advisory_lock`). When Gunicorn workers and containers start together, one process runs the migrations while the others wait.

## Logging and observability

### Persistent logging

- Log records are persisted to PostgreSQL as `LogEntry` rows (v2.6.0+), alongside structured logging to stdout
- `DatabaseLogHandler` writes on a background thread with batch inserts, so logging never blocks request or scan paths
- Scan-level and task-level log tagging via Python contextvars: records emitted inside a scan or Celery task include the scan ID
- Celery prefork children reattach a fresh `DatabaseLogHandler` on `worker_process_init` - the handler set up in the parent does not survive the fork
- Configurable log retention with automatic cleanup (daily 03:00 scheduler job)
- Log viewer UI with filtering, search, and download
- Security audit trail via `AuditLogger`

### Health endpoints

| Endpoint   | Auth            | Purpose                                                                 |
|------------|-----------------|-------------------------------------------------------------------------|
| `/healthz` | Unauthenticated | Liveness probe for container healthchecks. No DB ping: a DB blip must not restart-loop the container |
| `/health`  | Authenticated   | Application health check with version and timestamp                     |

### Metrics to monitor
1. **Queue depth**: Tasks waiting in Redis
2. **Worker utilization**: Active vs idle workers
3. **Database connections**: Active connections
4. **Scan throughput**: Files/minute
5. **Error rate**: Failed tasks

## Failure recovery

### Chunk revival

If a worker dies mid-scan (container restart, queue loss), the stuck-scan sweeper revives the scan rather than crashing it. All of the following must hold:

- `ScanState.last_update` is staler than `CHUNK_REVIVE_STALENESS_SECS` (default 600s = 5 missed heartbeats)
- The scan is in phase `scanning` (discovery-phase scans are not revivable - the orchestrator's harvest loop cannot be resumed)
- Chunk rows are still active for the scan
- Fewer than 3 revival attempts have been made for this scan

`redispatch_orphaned_chunks()` reclaims each orphaned chunk's unscanned rows to `pending` and re-queues the chunk. It commits a new Celery task ID before dispatch. A ghost delivery of the old task is then superseded rather than racing the revival.

### Stuck scan detection

The sweeper runs every 5 minutes and marks a scan `crashed` when any of these branches fires:

1. No update for more than 30 minutes (the chunk heartbeat means this only fires on true crashes)
2. No update for more than 5 minutes and the scan's Celery work is definitively gone (task state terminal and no active chunks)
3. Scan started more than 30 minutes ago with no `last_update` at all

The sweeper also finalizes scans whose winning chunk died between chunk-complete and finalization.

### Duplicate delivery guards

`task_acks_late` means a task lost to a worker crash is redelivered. Chunk tasks therefore guard against duplicates. A delivery against a finished chunk returns `ALREADY_TERMINAL`. A delivery whose task ID no longer matches the recorded owner, such as after a revival re-dispatch, returns `SUPERSEDED`. Either way, the stale delivery is a no-op.

### Worker crash recovery

- Worker exits non-zero on unrecoverable errors; the container restart policy brings it back
- `task_acks_late` + `task_reject_on_worker_lost` redeliver in-flight tasks to healthy workers

### Database connection recovery

- Automatic reconnection
- Connection pool recovery
- Transaction rollback on failure

### Redis connection recovery

- Automatic reconnection with backoff
- Queue persistence (optional)
- Task redelivery on reconnection

## Security

### Defense in depth

1. **Input layer**:
   - JSON schema validation (`validate_json_input`)
   - Type checking
   - Length limits

2. **Path security**:
   - Whitelist-based validation against configured scan paths
   - Normalized paths and symlink resolution
   - CLI-safe path guards for tool invocations

3. **Command execution**:
   - No shell execution (`safe_subprocess_run`)
   - Argument validation
   - Timeout limits

4. **Outbound requests (SSRF)**:
   - `validate_outbound_host` / `validate_safe_url` block private-IP targets for notification and healthcheck URLs
   - `TRUSTED_INTERNAL_HOSTS` allowlists internal hosts and CIDRs where intended

5. **API security**:
   - Authentication required (session login or Bearer API token)
   - Rate limiting per endpoint
   - Cookie-authenticated writes require CSRF protection, including session login, logout, and setup routes. Bearer-authenticated and internal scheduler requests do not include a browser cookie and are not subject to cookie CSRF checks.

6. **Network and resource isolation**:
   - Internal Docker network; no direct external access to Redis or PostgreSQL
   - Memory limits per container, plus a 2GB `--max-memory-per-child` cap on worker children
   - Per-tool timeouts sized dynamically from file size and duration

### Security flow

```
Request -> Rate Limiter -> Auth -> Input Validation
              |                        |
          Rejected               Path Validation
                                       |
                                 Audit Logging
                                       |
                                 Safe Execution
```

## Scaling and performance

### Horizontal scaling

1. **Add more workers**:
```yaml
celery-worker-2:
  image: ttlequals0/pixelprobe:latest
  command: python celery_worker.py
  scale: 4  # Creates 4 instances
```

2. **Increase worker concurrency**:
```yaml
environment:
  CELERY_CONCURRENCY: 8  # Double the workers
```

### Vertical scaling

1. **Increase container resources**:
```yaml
deploy:
  resources:
    limits:
      cpus: '4'
      memory: 8G
```

2. **Optimize database**:
- Increase `shared_buffers`
- Increase `work_mem`
- Tune `max_connections`

### Concurrency model

- **Directory scans** are distributed as Celery chunk tasks across `CELERY_CONCURRENCY` slots - this is the main scan-throughput knob
- **Selected-file rescans** use a `ThreadPoolExecutor` bounded by `MAX_WORKERS` (default 10) inside a single task; this is the only place the thread pool is used
- Chunk sizing is chosen automatically based on scan size (see [Scan lifecycle](#scan-lifecycle)); it is not configurable

### Caching strategy

- Hash-based change detection: a file whose hash and mtime are unchanged reuses its previous result rather than being re-validated
- Configuration caching in memory
- Result pagination for large datasets

### Database optimization

- Regular `VACUUM` operations
- Index optimization
- Query performance monitoring

## Environment variables

Scanner detection, performance, and timeout values are stored in the database and edited under System > Tunables or through `/api/settings`. Workers refresh cached values within 60 seconds. Selected-file scans snapshot settings for each submitted file; other checks use cached values at each setting lookup. An edit is not guaranteed to change a file already in progress. See [Configuration](configuration.md#scanner-settings).


### Required

Only one variable is required - the app refuses to start without it:

| Variable     | Purpose                          |
|--------------|----------------------------------|
| `SECRET_KEY` | Flask session/CSRF signing key   |

(`POSTGRES_PASSWORD` is effectively required for any real deployment, but the app itself only hard-fails on `SECRET_KEY`.)

### Optional (with defaults)

| Variable                        | Default                    | Purpose                                             |
|---------------------------------|----------------------------|-----------------------------------------------------|
| `POSTGRES_HOST`                 | `localhost`                | Database host                                       |
| `POSTGRES_PORT`                 | `5432`                     | Database port                                       |
| `POSTGRES_DB`                   | `pixelprobe`               | Database name                                       |
| `POSTGRES_USER`                 | `pixelprobe`               | Database user                                       |
| `POSTGRES_PASSWORD`             | (empty)                    | Database password                                   |
| `DB_POOL_SIZE`                  | `5`                        | SQLAlchemy pool size per process                    |
| `DB_MAX_OVERFLOW`               | `10`                       | SQLAlchemy pool overflow per process                |
| `CELERY_BROKER_URL`             | `redis://localhost:6379/0` | Celery broker                                       |
| `CELERY_RESULT_BACKEND`         | `redis://localhost:6379/0` | Celery result backend                               |
| `CELERY_CONCURRENCY`            | `4`                        | Worker pool size (main scan-throughput knob)        |
| `SCAN_PATHS`                    | (empty)                    | Comma-separated directories to scan                 |
| `MAX_WORKERS`                   | `10`                       | Thread pool size for selected-file rescans          |
| `BATCH_SIZE`                    | `100`                      | Legacy media-checker discovery lookup batch; not parallel discovery inserts or scan chunk commits |
| `SCHEDULER_ENABLED`             | `true`                     | Whether this process may compete for the scheduler lock |
| `REDIS_MAX_MEMORY`              | `2gb` (compose)            | Valkey maxmemory for the task queue                 |
| `TRUSTED_INTERNAL_HOSTS`        | (empty)                    | Hosts/CIDRs that bypass SSRF private-IP blocking    |
| `CHUNK_HEARTBEAT_INTERVAL_SECS` | `120`                      | Chunk liveness heartbeat interval                   |
| `CHUNK_REVIVE_STALENESS_SECS`   | `600`                      | Staleness threshold before chunk revival            |

## Deployment

The root [`docker-compose.yml`](../docker-compose.yml) is the supported deployment configuration. It defines the PostgreSQL and Valkey services, web and worker settings, read-only media mounts, and healthchecks. See [Docker setup](docker-setup.md) for deployment and Portainer guidance.

## Technology stack

### Backend
- **Framework**: Flask 3.1.3
- **Database**: SQLAlchemy 2.1.10 on PostgreSQL 18
- **Task queue**: Celery 5.7.0 on Valkey 9
- **Scheduler**: APScheduler 3.11.4
- **Security**: Flask-Limiter, Flask-WTF, Flask-Login

### Scanner tools
- **FFmpeg 8**: Video/audio analysis
- **ImageMagick 7**: Image validation
- **Pillow**: Python image processing
- **python-magic**: File type detection

### Frontend
- **Framework**: Vanilla JavaScript, hand-rolled CSS, bundled by webpack 5
- **Charts**: Chart.js 4.4.0 (CDN)
- **Icons**: Font Awesome 6.4.0 (CDN)

### Infrastructure
- **Container**: Docker
- **Web server**: Gunicorn

## Extension points

### Adding new file types

1. Add the extension to the canonical lists in `pixelprobe/constants.py` (`VIDEO_EXTENSIONS`, `IMAGE_EXTENSIONS`, `AUDIO_EXTENSIONS`) - never duplicate them elsewhere
2. Add a detection method if the type requires one
3. Update statistics queries

### Adding new scanners

1. Create scanner method in `PixelProbe` (`pixelprobe/media_checker.py`)
2. Add to scan flow
3. Update result processing

### API extensions

1. Create new route module in `pixelprobe/api/`
2. Add service layer logic
3. Register the blueprint and apply the route's authorization decorator. Cookie-authenticated writes are CSRF-protected centrally.
4. Update documentation

[< Documentation index](README.md)
