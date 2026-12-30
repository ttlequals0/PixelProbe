# Glossary

Every term PixelProbe uses, defined once and linked to the doc that covers it.

## Scanning

- **Scan** - A pass over one or more configured media directories that validates each file with FFmpeg, ImageMagick, or PIL and records a per-file result. See [How It Works](how-it-works.md).
- **Scan phase** - The lifecycle stage of a scan: `initializing`, `discovering`, `adding`, `scanning` (active) and `idle`, `completed`, `error`, `crashed`, `cancelled` (terminal). See [How It Works](how-it-works.md).
- **Discovery** - The directory walk that finds candidate files before any validation starts; phase 1 of a scan. See [How It Works](how-it-works.md).
- **Chunk** - A path-range slice of the pending file list, dispatched as one Celery task. Chunk size adapts to the number of pending files and is not configurable. See [Performance Tuning](performance-tuning.md).
- **Chunk heartbeat** - A thread inside each chunk task that updates the scan's liveness timestamp every `CHUNK_HEARTBEAT_INTERVAL_SECS`. It prevents a scan busy on a long file from being mistaken for a dead one. See [How It Works](how-it-works.md).
- **Revival** - The stuck-scan sweeper's recovery path. When a scan's heartbeat is stale but chunk rows are still active, such as after a container restart loses queued tasks, claimed files are reclaimed and chunks are re-dispatched. See [Troubleshooting](troubleshooting.md).
- **Stuck-scan sweeper** - A scheduler job that runs every 5 minutes, crashes scans whose heartbeat is genuinely stale, and revives scans that lost their workers. See [Troubleshooting](troubleshooting.md).
- **Force rescan** - A scan that re-validates files even if they already have results, instead of only scanning new or pending files. See [Scan Types](scan-types.md).
- **Pending** - A file that is registered but has not been validated yet (or was reset for rescan). See [Scan Types](scan-types.md).
- **Orphaned scan** - A scan left active by a crashed or restarted worker; cleaned up at startup or revived by the sweeper. See [Troubleshooting](troubleshooting.md).

## Validation verdicts

- **Healthy** - The file decoded and validated without corruption signals. Benign decoder noise (NAL unit warnings, DTS/PTS timestamp warnings, ffmpeg 8 Opus EOF parse notices) does not affect this verdict.
- **Corrupted** - A corruption signal with a verdict fired: an incomplete file, FFmpeg validation failure, JPEG pixel corruption, or a decode error flood. See [Scan Types](scan-types.md).
- **Warning** - A signal that is informative but does not prove damage: confirmed freeze events, frame-count mismatches, elevated TOUT or VREP, strict-decode notices, tool resource limits on oversized images. Warning files play back fine in most cases. See [Scan Types](scan-types.md).
- **Marked as good** - A manual override scoped to what was reviewed: it records the file's hash and the class of finding it excused. It lapses on rescan if the content changed or a different class of finding appears, so excusing a freeze warning cannot hide a later incomplete-file verdict. The date and excused class stay recorded after it lapses.
- **Error** - The file could not be read or scanned at all (permissions, I/O failure, unreadable media).

## Deep checks

- **Enhanced corruption analysis** - The staged deep check for video files: Stage 1 frame integrity, Stage 2 temporal outliers, Stage 3 multi-point sampling, Stage 4 strict error detection. See [How It Works](how-it-works.md).
- **Frame integrity check (Stage 1)** - Compares the counted packets (confirmed by a decode when they disagree by more than 5%) against the count expected from duration and frame rate. Only a shortfall of more than 2 frames counts; surplus frames never warn. Warning-only: container metadata is unreliable on sparse-video and variable-frame-rate files.
- **Temporal outlier check (Stage 2)** - Samples three 10-second windows at 25/50/75% of the file and computes signalstats TOUT/VREP percentages. Warning-only.
- **TOUT (temporal outliers)** - A signalstats metric flagging pixels that differ from both temporal neighbors. Film grain triggers it on clean content, so it warns rather than condemns.
- **VREP (vertical line repetition)** - A signalstats metric from analog-tape QC; high values are normal in flat or graphic digital content, so it warns rather than condemns.
- **Multi-point sampling (Stage 3)** - Decodes short samples at several positions in very large files. Warning-only.
- **Strict error detection (Stage 4)** - A decode pass with aggressive error flags. Warning-only.
- **Data integrity check** - A `SEEK_HOLE` query runs before decoding files whose allocated blocks fall short of their length. It finds files allocated at full size but never fully written. It reads no file data and marks the file corrupted. See [Scan Types](scan-types.md).
- **Incomplete file** - A file whose length is correct but whose contents have gaps: an interrupted download or copy left regions the filesystem never allocated. Demuxers skip past them, so the picture holds while the clock keeps running. Reported as corruption, not as a freeze.
- **Freeze detection** - A full-decode pass with FFmpeg's `freezedetect` filter reports stretches where the picture stops changing. The candidate is corroborated against the file. Absent packets or a failing decoder become corruption verdicts, while intentional stillness is discounted. Set the check and its shortest reported freeze under Tunables. See [Configuration](configuration.md#scanner-settings).
- **Freeze corroboration** - The check that decides whether a frozen picture is damage. A packet probe asks whether the stream has data where the clock kept running. A window decode asks whether the decoder can produce frames there. Absent packets or a failed decode make the freeze a corruption verdict. Neither signal means the picture stopped on purpose, such as on a title card, end plate, or held animation drawing, so the event is discounted.
- **Uncorroborated minimum** - The length past which a freeze is reported even though the file shows nothing wrong, so a source that recorded a genuinely stuck picture is not silent. A tunable, default 60 seconds.

## Settings

- **Tunable** - A scanner value stored in the database rather than in the environment, editable while a scan runs. Grouped into Detection, Performance, and Timeouts. See [Configuration](configuration.md#scanner-settings).
- **Tunables** - The System screen listing every tunable with its current value, what it does, and whether it still matches the default.
- **Shortest freeze to report** - The minimum length a frozen stretch must reach before it becomes a warning, and the value passed to `freezedetect` as its own minimum. Animation holds a drawing still for several seconds at a time, which is why the default is 7 seconds rather than 5.
- **Changed** - The marker beside a tunable whose value differs from the shipped default. Resetting it removes the stored value and restores that default.

## Integrity and bitrot

- **Integrity check** - A re-hash of a previously scanned file to detect silent changes, scheduled through the rolling integrity queue. See [Scan Types](scan-types.md).
- **Rolling integrity queue** - The scheduler-driven queue that re-checks the oldest-checked files first under a time budget, so the whole library cycles through integrity checks continuously. See [How It Works](how-it-works.md).
- **Bitrot (suspected)** - A hash mismatch while the file's modification time is unchanged: the content changed without a legitimate write. See [Scan Types](scan-types.md).
- **Accept current state** - A manual action on a bitrot-suspected file that adopts the current hash as the new baseline.

## Configuration and operation

- **Exclusion** - A path or extension rule that removes files from scanning. See [Configuration](configuration.md).
- **Ignored error pattern** - An admin-defined FFmpeg stderr pattern that suppresses a corruption verdict for matching output. See [Configuration](configuration.md).
- **Scan schedule** - A cron or interval definition that launches scans automatically through APScheduler. See [Configuration](configuration.md).
- **Schedule time budget** - A cap on how long a scheduled integrity run may work per window. See [Configuration](configuration.md).
- **Notification provider** - A delivery channel for events: Pushover, ntfy, webhook, or email (SMTP). See [Configuration](configuration.md).
- **Notification rule** - A binding of `scan_completed` or `bitrot_suspected` to one provider. See [Configuration](configuration.md).
- **Scheduler lock** - A Redis distributed lock so only one container runs the scheduler. See [How It Works](how-it-works.md).
- **Advisory lock** - The PostgreSQL lock that coordinates startup migrations across multiple workers. See [How It Works](how-it-works.md).

## Infrastructure

- **Celery worker** - The container that executes scan chunk tasks; concurrency is set by `CELERY_CONCURRENCY`. See [Performance Tuning](performance-tuning.md).
- **`MAX_WORKERS`** - ThreadPoolExecutor width for selected-file rescans inside a task; distinct from `CELERY_CONCURRENCY`. See [Performance Tuning](performance-tuning.md).
- **Portainer webhook** - The deployment trigger that recreates the stack with a new image version. See [Release Process](release-process.md).

[< Documentation index](README.md)
