# PixelProbe API documentation

## Overview

PixelProbe exposes its media corruption detection through a REST API built with Flask.

## Base URL

- Development: `http://localhost:5000`
- Production: `https://pixelprobe.example.com`

## Authentication

**As of v2.4.1, all API endpoints require authentication**, with these exceptions:

- `GET /healthz` (liveness probe)
- `GET /api/auth/status`
- `POST /api/auth/setup` (first-run only; rejected once a user exists)
- `POST /api/auth/login`
- `GET /api/openapi.yaml` and `GET /api/openapi.json`

PixelProbe supports two authentication methods:

### 1. Session-based authentication (web UI)
- Used automatically when logged in via the web interface
- Managed by secure HTTP-only cookies
- Sessions expire after 30 minutes of inactivity; an expired session receives
  `401 {"error": "Session expired due to inactivity"}` and the user must log in
- State-changing session requests require the CSRF protection configured by the application. Bearer-token requests do not use cookie CSRF.

### 2. API token authentication (programmatic access)
- Generate tokens via the web UI under Account -> API Tokens
- Include in requests using the Authorization header
- Use the standard form: `Authorization: Bearer <your-token>`

#### Example with curl
```bash
# Using Bearer format
curl -H "Authorization: Bearer your-api-token-here" \
     http://localhost:5000/api/scan-status

```

#### Example with Python
```python
import requests

headers = {
    'Authorization': 'Bearer your-api-token-here'
}

response = requests.get('http://localhost:5000/api/scan-status', headers=headers)
```

### Getting an API token
1. Log in to the web interface
2. Navigate to Account -> API Tokens
3. Click "Create New Token"
4. Provide a description
5. Copy the generated token (it will not be shown again)

### Session and token revocation

Changing a password increments the user's session generation, invalidates earlier login and remember cookies, and starts a new non-remembered session in the current browser. It does not revoke API tokens. Revoke a token via `DELETE /api/tokens/{id}`, let it expire, or deactivate its owner. Shared token validation also rejects tokens whose owner is inactive.

The token migration hashes existing raw token values before removing the plaintext column. Existing client token values remain valid after that upgrade; they are not rotated automatically. Treat token revocation as an independent operator action and audit requirement.

### Internal header (not for integrations)

An `X-Internal-Secret` request header exists solely for the scheduler's HTTP self-call inside the container. The secret is generated at startup and never exposed. Do not build integrations against it; use API tokens instead.

## Rate limiting

Only individually decorated endpoints are rate limited; there are **no default or global limits**. The decorated limits are:

| Endpoints | Limit |
|-----------|-------|
| `POST /api/scan`, `POST /api/scan-parallel`, `POST /api/scan-files-parallel` | 2 requests/min |
| `POST /api/scan-file` | 5 requests/min |
| `POST /api/cancel-scan` | 10 requests/min |
| `POST /api/force-cleanup-scan`, `POST /api/scan/recovery`, `POST /api/reset-for-rescan`, `POST /api/reset-files-by-path` | 5 requests/min |
| `POST /api/force-scan-pending`, `POST /api/reset-incomplete-scans` | 2 requests/min |
| `GET /api/diagnose-incomplete-scans`, `GET /api/diagnose-pending-files` | 5 requests/min |
| `GET /api/error-files` | 10 requests/min |
| `POST /api/mark-as-good`, `POST /api/bitrot/accept` | 10 requests/min |
| `GET /api/logs`, `GET /api/logs/runs` | 30 requests/min |
| `POST /api/logs/purge` | 2 requests/min |

**Exemptions**: requests from localhost and private and Docker networks (127.0.0.1, 10.x, 172.x, 192.168.x) are exempt from rate limiting.

Rate limit headers are included in responses:
- `X-RateLimit-Limit`: Maximum requests allowed
- `X-RateLimit-Remaining`: Requests remaining
- `X-RateLimit-Reset`: Time when the limit resets

## Permission matrix

| Access | Routes |
|---|---|
| Unauthenticated | `GET /healthz`, `GET /api/auth/status`, first-run `POST /api/auth/setup`, `POST /api/auth/login`, and the served OpenAPI document |
| Authenticated session or Bearer token | Scan status, results, reports, exports, logs, and account-token routes according to the route's documented method |
| Administrator session or Bearer token | Scan launch and recovery, maintenance, schedules, exclusions, settings, users, notification providers and rules, healthchecks, retention, and destructive operations |
| Internal scheduler header | Container-local scheduler callbacks only. It is not an integration API. |

All browser session routes remain CSRF-protected. `SESSION_COOKIE_SECURE=true` is the production default. Set it to `false` only for a deliberate local or LAN HTTP deployment. `REMEMBER_COOKIE_DURATION_DAYS` defaults to 30 and accepts 1 through 365 days.

## Request/response format

- All requests must include `Content-Type: application/json` for POST requests
- All responses are in JSON format
- Dates are in ISO 8601 format
- File sizes are in bytes

## Error handling

Errors are returned with appropriate HTTP status codes and a JSON body:

```json
{
  "error": "Description of the error"
}
```

Common status codes:
- `200`: Success
- `400`: Bad Request (invalid input)
- `401`: Unauthorized (authentication required)
- `403`: Forbidden (insufficient permissions)
- `404`: Not Found
- `409`: Conflict (e.g., scan already running)
- `429`: Too Many Requests (rate limit exceeded)
- `500`: Internal Server Error
- `503`: Service Unavailable - scan launch endpoints return `{"error": "Celery workers not available"}` when no Celery workers are up

## API endpoints

### System endpoints

#### Liveness probe (unauthenticated)
```http
GET /healthz
```

Unauthenticated liveness probe intended for container healthchecks and load balancers.

**Response:**
```json
{
  "status": "ok",
  "version": "<current_version>"
}
```

#### Health check (authenticated)
```http
GET /health
```

Check whether the service is running. Requires authentication.

**Response:**
```json
{
  "status": "healthy",
  "version": "<current_version>",
  "timestamp": "2025-01-20T12:00:00Z"
}
```

#### Version
```http
GET /api/version
```

Get version information, including infrastructure component versions.

**Response:**
```json
{
  "version": "<current_version>",
  "github_url": "https://github.com/ttlequals0/PixelProbe",
  "api_version": "1.0",
  "infrastructure": {
    "celery": "5.x",
    "redis": "7.x",
    "postgresql": "18.x"
  }
}
```

### Scan endpoints

#### Get scan results
```http
GET /api/scan-results?page=1&per_page=100&scan_status=all&is_corrupted=all
```

Get paginated scan results with optional filters.

**Query parameters:**
- `page` (integer): Page number (default: 1)
- `per_page` (integer): Results per page (default: 100, use -1 for all)
- `scan_status` (string): Filter by status: `all`, `pending`, `scanning`, `completed`, `error`
- `is_corrupted` (string): Filter by corruption: `all`, `true`, `false`
- `has_warnings` (string): Filter by warning flag: `all`, `true`, `false` (`true` excludes corrupted and marked-as-good files)
- `bitrot_suspected` (string): Filter by suspected bitrot: `all`, `true`, `false`
- `duplicate_mode` (string): `hash` for recorded SHA-256 matches, `name` for same-filename candidates, or `all` to disable (default). Invalid values return HTTP 400.
- `search` (string): Case-insensitive substring match on file path
- `path` (string): Restrict results to a single configured scan path (must exactly match a configured path)
- `sort_field` (string): Field to sort by (default: `scan_date`). Valid values: `scan_date`, `file_path`, `file_size`, `file_type`, `scan_status`, `status`, `is_corrupted`, `marked_as_good`, `scan_tool`, `corruption_details`, `discovered_date`, `last_modified`. `status` sorts by corruption status. Unknown values fall back to `scan_date` descending.
- `sort_order` (string): `asc` or `desc` (default: `desc`)

`per_page=-1` returns every matching row in a single response (no pagination).

**Response:**
```json
{
  "results": [
    {
      "id": 1,
      "file_path": "/media/photos/image.jpg",
      "file_name": "image.jpg",
      "file_size": 2048576,
      "scan_date": "2025-01-20T12:00:00Z",
      "discovered_date": "2025-01-19T10:00:00Z",
      "last_modified": "2025-01-18T08:00:00Z",
      "file_hash": "sha256_hash_here",
      "scan_status": "completed",
      "error_message": null,
      "is_corrupted": false,
      "marked_as_good": false,
      "media_info": "{\"width\": 1920, \"height\": 1080, \"format\": \"JPEG\"}",
      "file_exists": true
    }
  ],
  "total": 150,
  "page": 1,
  "per_page": 100,
  "pages": 2
}
```

Notes:
- `media_info` is a JSON-encoded **string**, not a nested object. Parse it client side (e.g., `json.loads(result["media_info"])`).
- Items also include warning, bitrot, and integrity fields: `has_warnings`, `warning_details`, `bitrot_suspected`, `last_integrity_check_date`, and related hash and baseline columns.
- Duplicate filtering adds `duplicate_mode` and `duplicate_group_size` to each result. Groups span the inventory before path, search, and status filters apply. Only files recorded as existing are eligible. Content matching requires equal recorded hashes and sizes; suspected bitrot and failed or unreadable observations are excluded. Filename matching compares exact case-sensitive basenames. Matches use recorded baselines without verifying current contents; filename candidates may contain different content.

Duplicate-mode responses include `duplicate_status` with `ready`, `updated_at`, and `stale`. `updated_at` records the UTC time of the last completed summary refresh. `ready: false` means no completed summary is available. `stale` is independent of `ready`. It becomes true after a refresh failure or when queued inventory changes have waited over 60 seconds. A stale summary is served, and its groups may differ from current eligible membership until refresh completes.

While the summary is initializing, a request with `duplicate_mode=hash` or `duplicate_mode=name` returns HTTP 503 and `Retry-After: 30`:

```json
{
  "error": "Duplicate index is initializing",
  "duplicate_status": {
    "ready": false,
    "updated_at": null,
    "stale": false
  }
}
```

The refresh target is 60 seconds under normal operation. A backlog or database or worker outage can delay refreshes; `stale` reports when changes have waited over 60 seconds or refresh has failed. Requests without a duplicate mode remain available while the summary initializes.

#### Get single scan result
```http
GET /api/scan-results/{result_id}
```

Get detailed information about a specific scan result.

**Response:** Same as an individual result in the list above.

#### Scan single file
```http
POST /api/scan-file
```

Scan a single file for corruption. Rate limited to 5 requests per minute.

**Request body:**
```json
{
  "file_path": "/media/photos/image.jpg"
}
```

**Response:**
```json
{
  "status": "queued",
  "scan_id": "uuid-string",
  "task_id": "celery-task-id",
  "file_path": "/media/photos/image.jpg",
  "message": "Single file scan queued successfully using Celery task queue",
  "celery_enabled": true
}
```

**Errors:** `404 {"error": "File not found"}` if the file does not exist; `400 {"error": "Invalid file path"}` if the path is outside the configured scan directories.

#### Start scan
```http
POST /api/scan
```

Start scanning all configured directories (or a supplied list). Distributes work across all available Celery workers in chunks. Rate limited to 2 requests per minute.

**Request body:**
```json
{
  "force_rescan": false,
  "directories": ["/media/photos", "/media/videos"]
}
```

Both fields are optional; if `directories` is omitted, the configured scan paths are used.

**Response:**
```json
{
  "status": "queued",
  "scan_id": "uuid-string",
  "task_id": "celery-task-id",
  "message": "Scan queued successfully using Celery task queue",
  "celery_enabled": true
}
```

#### Parallel scan (deprecated)
```http
POST /api/scan-parallel
```

Deprecated alias of `/api/scan`; both run the same chunk-distributed engine. Kept for API compatibility and will be removed in a future major release. Rate limited to 2 requests per minute.

**Request body:**
```json
{
  "directories": ["/media/photos"],
  "force_rescan": false
}
```

`directories` is required; `force_rescan` is optional. The response matches `/api/scan` except that `status` is `"launched"` and the legacy fields `scan_type: "parallel_v2"` and `force_rescan` are added. Since v2.8.1, the response no longer echoes `directories`.

#### Get parallel scan status
```http
GET /api/scan-parallel/status/<scan_id>
```

Get detailed status of a scan, including chunk progress.

**Response:**
```json
{
  "scan_id": "uuid-string",
  "phase": "scanning",
  "is_active": true,
  "progress_percent": 35.71,
  "chunks": {
    "total": 42,
    "complete": 15,
    "remaining": 27
  },
  "active_workers": 8,
  "active_tasks": [
    {
      "worker": "celery@worker-1",
      "task_id": "task-uuid",
      "name": "pixelprobe.tasks_parallel.scan_chunk",
      "args": [],
      "kwargs": {"scan_id": "uuid-string"}
    }
  ],
  "files_processed": 1500,
  "estimated_total": 4200,
  "start_time": "2025-01-20T12:00:00Z",
  "message": "Processing 15/42 chunks"
}
```

#### Get worker status
```http
GET /api/scan-parallel/workers
```

Get current status and utilization of all Celery workers. Returns `{"status": "offline", "message": "No Celery workers available"}` when no workers are up; otherwise, per-worker details including pool size and active tasks.

#### Get scan status
```http
GET /api/scan-status
```

Get the current scan progress and status.

**Response:**
```json
{
  "current": 45,
  "total": 100,
  "file": "/media/video.mp4",
  "status": "scanning",
  "is_running": true,
  "is_scanning": true,
  "is_active": true,
  "scan_id": "0c5e0afd-743b-422e-b349-50a8ed6da2bb",
  "start_time": "2025-01-20T12:00:00Z",
  "end_time": null,
  "directories": ["/media/photos"],
  "force_rescan": false,
  "phase": "scanning",
  "phase_number": 3,
  "total_phases": 3,
  "phase_current": 45,
  "phase_total": 100,
  "progress_message": "Phase 3 of 3: Scanning files - 45 of 100 files",
  "eta": "2025-01-20T12:30:00+00:00",
  "files_per_second": 1.25,
  "chunks": [
    {
      "chunk_id": "ab12cd34",
      "directory": "/media/photos",
      "status": "processing",
      "files_scanned": 45,
      "files_total": 100
    }
  ]
}
```

Field notes:
- `is_scanning` mirrors `is_running` (legacy compatibility); `is_active` reflects the database scan-state row.
- `scan_id` is the durable scan UUID. `directories` is always an array from the stored scan scope, and `force_rescan` is the stored run flag.
- `eta` is an ISO-8601 timestamp (or `null`); `files_per_second` is a float.
- `chunks` is only present during the `scanning` phase and lists per-worker chunk progress.

**Status values:**
- `idle`: No scan running
- `initializing`: Preparing to scan
- `discovering`: Finding media files (phase 1)
- `adding`: Adding discovered files to the database (phase 2)
- `scanning`: Scanning files (phase 3)
- `completed`: Scan finished

`status` never reports `cancelled` or `failed`: a canceled, failed, or crashed scan surfaces as `idle`. To distinguish, read the `phase` field, which can additionally be `error`, `cancelled`, or `crashed`.

#### Cancel scan
```http
POST /api/cancel-scan
```

Cancel the currently running scan.

### Statistics endpoints

#### Statistics
```http
GET /api/stats
```

Get overall statistics about scanned files. `skipped_files` counts files marked `skipped`, such as files excluded by the current scan policy after they were queued.

Duplicate statistics use the same inventory groups as `duplicate_mode` filtering:

| Field | Meaning |
|---|---|
| `duplicate_files` | All files in matching recorded SHA-256 groups |
| `duplicate_groups` | Number of matching content groups |
| `duplicate_extra_files` | Files beyond one per content group |
| `filename_duplicate_files` | All files in same-filename candidate groups |
| `filename_duplicate_groups` | Number of same-filename candidate groups |
| `filename_duplicate_extra_files` | Files beyond one per filename group |

Counts include only files recorded as existing. Content counts exclude absent hashes or sizes, suspected bitrot, and failed or unreadable observations. Filename counts do not prove matching contents. No fresh filesystem verification runs for these queries.

The six duplicate count fields are numbers when a summary is ready and `null` while it initializes. `duplicate_status` reports readiness, the UTC refresh time, and whether refresh has failed or inventory changes have waited over 60 seconds. `stale` can be false when `ready` is false if the first refresh is still within that interval. A stale summary remains available, but its group counts may differ from current eligible membership until refresh completes. The refresh target is 60 seconds under normal operation. Backlog or an outage can delay it, with delayed or failed refresh reported by `stale`. The statistics endpoint remains available during initialization.

**Response:**
```json
{
  "total_files": 1000,
  "completed_files": 950,
  "pending_files": 50,
  "skipped_files": 4,
  "scanning_files": 0,
  "error_files": 5,
  "corrupted_files": 10,
  "healthy_files": 940,
  "marked_as_good": 3,
  "warning_files": 7,
  "duplicate_files": null,
  "duplicate_groups": null,
  "duplicate_extra_files": null,
  "filename_duplicate_files": null,
  "filename_duplicate_groups": null,
  "filename_duplicate_extra_files": null,
  "duplicate_status": {
    "ready": false,
    "updated_at": null,
    "stale": false
  },
  "integrity": {
    "total_files": 1000,
    "checked_files": 800,
    "checked_percent": 80.0,
    "checked_last_30_days": 500,
    "never_checked": 200,
    "oldest_check_date": "2025-01-01T00:00:00Z",
    "bitrot_suspected": 2
  }
}
```

#### Scan trends
```http
GET /api/stats/trends?days=30
```

Get scan counter metrics over time.

**Query parameters:**
- `days` (integer): Number of days to look back (default: 30, max: 365)

**Response:**
```json
{
  "period_days": 30,
  "start_date": "2024-12-21T12:00:00Z",
  "summary": {
    "total_scans": 12,
    "total_files_scanned": 5000,
    "total_corrupted": 8,
    "total_warnings": 15
  },
  "daily_trends": [
    {
      "date": "2025-01-20",
      "scan_count": 2,
      "scan_types_count": 1,
      "files_scanned": 100,
      "files_corrupted": 2,
      "files_with_warnings": 1,
      "avg_duration_seconds": 120.5
    }
  ]
}
```

#### Scan duration histogram
```http
GET /api/stats/duration-histogram?days=30&buckets=10
```

Get a histogram of scan durations.

**Query parameters:**
- `days` (integer): Number of days to look back (default: 30, max: 365)
- `buckets` (integer): Number of histogram buckets (default: 10, min: 2, max: 50)

**Response:**
```json
{
  "period_days": 30,
  "start_date": "2024-12-21T12:00:00Z",
  "histogram": [
    {
      "range_start": 0.0,
      "range_end": 60.0,
      "count": 5,
      "percentage": 41.67
    }
  ],
  "summary": {
    "total_scans": 12,
    "min_duration": 10.2,
    "max_duration": 600.0,
    "avg_duration": 180.4,
    "median_duration": 150.0
  }
}
```

The response also includes per-scan-type duration statistics.

#### System information
```http
GET /api/system-info
```

Get system information including database statistics (total, completed, pending, corrupted, healthy, and warning file counts) and per-path file counts for the monitored paths.

### Admin endpoints

#### Mark files as good
```http
POST /api/mark-as-good
```

Mark files as healthy or good (removes the corruption flag). Rate limited to 10 requests per minute.

**Request body:**
```json
{
  "file_ids": [1, 2, 3, 4, 5]
}
```

`file_ids` accepts at most 1000 IDs per request (400 `{"error": "Too many file IDs (max 1000)"}` beyond that). The same limit applies to `POST /api/bitrot/accept`.

#### Ignored error patterns
```http
GET /api/ignored-patterns
```

Get all ignored error patterns.

```http
POST /api/ignored-patterns
```

Add a new pattern to ignore in error detection.

**Request body:**
```json
{
  "pattern": "moov atom not found",
  "description": "Common false positive for certain MP4 files"
}
```

Constraints: `pattern` max 200 characters, `description` max 500 characters. Patterns containing dangerous regex syntax (inline flag groups such as `(?i`, named groups `(?P<`, or comments `(?#`) are rejected with 400, as are duplicates of an existing active pattern (400).

#### Scan configurations
```http
GET /api/configurations
```

Get all scan directory configurations.

```http
POST /api/configurations
```

Add a new directory to scan.

**Request body:**
```json
{
  "path": "/media/new-photos"
}
```

`path` max 1000 characters.

### Error management endpoints

#### Get error files
```http
GET /api/error-files
```

List all files that failed to scan, with error details. Rate limited to 10 requests per minute.

Use this to review scan failures, identify error patterns, or find files to retry.

**Query parameters:**
- `page` (integer): Page number (default: 1)
- `per_page` (integer): Results per page (default: 100, use -1 for all)
- `sort_field` (string): Field to sort by - `scan_date`, `file_path`, `file_size`, `file_type`, `scan_duration` (default: scan_date)
- `sort_order` (string): Sort order - `asc` or `desc` (default: desc)
- `search` (string): Filter by file path (optional, case-insensitive)

**Response:**
```json
{
  "error_files": [
    {
      "id": 123,
      "file_path": "/media/videos/corrupted.mp4",
      "file_size": 15728640,
      "file_type": "video/mp4",
      "error_message": "SQLAlchemy session error: This Session's transaction has been rolled back",
      "scan_date": "2025-01-20T15:30:00Z",
      "scan_duration": 2.5,
      "scan_tool": "ffmpeg",
      "discovered_date": "2025-01-19T10:00:00Z"
    }
  ],
  "total": 32,
  "pages": 1,
  "current_page": 1
}
```

Each item includes exactly these fields: `id`, `file_path`, `file_size`, `file_type`, `error_message`, `scan_date`, `scan_duration`, `scan_tool`, `discovered_date`. The envelope has `error_files`, `total`, `pages`, and `current_page` (no `per_page`).

**Usage examples:**

Get all error files:
```bash
curl -H "Authorization: Bearer your-token" \
  http://localhost:5000/api/error-files
```

Search for specific errors:
```bash
curl -H "Authorization: Bearer your-token" \
  "http://localhost:5000/api/error-files?search=videos&sort_field=file_size&sort_order=desc"
```

Get paginated results:
```bash
curl -H "Authorization: Bearer your-token" \
  "http://localhost:5000/api/error-files?page=1&per_page=50"
```

Python example:
```python
import requests

headers = {'Authorization': 'Bearer your-token'}
response = requests.get(
    'http://localhost:5000/api/error-files',
    headers=headers,
    params={
        'search': 'mp4',
        'sort_field': 'scan_date',
        'sort_order': 'desc',
        'per_page': 100
    }
)

error_files = response.json()
print(f"Found {error_files['total']} files with errors")

for file in error_files['error_files']:
    print(f"{file['file_path']}: {file['error_message']}")
```

**Note**: Files with scan_status='error' indicate the scanning process failed, not that the file is corrupted. These errors may be due to:
- Database connection issues (temporary)
- Unsupported file formats
- Permission issues
- Corrupted file metadata
- Tool failures (ffmpeg, exiftool, etc.)

After fixing underlying issues (e.g., database problems), use the `/api/reset-files-by-path` endpoint to reset error files to 'pending' status for rescanning.

### Export endpoints

#### Export scan results
```http
GET /api/export?format=csv
POST /api/export
```

Export scan results in multiple formats (CSV, JSON, or PDF).

**Query parameters (GET):**
- `format` (string): Output format - `csv`, `json`, or `pdf` (default: csv)
- `filter` (string): Filter type - `all`, `corrupted`, `healthy`, `warning`, `pending`, `error`, `duplicates` (default: all)
- `search` (string): Search term to filter by file path
- `duplicate_mode` (string): With `filter=duplicates`, `hash` (same recorded content, default) or `name` (same filename)

**Request body (POST):**
```json
{
  "format": "pdf",
  "filter": "corrupted",
  "search": "vacation",
  "file_ids": [1, 2, 3]
}
```

The POST form accepts the same `filter`, `search`, and `duplicate_mode` values. If `file_ids` is provided, only those specific results are exported and `filter`/`search` are ignored.

CSV and JSON rows include four duplicate columns. `Content Duplicate Group` and `Content Duplicate Files` (`content_duplicate_group` and `content_duplicate_group_size` in JSON) mark files whose recorded SHA-256 hash and size match another existing file. `Filename Duplicate Group` and `Filename Duplicate Files` (`filename_duplicate_group` and `filename_duplicate_group_size`) mark files that share a filename. The group value is the lowest scan result ID in the group, so a script can keep one row per group value and remove the rest. The columns are empty for files that are not duplicates, and for every row while the duplicate index is still initializing.

**Response:** File download in the requested format. `filter=duplicates` returns `503` with `Retry-After: 30` until the duplicate index is ready, and `400` for an unknown `duplicate_mode`.

### Maintenance endpoints

#### Cleanup orphaned entries
```http
POST /api/cleanup-orphaned
```

Start a background cleanup of database entries for files that no longer exist on disk. Returns `409 Conflict` if a cleanup is already in progress. Progress can be monitored via `GET /api/cleanup-status`.

**Request body (optional):**
```json
{
  "file_paths": ["/media/photos/missing.jpg"]
}
```

If `file_paths` is omitted, all files are checked.

**Response:**
```json
{
  "status": "started",
  "message": "Cleanup operation started for all files",
  "cleanup_id": 12,
  "file_count": null
}
```

#### Vacuum database
```http
POST /api/vacuum
```

Optimize the database by running VACUUM. **SQLite only**: on PostgreSQL deployments (the default since v2.2.0) this returns `400 {"error": "VACUUM operation only supported for SQLite databases"}`.

### Log endpoints

#### Get logs
```http
GET /api/logs?level=ERROR&per_page=50
```

Get paginated log entries with optional filters.

**Query parameters:**
- `since` (string): ISO timestamp for polling (returns only newer entries)
- `scan_id` (string): Filter by scan run ("system" for non-scan logs)
- `level` (string): Minimum log level (DEBUG, INFO, WARNING, ERROR, CRITICAL)
- `search` (string): Search text on message (case-insensitive)
- `start_time` / `end_time` (string): Time range filter
- `page` / `per_page` (integer): Pagination (default 200 per page, max 1000)

#### Get log runs
```http
GET /api/logs/runs
```

List scan or job runs with log entry counts.

#### Download logs
```http
GET /api/logs/download?level=WARNING
```

Download filtered logs as a `.log` text file.

#### Log retention
```http
GET /api/logs/retention
PUT /api/logs/retention
```

Get or set log retention period (days).

#### Purge logs
```http
POST /api/logs/purge
```

Manually purge log entries. Requires at least one filter parameter.

#### Get scan paths
```http
GET /api/scan-paths
```

Get the list of active configured scan paths for the path filter dropdown.

## Additional endpoints

The endpoints below are not documented in detail above; the tables give methods and one-line purposes only. See the route sources under `pixelprobe/api/` for exact payloads.

### Authentication, users, and tokens

| Method | Endpoint | Purpose |
|--------|----------|---------|
| GET | `/api/auth/status` | Setup and login status (unauthenticated) |
| POST | `/api/auth/setup` | Create the first admin account (first run only, unauthenticated) |
| POST | `/api/auth/login` | Log in and set a session cookie (unauthenticated) |
| POST | `/api/auth/logout` | Log out the current session |
| GET, POST | `/api/users` | List users or create a user |
| DELETE | `/api/users/{id}` | Delete a user |
| PUT | `/api/users/{id}/password` | Change a user's password |
| GET, POST | `/api/tokens` | List API tokens or create a token (value shown once) |
| DELETE | `/api/tokens/{id}` | Revoke an API token |

### Scan recovery and diagnostics

| Method | Endpoint | Purpose |
|--------|----------|---------|
| POST | `/api/force-cleanup-scan`, `/api/scan/recovery` | Force-clear a stuck scan state (same handler, two paths) |
| POST | `/api/scan-files-parallel` | Legacy parallel scan of specific file lists |
| POST | `/api/reset-for-rescan` | Reset files to pending by criteria |
| POST | `/api/force-scan-pending` | Scan all pending files regardless of directory |
| POST | `/api/reset-files-by-path` | Reset specific files to pending by path |
| POST | `/api/reset-incomplete-scans` | Reset completed files with incomplete scan data |
| GET | `/api/diagnose-incomplete-scans` | Report files with incomplete scan data |
| GET | `/api/diagnose-pending-files` | Report why files are stuck pending |
| GET | `/api/worker-status` | Celery worker availability summary |
| GET | `/api/scan-output/{result_id}` | Full scan tool output for a single result |

### Maintenance

| Method | Endpoint | Purpose |
|--------|----------|---------|
| GET, POST | `/api/file-changes` | Start a file-changes (integrity) check; optional `file_paths`, `time_budget_minutes` |
| GET | `/api/file-changes-status` | File-changes check progress |
| GET | `/api/cleanup-status` | Orphan cleanup progress |
| POST | `/api/cancel-cleanup` | Cancel a running cleanup |
| POST | `/api/reset-cleanup-state` | Clear a stuck cleanup state |
| POST | `/api/cancel-file-changes` | Cancel a running file-changes check |
| POST | `/api/reset-file-changes-state` | Clear a stuck file-changes state |

### Admin

| Method | Endpoint | Purpose |
|--------|----------|---------|
| POST | `/api/bitrot/accept` | Accept the current content of bitrot-flagged files (`file_ids`, max 1000) |
| DELETE | `/api/ignored-patterns/{id}` | Deactivate an ignored error pattern |
| GET, POST | `/api/schedules` | List or create scan schedules (cron expression, scan type, paths) |
| GET, PUT, DELETE | `/api/schedules/{id}` | Read, update, or delete a schedule |
| GET, PUT | `/api/exclusions` | Read or replace path and extension exclusions |
| POST, DELETE | `/api/exclusions/{type}` | Add or remove a single exclusion (`type` is `path` or `extension`) |

### Scanner settings

| Method | Endpoint | Purpose |
|--------|----------|---------|
| GET | `/api/settings` | Every scanner setting with its current value, grouped as Detection, Performance, and Timeouts |
| PUT | `/api/settings` | Save one or more settings. Send a JSON object of keys and values |
| DELETE | `/api/settings/{key}` | Restore a single setting to its default |

Values are validated against the type and range declared for each setting. A `PUT` that contains a bad value is rejected entirely, with a message that names the setting, and nothing is written. Settings take effect on the next file scanned, including in a scan that is already running. Every key and default is listed in [Configuration](configuration.md#scanner-settings).

```bash
# Report only freezes of 10 seconds or longer
curl -X PUT https://your-host/api/settings \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"detection.freeze_min_duration_secs": 10}'

# Put it back to the default
curl -X DELETE https://your-host/api/settings/detection.freeze_min_duration_secs \
  -H "Authorization: Bearer $TOKEN"
```

### Notifications

| Method | Endpoint | Purpose |
|--------|----------|---------|
| GET, POST | `/api/notifications/providers` | List or create notification providers (webhook, Pushover, ntfy, email) |
| GET, PUT, DELETE | `/api/notifications/providers/{id}` | Read, update, or delete a provider |
| POST | `/api/notifications/providers/{id}/test` | Send a test notification |
| GET, POST | `/api/notifications/rules` | List or create event-to-provider rules |
| GET, PUT, DELETE | `/api/notifications/rules/{id}` | Read, update, or delete a rule |

### Healthchecks (healthchecks.io pings)

| Method | Endpoint | Purpose |
|--------|----------|---------|
| GET, POST | `/api/healthcheck` | List or create healthcheck configs |
| GET, PUT, DELETE | `/api/healthcheck/{id}` | Read, update, or delete a config |
| GET | `/api/healthcheck/schedule/{schedule_id}` | Config for a specific schedule |
| POST | `/api/healthcheck/{id}/test` | Send a test ping |

### Reports and file access

| Method | Endpoint | Purpose |
|--------|----------|---------|
| GET | `/api/scan-reports` | List scan reports |
| GET | `/api/scan-runs/{scan_id}/files` | Page immutable membership and current raw member states for a single scan run |
| GET | `/api/scan-reports/latest` | Latest report per scan type |
| GET, DELETE | `/api/scan-reports/{report_id}` | Read or delete a report |
| GET | `/api/scan-reports/{report_id}/export` | Export a report (CSV or JSON) |
| GET | `/api/scan-reports/{report_id}/pdf` | Export a report as PDF |
| GET | `/api/generate-pdf-report/{scan_type}/{scan_id}` | Generate a PDF report for a scan |
| POST | `/api/reports/download-multiple` | Download multiple reports as a ZIP |
| GET | `/api/view/{result_id}` | Stream a media file for in-browser viewing |
| GET | `/api/download/{result_id}` | Download the original media file |
| GET | `/api/openapi.yaml`, `/api/openapi.json` | OpenAPI specification (partial; unauthenticated) |

`HEAD /api/view/{result_id}` returns the content type and disposition used for preview without a body. The type comes from the file content, not stored scan metadata. Clients must treat an attachment disposition as download-only.

`GET /api/scan-runs/{scan_id}/files` requires authentication and is available in 2.9.3. It returns immutable members and their current state after `cursor` (default `0`), with `limit` from 1 through 1000 (default `500`). `next_cursor` is `null` on the final page. It never resumes a run; any follow-up selection is created separately with a new scan UUID.

## Code examples

### Python
```python
import requests

# Base URL
BASE_URL = "http://localhost:5000"

# Get scan results
response = requests.get(f"{BASE_URL}/api/scan-results", params={
    "page": 1,
    "per_page": 50,
    "is_corrupted": "true"
})
results = response.json()

# Start a scan
response = requests.post(f"{BASE_URL}/api/scan", json={
    "force_rescan": False,
    "directories": ["/media/photos"]
})

# Check scan status
response = requests.get(f"{BASE_URL}/api/scan-status")
status = response.json()
print(f"Progress: {status['current']}/{status['total']}")
```

### JavaScript (Node.js)
```javascript
const axios = require('axios');

const BASE_URL = 'http://localhost:5000';

// Get scan results
async function getScanResults() {
  const response = await axios.get(`${BASE_URL}/api/scan-results`, {
    params: {
      page: 1,
      per_page: 50,
      is_corrupted: 'true'
    }
  });
  return response.data;
}

// Start a scan
async function startScan() {
  const response = await axios.post(`${BASE_URL}/api/scan`, {
    force_rescan: false,
    directories: ['/media/photos']
  });
  return response.data;
}
```

### cURL
```bash
# Get scan results
curl -X GET "http://localhost:5000/api/scan-results?is_corrupted=true"

# Start a scan
curl -X POST "http://localhost:5000/api/scan" \
  -H "Content-Type: application/json" \
  -d '{"force_rescan": false, "directories": ["/media/photos"]}'

# Check scan status
curl -X GET "http://localhost:5000/api/scan-status"
```

## WebSocket events (future)

Future versions will include WebSocket support for real-time updates:
- `scan:progress`: Scan progress updates
- `scan:complete`: Scan completion notification
- `scan:error`: Scan error notification

## Best practices

- Check `/api/scan-status` before starting a new scan; the API returns 409 if one is already running.
- Use pagination for large result sets rather than `per_page=-1`.
- Watch the rate limit headers and back off with exponential delay on 429 responses.
- After starting a cleanup, poll `GET /api/cleanup-status` for progress.

## Security considerations

- File paths are validated against the configured allowed directories.
- Inputs are validated for type and length.
- Rate limiting protects against abuse and DoS attacks.
- Cookie-authenticated writes require CSRF protection. Use a Bearer token for non-browser API clients.
- Subprocess calls use validated arguments to prevent command injection.

## Troubleshooting

### Common errors

- **409 "A scan is already in progress (Phase: ..., Files processed: N)"**: wait for the current scan or cancel it via `/api/cancel-scan`
- **400 "Invalid file path"**: the path must be inside a configured scan directory
- **429 Too Many Requests**: back off and retry; see the rate limit headers
- **500 Internal Server Error**: check the server logs
