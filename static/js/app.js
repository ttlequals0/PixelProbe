// PixelProbe Modern UI JavaScript

// HTML Escaping Utility to prevent XSS attacks
function escapeHtml(text) {
    if (text == null) return '';
    const div = document.createElement('div');
    div.textContent = String(text);
    return div.innerHTML;
}

function escapeAttribute(text) {
    return escapeHtml(text).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Single source of truth for a file's status badge (used by the desktop
// table, mobile cards, and the details modal - keep them in lockstep)
function fileStatus(file) {
    switch (file.scan_status) {
        case 'pending': return { cls: 'neutral', text: 'Pending' };
        case 'scanning': return { cls: 'info', text: 'Scanning' };
        case 'unreadable': return { cls: 'danger', text: 'Unreadable' };
        case 'error':
        case 'failed': return { cls: 'danger', text: 'Scan Error' };
        case 'unsupported':
        case 'skipped': return { cls: 'neutral', text: 'Skipped' };
        case 'completed':
            if (file.scan_tool === 'error') return { cls: 'danger', text: 'Scan Error' };
            if (file.scan_tool === 'unsupported') return { cls: 'neutral', text: 'Skipped' };
            if (file.marked_as_good) return { cls: 'success', text: 'Healthy' };
            if (file.bitrot_suspected) return { cls: 'bitrot', text: 'Bitrot?' };
            if (file.is_corrupted) return { cls: 'danger', text: 'Corrupted' };
            if (file.has_warnings) return { cls: 'warning', text: 'Warning' };
            return { cls: 'success', text: 'Healthy' };
        default: return { cls: 'neutral', text: 'Unknown' };
    }
}

// Single source of truth for a file's detail sections, most useful first:
// the verdict summaries, then errors, then the raw tool transcript. Only the
// details modal renders the transcript; the table and cards show verdicts
// only (see fileDetails) - keep the three in lockstep.
function fileDetailSections(file) {
    const sections = [
        { label: 'Corruption Details', content: file.corruption_details },
        { label: 'Warning Details', content: file.warning_details },
        { label: 'Error Message', content: file.error_message },
        { label: 'Scan Output', content: file.scan_output },
    ];
    return sections.filter(s => s.content);
}

// Highest-priority verdict line for compact table/card cells. The raw
// transcript is deliberately excluded: these cells report what the scan
// concluded, and a healthy file concluded nothing worth a line. Its transcript
// stays one click away under View.
function fileDetails(file) {
    const verdict = fileDetailSections(file).find(s => s.label !== 'Scan Output');
    return verdict ? verdict.content : '';
}

// Severity accent for each detail section in the details modal
const DETAIL_SEVERITY = {
    'Corruption Details': 'danger',
    'Warning Details': 'warning',
    'Error Message': 'danger',
    'Scan Output': 'neutral',
};
const MAX_VISIBLE_ACTIVE_FILES = 4;

// Theme Management
class ThemeManager {
    constructor() {
        const stored = localStorage.getItem('theme');
        if (stored === 'dark' || stored === 'light') {
            this.theme = stored;
        } else {
            const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
            this.theme = prefersDark ? 'dark' : 'light';
        }
        this.init();
    }

    init() {
        this.applyTheme();
        this.bindEvents();
    }

    applyTheme() {
        const isDark = this.theme === 'dark';
        document.documentElement.classList.toggle('dark-mode', isDark);
        document.documentElement.dataset.theme = this.theme;
        document.body.classList.toggle('dark-mode', isDark);
        this.updateToggleUI();
        if (window.app && typeof window.app.refreshOpenTrendsCharts === 'function') {
            window.app.refreshOpenTrendsCharts();
        }
    }

    toggle() {
        this.theme = this.theme === 'light' ? 'dark' : 'light';
        localStorage.setItem('theme', this.theme);
        this.applyTheme();
    }

    updateToggleUI() {
        const toggle = document.querySelector('#theme-toggle');
        if (toggle) {
            toggle.checked = this.theme === 'dark';
        }

        const icon = document.querySelector('.theme-icon');
        if (icon) {
            icon.className = `theme-icon fas fa-${this.theme === 'dark' ? 'moon' : 'sun'}`;
        }
    }

    bindEvents() {
        const toggle = document.querySelector('#theme-toggle');
        if (toggle) {
            toggle.addEventListener('change', () => this.toggle());
        }
    }
}

function initializeMobileScrollLock() {
    const body = document.body;
    const properties = ['overflow', 'overflow-x', 'overflow-y', 'position', 'top', 'left', 'right', 'width'];
    let previousBodyStyle = null;

    const sync = () => {
        const sidebarOpen = Boolean(document.querySelector('.sidebar.active'));
        const modalOpen = Array.from(document.querySelectorAll('.modal')).some(
            modal => getComputedStyle(modal).display !== 'none');
        const shouldLock = window.innerWidth <= 768 && (sidebarOpen || modalOpen);

        if (shouldLock && !previousBodyStyle) {
            previousBodyStyle = {
                scrollY: window.scrollY,
                values: Object.fromEntries(properties.map(property => [
                    property,
                    [body.style.getPropertyValue(property), body.style.getPropertyPriority(property)],
                ])),
            };
            body.style.position = 'fixed';
            body.style.top = `-${previousBodyStyle.scrollY}px`;
            body.style.left = '0';
            body.style.right = '0';
            body.style.width = 'auto';
            body.style.overflow = 'hidden';
        } else if (!shouldLock && previousBodyStyle) {
            const { scrollY, values } = previousBodyStyle;
            previousBodyStyle = null;
            properties.forEach(property => {
                const [value, priority] = values[property];
                if (value) body.style.setProperty(property, value, priority);
                else body.style.removeProperty(property);
            });
            window.scrollTo(0, scrollY);
        }
    };

    const attributeObserver = new MutationObserver(sync);
    const observeOverlays = () => {
        attributeObserver.disconnect();
        document.querySelectorAll('.modal, .sidebar').forEach(overlay => {
            attributeObserver.observe(overlay, {
                attributes: true,
                attributeFilter: ['class', 'style'],
            });
        });
    };
    const childObserver = new MutationObserver(records => {
        const changed = records.some(record =>
            [...record.addedNodes, ...record.removedNodes].some(node =>
                node.nodeType === Node.ELEMENT_NODE && node.matches('.modal, .sidebar')));
        if (changed) {
            observeOverlays();
            sync();
        }
    });
    observeOverlays();
    childObserver.observe(body, { childList: true });
    window.addEventListener('resize', sync);
    sync();
}

// Sidebar Management
class SidebarManager {
    constructor() {
        this.sidebar = document.querySelector('.sidebar');
        this.overlay = document.querySelector('.sidebar-overlay');
        this.toggleBtn = document.querySelector('.sidebar-toggle-btn');
        this.floatingTooltip = null;
        this.init();
    }

    init() {
        if (this.toggleBtn) {
            this.toggleBtn.addEventListener('click', () => {
                if (window.innerWidth <= 768) {
                    this.toggleMobile();
                } else {
                    this.toggleDesktop();
                }
            });
        }

        if (this.overlay) {
            this.overlay.addEventListener('click', () => this.closeMobile());
        }

        document.querySelectorAll('.nav-item').forEach(item => {
            item.addEventListener('click', () => {
                if (window.innerWidth <= 768) {
                    this.closeMobile();
                }
            });
        });

        // Restore desktop sidebar state from localStorage. Without a stored
        // choice, unfolded foldables and small tablets start collapsed so
        // the results table gets the width.
        const storedCollapsed = localStorage.getItem('sidebarCollapsed');
        const isCollapsed = storedCollapsed === null
            ? window.innerWidth <= 1023
            : storedCollapsed === 'true';
        if (isCollapsed && window.innerWidth > 768) {
            this.sidebar?.classList.add('collapsed');
            this.updateToggleIcon(true);
        } else {
            this.syncAriaExpanded();
        }

        const sidebarHeader = document.querySelector('.sidebar-header');
        if (sidebarHeader) {
            const expandFromHeader = () => {
                if (this.sidebar?.classList.contains('collapsed') && window.innerWidth > 768) {
                    this.toggleDesktop();
                }
            };
            sidebarHeader.addEventListener('click', expandFromHeader);
            sidebarHeader.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    expandFromHeader();
                }
            });
        }

        this.setupCollapsedTooltips();
        window.addEventListener('resize', () => this.handleResize());
    }

    setupCollapsedTooltips() {
        if (!this.sidebar) return;
        const hide = () => this.hideFloatingTooltip();
        const show = (item) => {
            if (!this.sidebar.classList.contains('collapsed') || window.innerWidth <= 768) return;
            const text = item.dataset.tooltip || item.getAttribute('title');
            if (!text) return;
            this.hideFloatingTooltip();
            const rect = item.getBoundingClientRect();
            const tip = document.createElement('div');
            tip.className = 'sidebar-floating-tooltip';
            tip.textContent = text;
            tip.style.left = `${rect.right + 10}px`;
            tip.style.top = `${rect.top + rect.height / 2}px`;
            document.body.appendChild(tip);
            this.floatingTooltip = tip;
        };
        this.sidebar.querySelectorAll('.nav-item').forEach(item => {
            item.addEventListener('mouseenter', () => show(item));
            item.addEventListener('focusin', () => show(item));
            item.addEventListener('mouseleave', hide);
            item.addEventListener('focusout', hide);
        });
        this.sidebar.addEventListener('scroll', hide);
    }

    hideFloatingTooltip() {
        if (this.floatingTooltip) {
            this.floatingTooltip.remove();
            this.floatingTooltip = null;
        }
    }

    handleResize() {
        this.hideFloatingTooltip();
        if (window.innerWidth > 768) {
            this.closeMobile();
        }
        this.syncAriaExpanded();
    }

    syncAriaExpanded() {
        if (!this.toggleBtn) return;
        if (window.innerWidth <= 768) {
            const isOpen = Boolean(this.sidebar?.classList.contains('active'));
            this.toggleBtn.setAttribute('aria-expanded', String(isOpen));
        } else {
            const isExpanded = !this.sidebar?.classList.contains('collapsed');
            this.toggleBtn.setAttribute('aria-expanded', String(isExpanded));
        }
    }

    toggleMobile() {
        this.sidebar?.classList.toggle('active');
        this.overlay?.classList.toggle('active');
        this.syncAriaExpanded();
    }

    closeMobile() {
        this.sidebar?.classList.remove('active');
        this.overlay?.classList.remove('active');
        this.syncAriaExpanded();
    }

    toggleDesktop() {
        this.hideFloatingTooltip();
        this.sidebar?.classList.toggle('collapsed');
        const isCollapsed = Boolean(this.sidebar?.classList.contains('collapsed'));
        localStorage.setItem('sidebarCollapsed', isCollapsed);
        this.updateToggleIcon(isCollapsed);
    }

    updateToggleIcon(isCollapsed) {
        if (this.toggleBtn && window.innerWidth > 768) {
            const icon = this.toggleBtn.querySelector('i');
            if (icon) {
                icon.className = isCollapsed ? 'fas fa-angles-right' : 'fas fa-bars';
            }
            this.toggleBtn.title = isCollapsed ? 'Expand sidebar' : 'Collapse sidebar';
        }
        this.syncAriaExpanded();
    }
}

// API Client
class APIClient {
    constructor() {
        this.baseURL = '/api';
    }

    async request(endpoint, options = {}) {
        try {
            const headers = { ...options.headers };

            // Only add Content-Type for requests with body
            if (options.body) {
                headers['Content-Type'] = 'application/json';
            }

            const response = await fetch(`${this.baseURL}${endpoint}`, {
                headers,
                credentials: 'same-origin',
                ...options
            });

            // Handle authentication failures
            if (response.status === 401 || response.status === 403) {
                // Redirect to login if not authenticated
                window.location.href = '/login';
                return null;
            }

            if (!response.ok) {
                let data = null;
                try {
                    data = await response.json();
                } catch (parseError) {
                    // Non-JSON error body
                }
                const detail = data && data.error ? `: ${data.error}` : '';
                const error = new Error(`HTTP error! status: ${response.status}${detail}`);
                error.status = response.status;
                error.data = data;
                error.retryAfter = response.headers && response.headers.get('Retry-After');
                throw error;
            }

            return await response.json();
        } catch (error) {
            if (endpoint === '/system-info') return null;
            throw error;
        }
    }

    // Stats methods
    async getStats() {
        return this.request('/stats');
    }

    async getSystemInfo() {
        return this.request('/system-info');
    }

    async getTrends(days = 30) {
        return this.request(`/trends?days=${days}`);
    }

    async getDurationHistogram(days = 30, buckets = 10) {
        return this.request(`/stats/duration-histogram?days=${days}&buckets=${buckets}`);
    }

    // Scan methods
    async getScanResults(params = {}) {
        const queryString = new URLSearchParams(params).toString();
        return this.request(`/scan-results${queryString ? '?' + queryString : ''}`);
    }

    async getScanStatus() {
        return this.request('/scan-status');
    }

    async startScan() {
        return this.request('/scan', {
            method: 'POST',
            body: JSON.stringify({})
        });
    }

    async scanPending() {
        return this.request('/force-scan-pending', {
            method: 'POST',
            body: JSON.stringify({})
        });
    }

    async scanFile(fileId) {
        return this.request('/scan-file', {
            method: 'POST',
            body: JSON.stringify({ file_id: fileId })
        });
    }

    // File operations
    async markAsGood(fileIds) {
        return this.request('/mark-as-good', {
            method: 'POST',
            body: JSON.stringify({ file_ids: fileIds })
        });
    }

    async acceptBitrot(fileIds) {
        return this.request('/bitrot/accept', {
            method: 'POST',
            body: JSON.stringify({ file_ids: fileIds })
        });
    }

    async resetForRescan(resetType = 'all') {
        return this.request('/reset-for-rescan', {
            method: 'POST',
            body: JSON.stringify({ reset_type: resetType })
        });
    }

    async cleanupOrphaned(trustUnreadableDirs = false) {
        return this.request('/cleanup-orphaned', {
            method: 'POST',
            body: JSON.stringify(trustUnreadableDirs ? { trust_unreadable_dirs: true } : {})
        });
    }

    async checkFileChanges() {
        return this.request('/file-changes', {
            method: 'POST',
            body: JSON.stringify({})
        });
    }

    async getCleanupStatus() {
        return this.request('/cleanup-status');
    }

    async getFileChangesStatus() {
        return this.request('/file-changes-status');
    }

    // Cancel operations
    async cancelScan() {
        try {
            const result = await this.request('/cancel-scan', {
                method: 'POST',
                body: JSON.stringify({})
            });
            return result;
        } catch (error) {
            throw error;
        }
    }

    async cancelCleanup() {
        return this.request('/cancel-cleanup', {
            method: 'POST',
            body: JSON.stringify({})
        });
    }

    async cancelFileChanges() {
        return this.request('/cancel-file-changes', {
            method: 'POST',
            body: JSON.stringify({})
        });
    }

    // Export
    async exportCSV(fileIds = null) {
        return this.request('/export', {
            method: 'POST',
            body: JSON.stringify({
                format: 'csv',
                file_ids: fileIds
            })
        });
    }

    // System
    async getVersion() {
        return this.request('/version');
    }
}

// Stats Dashboard
class StatsDashboard {
    constructor(apiClient) {
        this.api = apiClient;
        this.refreshInterval = null;
        this.lastIntegrity = null;
        this.lastSuccessfulRefresh = null;
        this.lastDuplicateStats = null;
        this.statsRequest = null;
        this.statsPollInFlight = false;
        this.setupIntegrityDetailsToggle();
        this.setupDuplicateDetailsToggle();
    }

    setupIntegrityDetailsToggle() {
        const toggle = document.querySelector('#integrity-details-toggle');
        const panel = document.querySelector('#integrity-detail-panel');
        if (!toggle || !panel || toggle.dataset.bound) return;
        toggle.dataset.bound = 'true';
        toggle.addEventListener('click', () => {
            const expanded = toggle.getAttribute('aria-expanded') === 'true';
            toggle.setAttribute('aria-expanded', String(!expanded));
            panel.hidden = expanded;
        });
    }

    setupDuplicateDetailsToggle() {
        const toggle = document.querySelector('#duplicate-details-toggle');
        const panel = document.querySelector('#duplicate-detail-panel');
        if (!toggle || !panel || toggle.dataset.bound) return;
        toggle.dataset.bound = 'true';
        toggle.addEventListener('click', () => {
            const expanded = toggle.getAttribute('aria-expanded') === 'true';
            toggle.setAttribute('aria-expanded', String(!expanded));
            panel.hidden = expanded;
        });
    }

    async init() {
        try {
            await this.updateStats();
        } catch (error) {
            this.renderIntegrityCoverage(null, true);
            this.renderRefreshStatus(error);
        }
        this.startAutoRefresh();
    }

    async updateStats() {
        if (this.statsRequest) return this.statsRequest;
        this.statsRequest = (async () => {
            const stats = await this.api.getStats();
            if (stats) {
                this.renderStats(stats);
                this.lastSuccessfulRefresh = new Date();
                this.renderRefreshStatus();
            }
            return stats;
        })();
        try {
            return await this.statsRequest;
        } finally {
            this.statsRequest = null;
        }
    }

    renderStats(stats) {
        // Total files and integrity coverage use the same full inventory population.
        const corruptedCount = stats.corrupted_files || 0;
        const warningCount = stats.warning_files || 0;
        const bitrotCount = (stats.integrity && stats.integrity.bitrot_suspected) || 0;
        const pendingCount = stats.pending_files || 0;

        this.updateStatCard('total-files', stats.total_files, 'neutral');
        this.updateStatCard('healthy-files', stats.healthy_files, 'healthy');
        this.updateStatCard('corrupted-files', corruptedCount, corruptedCount > 0 ? 'danger' : 'muted');
        this.updateStatCard('warning-files', warningCount, warningCount > 0 ? 'warning' : 'muted');
        this.updateStatCard('bitrot-files', bitrotCount, bitrotCount > 0 ? 'bitrot' : 'muted');
        this.updateStatCard('pending-files', pendingCount, pendingCount > 0 ? 'info' : 'muted');
        this.renderDuplicateStats(stats);
        this.updateStatCard('scanning-files', stats.scanning_files);
        this.lastIntegrity = stats.integrity || null;
        this.renderIntegrityCoverage(stats.integrity);
    }

    renderDuplicateStats(stats) {
        const status = stats.duplicate_status || { ready: true, stale: false };
        const fileCount = stats.duplicate_files;
        const groupCount = stats.duplicate_groups;
        const extraCount = stats.duplicate_extra_files;
        if (status.ready && [fileCount, groupCount, extraCount].every(Number.isFinite)) {
            this.lastDuplicateStats = { fileCount, groupCount, extraCount, updatedAt: status.updated_at || null };
            this.updateStatCard('duplicate-files', fileCount);
            const details = document.querySelector('#duplicate-details');
            const toggle = document.querySelector('#duplicate-details-toggle');
            const warning = document.querySelector('.duplicate-refresh-warning');
            if (details) {
                const lastUpdated = status.updated_at ? ` Last updated ${new Date(status.updated_at).toLocaleString()}.` : '';
                const refresh = status.stale ? '. Refresh delayed.' : '';
                details.textContent = `${groupCount} ${groupCount === 1 ? 'group' : 'groups'}; ${extraCount} extra ${extraCount === 1 ? 'file' : 'files'}${refresh}${lastUpdated}`;
                details.classList.toggle('is-stale', Boolean(status.stale));
            }
            if (toggle) {
                toggle.classList.toggle('is-stale', Boolean(status.stale));
                toggle.title = status.stale ? 'Duplicate stats refresh is delayed. Open details for the latest counts.' :
                    'Show duplicate file details';
            }
            if (warning) warning.hidden = !status.stale;
            return;
        }

        if (this.lastDuplicateStats) {
            this.updateStatCard('duplicate-files', this.lastDuplicateStats.fileCount);
            const details = document.querySelector('#duplicate-details');
            if (details) {
                details.textContent = 'Refresh delayed; showing the last available duplicate counts.';
                details.classList.add('is-stale');
            }
            const toggle = document.querySelector('#duplicate-details-toggle');
            const warning = document.querySelector('.duplicate-refresh-warning');
            if (toggle) {
                toggle.classList.add('is-stale');
                toggle.title = 'Duplicate stats refresh is delayed. Open details for the latest counts.';
            }
            if (warning) warning.hidden = false;
        } else {
            const count = document.querySelector('#duplicate-files');
            if (count) count.textContent = 'Preparing...';
            const details = document.querySelector('#duplicate-details');
            if (details) {
                details.textContent = 'Preparing duplicate counts.';
                details.classList.remove('is-stale');
            }
            const toggle = document.querySelector('#duplicate-details-toggle');
            const warning = document.querySelector('.duplicate-refresh-warning');
            if (toggle) {
                toggle.classList.remove('is-stale');
                toggle.title = 'Show duplicate file details';
            }
            if (warning) warning.hidden = true;
        }
    }

    renderIntegrityCoverage(integrity, stale = false) {
        const element = document.querySelector('#integrity-checked');
        if (!element) return;
        if (!integrity || !integrity.total_files) {
            element.textContent = '-';
            element.title = stale ? 'Integrity coverage is unavailable while the dashboard refresh is stale.' :
                'No files are available for integrity coverage.';
            const details = document.querySelector('#integrity-details');
            if (details) details.textContent = '';
            return;
        }
        element.textContent = `${integrity.checked_percent}%`;
        const attempted = integrity.attempted_files || 0;
        const successful = integrity.checked_files || 0;
        const errors = integrity.integrity_error_files || 0;
        const unavailable = integrity.integrity_unavailable_files || 0;
        let title = `${successful.toLocaleString()} successful integrity rechecks; ${attempted.toLocaleString()} attempts; ` +
            `${errors.toLocaleString()} latest errors; ${unavailable.toLocaleString()} latest unavailable; ` +
            `${(integrity.never_attempted || 0).toLocaleString()} with no recorded recheck attempt. ` +
            'Legacy integrity outcomes were not recorded.';
        if (integrity.oldest_check_date) {
            title += `; oldest successful verification ${new Date(integrity.oldest_check_date).toLocaleString()}`;
        }
        if (integrity.bitrot_suspected > 0) {
            title += `; ${integrity.bitrot_suspected.toLocaleString()} bitrot suspected`;
        }
        element.title = title;
        const details = document.querySelector('#integrity-details');
        if (details) {
            details.textContent = `Successful integrity rechecks ${successful.toLocaleString()}. ` +
                `Attempts ${attempted.toLocaleString()}, errors ${errors.toLocaleString()}, ` +
                `unavailable ${unavailable.toLocaleString()}, with no recorded recheck attempt ${(integrity.never_attempted || 0).toLocaleString()}. ` +
                'Legacy integrity outcomes were not recorded.';
        }
    }

    renderRefreshStatus(error = null) {
        const element = document.querySelector('#integrity-refresh-status');
        if (!element) return;
        const toggle = document.querySelector('#integrity-details-toggle');
        const warning = document.querySelector('#integrity-details-toggle .integrity-refresh-warning');
        element.classList.toggle('is-stale', Boolean(error));
        if (toggle) {
            toggle.classList.toggle('is-stale', Boolean(error));
            toggle.title = error ? 'Stats refresh failed. Open details for the last successful refresh.' :
                'Show integrity recheck details';
        }
        if (warning) warning.hidden = !error;
        if (error) {
            this.renderIntegrityCoverage(this.lastIntegrity, true);
            this.renderDuplicateRefreshFailure();
            const previous = this.lastSuccessfulRefresh ?
                ` Showing data from ${this.lastSuccessfulRefresh.toLocaleString()}.` :
                ' No current data is available.';
            element.textContent = `Refresh failed.${previous}`;
            return;
        }
        element.textContent = this.lastSuccessfulRefresh ?
            `Last refreshed ${this.lastSuccessfulRefresh.toLocaleString()}.` : '';
    }

    renderDuplicateRefreshFailure() {
        const details = document.querySelector('#duplicate-details');
        const toggle = document.querySelector('#duplicate-details-toggle');
        const warning = document.querySelector('.duplicate-refresh-warning');
        if (!details) return;
        if (this.lastDuplicateStats) {
            const updated = this.lastDuplicateStats.updatedAt ?
                ` Last updated ${new Date(this.lastDuplicateStats.updatedAt).toLocaleString()}.` : '';
            details.textContent = `Refresh delayed; showing the last available duplicate counts.${updated}`;
            details.classList.add('is-stale');
            if (toggle) {
                toggle.classList.add('is-stale');
                toggle.title = 'Duplicate stats refresh failed. Open details for the last available counts.';
            }
            if (warning) warning.hidden = false;
        } else {
            const count = document.querySelector('#duplicate-files');
            if (count) count.textContent = 'Preparing...';
            details.textContent = 'Preparing duplicate counts. Refresh will retry automatically.';
            details.classList.remove('is-stale');
            if (toggle) {
                toggle.classList.remove('is-stale');
                toggle.title = 'Show duplicate file details';
            }
            if (warning) warning.hidden = true;
        }
    }

    updateStatCard(id, value, tone = null) {
        const element = document.querySelector(`#${id}`);
        if (element) {
            element.textContent = value.toLocaleString();
            if (tone) {
                const card = element.closest('.stat-card');
                if (card) card.dataset.tone = tone;
            }
        }
    }

    startAutoRefresh() {
        this.stopAutoRefresh();
        this._statsPollGeneration = (this._statsPollGeneration || 0) + 1;
        const generation = this._statsPollGeneration;
        this.statsPollDelay = 30000;
        const poll = async () => {
            if (generation !== this._statsPollGeneration) return;
            if (this.statsPollInFlight) return;
            this.refreshInterval = null;
            if (document.hidden) {
                this.refreshInterval = setTimeout(poll, 30000);
                return;
            }
            this.statsPollInFlight = true;
            try {
                await this.updateStats();
                this.statsPollDelay = 30000;
            } catch (error) {
                this.statsPollDelay = Math.min(this.statsPollDelay * 2, 300000);
                this.renderRefreshStatus(error);
            } finally {
                this.statsPollInFlight = false;
            }
            if (generation === this._statsPollGeneration) {
                this.refreshInterval = setTimeout(poll, this.statsPollDelay);
            }
        };
        this._statsPoll = poll;
        if (!this._statsVisibilityListener) this._statsVisibilityListener = () => {
            if (!document.hidden && !this.refreshInterval) this._statsPoll();
        };
        document.addEventListener('visibilitychange', this._statsVisibilityListener);
        this.refreshInterval = setTimeout(poll, this.statsPollDelay);
    }

    stopAutoRefresh() {
        this._statsPollGeneration = (this._statsPollGeneration || 0) + 1;
        if (this.refreshInterval) {
            clearTimeout(this.refreshInterval);
            this.refreshInterval = null;
        }
    }
}

// Progress Manager
class ProgressManager {
    constructor(apiClient, app = null) {
        this.api = apiClient;
        this.app = app;
        this.progressBar = document.querySelector('.progress-bar');
        this.progressText = document.querySelector('.progress-text');
        this.progressContainer = document.querySelector('.progress-container');
        this.checkInterval = null;
        this.operationType = 'scan'; // 'scan', 'cleanup', or 'file-changes'
        this._keptRecords = 0;   // records the last cleanup could not confirm
        this.startedHere = false;  // whether this person started the run
    }

    show() {
        if (this.progressContainer) {
            this.progressContainer.style.display = 'block';
            
            // Update progress title based on operation type
            const progressTitle = this.progressContainer.querySelector('.progress-title');
            if (progressTitle) {
                if (this.operationType === 'scan') {
                    progressTitle.textContent = 'Scan Progress';
                } else if (this.operationType === 'cleanup') {
                    progressTitle.textContent = 'Cleanup Progress';
                } else if (this.operationType === 'file-changes') {
                    progressTitle.textContent = 'Integrity Scan Progress';
                }
            }
            
            // Show cancel button
            const cancelButton = this.progressContainer.querySelector('.cancel-button');
            if (cancelButton) {
                cancelButton.style.display = 'flex';
            }
        }
    }

    hide() {
        if (this.progressContainer) {
            this.progressContainer.style.display = 'none';
            
            // Hide cancel button
            const cancelButton = this.progressContainer.querySelector('.cancel-button');
            if (cancelButton) {
                cancelButton.style.display = 'none';
            }
        }
    }

    update(percentage, text, details = '', isStuck = false, scanActivity = null) {
        if (this.progressBar) {
            this.progressBar.style.width = `${percentage}%`;
        }
        if (this.progressText) {
            // Show percentage in the progress bar
            this.progressText.textContent = `${percentage}%`;
        }
        const progressDetails = document.querySelector('.progress-details');
        if (progressDetails) {
            // Show both the main text and details if available
            let detailsText = '';
            if (details) {
                detailsText = `${text} - ${details}`;
            } else if (text) {
                detailsText = text;
            }
            
            // Add recovery button if scan is stuck
            if (isStuck && this.operationType === 'scan') {
                progressDetails.replaceChildren();
                const message = document.createElement('div');
                message.textContent = detailsText;
                const action = document.createElement('div');
                action.style.marginTop = '10px';
                const button = document.createElement('button');
                button.className = 'btn btn-warning';
                button.textContent = 'Recover Stuck Scan';
                button.addEventListener('click', () => app.recoverStuckScan());
                action.appendChild(button);
                progressDetails.append(message, action);
            } else {
                progressDetails.textContent = detailsText;
            }

            this._renderScanActivity(progressDetails, scanActivity);

            // Render per-worker chunk progress grid if available
            if (this._lastScanStatus && this._lastScanStatus.chunks && this._lastScanStatus.chunks.length > 0) {
                this._renderWorkerGrid(progressDetails, this._lastScanStatus.chunks);
            }
        }
    }

    _renderScanActivity(container, scanActivity) {
        let activity = container.querySelector('.scan-activity');
        if (!scanActivity) {
            if (activity) activity.remove();
            return;
        }

        if (!activity) {
            activity = document.createElement('div');
            activity.className = 'scan-activity';
            const workerGrid = container.querySelector('.worker-grid-container');
            if (workerGrid) {
                container.insertBefore(activity, workerGrid);
            } else {
                container.appendChild(activity);
            }
        }

        activity.replaceChildren();
        if (scanActivity.eta) {
            const eta = document.createElement('div');
            eta.className = 'scan-eta';
            eta.textContent = `Estimated time remaining: ${scanActivity.eta}`;
            activity.appendChild(eta);
        }

        const activeFiles = Array.isArray(scanActivity.activeFiles) ?
            scanActivity.activeFiles.slice(0, MAX_VISIBLE_ACTIVE_FILES) : [];
        if (activeFiles.length === 0) return;

        const files = document.createElement('details');
        files.className = 'active-files';
        files.open = Boolean(this._activeFilesExpanded);
        files.addEventListener('toggle', () => {
            this._activeFilesExpanded = files.open;
        });
        const summary = document.createElement('summary');
        const activeCount = Number.isInteger(scanActivity.activeFileCount) && scanActivity.activeFileCount >= activeFiles.length ?
            scanActivity.activeFileCount : activeFiles.length;
        const firstFile = activeFiles.find(entry => entry && typeof entry.file === 'string' && entry.file);
        if (!firstFile) return;
        summary.append('Active file: ');
        const filename = document.createElement('span');
        filename.className = 'active-file-name';
        filename.textContent = firstFile.file;
        summary.appendChild(filename);
        if (activeCount > 1) summary.append(` (+${activeCount - 1} more)`);
        const list = document.createElement('ul');
        for (const entry of activeFiles) {
            if (!entry || typeof entry.file !== 'string' || !entry.file) continue;
            const item = document.createElement('li');
            item.textContent = entry.file;
            if (typeof entry.directory === 'string' && entry.directory) item.title = entry.directory;
            list.appendChild(item);
        }
        if (list.childElementCount > 0) {
            files.append(summary, list);
            activity.appendChild(files);
        }
    }

    _renderWorkerGrid(container, chunks) {
        let grid = container.querySelector('.worker-grid-container');
        if (!grid) {
            grid = document.createElement('div');
            grid.className = 'worker-grid-container';

            const toggle = document.createElement('button');
            toggle.className = 'worker-grid-toggle';
            toggle.addEventListener('click', () => {
                const gridEl = grid.querySelector('.worker-grid');
                const expanded = gridEl.style.display !== 'none';
                gridEl.style.display = expanded ? 'none' : 'block';
                this._workersExpanded = !expanded;
                this._updateToggleText(grid, chunks);
            });
            grid.appendChild(toggle);

            const gridEl = document.createElement('div');
            gridEl.className = 'worker-grid';
            gridEl.style.display = 'none';
            grid.appendChild(gridEl);

            container.appendChild(grid);
        }

        this._updateToggleText(grid, chunks);

        const gridEl = grid.querySelector('.worker-grid');
        if (this._workersExpanded) {
            gridEl.style.display = 'block';
        }

        const processing = chunks.filter(c => c.status === 'processing');
        const completed = chunks.filter(c => c.status === 'completed');
        const errors = chunks.filter(c => c.status === 'error');
        const sorted = [...processing, ...errors, ...completed].slice(0, 20);

        // Clear and rebuild with safe DOM methods
        gridEl.textContent = '';
        for (const chunk of sorted) {
            const pct = chunk.files_total > 0 ? Math.round((chunk.files_scanned / chunk.files_total) * 100) : 0;

            const row = document.createElement('div');
            row.className = 'worker-row ' + chunk.status;

            const icon = document.createElement('span');
            icon.className = 'worker-icon ' + chunk.status;
            icon.textContent = chunk.status === 'completed' ? '\u2713' : chunk.status === 'error' ? '\u2717' : '\u2022';
            row.appendChild(icon);

            let dirLabel = chunk.directory;
            let fullPath = chunk.directory;
            try {
                const meta = JSON.parse(chunk.directory);
                if (meta.f) {
                    fullPath = meta.f;
                    const parts = meta.f.split('/');
                    dirLabel = parts.length > 3 ? '.../' + parts.slice(-3).join('/') : meta.f;
                }
            } catch (e) {
                const parts = chunk.directory.split('/');
                dirLabel = parts.length > 3 ? '.../' + parts.slice(-3).join('/') : chunk.directory;
            }

            const path = document.createElement('span');
            path.className = 'worker-path';
            path.textContent = dirLabel;
            path.title = fullPath;
            row.appendChild(path);

            const count = document.createElement('span');
            count.className = 'worker-count';
            count.textContent = chunk.files_scanned + '/' + chunk.files_total;
            row.appendChild(count);

            const barBg = document.createElement('div');
            barBg.className = 'worker-bar-bg';
            const bar = document.createElement('div');
            bar.className = 'worker-bar';
            bar.style.width = pct + '%';
            barBg.appendChild(bar);
            row.appendChild(barBg);

            gridEl.appendChild(row);
        }
    }

    _updateToggleText(grid, chunks) {
        const toggle = grid.querySelector('.worker-grid-toggle');
        const processing = chunks.filter(c => c.status === 'processing').length;
        const completed = chunks.filter(c => c.status === 'completed').length;
        const arrow = this._workersExpanded ? '\u25B2' : '\u25BC';
        toggle.textContent = arrow + ' ' + processing + ' active, ' + completed + ' done';
    }

    async checkProgress() {
        try {
            let status;
            let isRunning = false;
            
            // Get status based on operation type
            if (this.operationType === 'scan') {
                status = await this.api.getScanStatus();
                this._lastScanStatus = status;
                // Use is_active from database state as primary indicator
                const isActive = status.is_active !== undefined ? status.is_active : (status.phase === 'scanning' || status.phase === 'discovering' || status.phase === 'adding');
                isRunning = status.is_scanning || status.is_running || isActive;
                
                // Check for stuck scan - has progress but not running AND progress hasn't changed
                // Only check for stuck if database says not active AND service says not running
                const isStuck = !isActive && !status.is_running && status.phase === 'scanning' && status.current > 0;
                if (isStuck) {
                    // Check if progress has actually changed since last check
                    const lastProgress = this._lastProgress || {};
                    const progressChanged = lastProgress.current !== status.current || 
                                          lastProgress.file !== status.file;
                    
                    if (progressChanged) {
                        // Progress is still changing, not actually stuck
                        this._stuckCounter = 0;
                    } else {
                        // Progress hasn't changed, increment stuck counter
                        this._stuckCounter = (this._stuckCounter || 0) + 1;
                    }
                    
                    // Only consider it stuck if progress hasn't changed for multiple checks
                    const reallyStuck = this._stuckCounter >= 5; // 5 seconds of no progress
                    
                    if (reallyStuck) {
                        // Treat stuck scan as still running so UI shows progress
                        isRunning = true;
                        // Add stuck indicator to progress message
                        status.progress_message = '⚠️ SCAN STUCK: ' + (status.progress_message || 'Scan appears to have stopped unexpectedly');
                        status._isStuck = true; // Add flag to pass to update method
                    }
                    
                    // Store current progress for next check
                    this._lastProgress = {
                        current: status.current,
                        file: status.file
                    };
                } else {
                    // Not stuck - clear counters
                    this._stuckCounter = 0;
                    this._lastProgress = {
                        current: status.current,
                        file: status.file
                    };
                }

                // Track progress value for exponential backoff polling
                this.lastProgressValue = status.current || 0;
            } else if (this.operationType === 'cleanup') {
                status = await this.api.getCleanupStatus();
                isRunning = status.is_running;
            } else if (this.operationType === 'file-changes') {
                status = await this.api.getFileChangesStatus();
                isRunning = status.is_running;
            }
            
            if (status) {
                if (isRunning) {
                    const progress = this.calculateProgress(status, this.operationType);
                    const scanActivity = this.operationType === 'scan' ? {
                        eta: progress.eta,
                        activeFiles: status.active_files,
                        activeFileCount: status.active_file_count
                    } : null;
                    this.update(progress.percentage, progress.text, progress.details, status._isStuck || false, scanActivity);
                } else if (status.phase === 'complete' || status.phase === 'completed' ||
                          status.phase === 'cancelled' || status.phase === 'error' ||
                          status.status === 'completed') {
                    // Ignore stale completed status for 15s after user starts a scan
                    // (the API returns the previous scan's status before the new one initializes)
                    const recentStart = this._scanStartedAt && (Date.now() - this._scanStartedAt) < 15000;
                    if (recentStart && !isRunning) {
                        this.update(0, 'Starting scan...', '', false);
                    } else {
                        this.complete(this.operationType, status);
                    }
                } else {
                    // Still showing last progress state
                    const progress = this.calculateProgress(status, this.operationType);
                    this.update(progress.percentage, progress.text, progress.details, status._isStuck || false);
                }
            }
        } catch (error) {
        }
    }

    async startMonitoring(operationType = 'scan') {
        // Clear any existing monitor first: switching operations (e.g. an
        // integrity check started mid-scan) must not leak a second poll loop
        this.stopMonitoring();
        this.operationType = operationType;
        this._activeFilesExpanded = false;
        this.show();
        
        // Update button states based on operation type
        if (operationType === 'scan') {
            this.updateScanButtons(true);
        } else if (operationType === 'cleanup') {
            this.updateCleanupButton(true);
        } else if (operationType === 'file-changes') {
            this.updateFileChangesButton(true);
        }
        
        // If user just started a scan, show placeholder and delay first poll
        // to give the Celery task time to create the ScanState
        if (this._scanStartedAt && (Date.now() - this._scanStartedAt) < 5000) {
            this.update(0, 'Starting scan...', '', false);
            await new Promise(r => setTimeout(r, 3000));
        }
        await this.checkProgress();

        // Implement exponential backoff polling (P1 performance optimization)
        // Start at 1 second, backoff to max 5 seconds if no changes
        this.pollDelay = 1000;
        this.lastProgressValue = null;

        const gen = this._monitorGen || 0;
        const pollWithBackoff = async () => {
            if (gen !== (this._monitorGen || 0)) return; // monitor was replaced
            const previousProgress = this.lastProgressValue;
            await this.checkProgress();
            if (gen !== (this._monitorGen || 0)) return;

            // If progress changed, reset to fast polling
            // Otherwise, increase delay with exponential backoff
            const currentProgress = this.lastProgressValue;
            if (currentProgress !== previousProgress && currentProgress !== null) {
                this.pollDelay = 1000; // Reset to 1 second on change
            } else {
                // Exponential backoff: increase by 1.5x, max 5 seconds
                this.pollDelay = Math.min(this.pollDelay * 1.5, 5000);
            }

            this.checkInterval = setTimeout(pollWithBackoff, this.pollDelay);
        };

        this.checkInterval = setTimeout(pollWithBackoff, this.pollDelay);
    }
    
    updateCleanupButton(isRunning) {
        const cleanupButton = document.querySelector('[data-action="cleanupOrphaned"]');
        if (cleanupButton) {
            cleanupButton.disabled = isRunning;
            cleanupButton.innerHTML = isRunning ?
                '<i class="fas fa-spinner fa-spin"></i> Cleaning up...' :
                '<i class="fas fa-broom"></i> Cleanup';
        }
    }
    
    updateFileChangesButton(isRunning) {
        const fileChangesButton = document.querySelector('[data-action="checkFileChanges"]');
        if (fileChangesButton) {
            fileChangesButton.disabled = isRunning;
            fileChangesButton.innerHTML = isRunning ?
                '<i class="fas fa-spinner fa-spin"></i> Checking...' :
                '<i class="fas fa-shield-alt"></i> Integrity Check';
        }
    }
    
    updateScanButtons(isScanning) {
        // Update all Start Scan buttons
        const scanButtons = document.querySelectorAll('[data-action="startScan"], [data-action="scanPending"]');
        scanButtons.forEach(button => {
            button.disabled = isScanning;
            if (isScanning) {
                button.classList.add('disabled');
                button.style.opacity = '0.5';
                button.style.cursor = 'not-allowed';
            } else {
                button.classList.remove('disabled');
                button.style.opacity = '';
                button.style.cursor = '';
            }
        });
    }

    stopMonitoring() {
        // Invalidate any in-flight poll iteration: an awaited checkProgress
        // would otherwise reschedule itself after this clear, resurrecting a
        // loop that no stopMonitoring() could ever reach again
        this._monitorGen = (this._monitorGen || 0) + 1;
        if (this.checkInterval) {
            clearInterval(this.checkInterval);
            this.checkInterval = null;
        }
        this._lastScanStatus = null;
        this._workersExpanded = false;
        this._activeFilesExpanded = false;
    }

    calculateProgress(status, operationType = 'scan') {
        let percentage = 0;
        let text = '';
        let details = '';
        let eta = '';
        
        // Calculate ETA if we have timing data
        // Prefer backend-provided ETA and speed
        if (status.eta && status.eta !== 'None' && status.eta !== null) {
            const etaDate = new Date(status.eta);
            const now = new Date();
            const remainingMs = etaDate - now;
            
            if (remainingMs > 0) {
                const remainingSeconds = Math.floor(remainingMs / 1000);
                eta = this.formatTime(remainingSeconds);
            } else {
                // ETA is in the past, don't show it
                eta = '';
            }
        } else if (status.start_time && status.current > 0 && status.total > 0) {
            // Fallback to client-side calculation
            const startTime = new Date(status.start_time).getTime();
            const currentTime = new Date().getTime();
            const elapsedMs = currentTime - startTime;
            const elapsedSeconds = elapsedMs / 1000;
            
            // Calculate rate and remaining time
            const itemsProcessed = status.current;
            const itemsRemaining = status.total - status.current;
            const rate = itemsProcessed / elapsedSeconds; // items per second
            
            if (rate > 0) {
                const remainingSeconds = itemsRemaining / rate;
                eta = this.formatTime(remainingSeconds);
            }
        }
        
        if (operationType === 'scan') {
            // 3-phase progress tracking for scans
            const phaseNumber = status.phase_number || 1;
            const totalPhases = status.total_phases || 3;
            const phaseCurrent = status.phase_current || 0;
            const phaseTotal = status.phase_total || 0;
            
            // Special handling for completed scans
            if (status.phase === 'completed' || status.status === 'completed') {
                percentage = 100;
                text = status.progress_message || 'Scan completed';
            } else {
                // Calculate percentage based on phase
                const phasePercentage = 100 / totalPhases;
                const phaseStart = (phaseNumber - 1) * phasePercentage;
                
                if (phaseTotal > 0) {
                    const phaseProgress = (phaseCurrent / phaseTotal) * phasePercentage;
                    percentage = Math.round(phaseStart + phaseProgress);
                } else {
                    percentage = Math.round(phaseStart);
                }
                
                text = status.progress_message || `Phase ${phaseNumber} of ${totalPhases}`;
                
                // The backend now includes all progress details in the progress_message
                // No need to build additional details string
                details = '';
            }
        } else if (operationType === 'cleanup') {
            // Use the progress percentage directly from the backend
            // Backend handles 3-phase weighting: scanning → checking → deleting
            percentage = Math.round(status.progress_percentage || 0);
            
            text = status.progress_message || `Phase ${status.phase_number || 1} of ${status.total_phases || 3}`;
            
            const parts = [];
            
            // Add file count for cleanup
            if (status.current > 0 && status.total > 0) {
                parts.push(`${status.current.toLocaleString()} of ${status.total.toLocaleString()} files`);
            }
            
            if (status.current_file) {
                if (status.phase === 'deleting_entries') {
                    parts.push(status.current_file);
                } else {
                    parts.push(`Checking: ${status.current_file.split('/').pop()}`);
                }
            }
            
            // Don't append orphan count here - it's already in the progress_message from backend
            // This prevents duplicate display like "121 orphaned found - Found 121 orphaned files"
            
            // Add ETA or stuck warning
            if (eta) {
                parts.push(`ETA: ${eta}`);
            } else if (status.is_running && status.files_per_second === 0 && status.current > 0) {
                // Only warn if scan has made no progress (0 files/sec) after starting
                parts.push(`Processing...`);
            }
            
            details = parts.join(' - ');
            
        } else if (operationType === 'file-changes') {
            // Calculate percentage from phase information if backend doesn't provide it
            if (status.progress_percentage !== undefined) {
                percentage = Math.round(status.progress_percentage);
            } else if (status.phase_total > 0) {
                // Calculate from phase progress
                const phaseNumber = status.phase_number || 1;
                const totalPhases = status.total_phases || 3;
                const phasePercentage = 100 / totalPhases;
                const phaseStart = (phaseNumber - 1) * phasePercentage;
                const phaseProgress = (status.phase_current / status.phase_total) * phasePercentage;
                percentage = Math.round(phaseStart + phaseProgress);
            } else {
                percentage = 0;
            }

            text = status.progress_message || 'Checking file integrity...';

            const parts = [];

            // Add file count - use phase_current/phase_total or files_processed/total_files
            const current = status.phase_current || status.files_processed || status.current || 0;
            const total = status.phase_total || status.total_files || status.total || 0;
            if (current > 0 || total > 0) {
                parts.push(`${current.toLocaleString()} of ${total.toLocaleString()} files`);
            }
            
            if (status.current_file) {
                parts.push(`Checking: ${status.current_file.split('/').pop()}`);
            }
            
            if (status.changes_found > 0) {
                parts.push(`Found ${status.changes_found} changed files`);
            }
            
            // Add ETA or stuck warning
            if (eta) {
                parts.push(`ETA: ${eta}`);
            } else if (status.is_running && status.files_per_second === 0 && status.current > 0) {
                // Only warn if scan has made no progress (0 files/sec) after starting
                parts.push(`Processing...`);
            }
            
            details = parts.join(' - ');
        }
        
        return { percentage, text, details, eta };
    }

    formatTime(seconds) {
        // Handle edge cases
        if (seconds <= 0) {
            return 'calculating...';
        }
        
        // For very short times, show "Less than 1 minute"
        if (seconds < 60) {
            return 'Less than 1 minute';
        }
        
        const hours = Math.floor(seconds / 3600);
        const mins = Math.floor((seconds % 3600) / 60);
        const secs = Math.floor(seconds % 60);
        
        if (hours > 0) {
            if (hours > 24) {
                const days = Math.floor(hours / 24);
                const remainingHours = hours % 24;
                return `${days}d ${remainingHours}h`;
            }
            return `${hours}h ${mins}m`;
        } else if (mins > 0) {
            // Don't show seconds for times over 5 minutes for cleaner display
            if (mins >= 5) {
                return `${mins}m`;
            }
            return `${mins}m ${secs}s`;
        } else {
            return 'Less than 1 minute';
        }
    }

    async complete(operationType = 'scan', status = null) {
        // Always show 100% when operation completes
        let completionMessage = '';

        // Debug log the status on completion

        // Runs that stopped early. An aborted one reports phase 'error': it did
        // no work, so reporting its orphaned_found as records removed told the
        // operator the opposite of what happened, with the reason left unread in
        // the status payload.
        if (status?.phase === 'error' || status?.phase === 'cancelled') {
            const failed = status.phase === 'error';
            const cancelledText = {
                'scan': 'Scan cancelled',
                'cleanup': 'Cleanup cancelled',
                'file-changes': 'Integrity scan cancelled'
            }[operationType] || 'Operation cancelled';

            this.stopMonitoring();
            this.hide();

            if (operationType === 'scan') {
                this.updateScanButtons(false);
            } else if (operationType === 'cleanup') {
                this.updateCleanupButton(false);
            } else if (operationType === 'file-changes') {
                this.updateFileChangesButton(false);
            }

            this.app.showNotification(
                failed
                    ? (status.error_message || status.progress_message ||
                       'The operation stopped before finishing.')
                    : cancelledText,
                failed ? 'error' : 'info');

            // A run can stop after deleting some rows, and a media scan may
            // still be running underneath it, so refresh both and hand the
            // progress view back rather than leaving it hidden.
            await this.app.stats.updateStats();
            if (operationType === 'cleanup') {
                await this.app.table.loadData();
            }
            await this.resumeScanMonitorIfRunning();
            return;
        }

        // Handle completed operations
        if (operationType === 'scan') {
            completionMessage = 'Scan completed!';
            this.updateScanButtons(false); // Re-enable scan buttons
        } else if (operationType === 'cleanup') {
            const deletedCount = status?.orphaned_found || 0;
            const keptCount = status?.records_kept || 0;
            completionMessage = `Cleanup completed! Removed ${deletedCount} orphaned records.`;
            if (keptCount > 0) {
                completionMessage += ` Kept ${keptCount} that could not be confirmed as deleted.`;
            }
            this.updateCleanupButton(false); // Re-enable cleanup button
            this._keptRecords = keptCount;
        } else if (operationType === 'file-changes') {
            const changesFound = status?.changes_found || 0;
            completionMessage = `Integrity scan completed! Found ${changesFound} changed files.`;
            this.updateFileChangesButton(false); // Re-enable file changes button
            
            // Show results if any changes were found
            if (status?.result && changesFound > 0) {
                this.showFileChangesResults(status.result);
            }
        }
        
        this.update(100, completionMessage);
        this.stopMonitoring();
        
        // Refresh data in place instead of full page reload so filters and scroll stay intact
        if (this.app) {
            await this.app.stats.updateStats();
            if (operationType === 'scan' || operationType === 'cleanup' || operationType === 'file-changes') {
                await this.app.table.loadData();
            }
        }

        setTimeout(async () => {
            // If another operation started monitoring during the message window,
            // it owns the progress view now - do not hijack it
            if (this.checkInterval) return;
            this.hide();
            const kept = this.startedHere ? this._keptRecords : 0;
            this._keptRecords = 0;
            await this.resumeScanMonitorIfRunning();
            if (operationType === 'cleanup' && kept > 0 && !this.checkInterval) {
                await this.offerToConfirmKeptRecords(kept);
            }
        }, operationType === 'scan' ? 3500 : 5000);
    }

    async offerToConfirmKeptRecords(keptCount) {
        const message =
            `${keptCount.toLocaleString()} record(s) could not be confirmed as deleted: ` +
            `nothing readable is left where those files were, which is what a deleted folder ` +
            `and an offline drive both look like. If you deleted those files, confirm to ` +
            `remove their records. If a drive is offline, cancel and run cleanup again once it is back.`;
        const confirmed = this.app && typeof this.app.showConfirmModal === 'function'
            ? await this.app.showConfirmModal('Remove Unverified Records', message, { confirmText: 'Remove Records', danger: true })
            : false;
        if (!confirmed) return;

        try {
            await this.api.cleanupOrphaned(true);
            this.startedHere = true;
            this.startMonitoring('cleanup');
        } catch (error) {
            this._keptRecords = keptCount;
            this.app.showNotification(
                'Could not start cleanup. It may already be running. Try again shortly.',
                'error');
        }
    }

    async resumeScanMonitorIfRunning() {
        try {
            const scanStatus = await this.api.getScanStatus();
            if (scanStatus.is_scanning) {
                this.startMonitoring('scan');
                return;
            }
        } catch (error) {
            // Fall through and re-enable the buttons
        }
        this.updateScanButtons(false);
    }

    showFileChangesResults(result) {
        const changedFiles = result.changed_files || [];
        if (changedFiles.length > 0 && this.app) {
            this.app.showNotification(
                `Integrity check found ${changedFiles.length} changed file(s). Open Scan Reports for the full list.`,
                'warning'
            );
        }
    }
}

// Table Manager
class TableManager {
    constructor(apiClient) {
        this.api = apiClient;
        this.currentPage = 1;
        this.itemsPerPage = 50;
        this.sortField = 'scan_date';
        this.sortOrder = 'desc';
        this.filter = 'all';
        this.duplicateMode = 'hash';
        this.searchQuery = '';
        this.pathFilter = '';
        this.selectedFiles = new Set();
        this.lastClickedCheckbox = null; // Track last clicked checkbox for shift-select
        this.inFlightRequests = new Map();
        this.requestGeneration = 0;
        this.lastAcceptedData = null;
        this.lastAcceptedKey = null;
        this.resultsHidden = false;
        this.lastLayoutIsMobile = window.innerWidth <= 768;
        this.duplicateRetryTimer = null;
        this.duplicateIndexNotReady = false;
        this.resizeHandler = null;
    }

    async init() {
        // Read initial value from select element
        const perPageSelect = document.querySelector('#items-per-page');
        if (perPageSelect) {
            const value = perPageSelect.value;
            this.itemsPerPage = value === 'all' ? -1 : parseInt(value);
        }
        
        this.bindEvents();
        this.resizeHandler = () => {
            const isMobile = window.innerWidth <= 768;
            if (isMobile === this.lastLayoutIsMobile) return;
            this.lastLayoutIsMobile = isMobile;
            if (this.lastAcceptedData && !this.resultsHidden) {
                this.renderTable(this.lastAcceptedData);
                this.updatePagination(this.lastAcceptedData);
            }
        };
        window.addEventListener('resize', this.resizeHandler);
        await this.loadData();
    }

    bindEvents() {
        // Items per page
        const perPageSelect = document.querySelector('#items-per-page');
        if (perPageSelect) {
            perPageSelect.addEventListener('change', (e) => {
                this.itemsPerPage = e.target.value === 'all' ? -1 : parseInt(e.target.value);
                this.currentPage = 1;
                this.loadData();
            });
        }

        // Sort headers (click + keyboard, reading currentTarget so child icons work)
        const handleSort = (header) => {
            const field = header.dataset.sort;
            if (!field) return;
            if (this.sortField === field) {
                this.sortOrder = this.sortOrder === 'asc' ? 'desc' : 'asc';
            } else {
                this.sortField = field;
                this.sortOrder = 'desc';
            }
            this.updateSortIndicators();
            this.loadData();
        };
        document.querySelectorAll('th[data-sort]').forEach(header => {
            header.addEventListener('click', (e) => handleSort(e.currentTarget));
            header.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleSort(e.currentTarget);
                }
            });
        });
        this.updateSortIndicators();

        // Filter buttons
        document.querySelectorAll('[data-filter]').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const targetFilter = e.currentTarget.dataset.filter;
                this.applyFilter(targetFilter);
            });
        });

        // Clickable KPI stat cards synced with filter pills
        document.querySelectorAll('[data-stat-filter]').forEach(card => {
            const activateCard = (event) => {
                if (event.target.closest('button')) return;
                const targetFilter = card.dataset.statFilter;
                if (targetFilter) this.applyFilter(targetFilter);
            };
            card.addEventListener('click', activateCard);
            card.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    if (e.target.closest('button')) return;
                    e.preventDefault();
                    activateCard(e);
                }
            });
        });

        const duplicateMode = document.querySelector('#duplicate-mode');
        if (duplicateMode) {
            duplicateMode.addEventListener('change', (event) => {
                this.duplicateMode = event.target.value;
                const help = document.querySelector('#duplicate-help');
                if (help) help.textContent = this.duplicateMode === 'name'
                    ? 'Matching filenames are candidates only; their contents may differ. Groups span all inventory paths.'
                    : 'Matches use recorded hash baselines. Files without hashes are excluded; changes since hashing are not verified.';
                this.selectedFiles.clear();
                const selectAll = document.querySelector('#select-all');
                if (selectAll) selectAll.checked = false;
                this.updateSelectionUI();
                this.currentPage = 1;
                this.loadData();
            });
        }

        // Path filter
        const pathFilter = document.querySelector('#path-filter');
        if (pathFilter) {
            pathFilter.addEventListener('change', (e) => {
                this.pathFilter = e.target.value;
                this.currentPage = 1;
                this.loadData();
                try { localStorage.setItem('pixelprobe_path_filter', e.target.value); } catch (err) {}
            });
            try {
                const saved = localStorage.getItem('pixelprobe_path_filter');
                if (saved) {
                    this.pathFilter = saved;
                    pathFilter.value = saved;
                }
            } catch (err) {}
        }

        // Search + clear button
        const searchInput = document.querySelector('#search-input');
        const searchClearBtn = document.querySelector('#search-clear-btn');
        const syncClearButton = () => {
            if (searchClearBtn && searchInput) {
                searchClearBtn.hidden = searchInput.value.length === 0;
            }
        };
        if (searchInput) {
            let searchTimeout;
            searchInput.addEventListener('input', (e) => {
                syncClearButton();
                clearTimeout(searchTimeout);
                searchTimeout = setTimeout(() => {
                    this.searchQuery = e.target.value;
                    this.currentPage = 1;
                    this.loadData();
                }, 300);
            });
            syncClearButton();
        }
        if (searchClearBtn && searchInput) {
            searchClearBtn.addEventListener('click', () => {
                searchInput.value = '';
                syncClearButton();
                this.searchQuery = '';
                this.currentPage = 1;
                this.loadData();
                searchInput.focus();
            });
        }

        // Select all
        const selectAll = document.querySelector('#select-all');
        if (selectAll) {
            selectAll.addEventListener('change', (e) => {
                const container = window.innerWidth <= 768
                    ? document.querySelector('.mobile-results')
                    : document.querySelector('.table-container');
                const checkboxes = container ? container.querySelectorAll('.file-checkbox') : [];
                checkboxes.forEach(cb => {
                    cb.checked = e.target.checked;
                    if (e.target.checked) {
                        this.selectedFiles.add(parseInt(cb.value));
                    } else {
                        this.selectedFiles.delete(parseInt(cb.value));
                    }
                    const item = cb.closest('tr, .result-card');
                    if (item) item.classList.toggle('is-selected', cb.checked);
                });
                this.lastClickedCheckbox = null;
                this.updateSelectionUI();
            });
        }
    }

    applyFilter(targetFilter) {
        if (!targetFilter) return;
        document.querySelectorAll('[data-filter]').forEach(b => {
            b.classList.toggle('active', b.dataset.filter === targetFilter);
        });
        document.querySelectorAll('[data-stat-filter]').forEach(card => {
            card.classList.toggle('stat-card-active', card.dataset.statFilter === targetFilter);
        });

        this.selectedFiles.clear();
        const selectAllCheckbox = document.querySelector('#select-all');
        if (selectAllCheckbox) selectAllCheckbox.checked = false;
        this.updateSelectionUI();

        this.filter = targetFilter;
        if (this.filter !== 'duplicates') {
            this.duplicateIndexNotReady = false;
            this.clearDuplicateRetry();
            this.renderDuplicateIndexStatus('', false);
        }
        const duplicateControls = document.querySelector('#duplicate-controls');
        if (duplicateControls) duplicateControls.hidden = this.filter !== 'duplicates';
        this.currentPage = 1;
        this.loadData();
    }

    resetAllFilters() {
        const searchInput = document.querySelector('#search-input');
        const searchClearBtn = document.querySelector('#search-clear-btn');
        const pathFilter = document.querySelector('#path-filter');
        if (searchInput) searchInput.value = '';
        if (searchClearBtn) searchClearBtn.hidden = true;
        if (pathFilter) pathFilter.value = '';
        this.searchQuery = '';
        this.pathFilter = '';
        try { localStorage.removeItem('pixelprobe_path_filter'); } catch (err) {}
        this.applyFilter('all');
    }

    updateSortIndicators() {
        document.querySelectorAll('th[data-sort]').forEach(header => {
            const field = header.dataset.sort;
            const icon = header.querySelector('i');
            if (field === this.sortField) {
                header.classList.add('is-sorted');
                header.setAttribute('aria-sort', this.sortOrder === 'asc' ? 'ascending' : 'descending');
                if (icon) icon.className = this.sortOrder === 'asc' ? 'fas fa-sort-up' : 'fas fa-sort-down';
            } else {
                header.classList.remove('is-sorted');
                header.setAttribute('aria-sort', 'none');
                if (icon) icon.className = 'fas fa-sort';
            }
        });
    }

    renderErrorBanner(message) {
        const banner = document.querySelector('#results-error-banner');
        if (!banner) return;
        if (!message) {
            banner.replaceChildren();
            banner.hidden = true;
            return;
        }
        const text = document.createElement('span');
        text.textContent = message;
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'btn btn-secondary btn-xs';
        retry.textContent = 'Retry';
        retry.addEventListener('click', () => this.loadData());
        banner.replaceChildren(text, retry);
        banner.hidden = false;
    }

    async loadData() {
        const generation = ++this.requestGeneration;
        this.clearDuplicateRetry();
        if (this.filter !== 'duplicates') this.duplicateIndexNotReady = false;
        let requestParams = null;
        try {
            const params = {
                page: this.currentPage,
                per_page: this.itemsPerPage,
                sort_field: this.sortField,
                sort_order: this.sortOrder
            };

            // Only add search if it has a value
            if (this.searchQuery && this.searchQuery.trim()) {
                params.search = this.searchQuery.trim();
            }

            // Add path filter
            if (this.pathFilter) {
                params.path = this.pathFilter;
            }

            // Map frontend filter values to backend parameters
            if (this.filter) {
                switch (this.filter) {
                    case 'duplicates':
                        params.duplicate_mode = this.duplicateMode;
                        break;
                    case 'corrupted':
                        params.is_corrupted = 'true';
                        break;
                    case 'healthy':
                        params.is_corrupted = 'false';
                        params.has_warnings = 'false';
                        break;
                    case 'warning':
                        params.has_warnings = 'true';
                        break;
                    case 'bitrot':
                        params.bitrot_suspected = 'true';
                        break;
                    case 'pending':
                        params.scan_status = 'pending';
                        break;
                    case 'all':
                    default:
                        params.is_corrupted = 'all';
                        params.scan_status = 'all';
                        break;
                }
            }

            requestParams = params;
            const key = JSON.stringify(params);
            if (params.duplicate_mode && key !== this.lastAcceptedKey) {
                this.setResultsVisible(false);
                this.renderDuplicateIndexStatus('Preparing duplicate results.', false);
            }
            let request = this.inFlightRequests.get(key);
            if (!request) {
                request = this.api.getScanResults(params);
                this.inFlightRequests.set(key, request);
                request.finally(() => {
                    if (this.inFlightRequests.get(key) === request) this.inFlightRequests.delete(key);
                }).catch(() => {});
            }
            const tableContainer = document.querySelector('.table-container');
            if (tableContainer) {
                tableContainer.classList.add('is-loading');
                tableContainer.setAttribute('aria-busy', 'true');
            }
            const data = await request;
            if (tableContainer) {
                tableContainer.classList.remove('is-loading');
                tableContainer.removeAttribute('aria-busy');
            }
            if (!data || !Array.isArray(data.results)) return;
            if (params.duplicate_mode && data.duplicate_status && data.duplicate_status.ready === false) {
                if (generation === this.requestGeneration) this.showDuplicateIndexInitializing(params);
                return;
            }
            if (generation === this.requestGeneration) {
                this.renderErrorBanner('');
                this.acceptResults(data, params);
            }
        } catch (error) {
            const tableContainer = document.querySelector('.table-container');
            if (tableContainer) {
                tableContainer.classList.remove('is-loading');
                tableContainer.removeAttribute('aria-busy');
            }
            if (generation === this.requestGeneration && this.filter === 'duplicates') {
                const duplicateStatus = error && error.data && error.data.duplicate_status;
                if (duplicateStatus && duplicateStatus.ready === false) {
                    this.showDuplicateIndexInitializing(requestParams);
                } else {
                    const hasMatchingData = requestParams && JSON.stringify(requestParams) === this.lastAcceptedKey;
                    this.renderDuplicateIndexStatus(hasMatchingData
                        ? 'Duplicate results could not be refreshed. Showing the last available results.'
                        : 'Duplicate results are unavailable. Refresh will retry.', Boolean(hasMatchingData));
                }
            } else if (generation === this.requestGeneration) {
                this.renderErrorBanner('Could not load scan results. Check the connection and try again.');
            }
        }
    }

    acceptResults(data, params) {
        this.lastAcceptedData = data;
        this.lastAcceptedKey = JSON.stringify(params);
        this.setResultsVisible(true);
        this.renderTable(data);
        this.updatePagination(data);
        const duplicateStatus = data.duplicate_status;
        if (params.duplicate_mode && duplicateStatus && duplicateStatus.stale) {
            this.duplicateIndexNotReady = false;
            this.renderDuplicateIndexStatus('Duplicate results may be out of date. Refresh is delayed.', true);
        } else {
            this.duplicateIndexNotReady = false;
            this.renderDuplicateIndexStatus('', false);
        }
    }

    showDuplicateIndexInitializing(params = null) {
        this.duplicateIndexNotReady = true;
        if (params && JSON.stringify(params) !== this.lastAcceptedKey) this.setResultsVisible(false);
        this.renderDuplicateIndexStatus('Preparing duplicate results. Refresh will retry automatically.', false);
        this.duplicateRetryTimer = setTimeout(() => {
            this.duplicateRetryTimer = null;
            if (this.filter === 'duplicates' && this.duplicateIndexNotReady) this.loadData();
        }, 30000);
    }

    clearDuplicateRetry() {
        if (this.duplicateRetryTimer) {
            clearTimeout(this.duplicateRetryTimer);
            this.duplicateRetryTimer = null;
        }
    }

    dispose() {
        this.clearDuplicateRetry();
        if (this.resizeHandler) window.removeEventListener('resize', this.resizeHandler);
    }

    setResultsVisible(visible) {
        this.resultsHidden = !visible;
        if (!visible) {
            document.querySelector('#results-tbody')?.replaceChildren();
            document.querySelector('.mobile-results')?.replaceChildren();
            const pagination = document.querySelector('.pagination');
            if (pagination) pagination.replaceChildren();
            this.selectedFiles.clear();
            this.lastClickedCheckbox = null;
            const selectAll = document.querySelector('#select-all');
            if (selectAll) selectAll.checked = false;
            this.updateSelectionUI();
        }
        for (const selector of ['.table-container', '.mobile-results', '.pagination']) {
            const element = document.querySelector(selector);
            if (element) element.style.display = visible ? '' : 'none';
        }
    }

    renderDuplicateIndexStatus(message, stale) {
        const status = document.querySelector('#duplicate-index-status');
        if (!status) return;
        status.textContent = message;
        status.hidden = !message;
        status.classList.toggle('is-stale', Boolean(stale && message));
    }

    createEmptyState() {
        const wrapper = document.createElement('div');
        wrapper.className = 'results-empty-state';
        const hasFilters = this.filter !== 'all' || Boolean(this.searchQuery && this.searchQuery.trim()) || Boolean(this.pathFilter);
        const msg = document.createElement('p');
        msg.textContent = hasFilters
            ? 'No files match the active filters.'
            : 'No scanned files yet. Start a scan to inspect your media library.';
        wrapper.appendChild(msg);
        if (hasFilters) {
            const resetBtn = document.createElement('button');
            resetBtn.type = 'button';
            resetBtn.className = 'btn btn-secondary btn-sm';
            resetBtn.textContent = 'Reset filters';
            resetBtn.addEventListener('click', () => this.resetAllFilters());
            wrapper.appendChild(resetBtn);
        }
        return wrapper;
    }

    renderTable(data) {
        const isMobile = window.innerWidth <= 768;

        if (isMobile) {
            document.querySelector('#results-tbody')?.replaceChildren();
            this.renderMobileCards(data);
        } else {
            document.querySelector('.mobile-results')?.replaceChildren();
            const tbody = document.querySelector('#results-tbody');
            if (!tbody) return;

            if (data.results.length === 0) {
                const emptyRow = document.createElement('tr');
                const emptyCell = document.createElement('td');
                emptyCell.colSpan = 9;
                emptyCell.appendChild(this.createEmptyState());
                emptyRow.appendChild(emptyCell);
                tbody.replaceChildren(emptyRow);
                return;
            }

            tbody.replaceChildren(...data.results.map(file => this.renderRow(file)));

            tbody.querySelectorAll('.file-checkbox').forEach(cb => {
                cb.addEventListener('click', (e) => {
                    this.handleCheckboxClick(e, data.results);
                });
            });
        }
    }

    renderMobileCards(data) {
        let container = document.querySelector('.mobile-results');
        if (!container) {
            const tableContainer = document.querySelector('.table-container');
            if (!tableContainer) return;

            const mobileContainer = document.createElement('div');
            mobileContainer.className = 'mobile-results';
            tableContainer.parentNode.insertBefore(mobileContainer, tableContainer.nextSibling);
            container = mobileContainer;
        }

        if (data.results.length === 0) {
            container.replaceChildren(this.createEmptyState());
            return;
        }

        container.replaceChildren(...data.results.map(file => this.renderMobileCard(file)));

        container.querySelectorAll('.file-checkbox').forEach(cb => {
            cb.addEventListener('click', (e) => {
                this.handleCheckboxClick(e, data.results);
            });
        });
    }

    renderMobileCard(file) {
        const card = document.createElement('div');
        card.className = `result-card${this.selectedFiles.has(file.id) ? ' is-selected' : ''}`;

        const header = document.createElement('div');
        header.className = 'result-card-header';
        const status = document.createElement('span');
        const verdict = fileStatus(file);
        status.className = `badge badge-${verdict.cls}`;
        status.textContent = verdict.text;
        header.append(status, this.createFileCheckbox(file));

        const path = document.createElement('div');
        path.className = 'file-path';
        path.textContent = file.file_path;
        path.title = file.file_path;
        if (file.duplicate_group_size > 1) path.appendChild(this.createDuplicateLabel(file));

        const info = document.createElement('div');
        info.className = 'file-info';
        const metaParts = [this.formatFileSize(file.file_size), file.file_type || 'Unknown', file.scan_tool || 'N/A'];
        metaParts.forEach((value, idx) => {
            if (idx > 0) {
                const dot = document.createElement('span');
                dot.className = 'card-meta-dot';
                dot.setAttribute('aria-hidden', 'true');
                info.appendChild(dot);
            }
            const span = document.createElement('span');
            span.textContent = value;
            info.appendChild(span);
        });

        card.append(header, path, info);

        const detailText = fileDetails(file);
        if (detailText) {
            const snippet = document.createElement('div');
            snippet.className = 'card-detail-snippet';
            const snippetText = document.createElement('span');
            snippetText.className = 'card-detail-text';
            snippetText.textContent = detailText;
            snippet.appendChild(snippetText);
            card.appendChild(snippet);
        }

        const timeEl = document.createElement('div');
        timeEl.className = 'card-meta-time';
        let timeLabel = `Scanned ${this.formatDate(file.scan_date)}`;
        if (file.last_integrity_check_date) {
            timeLabel += ` | Checked ${this.formatDate(file.last_integrity_check_date)}`;
        }
        timeEl.textContent = timeLabel;
        card.append(timeEl, this.createFileActions(file, false));
        return card;
    }

    renderRow(file) {
        const row = document.createElement('tr');
        if (this.selectedFiles.has(file.id)) row.classList.add('is-selected');
        const verdict = fileStatus(file);
        const status = document.createElement('span');
        status.className = `badge badge-${verdict.cls}`;
        status.textContent = verdict.text;
        const values = [this.createFileCheckbox(file), status, file.file_path, this.formatFileSize(file.file_size), file.file_type || 'N/A', file.scan_tool || 'N/A', fileDetails(file) || 'N/A', this.formatDate(file.scan_date)];
        values.forEach((value, index) => {
            const cell = document.createElement('td');
            if (value instanceof Element) cell.appendChild(value);
            else {
                cell.textContent = value;
                if (index === 2) { cell.title = value; cell.className = 'file-path-cell'; }
                else if (index === 3) { cell.className = 'num-cell'; }
                else if (index === 4) { cell.className = 'mime-cell'; cell.title = value; }
                else if (index === 6) { cell.title = value; cell.className = 'text-truncate'; }
                else if (index === 7) { cell.className = 'date-cell'; }
            }
            row.appendChild(cell);
        });
        if (file.duplicate_group_size > 1) row.children[2].appendChild(this.createDuplicateLabel(file));
        const actions = document.createElement('td');
        actions.appendChild(this.createFileActions(file, true));
        row.appendChild(actions);
        return row;
    }

    createDuplicateLabel(file) {
        const label = document.createElement('span');
        label.className = 'duplicate-label';
        label.textContent = `${file.duplicate_group_size} files: ${file.duplicate_mode === 'name' ? 'same filename candidates' : 'same recorded content'}`;
        return label;
    }

    createFileCheckbox(file) {
        const control = document.createElement('label');
        control.className = 'file-checkbox-control';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox'; checkbox.className = 'file-checkbox'; checkbox.value = file.id;
        checkbox.checked = this.selectedFiles.has(file.id);
        checkbox.setAttribute('aria-label', `Select ${file.file_path}`);
        control.appendChild(checkbox);
        return control;
    }

    appendFileDetails(container, file) {
        const add = (label, value) => {
            const labelElement = document.createElement('span'); labelElement.className = 'label'; labelElement.textContent = label;
            const valueElement = document.createElement('span'); valueElement.className = 'value'; valueElement.textContent = value;
            container.append(labelElement, valueElement);
        };
        add('Tool:', file.scan_tool || 'N/A'); add('Scanned:', this.formatDate(file.scan_date));
        if (file.last_integrity_check_date) add('Last Integrity Check:', this.formatDate(file.last_integrity_check_date));
        if (fileDetails(file)) add('Details:', fileDetails(file));
    }

    createFileActions(file, compact) {
        const actions = document.createElement('div');
        actions.className = 'action-buttons';
        const id = Number(file.id);
        const verdict = fileStatus(file);
        const isAlreadyHealthy = verdict.cls === 'success';

        const make = (text, icon, handler, variant = 'btn-secondary', extraClass = '') => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = `btn ${compact ? 'btn-sm ' : ''}${variant}${extraClass ? ' ' + extraClass : ''}`;
            button.title = text;
            button.setAttribute('aria-label', text);
            button.innerHTML = `<i class="fas ${icon}" aria-hidden="true"></i>`;
            // Table rows wrap the label so compact container tiers can hide it.
            // Mobile cards keep plain text on View and icon-only secondary buttons.
            if (compact) {
                const label = document.createElement('span');
                label.className = 'btn-text';
                label.textContent = ` ${text}`;
                button.appendChild(label);
            } else if (extraClass.includes('card-action-primary')) {
                button.append(` ${text}`);
            }
            button.addEventListener('click', handler);
            return button;
        };

        actions.appendChild(make('View', 'fa-eye', () => app.viewFile(id), 'btn-primary', compact ? '' : 'card-action-primary'));

        if (fileDetails(file)) {
            actions.appendChild(make('Details', 'fa-file-alt', () => app.viewScanOutput(id), 'btn-secondary', compact ? 'btn-icon-compact' : 'card-action-icon'));
        }
        if (!isAlreadyHealthy) {
            actions.appendChild(make('Mark Good', 'fa-check', () => app.markFileAsGood(id), 'btn-secondary', compact ? 'btn-icon-compact' : 'card-action-icon'));
        }
        actions.appendChild(make('Download', 'fa-download', () => app.downloadFile(id), 'btn-secondary', compact ? 'btn-icon-only' : 'card-action-icon'));

        const dropdown = document.createElement('div');
        dropdown.className = 'action-dropdown';
        const menu = document.createElement('ul');
        menu.className = 'dropdown-menu align-end';
        menu.setAttribute('role', 'menu');
        menu.style.display = 'none';
        menu.id = `file-action-menu-${id}-${compact ? 'table' : 'mobile'}`;
        const toggle = make('Actions', 'fa-ellipsis-h', (event) => app.toggleActionDropdown(event, menu.id), 'btn-secondary', compact ? 'btn-icon-only' : 'card-action-icon');
        toggle.setAttribute('aria-haspopup', 'menu');
        toggle.setAttribute('aria-expanded', 'false');

        const menuItems = [
            ['Rescan', 'fa-sync', () => app.rescanFile(id)],
            ['Cleanup', 'fa-search', () => app.orphanCheckFile(id)],
            ['Integrity Check', 'fa-shield-alt', () => app.changeCheckFile(id)]
        ];
        if (isAlreadyHealthy) {
            menuItems.push(['Mark Good', 'fa-check', () => app.markFileAsGood(id)]);
        }
        menuItems.forEach(([text, icon, handler]) => {
            const item = document.createElement('li');
            item.setAttribute('role', 'none');
            const action = document.createElement('a');
            action.href = '#';
            action.className = 'dropdown-item';
            action.setAttribute('role', 'menuitem');
            action.innerHTML = `<i class="fas ${icon}" aria-hidden="true"></i>`;
            action.append(` ${text}`);
            action.addEventListener('click', (event) => {
                event.preventDefault();
                app.closeAllDropdowns();
                handler();
            });
            item.appendChild(action);
            menu.appendChild(item);
        });
        if (file.bitrot_suspected) {
            const item = document.createElement('li');
            item.setAttribute('role', 'none');
            const action = document.createElement('a');
            action.href = '#';
            action.className = 'dropdown-item';
            action.setAttribute('role', 'menuitem');
            action.textContent = 'Accept Current State';
            action.addEventListener('click', (event) => {
                event.preventDefault();
                app.closeAllDropdowns();
                app.acceptBitrot(id);
            });
            item.appendChild(action);
            menu.appendChild(item);
        }
        dropdown.append(toggle, menu);
        actions.appendChild(dropdown);
        return actions;
    }

    updatePagination(data) {
        const paginationEl = document.querySelector('.pagination');
        if (!paginationEl) return;

        if (this.itemsPerPage === -1) {
            paginationEl.innerHTML = '';
            return;
        }

        const totalPages = Math.ceil((data.total || 0) / this.itemsPerPage);
        if (totalPages === 0) {
            paginationEl.innerHTML =
                '<li class="page-item disabled"><a class="page-link" href="#" data-page="prev" aria-disabled="true" tabindex="-1">Previous</a></li>' +
                '<li class="page-item disabled"><a class="page-link" href="#" data-page="next" aria-disabled="true" tabindex="-1">Next</a></li>';
            return;
        }

        const currentPage = Math.min(Math.max(1, this.currentPage), totalPages);
        let html = '';

        const prevDisabled = currentPage <= 1;
        html += `<li class="page-item ${prevDisabled ? 'disabled' : ''}">
            <a class="page-link" href="#" data-page="prev"${prevDisabled ? ' aria-disabled="true" tabindex="-1"' : ''}>Previous</a>
        </li>`;

        const isMobile = window.innerWidth <= 768;

        if (isMobile && totalPages > 5) {
            const pages = new Set([1, currentPage, totalPages]);
            const pageArray = Array.from(pages).sort((a, b) => a - b);

            let lastPage = 0;
            for (const page of pageArray) {
                if (page - lastPage > 1) {
                    html += '<li class="page-item disabled ellipsis"><span class="page-link">...</span></li>';
                }
                html += `<li class="page-item ${page === currentPage ? 'active' : ''}">
                    <a class="page-link" href="#" data-page="${page}"${page === currentPage ? ' aria-current="page"' : ''}>${page}</a>
                </li>`;
                lastPage = page;
            }
        } else {
            const pageRange = isMobile ? 1 : 2;
            const startPage = Math.max(1, currentPage - pageRange);
            const endPage = Math.min(totalPages, currentPage + pageRange);

            if (startPage > 1) {
                html += '<li class="page-item"><a class="page-link" href="#" data-page="1">1</a></li>';
                if (startPage > 2) {
                    html += '<li class="page-item disabled ellipsis"><span class="page-link">...</span></li>';
                }
            }

            for (let i = startPage; i <= endPage; i++) {
                html += `<li class="page-item ${i === currentPage ? 'active' : ''}">
                    <a class="page-link" href="#" data-page="${i}"${i === currentPage ? ' aria-current="page"' : ''}>${i}</a>
                </li>`;
            }

            if (endPage < totalPages) {
                if (endPage < totalPages - 1) {
                    html += '<li class="page-item disabled ellipsis"><span class="page-link">...</span></li>';
                }
                html += `<li class="page-item"><a class="page-link" href="#" data-page="${totalPages}">${totalPages.toLocaleString()}</a></li>`;
            }
        }

        const nextDisabled = currentPage >= totalPages;
        html += `<li class="page-item ${nextDisabled ? 'disabled' : ''}">
            <a class="page-link" href="#" data-page="next"${nextDisabled ? ' aria-disabled="true" tabindex="-1"' : ''}>Next</a>
        </li>`;

        paginationEl.innerHTML = html;

        paginationEl.querySelectorAll('[data-page]').forEach(link => {
            link.addEventListener('click', (e) => {
                e.preventDefault();
                if (link.getAttribute('aria-disabled') === 'true') return;
                const page = e.currentTarget.dataset.page;
                if (page === 'prev' && this.currentPage > 1) {
                    this.currentPage--;
                    this.loadData();
                } else if (page === 'next' && this.currentPage < totalPages) {
                    this.currentPage++;
                    this.loadData();
                } else if (!isNaN(page)) {
                    this.currentPage = parseInt(page);
                    this.loadData();
                }
            });
        });
    }

    handleCheckboxClick(event, allFiles) {
        const checkbox = event.target;
        const fileId = parseInt(checkbox.value);

        // If shift key is pressed and we have a last clicked checkbox, select range
        if (event.shiftKey && this.lastClickedCheckbox !== null) {
            // Get all checkboxes currently in the DOM
            const activeContainer = window.innerWidth <= 768
                ? document.querySelector('.mobile-results')
                : document.querySelector('.table-container');
            const allCheckboxes = activeContainer
                ? Array.from(activeContainer.querySelectorAll('.file-checkbox'))
                : [];

            // Find indices of current and last clicked checkboxes
            const currentIndex = allCheckboxes.findIndex(cb => parseInt(cb.value) === fileId);
            const lastIndex = allCheckboxes.findIndex(cb => parseInt(cb.value) === this.lastClickedCheckbox);

            if (currentIndex !== -1 && lastIndex !== -1) {
                // Determine the range
                const startIndex = Math.min(currentIndex, lastIndex);
                const endIndex = Math.max(currentIndex, lastIndex);

                // Select all checkboxes in the range
                const shouldCheck = checkbox.checked;
                for (let i = startIndex; i <= endIndex; i++) {
                    const cb = allCheckboxes[i];
                    cb.checked = shouldCheck;
                    const id = parseInt(cb.value);
                    if (shouldCheck) {
                        this.selectedFiles.add(id);
                    } else {
                        this.selectedFiles.delete(id);
                    }
                    const item = cb.closest('tr, .result-card');
                    if (item) item.classList.toggle('is-selected', shouldCheck);
                }
            }
        } else {
            if (checkbox.checked) {
                this.selectedFiles.add(fileId);
            } else {
                this.selectedFiles.delete(fileId);
            }
            const item = checkbox.closest('tr, .result-card');
            if (item) item.classList.toggle('is-selected', checkbox.checked);
        }

        // Update last clicked checkbox
        this.lastClickedCheckbox = fileId;

        // Update UI
        this.updateSelectionUI();
    }

    updateSelectionUI() {
        const count = this.selectedFiles.size;
        const selectionInfo = document.querySelector('.selection-info');
        if (selectionInfo) {
            selectionInfo.textContent = count > 0 ? `${count} files selected` : '';
        }

        // Enable/disable bulk action buttons
        const buttons = ['#mark-good-btn', '#deep-scan-btn', '#rescan-btn', '#download-btn', '#bulk-action-btn'];
        buttons.forEach(selector => {
            const btn = document.querySelector(selector);
            if (btn) {
                btn.disabled = count === 0;
            }
        });
    }

    formatFileSize(bytes) {
        const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
        if (bytes === 0) return '0 B';
        const i = Math.floor(Math.log(bytes) / Math.log(1024));
        return Math.round(bytes / Math.pow(1024, i) * 100) / 100 + ' ' + sizes[i];
    }

    formatDate(dateString) {
        if (!dateString) return 'N/A';
        
        // The backend sends datetime in the server's configured timezone WITHOUT timezone info
        // e.g., "2025-08-31T04:25:50" which is already in the server's timezone
        // We need to display it AS-IS without any timezone conversion
        
        // Parse the date components manually to avoid timezone interpretation
        const match = dateString.match(/(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/);
        if (!match) return 'Invalid Date';
        
        const [_, year, month, day, hour, minute, second] = match;
        
        // Format month name
        const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 
                           'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const monthName = monthNames[parseInt(month) - 1];
        
        // Return formatted string without any timezone conversion
        return `${monthName} ${parseInt(day)}, ${year} ${hour}:${minute}:${second}`;
    }

    escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }
}

// Initialize app
// Log Viewer
class LogViewer {
    static MAX_LOGS = 2000;

    constructor(apiClient) {
        this.api = apiClient;
        this.page = 1;
        this.perPage = 200;
        this.logs = [];
        this.autoRefreshInterval = null;
        this.lastTimestamp = null;
        this.initialized = false;
    }

    init() {
        if (this.initialized) {
            this.loadLogs();
            this.startAutoRefresh();
            return;
        }
        this.initialized = true;

        // Bind filter change events
        ['log-type-filter', 'log-run-filter', 'log-level-filter', 'log-time-filter'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.addEventListener('change', () => { this.page = 1; this.logs = []; this.loadLogs(); });
        });

        // When job type changes, reload the runs dropdown
        const typeFilter = document.getElementById('log-type-filter');
        if (typeFilter) typeFilter.addEventListener('change', () => this.loadRuns());

        // Search with debounce
        const searchInput = document.getElementById('log-search-input');
        if (searchInput) {
            let timeout;
            searchInput.addEventListener('input', () => {
                clearTimeout(timeout);
                timeout = setTimeout(() => { this.page = 1; this.logs = []; this.loadLogs(); }, 300);
            });
        }

        // Auto-refresh toggle
        const autoRefresh = document.getElementById('log-auto-refresh');
        if (autoRefresh) {
            autoRefresh.addEventListener('change', (e) => {
                if (e.target.checked) this.startAutoRefresh();
                else this.stopAutoRefresh();
            });
        }

        // Event delegation for traceback expand/collapse (click + keyboard)
        const tbody = document.getElementById('logs-tbody');
        if (tbody) {
            const toggleTraceback = (row) => {
                const tbRow = row.nextElementSibling;
                if (tbRow && tbRow.classList.contains('log-traceback-row')) {
                    const opening = tbRow.style.display === 'none';
                    tbRow.style.display = opening ? 'table-row' : 'none';
                    row.classList.toggle('is-expanded', opening);
                    row.setAttribute('aria-expanded', String(opening));
                }
            };
            tbody.addEventListener('click', (e) => {
                const row = e.target.closest('.log-row-expandable');
                if (row) toggleTraceback(row);
            });
            tbody.addEventListener('keydown', (e) => {
                if (e.key !== 'Enter' && e.key !== ' ') return;
                const row = e.target.closest('.log-row-expandable');
                if (!row) return;
                e.preventDefault();
                toggleTraceback(row);
            });
        }

        this.loadRuns();
        this.loadLogs();
        this.startAutoRefresh();
    }

    getFilterParams() {
        const params = {};
        const scanId = document.getElementById('log-run-filter')?.value;
        if (scanId) params.scan_id = scanId;

        const level = document.getElementById('log-level-filter')?.value;
        if (level) params.level = level;

        const search = document.getElementById('log-search-input')?.value?.trim();
        if (search) params.search = search;

        const timeRange = document.getElementById('log-time-filter')?.value;
        if (timeRange) {
            const now = new Date();
            let start;
            switch (timeRange) {
                case '1h': start = new Date(now - 3600000); break;
                case '6h': start = new Date(now - 6 * 3600000); break;
                case '24h': start = new Date(now - 24 * 3600000); break;
                case '7d': start = new Date(now - 7 * 86400000); break;
                case '30d': start = new Date(now - 30 * 86400000); break;
            }
            if (start) params.start_time = start.toISOString();
        }

        return params;
    }

    async loadLogs() {
        try {
            const params = { ...this.getFilterParams(), page: this.page, per_page: this.perPage };
            const qs = new URLSearchParams(params).toString();
            const response = await fetch(`/api/logs?${qs}`);
            const data = await response.json();

            if (this.page === 1) {
                this.logs = data.logs || [];
            } else {
                this.logs = this.logs.concat(data.logs || []).slice(0, LogViewer.MAX_LOGS);
            }

            this.renderLogs();

            // Update count and load-more button
            const countEl = document.getElementById('logs-count');
            if (countEl) countEl.textContent = `Showing ${this.logs.length} of ${data.total} entries`;

            const loadMoreBtn = document.getElementById('logs-load-more');
            if (loadMoreBtn) loadMoreBtn.style.display = data.has_more ? 'inline-block' : 'none';

            // Track last timestamp for polling
            if (this.logs.length > 0) {
                this.lastTimestamp = this.logs[0].timestamp;
            }
        } catch (e) {
            // Silently fail
        }
    }

    async loadMore() {
        this.page++;
        await this.loadLogs();
    }

    async poll() {
        if (!this.lastTimestamp) return;
        // Skip polling when modal is not visible
        const modal = document.getElementById('logs-modal');
        if (!modal || modal.style.display === 'none' || modal.style.display === '') return;

        try {
            const params = { ...this.getFilterParams(), since: this.lastTimestamp };
            const qs = new URLSearchParams(params).toString();
            const response = await fetch(`/api/logs?${qs}`);
            const data = await response.json();

            if (data.logs && data.logs.length > 0) {
                // Prepend new entries and cap at MAX_LOGS
                this.logs = data.logs.concat(this.logs).slice(0, LogViewer.MAX_LOGS);
                this.lastTimestamp = data.logs[0].timestamp;

                // Incremental DOM prepend instead of full rebuild
                const tbody = document.getElementById('logs-tbody');
                if (tbody) {
                    // Remove empty state row if present
                    const emptyRow = tbody.querySelector('.log-table-empty');
                    if (emptyRow) emptyRow.parentElement.remove();

                    const fragment = document.createDocumentFragment();
                    data.logs.forEach(log => this._buildLogRow(log, fragment));
                    tbody.insertBefore(fragment, tbody.firstChild);

                    // Trim excess rows from the end
                    while (tbody.children.length > LogViewer.MAX_LOGS * 2) {
                        tbody.removeChild(tbody.lastChild);
                    }
                }

                const countEl = document.getElementById('logs-count');
                if (countEl) countEl.textContent = `Showing ${this.logs.length} entries`;

                // Preserve scroll position when user is reading older entries
                const container = document.getElementById('logs-table-container');
                if (container && container.scrollTop <= 40) container.scrollTop = 0;
            }
        } catch (e) {
            // Silently fail
        }
    }

    startAutoRefresh() {
        this.stopAutoRefresh();
        const autoRefresh = document.getElementById('log-auto-refresh');
        if (autoRefresh && !autoRefresh.checked) return;

        this.autoRefreshInterval = setInterval(() => {
            // Pause polling when tab is hidden
            if (!document.hidden) this.poll();
        }, 3000);
    }

    stopAutoRefresh() {
        if (this.autoRefreshInterval) {
            clearInterval(this.autoRefreshInterval);
            this.autoRefreshInterval = null;
        }
    }

    async loadRuns() {
        try {
            const scanType = document.getElementById('log-type-filter')?.value || '';
            const params = scanType ? `?scan_type=${scanType}` : '';
            const response = await fetch(`/api/logs/runs${params}`);
            const data = await response.json();

            const select = document.getElementById('log-run-filter');
            if (!select) return;

            // Preserve current selection
            const current = select.value;

            // Clear and rebuild options using DOM methods (safe from XSS)
            while (select.options.length > 0) select.remove(0);
            const defaultOpt = document.createElement('option');
            defaultOpt.value = '';
            defaultOpt.textContent = 'All Runs';
            select.appendChild(defaultOpt);

            (data.runs || []).forEach(run => {
                const opt = document.createElement('option');
                opt.value = run.scan_id;
                const date = run.start_time ? new Date(run.start_time).toLocaleString() : 'Unknown';
                opt.textContent = `${run.scan_id === 'system' ? 'System' : run.scan_id.substring(0, 12)} (${date}) [${run.log_count}]`;
                if (run.scan_id === current) opt.selected = true;
                select.appendChild(opt);
            });
        } catch (e) {
            // Silently fail
        }
    }

    renderLogs() {
        const tbody = document.getElementById('logs-tbody');
        if (!tbody) return;

        // Build log table rows using safe DOM methods
        tbody.textContent = ''; // Clear existing content safely

        if (this.logs.length === 0) {
            const emptyRow = document.createElement('tr');
            const emptyTd = document.createElement('td');
            emptyTd.colSpan = 4;
            emptyTd.className = 'log-table-empty';
            emptyTd.textContent = 'No log entries match the current filters';
            emptyRow.appendChild(emptyTd);
            tbody.appendChild(emptyRow);
            return;
        }

        this.logs.forEach(log => this._buildLogRow(log, tbody));
    }

    _buildLogRow(log, container) {
        const levelClass = this.getLevelClass(log.level);
        const ts = log.timestamp ? new Date(log.timestamp).toLocaleTimeString() : '';
        const loggerShort = (log.logger_name || '').split('.').slice(-2).join('.');

        const row = document.createElement('tr');
        row.className = `log-row ${levelClass} ${log.traceback ? 'log-row-expandable' : ''}`;
        if (log.traceback) {
            row.tabIndex = 0;
            row.setAttribute('role', 'button');
            row.setAttribute('aria-expanded', 'false');
        }

        const tdTime = document.createElement('td');
        tdTime.className = 'log-time';
        tdTime.textContent = ts;
        row.appendChild(tdTime);

        const tdLevel = document.createElement('td');
        const levelBadge = document.createElement('span');
        levelBadge.className = `log-level-badge ${levelClass}`;
        levelBadge.textContent = log.level;
        tdLevel.appendChild(levelBadge);
        row.appendChild(tdLevel);

        const tdLogger = document.createElement('td');
        tdLogger.className = 'log-logger';
        tdLogger.title = log.logger_name || '';
        tdLogger.textContent = loggerShort;
        row.appendChild(tdLogger);

        const tdMessage = document.createElement('td');
        tdMessage.className = 'log-message';
        tdMessage.textContent = log.message || '';
        row.appendChild(tdMessage);

        container.appendChild(row);

        if (log.traceback) {
            const tbRow = document.createElement('tr');
            tbRow.className = 'log-traceback-row';
            tbRow.style.display = 'none';
            const tbTd = document.createElement('td');
            tbTd.colSpan = 4;
            const pre = document.createElement('pre');
            pre.className = 'log-traceback';
            pre.textContent = log.traceback;
            tbTd.appendChild(pre);
            tbRow.appendChild(tbTd);
            container.appendChild(tbRow);
        }
    }

    getLevelClass(level) {
        switch (level) {
            case 'DEBUG': return 'log-debug';
            case 'INFO': return 'log-info';
            case 'WARNING': return 'log-warning';
            case 'ERROR': return 'log-error';
            case 'CRITICAL': return 'log-critical';
            default: return '';
        }
    }

    downloadLogs() {
        const params = this.getFilterParams();
        const qs = new URLSearchParams(params).toString();
        window.location.href = `/api/logs/download?${qs}`;
    }
}


class PixelProbeApp {
    constructor() {
        this.api = new APIClient();
        this.theme = new ThemeManager();
        this.sidebar = new SidebarManager();
        this.stats = new StatsDashboard(this.api);
        this.progress = new ProgressManager(this.api, this);
        this.table = new TableManager(this.api);
        this.logViewer = new LogViewer(this.api);
        this._openModals = [];
        this._modalMeta = new WeakMap();
    }

    escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }
    
    formatScanType(type) {
        const types = {
            'normal': 'Normal Scan',
            'orphan': 'Cleanup',
            'file_changes': 'Integrity Scan'
        };
        return types[type] || type;
    }
    
    handleVideoError(fileId) {
        const video = document.getElementById(`video-player-${fileId}`);
        const errorDiv = document.getElementById(`video-error-${fileId}`);
        
        if (video) {
            // Log detailed error information
            
            video.style.display = 'none';
        }
        
        if (errorDiv) {
            errorDiv.style.display = 'block';
        }
    }

    async init() {
        this.stats.init().catch(error => this.stats.renderRefreshStatus(error));
        this.table.init().catch(() => {});
        this.loadScanPaths();
        this.detectOngoingOperations();
    }

    async detectOngoingOperations() {
        try {
            const scanStatus = await this.api.getScanStatus();
            if (scanStatus.is_scanning || scanStatus.is_running || 
                (scanStatus.phase === 'scanning' && scanStatus.current > 0)) {
                this.progress.operationType = 'scan';
                this.progress.startMonitoring('scan');
                return;
            }

            const cleanupStatus = await this.api.getCleanupStatus();
            if (cleanupStatus.is_running) {
                this.progress.operationType = 'cleanup';
                this.progress.startedHere = false;
                this.progress.startMonitoring('cleanup');
                return;
            }

            const fileChangesStatus = await this.api.getFileChangesStatus();
            if (fileChangesStatus.is_running) {
                this.progress.operationType = 'file-changes';
                this.progress.startMonitoring('file-changes');
                return;
            }
        } catch (error) {
        }
        this.startBackgroundScanDetection();
    }

    startBackgroundScanDetection() {
        // Check every 30 seconds for any running operations
        // This catches scheduled scans that start after page load
        this.scanDetectionInterval = setInterval(async () => {
            // Skip if already monitoring an operation
            if (this.progress.checkInterval) {
                return;
            }

            try {
                // Check for any running operations
                const scanStatus = await this.api.getScanStatus();
                if (scanStatus.is_scanning) {
                    this.progress.operationType = 'scan';
                    this.progress.startMonitoring('scan');
                    return;
                }

                const cleanupStatus = await this.api.getCleanupStatus();
                if (cleanupStatus.is_running) {
                    this.progress.operationType = 'cleanup';
                    this.progress.startedHere = false;
                    this.progress.startMonitoring('cleanup');
                    return;
                }

                const fileChangesStatus = await this.api.getFileChangesStatus();
                if (fileChangesStatus.is_running) {
                    this.progress.operationType = 'file-changes';
                    this.progress.startMonitoring('file-changes');
                    return;
                }
            } catch (error) {
                // Silent fail - will retry on next interval
            }
        }, 30000); // 30 seconds
    }

    // Public methods for inline event handlers
    async startScan() {
        try {
            // Check if scan is already running
            const status = await this.api.getScanStatus();
            if (status.is_scanning) {
                this.showNotification('A scan is already in progress', 'warning');
                return;
            }
            
            await this.api.startScan();
            this.progress.operationType = 'scan';
            this.progress._scanStartedAt = Date.now();
            this.progress.startMonitoring('scan');
            this.showNotification('Scan started', 'success');
        } catch (error) {
            const detail = error && error.message ? ` (${error.message})` : '';
            this.showNotification(`Failed to start scan${detail}`, 'error');
        }
    }

    async scanPending() {
        const pendingCount = Number(
            (document.getElementById('pending-files')?.textContent || '0').replace(/[^\d]/g, '')
        );
        if (pendingCount === 0) {
            this.showNotification('No pending files to scan', 'info');
            return;
        }

        const confirmed = await this.showConfirmModal(
            'Scan Pending Files',
            `Start a scan of all ${pendingCount.toLocaleString()} pending files? This can take a long time.`,
            { confirmText: 'Start Pending Scan' }
        );
        if (!confirmed) return;

        try {
            const status = await this.api.getScanStatus();
            if (status.is_scanning) {
                this.showNotification('A scan is already in progress', 'warning');
                return;
            }

            const result = await this.api.scanPending();
            if (result.scan_id) {
                this.progress.operationType = 'scan';
                this.progress._scanStartedAt = Date.now();
                this.progress.startMonitoring('scan');
            }
            this.showNotification(result.message || 'Pending scan queued', 'success');
        } catch (error) {
            const detail = error && error.message ? ` (${error.message})` : '';
            this.showNotification(`Failed to start pending scan${detail}`, 'error');
        }
    }

    async recoverStuckScan() {
        try {
            this.showNotification('Recovering stuck scan.', 'info');
            const response = await fetch('/api/scan/recovery', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                }
            });

            if (!response.ok) {
                throw new Error(`Failed to recover scan: ${response.statusText}`);
            }

            const result = await response.json();
            this.showNotification(result.message || 'Scan recovered', 'success');

            // Reload the page to reset the UI
            setTimeout(() => {
                window.location.reload();
            }, 2000);
        } catch (error) {
            this.showNotification(error.message || 'Failed to recover scan', 'error');
        }
    }

    async cleanupOrphaned() {
        try {
            // Use custom confirmation modal for better mobile support
            const confirmed = await this.showConfirmModal(
                'Confirm Cleanup',
                'Remove database entries for files that no longer exist on disk?'
            );

            if (!confirmed) {
                return;
            }

        } catch (error) {
            return;
        }

        try {
            const result = await this.api.cleanupOrphaned();

            if (result.status === 'started') {
                this.showNotification('Cleanup started', 'info');
                // Start monitoring cleanup progress
                this.progress.operationType = 'cleanup';
                // Only a run this person started may ask them to confirm the
                // records it keeps; a scheduled one is nobody's decision here.
                this.progress.startedHere = true;
                this.progress.startMonitoring('cleanup');
                
                // Also do a manual check after 1 second to debug
                setTimeout(async () => {
                    try {
                        const status = await this.api.getCleanupStatus();
                    } catch (e) {
                    }
                }, 1000);
            } else {
                // This is the old synchronous response - still handle it
                this.showNotification(`Cleaned up ${result.deleted_count || 0} orphaned entries`, 'success');
                await this.stats.updateStats();
                await this.table.loadData();
            }
        } catch (error) {
            this.showNotification('Failed to cleanup orphaned entries', 'error');
        }
    }

    async checkFileChanges() {
        try {
            const result = await this.api.checkFileChanges();
            
            if (result.status === 'started') {
                this.showNotification('Integrity scan started', 'info');
                // Start monitoring file changes progress
                this.progress.operationType = 'file-changes';
                this.progress.startMonitoring('file-changes');
            } else {
                // This is the old synchronous response - still handle it
                const changedCount = result.changed_files?.length || 0;
                if (changedCount > 0) {
                    this.showNotification(`Found ${changedCount} files with changes`, 'info');
                } else {
                    this.showNotification('No integrity issues detected', 'success');
                }
            }
        } catch (error) {
            this.showNotification('Failed to perform integrity check', 'error');
        }
    }

    async viewFile(fileId) {
        try {
            const response = await fetch(`/api/scan-results/${fileId}`);
            if (response.ok) {
                const file = await response.json();
                await this.showMediaViewerModal(file);
            }
        } catch (error) {
            this.showNotification('Failed to load file', 'error');
        }
    }

    async showMediaViewerModal(file) {
        const modal = document.querySelector('#media-viewer-modal');
        if (!modal) return;
        
        const modalBody = modal.querySelector('.modal-body');
        const modalTitle = modal.querySelector('.modal-title');
        
        modalTitle.textContent = file.file_path.split('/').pop();
        const modalContent = modal.querySelector('.modal-content');
        let downloadWrap = modal.querySelector('.media-viewer-footer');
        if (!downloadWrap) {
            downloadWrap = document.createElement('div');
            downloadWrap.className = 'media-viewer-footer';
            modalContent.appendChild(downloadWrap);
        }
        const metaSpan = document.createElement('span');
        metaSpan.className = 'media-viewer-meta';
        const metaParts = [];
        if (Number.isFinite(file.file_size) && this.table && typeof this.table.formatFileSize === 'function') {
            metaParts.push(this.table.formatFileSize(file.file_size));
        }
        if (file.file_type) metaParts.push(file.file_type);
        metaSpan.textContent = metaParts.join(' | ');
        const download = document.createElement('a');
        download.href = `/api/download/${encodeURIComponent(file.id)}`;
        download.className = 'btn btn-primary btn-sm';
        download.download = '';
        download.textContent = 'Download';
        downloadWrap.replaceChildren(metaSpan, download);
        this.openModal(modal);
        const closeBtn = modal.querySelector('.modal-close');
        if (closeBtn) closeBtn.onclick = () => this.closeModal('media-viewer-modal');
        modal.onclick = (event) => {
            if (event.target === modal) this.closeModal('media-viewer-modal');
        };

        const requestId = (this.previewRequestId || 0) + 1;
        this.previewRequestId = requestId;
        const showPreviewMessage = (text) => {
            if (this.previewRequestId !== requestId) return;
            const message = document.createElement('p');
            message.className = 'media-preview-unavailable';
            message.textContent = text;
            modalBody.replaceChildren(message);
        };
        showPreviewMessage('Loading preview...');

        const previewUrl = `/api/view/${encodeURIComponent(file.id)}`;
        let response;
        try {
            response = await fetch(previewUrl, { method: 'HEAD', credentials: 'same-origin' });
        } catch (error) {
            showPreviewMessage('Preview unavailable.');
            return;
        }
        if (this.previewRequestId !== requestId) return;
        if (response.status === 401) {
            showPreviewMessage('Sign in again to preview this file.');
            return;
        }
        if (response.status === 403) {
            showPreviewMessage('You do not have permission to preview this file.');
            return;
        }
        if (response.status === 404) {
            showPreviewMessage('This file is no longer available.');
            return;
        }
        const previewType = response.headers.get('Content-Type')?.split(';', 1)[0].toLowerCase();
        const disposition = response.headers.get('Content-Disposition')?.toLowerCase() || '';
        const dispositionType = disposition.split(';', 1)[0].trim();
        if (!response.ok || dispositionType === 'attachment' || !previewType
                || !(/^(image|video|audio)\//.test(previewType))) {
            showPreviewMessage('Preview unavailable.');
            return;
        }

        const filePath = file.file_path;
        if (previewType.startsWith('image/')) {
            const image = document.createElement('img');
            image.className = 'media-preview-image';
            image.src = previewUrl;
            image.alt = filePath;
            image.addEventListener('error', () => showPreviewMessage('Preview could not be loaded.'));
            modalBody.replaceChildren(image);
        } else if (previewType.startsWith('video/')) {
            
            const wrapper = document.createElement('div');
            wrapper.className = 'media-preview';
            const video = document.createElement('video');
            video.id = `video-player-${file.id}`;
            video.className = 'video-player';
            video.controls = true;
            video.preload = 'metadata';
            video.addEventListener('loadedmetadata', () => { video.volume = 1.0; });
            video.addEventListener('error', () => {
                if (this.previewRequestId === requestId) this.handleVideoError(file.id);
            });
            const source = document.createElement('source');
            source.src = previewUrl;
            // A declared type the browser rejects (video/quicktime) skips the fetch; without it the browser sniffs the container
            if (video.canPlayType(previewType)) source.type = previewType;
            video.appendChild(source);
            video.appendChild(document.createTextNode('Your browser does not support the video tag.'));
            const error = document.createElement('div');
            error.id = `video-error-${file.id}`;
            error.className = 'media-preview-error';
            error.style.display = 'none';
            const errorText = document.createElement('p');
            errorText.textContent = 'Unable to load video inline.';
            const direct = document.createElement('a');
            direct.href = previewUrl;
            direct.target = '_blank';
            direct.rel = 'noopener noreferrer';
            direct.textContent = 'Try opening directly';
            error.append(errorText, direct);
            wrapper.append(video, error);
            modalBody.replaceChildren(wrapper);
        } else if (previewType.startsWith('audio/')) {
            const audio = document.createElement('audio');
            audio.className = 'media-preview-audio';
            audio.id = `audio-player-${file.id}`;
            audio.controls = true;
            audio.addEventListener('loadedmetadata', () => { audio.volume = 1.0; });
            const source = document.createElement('source');
            source.src = previewUrl;
            source.type = previewType;
            audio.append(source, document.createTextNode('Your browser does not support the audio element.'));
            audio.addEventListener('error', () => showPreviewMessage('Preview could not be loaded.'));
            modalBody.replaceChildren(audio);
        }
    }

    async rescanFile(fileId) {
        // Close all dropdowns first
        this.closeAllDropdowns();

        try {
            // Check if scan is already running
            const status = await this.api.getScanStatus();
            if (status.is_scanning) {
                this.showNotification('A scan is already in progress', 'warning');
                return;
            }

            // Get file path first
            const response = await fetch(`/api/scan-results/${fileId}`);
            if (response.ok) {
                const file = await response.json();
                // Use scan-file endpoint for single file rescanning
                const scanResponse = await this.api.request('/scan-file', {
                    method: 'POST',
                    body: JSON.stringify({
                        file_path: file.file_path  // Single file endpoint expects 'file_path'
                    })
                });
                this.showNotification(scanResponse.message || 'File rescan started', 'success');
                this.progress.startMonitoring();
            } else {
                throw new Error('Failed to get file info');
            }
        } catch (error) {
            this.showNotification(error.message || 'Failed to rescan file', 'error');
        }
    }

    async orphanCheckFile(fileId) {
        // Close all dropdowns first
        this.closeAllDropdowns();

        try {
            // Get file path first
            const response = await fetch(`/api/scan-results/${fileId}`);
            if (response.ok) {
                const file = await response.json();
                // Start cleanup for this file
                const orphanResponse = await fetch('/api/cleanup-orphaned', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({
                        file_paths: [file.file_path]
                    })
                });

                if (orphanResponse.ok) {
                    this.showNotification('Cleanup started for file', 'success');
                    this.progress.startedHere = false;
                    this.progress.startMonitoring('cleanup');
                } else {
                    throw new Error('Failed to start cleanup');
                }
            } else {
                throw new Error('Failed to get file info');
            }
        } catch (error) {
            this.showNotification(error.message || 'Failed to start cleanup', 'error');
        }
    }

    async changeCheckFile(fileId) {
        // Close all dropdowns first
        this.closeAllDropdowns();

        try {
            // Get file path first
            const response = await fetch(`/api/scan-results/${fileId}`);
            if (response.ok) {
                const file = await response.json();
                // Start file changes check for this file
                const changeResponse = await fetch('/api/file-changes', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({
                        file_paths: [file.file_path]
                    })
                });

                if (changeResponse.ok) {
                    this.showNotification('Integrity check started for file', 'success');
                    // Monitor as 'scan' type since we create ScanState for single file integrity checks
                    this.progress.startMonitoring('scan');
                } else {
                    throw new Error('Failed to start integrity check');
                }
            } else {
                throw new Error('Failed to get file info');
            }
        } catch (error) {
            this.showNotification(error.message || 'Failed to start integrity check', 'error');
        }
    }

    async markFileAsGood(fileId) {
        try {
            await this.api.markAsGood([fileId]);
            this.showNotification('File marked as good', 'success');
            await this.table.loadData();
            await this.stats.updateStats(); // Fix: Update stats after marking file as good
        } catch (error) {
            this.showNotification('Failed to mark file as good', 'error');
        }
    }

    async acceptBitrot(fileId) {
        const confirmed = await this.showConfirmModal(
            'Accept Current State',
            "Accept this file's current content as the new baseline? The bitrot flag will be cleared while keeping the detection record.",
            { confirmText: 'Accept Baseline' }
        );
        if (!confirmed) return;
        try {
            await this.api.acceptBitrot([fileId]);
            this.showNotification('Current state accepted as new baseline', 'success');
            await this.table.loadData();
            await this.stats.updateStats();
        } catch (error) {
            this.showNotification('Failed to accept current state', 'error');
        }
    }

    renderBitrotDetails(file) {
        if (!file.bitrot_suspected && !file.bitrot_detected_date) return '';
        let details = {};
        try { details = JSON.parse(file.bitrot_details || '{}'); } catch (e) { details = {}; }
        const esc = (v) => this.escapeHtml(String(v == null || v === '' ? 'N/A' : v));
        const rows = [
            ['Detected', file.bitrot_detected_date ? new Date(file.bitrot_detected_date).toLocaleString() : null],
            ['Baseline Hash', details.stored_hash],
            ['Current Hash', details.current_hash || file.bitrot_candidate_hash],
            ['Baseline mtime', details.stored_modified],
            ['Current mtime', details.current_modified],
            ['Baseline Size', details.stored_size],
            ['Current Size', details.current_size],
            ['Stable Checks', file.bitrot_stable_checks || 0]
        ];
        return `
            <hr>
            <h4>${file.bitrot_suspected ? 'Bitrot Suspected' : 'Past Bitrot Detection (resolved)'}</h4>
            <p>Content hash changed while the file's modification time did not - possible silent corruption. Review the file, then accept its current state or restore from backup and rescan.</p>
            <table class="bitrot-details-table">
                ${rows.map(([label, value]) => `<tr><th>${esc(label)}:</th><td>${esc(value)}</td></tr>`).join('')}
            </table>
            ${file.bitrot_suspected ? `
                <button class="btn btn-sm btn-primary" data-accept-bitrot="${Number(file.id)}">
                    <i class="fas fa-check-double"></i> Accept Current State
                </button>
            ` : ''}
        `;
    }

    async markSelectedAsGood() {
        if (this.table.selectedFiles.size === 0) {
            this.showNotification('No files selected', 'warning');
            return;
        }

        const btn = document.getElementById('mark-good-btn');
        if (btn) btn.disabled = true;
        try {
            const count = this.table.selectedFiles.size;
            await this.api.markAsGood(Array.from(this.table.selectedFiles));
            this.showNotification(`${count} files marked as good`, 'success');
            this.table.selectedFiles.clear();
            const selectAll = document.querySelector('#select-all');
            if (selectAll) selectAll.checked = false;
            this.table.updateSelectionUI();
            await this.table.loadData();
            await this.stats.updateStats();
        } catch (error) {
            this.showNotification('Failed to mark files as good', 'error');
            this.table.updateSelectionUI();
        }
    }

    showNotification(message, type = 'info') {
        const notification = document.createElement('div');
        notification.className = `notification notification-${type}`;
        notification.setAttribute('role', type === 'error' ? 'alert' : 'status');
        notification.textContent = message;
        document.body.appendChild(notification);

        setTimeout(() => notification.classList.add('show'), 10);
        setTimeout(() => {
            notification.classList.remove('show');
            setTimeout(() => notification.remove(), 300);
        }, 3000);
    }

    showConfirmModal(title, message, options = {}) {
        return new Promise((resolve) => {
            const modal = document.getElementById('confirm-modal');
            const titleEl = document.getElementById('confirm-title');
            const messageEl = document.getElementById('confirm-message');
            const okBtn = document.getElementById('confirm-ok-btn');

            if (!modal || !titleEl || !messageEl) {
                resolve(false);
                return;
            }

            if (this._confirmResolve) {
                const prev = this._confirmResolve;
                this._confirmResolve = null;
                prev(false);
            }

            titleEl.textContent = title;
            messageEl.textContent = message;
            if (okBtn) {
                okBtn.textContent = options.confirmText || 'Confirm';
                okBtn.classList.toggle('btn-danger', Boolean(options.danger));
                okBtn.classList.toggle('btn-primary', !options.danger);
            }

            this._confirmResolve = resolve;

            const closeBtn = modal.querySelector('.modal-close');
            if (closeBtn) {
                closeBtn.onclick = () => this.hideConfirmModal(false);
            }
            modal.onclick = (e) => {
                if (e.target === modal) this.hideConfirmModal(false);
            };

            this.openModal(modal, {
                nested: true,
                onClose: () => {
                    if (this._confirmResolve) {
                        const pending = this._confirmResolve;
                        this._confirmResolve = null;
                        pending(false);
                    }
                }
            });
        });
    }

    hideConfirmModal(confirmed) {
        const resolver = this._confirmResolve;
        this._confirmResolve = null;
        this.closeModal('confirm-modal');
        if (resolver) {
            resolver(Boolean(confirmed));
        }
    }

    async showSystemStats() {
        try {
            const info = await this.api.getSystemInfo();
            if (!info) throw new Error('System info unavailable');
            this.showSystemStatsModal(info);
        } catch (error) {
            this.showNotification('Failed to load system info', 'error');
        }
    }

    async showTrends() {
        try {
            const trendsData = await this.api.getTrends(30);
            if (!trendsData || !trendsData.trends) throw new Error('Trends unavailable');
            this.showTrendsModal(trendsData);
        } catch (error) {
            this.showNotification('Failed to load trends data', 'error');
        }
    }

    showSystemStatsModal(info) {
        const modal = document.querySelector('#system-stats-modal');
        if (!modal || !info) return;

        const modalBody = modal.querySelector('.modal-body');
        if (!modalBody) return;

        const esc = (value) => escapeHtml(String(value == null ? 'N/A' : value));
        const kv = (label, value, valueClass = '') =>
            `<div class="kv-row"><span class="kv-k">${esc(label)}</span><span class="kv-v${valueClass ? ' ' + valueClass : ''}">${esc(value)}</span></div>`;

        let html = '<div class="system-stats-content"><div class="stats-columns">';

        html += '<div class="stats-column">';
        if (info.database) {
            html += '<h4>Database Statistics</h4><div class="stats-section">';
            html += kv('Total Files', (info.database.total_files || 0).toLocaleString());
            html += kv('Healthy Files', (info.database.healthy_files || 0).toLocaleString(), 'text-success');
            html += kv('Corrupted Files', (info.database.corrupted_files || 0).toLocaleString(), (info.database.corrupted_files || 0) > 0 ? 'text-danger' : '');
            html += kv('Warning Files', (info.database.warning_files || 0).toLocaleString(), (info.database.warning_files || 0) > 0 ? 'text-warning' : '');
            html += kv('Error Files', (info.database.error_files || 0).toLocaleString(), (info.database.error_files || 0) > 0 ? 'text-danger' : '');
            html += '</div>';
        }
        if (info.database && info.database.performance) {
            const perf = info.database.performance;
            html += '<h4>Scan Performance</h4><div class="stats-section">';
            html += kv('Total Scans', (perf.total_scans || 0).toLocaleString());
            html += kv('Days Since Last Scan', `${perf.avg_days_since_scan ? parseFloat(perf.avg_days_since_scan).toFixed(1) : 0} days`);
            if (perf.newest_scan) html += kv('Last Scan', new Date(perf.newest_scan).toLocaleString());
            if (perf.oldest_scan) html += kv('First Scan', new Date(perf.oldest_scan).toLocaleString());
            html += '</div>';
        }
        html += '</div>';

        html += '<div class="stats-column">';
        if (info.version || info.timezone || info.current_time) {
            html += '<h4>System Information</h4><div class="stats-section">';
            if (info.version) html += kv('Version', info.version);
            if (info.timezone) html += kv('Timezone', info.timezone);
            if (info.current_time) html += kv('Current Time', new Date(info.current_time).toLocaleString());
            html += '</div>';
        }
        if (info.filesystem || info.database) {
            const totalFiles = info.filesystem?.total_files || info.database?.total_files || 0;
            const completedFiles = info.database?.completed_files || 0;
            const percentageTracked = totalFiles > 0 ? (100).toFixed(1) : (0).toFixed(1);
            const percentageChecked = totalFiles > 0 ? ((completedFiles / totalFiles) * 100).toFixed(1) : (0).toFixed(1);
            html += '<h4>File System Statistics</h4><div class="stats-section">';
            html += kv('Total Files Found', totalFiles.toLocaleString());
            html += kv('Paths Monitored', (info.filesystem?.paths_monitored || 0).toLocaleString());
            html += kv('Percentage Tracked', `${percentageTracked}%`);
            html += kv('Percentage Checked', `${percentageChecked}%`);
            html += '</div>';
        }
        if (info.features) {
            html += '<h4>Features</h4><div class="stats-section">';
            Object.entries(info.features).forEach(([key, value]) => {
                const featureName = key.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
                const badgeClass = value ? 'badge-success' : 'badge-neutral';
                html += `<div class="kv-row"><span class="kv-k">${esc(featureName)}</span><span class="badge ${badgeClass}">${value ? 'Enabled' : 'Disabled'}</span></div>`;
            });
            html += '</div>';
        }
        html += '</div>';

        if (info.monitored_paths && info.monitored_paths.length > 0) {
            html += '<div class="stats-column"><h4>Monitored Paths</h4><div class="stats-section">';
            info.monitored_paths.forEach(pathItem => {
                const count = (pathItem.file_count || 0).toLocaleString();
                const statusHtml = pathItem.exists === false
                    ? '<span class="badge badge-danger">Offline</span>'
                    : `<span class="kv-v">${esc(count)}</span>`;
                html += `<div class="kv-row"><span class="kv-k">${esc(pathItem.path)}</span>${statusHtml}</div>`;
            });
            html += '</div></div>';
        }

        html += '</div></div>';

        modalBody.innerHTML = html;
        this.openModal(modal);
    }

    formatStorage(gb) {
        // Convert GB to TB if >= 1024 GB
        const value = Number(gb);
        if (value >= 1024) {
            return `${(value / 1024).toFixed(2)} TB`;
        }
        return `${value.toFixed(2)} GB`;
    }

    renderTrendsSection(trends) {
        const esc = (v) => escapeHtml(String(v == null ? '' : v));
        const kv = (label, value) => `<div class="kv-row"><span class="kv-k">${esc(label)}</span><span class="kv-v">${esc(value)}</span></div>`;
        let html = '<div class="trends-section">';

        html += '<div class="period-tabs" role="tablist" aria-label="Trend time window">';
        const tabLabels = [['30d', '30 Days'], ['60d', '60 Days'], ['90d', '90 Days'], ['1y', '1 Year']];
        tabLabels.forEach(([period, label], idx) => {
            html += `<button type="button" class="period-tab${idx === 0 ? ' active' : ''}" role="tab" aria-selected="${idx === 0 ? 'true' : 'false'}" data-period="${period}">${label}</button>`;
        });
        html += '</div>';

        ['30d', '60d', '90d', '1y'].forEach((period, index) => {
            const periodData = trends.trends[period];
            if (!periodData) return;

            const isActive = index === 0 ? 'active' : '';
            html += `<div class="trend-content ${isActive}" role="tabpanel" data-period="${period}">`;
            html += '<div class="trends-container">';

            html += '<div class="trend-column column-1">';
            html += '<h4>Corruption Trends</h4><div class="stats-section">';
            html += kv('Corruption Rate', `${Number(periodData.corruption.corruption_rate).toFixed(2)}%`);
            html += kv('Total Scanned', Number(periodData.corruption.total_scanned).toLocaleString());
            html += kv('Corrupted Files', Number(periodData.corruption.corrupted).toLocaleString());
            html += kv('Files with Warnings', Number(periodData.corruption.warnings).toLocaleString());
            if (periodData.corruption.top_corrupted_types && periodData.corruption.top_corrupted_types.length > 0) {
                html += '<p class="mt-1"><strong>Top Corrupted Types</strong></p><ul>';
                periodData.corruption.top_corrupted_types.slice(0, 5).forEach(item => {
                    html += `<li>${esc(item.type)}: ${Number(item.count).toLocaleString()} files</li>`;
                });
                html += '</ul>';
            }
            html += '</div>';

            html += '<h4>Scanning Performance</h4><div class="stats-section">';
            html += kv('File Types Scanned', periodData.scanning.unique_file_types);
            html += kv('Avg Scan Duration', `${Number(periodData.scanning.avg_scan_duration).toFixed(2)}s`);
            html += kv('Files per Day', Number(periodData.scanning.files_per_day).toFixed(1));
            html += '</div>';

            if (trends.summary) {
                html += '<h4>Overall Summary</h4><div class="stats-section">';
                html += kv('Total Storage', this.formatStorage(trends.summary.total_storage_gb));
                html += kv('Total Files', Number(trends.summary.total_files).toLocaleString());
                html += kv('Collection Age', `${trends.summary.collection_age_days} days`);
                html += kv('Average Growth', `${this.formatStorage(trends.summary.avg_gb_per_day)}/day`);
                html += '</div>';
            }
            html += '</div>';

            html += '<div class="trend-column storage-trends">';
            html += '<h4>Storage Trends</h4><div class="stats-section">';
            html += kv('Total Storage', this.formatStorage(periodData.storage.total_gb));
            html += kv('Growth Rate', `${this.formatStorage(periodData.storage.gb_per_day)}/day`);
            html += kv('Next 30 Days', this.formatStorage(periodData.storage.projections.next_30d_gb));
            html += kv('Next 1 Year', this.formatStorage(periodData.storage.projections.next_1y_gb));

            if (periodData.storage.by_file_type && periodData.storage.by_file_type.length > 0) {
                html += '<div class="file-types-section">';
                html += '<h4>Files by Type (All Types)</h4>';
                const chartHeight = Math.max(300, periodData.storage.by_file_type.length * 25);
                html += `<div class="chart-container" style="height: ${chartHeight}px;">`;
                html += `<canvas id="fileTypeChart-${period}"></canvas>`;
                html += '</div>';

                html += '<div class="file-types-summary">';
                html += `<p><strong>Total Types:</strong> ${periodData.storage.by_file_type.length}</p>`;
                html += `<p><strong>Largest:</strong> ${esc(periodData.storage.by_file_type[0].type)} - ${this.formatStorage(periodData.storage.by_file_type[0].total_gb)}</p>`;
                if (periodData.storage.by_file_type.length > 1) {
                    const last = periodData.storage.by_file_type[periodData.storage.by_file_type.length - 1];
                    html += `<p><strong>Smallest:</strong> ${esc(last.type)} - ${this.formatStorage(last.total_gb)}</p>`;
                }
                html += '</div>';

                html += '<div class="file-types-list"><h5>Complete Listing</h5>';
                periodData.storage.by_file_type.forEach((item, idx) => {
                    html += `<p class="file-type-item"><strong>${idx + 1}.</strong> ${esc(item.type)}: ${this.formatStorage(item.total_gb)} (${Number(item.file_count).toLocaleString()} files)</p>`;
                });
                html += '</div></div>';
            }
            html += '</div></div>';

            html += '</div></div>';
        });

        html += '</div>';
        return html;
    }

    showTrendsModal(trends) {
        const modal = document.querySelector('#trends-modal');
        if (!modal) return;

        const modalBody = modal.querySelector('.modal-body');
        if (!modalBody) return;

        this.trendsData = trends;
        modalBody.innerHTML = this.renderTrendsSection(trends);
        this.setupTrendTabs();

        this.openModal(modal, {
            onClose: () => this.destroyFileTypeCharts()
        });
        this.createFileTypeCharts(trends);
    }

    destroyFileTypeCharts() {
        if (this.fileTypeCharts) {
            Object.values(this.fileTypeCharts).forEach(chart => chart.destroy());
            this.fileTypeCharts = {};
        }
    }

    refreshOpenTrendsCharts() {
        const modal = document.querySelector('#trends-modal');
        if (modal && getComputedStyle(modal).display !== 'none' && this.trendsData) {
            this.createFileTypeCharts(this.trendsData);
        }
    }

    createFileTypeCharts(trends) {
        // Destroy existing charts if any
        if (this.fileTypeCharts) {
            Object.values(this.fileTypeCharts).forEach(chart => chart.destroy());
        }
        this.fileTypeCharts = {};

        // Axis/grid colors come from the active theme's CSS variables so the
        // chart stays readable in both light and dark mode
        const styles = getComputedStyle(document.body);
        const tickColor = styles.getPropertyValue('--text-primary').trim();
        const gridColor = styles.getPropertyValue('--border-color').trim();

        // Color palette for charts - cycle through these colors for all file types
        const baseColors = [
            '#00ff88',  // Primary green
            '#ff6b6b',  // Red
            '#4ecdc4',  // Cyan
            '#ffe66d',  // Yellow
            '#a8dadc',  // Light blue
            '#95e1d3',  // Mint
            '#f38181',  // Light red
            '#aa96da',  // Purple
            '#fcbad3',  // Pink
            '#a8e6cf'   // Light green
        ];

        // Helper function to generate colors for any number of items
        const generateColors = (count) => {
            const colors = [];
            for (let i = 0; i < count; i++) {
                colors.push(baseColors[i % baseColors.length]);
            }
            return colors;
        };

        ['30d', '60d', '90d', '1y'].forEach(period => {
            const periodData = trends.trends[period];
            if (!periodData || !periodData.storage.by_file_type) return;

            const canvas = document.getElementById(`fileTypeChart-${period}`);
            if (!canvas) return;

            const ctx = canvas.getContext('2d');
            const data = periodData.storage.by_file_type; // Use ALL file types

            const colors = generateColors(data.length);

            this.fileTypeCharts[period] = new Chart(ctx, {
                type: 'bar',
                data: {
                    labels: data.map(item => item.type),
                    datasets: [{
                        label: 'Storage (GB)',
                        data: data.map(item => Number(item.total_gb)),
                        backgroundColor: colors,
                        borderColor: colors,
                        borderWidth: 1
                    }]
                },
                options: {
                    indexAxis: 'y',  // Horizontal bar chart
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: {
                        legend: {
                            display: false
                        },
                        tooltip: {
                            callbacks: {
                                label: (context) => {
                                    const value = context.parsed.x || 0;
                                    const fileType = data[context.dataIndex];
                                    return [
                                        `Storage: ${this.formatStorage(value)}`,
                                        `Files: ${Number(fileType.file_count).toLocaleString()}`
                                    ];
                                }
                            }
                        }
                    },
                    scales: {
                        x: {
                            type: 'logarithmic',  // Logarithmic scale for better visualization
                            beginAtZero: false,
                            ticks: {
                                color: tickColor,
                                callback: (value) => this.formatStorage(value)
                            },
                            grid: {
                                color: gridColor
                            },
                            title: {
                                display: true,
                                text: 'Storage (Log Scale)',
                                color: tickColor
                            }
                        },
                        y: {
                            ticks: {
                                color: tickColor,
                                font: {
                                    size: 11
                                }
                            },
                            grid: {
                                display: false
                            }
                        }
                    }
                }
            });
        });
    }

    setupTrendTabs() {
        const tabs = document.querySelectorAll('#trends-modal .period-tab');
        const contents = document.querySelectorAll('#trends-modal .trend-content');

        tabs.forEach(tab => {
            tab.addEventListener('click', () => {
                const period = tab.dataset.period;

                tabs.forEach(t => {
                    const active = t === tab;
                    t.classList.toggle('active', active);
                    t.setAttribute('aria-selected', String(active));
                });

                contents.forEach(c => {
                    c.classList.toggle('active', c.dataset.period === period);
                });

                if (this.fileTypeCharts && this.fileTypeCharts[period] && typeof this.fileTypeCharts[period].resize === 'function') {
                    this.fileTypeCharts[period].resize();
                }
            });
        });
    }

    async showApiDocs() {
        window.location.href = '/api-docs';
    }

    async showScanReports() {
        const modal = document.querySelector('#scan-reports-modal');
        if (!modal) return;

        if (!this._scanReportFiltersBound) {
            this._scanReportFiltersBound = true;
            ['#report-type-filter', '#report-status-filter'].forEach(sel => {
                const select = document.querySelector(sel);
                if (select) select.addEventListener('change', () => this.loadScanReports(1));
            });
        }

        this.openModal(modal);
        await this.loadScanReports();
    }

    async loadScanPaths() {
        try {
            const response = await fetch('/api/scan-paths');
            const data = await response.json();
            const select = document.querySelector('#path-filter');
            if (!select || !data.paths) return;
            // Keep "All Paths" option and add paths
            const saved = this.table.pathFilter;
            data.paths.forEach(p => {
                const opt = document.createElement('option');
                opt.value = p;
                opt.textContent = p;
                if (p === saved) opt.selected = true;
                select.appendChild(opt);
            });
            // Validate saved path still exists
            if (this.table.pathFilter && !data.paths.includes(this.table.pathFilter)) {
                this.table.pathFilter = '';
                select.value = '';
                try { localStorage.removeItem('pixelprobe_path_filter'); } catch(e) {}
            }
        } catch (e) {
            // Path filter is optional; silently fail
        }
    }

    async showLogs() {
        const modal = document.querySelector('#logs-modal');
        if (!modal) return;

        this.openModal(modal, {
            onClose: () => this.logViewer.stopAutoRefresh()
        });
        this.logViewer.init();
    }

    async downloadLogs() {
        this.logViewer.downloadLogs();
    }

    async purgeLogs() {
        const filters = this.logViewer.getFilterParams();
        const purgeBody = {};
        if (filters.scan_id) purgeBody.scan_id = filters.scan_id;
        if (filters.level) purgeBody.level = filters.level;
        purgeBody.before = new Date().toISOString();

        const hasScope = Boolean(purgeBody.scan_id || purgeBody.level);
        const confirmMsg = hasScope
            ? 'Purge matching logs up to now? This cannot be undone.'
            : 'Purge all logs up to now? This cannot be undone.';

        const confirmed = await this.showConfirmModal('Purge Logs', confirmMsg, { confirmText: 'Purge', danger: true });
        if (!confirmed) return;
        try {
            const response = await fetch('/api/logs/purge', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(purgeBody)
            });
            const data = await response.json();
            if (data.error) {
                this.showNotification(data.error, 'error');
                return;
            }
            this.showNotification(`Purged ${data.deleted} log entries`, 'success');
            this.logViewer.loadLogs();
        } catch (e) {
            this.showNotification('Failed to purge logs', 'error');
        }
    }

    async viewReport(filename) {
        // Handle viewing reports - support both JSON and PDF
        if (filename.endsWith('.pdf')) {
            // Open PDF in new window/tab
            window.open(`/api/reports/${filename}`, '_blank');
        } else if (filename.endsWith('.json')) {
            // For JSON files, load and display in modal
            try {
                const response = await fetch(`/api/reports/${filename}`);
                if (!response.ok) throw new Error('Failed to load report');
                
                const data = await response.json();
                this.showReportDetails(data);
            } catch (error) {
                this.showNotification('Failed to load report', 'error');
            }
        }
    }

    showReportDetails(report) {
        const modal = document.createElement('div');
        modal.className = 'modal modal-nested';
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        modal.setAttribute('aria-labelledby', 'raw-report-details-title');
        const content = document.createElement('div');
        content.className = 'modal-content';
        const header = document.createElement('div');
        header.className = 'modal-header';
        const title = document.createElement('h3');
        title.className = 'modal-title';
        title.id = 'raw-report-details-title';
        title.textContent = 'Report Details';
        const closeButton = document.createElement('button');
        closeButton.type = 'button';
        closeButton.className = 'modal-close';
        closeButton.setAttribute('aria-label', 'Close');
        closeButton.textContent = '\u00d7';
        const body = document.createElement('div');
        body.className = 'modal-body';
        const output = document.createElement('pre');
        output.className = 'scan-output-text';
        output.textContent = JSON.stringify(report, null, 2);
        body.appendChild(output);
        header.append(title, closeButton);
        content.append(header, body);
        modal.appendChild(content);
        document.body.appendChild(modal);
        const close = () => this.closeModal(modal);
        closeButton.addEventListener('click', close);
        modal.onclick = (e) => {
            if (e.target === modal) close();
        };
        this.openModal(modal, { nested: true, removeOnClose: true });
    }

    async loadScanReports(page = 1) {
        try {
            // Clear selections when loading new reports
            this.selectedReports.clear();
            this.updateReportSelectionUI();
            const selectAllCheckbox = document.getElementById('select-all-reports');
            if (selectAllCheckbox) selectAllCheckbox.checked = false;
            
            // Get filter values
            const typeFilter = document.querySelector('#report-type-filter')?.value || 'all';
            const statusFilter = document.querySelector('#report-status-filter')?.value || 'all';
            
            // Build query params
            const params = new URLSearchParams({
                page: page,
                per_page: 100,  // Use 100 for reports instead of 20
                scan_type: typeFilter,
                status: statusFilter,
                sort_order: 'desc'
            });
            
            const response = await fetch(`/api/scan-reports?${params}`);
            if (!response.ok) throw new Error('Failed to load reports');
            
            const data = await response.json();
            
            // Update table
            const tbody = document.querySelector('#scan-reports-table tbody');
            const cardsContainer = document.querySelector('#scan-reports-cards');
            if (!tbody) return;

            tbody.innerHTML = '';
            if (cardsContainer) cardsContainer.innerHTML = '';

            if (data.reports.length === 0) {
                tbody.innerHTML = '<tr><td colspan="8" class="text-center text-muted">No reports found</td></tr>';
                if (cardsContainer) cardsContainer.innerHTML = '<div class="results-empty-state"><p>No reports found</p></div>';
                this.updateScanReportsPagination(1, 1, 0);
                return;
            }

            // Render reports in both formats
            data.reports.forEach((report) => {
                const row = document.createElement('tr');
                const scanType = report.scan_type.replace('_', ' ').replace(/\b\w/g, l => l.toUpperCase());

                let badgeVariant = 'badge-neutral';
                switch (report.status) {
                    case 'completed': badgeVariant = 'badge-success'; break;
                    case 'running': badgeVariant = 'badge-info'; break;
                    case 'error': badgeVariant = 'badge-danger'; break;
                    case 'cancelled': badgeVariant = 'badge-warning'; break;
                }

                let filesInfo = '';
                let issuesInfo = '';
                if (report.scan_type === 'cleanup') {
                    filesInfo = `${Number(report.orphaned_records_found || 0).toLocaleString()} orphaned`;
                    issuesInfo = `${Number(report.orphaned_records_deleted || 0).toLocaleString()} deleted`;
                } else if (report.scan_type === 'file_changes') {
                    filesInfo = `${Number(report.files_scanned || 0).toLocaleString()} checked`;
                    issuesInfo = `${Number(report.files_changed || 0).toLocaleString()} changed`;
                } else {
                    filesInfo = Number(report.files_scanned || 0).toLocaleString();
                    issuesInfo = `${Number(report.files_corrupted || 0).toLocaleString()} corrupted`;
                    if (report.files_with_warnings > 0) {
                        issuesInfo += `, ${Number(report.files_with_warnings).toLocaleString()} warnings`;
                    }
                }

                const reportId = String(report.report_id);
                const cell = (label, value, className = '') => {
                    const element = document.createElement('td');
                    element.dataset.label = label;
                    if (className) element.className = className;
                    element.textContent = String(value == null ? '' : value);
                    return element;
                };

                const selectCell = document.createElement('td');
                selectCell.dataset.label = 'Select';
                const checkbox = document.createElement('input');
                checkbox.type = 'checkbox';
                checkbox.dataset.reportId = reportId;
                checkbox.dataset.filename = String(report.filename || '');
                checkbox.setAttribute('aria-label', `Select report ${reportId}`);
                checkbox.addEventListener('change', () => this.toggleReportSelection(reportId, checkbox.checked));
                selectCell.appendChild(checkbox);

                row.append(selectCell, cell('Date', this.table.formatDate(report.start_time), 'date-cell'), cell('Type', scanType));
                const statusCell = cell('Status', '');
                const status = document.createElement('span');
                status.className = `badge ${badgeVariant}`;
                status.textContent = String(report.status || '');
                statusCell.replaceChildren(status);
                row.append(
                    statusCell,
                    cell('Duration', report.duration_formatted || 'N/A', 'num-cell'),
                    cell('Files', filesInfo, 'num-cell'),
                    cell('Issues', issuesInfo)
                );

                const actionsCell = cell('Actions', '');
                const actionsWrap = document.createElement('div');
                actionsWrap.className = 'report-actions-cell';
                const makeReportButton = (title, icon, variant, labelText, handler) => {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.className = `btn btn-sm ${variant}${labelText ? '' : ' btn-icon-sq'}`;
                    button.title = title;
                    button.setAttribute('aria-label', title);
                    button.innerHTML = `<i class="fas ${icon}" aria-hidden="true"></i>`;
                    if (labelText) button.append(` ${labelText}`);
                    button.addEventListener('click', handler);
                    return button;
                };
                actionsWrap.append(
                    makeReportButton('View Details', 'fa-eye', 'btn-primary', 'View', () => this.viewScanReport(reportId)),
                    makeReportButton('Export JSON', 'fa-file-code', 'btn-secondary', '', () => this.exportScanReport(reportId, 'json')),
                    makeReportButton('Export PDF', 'fa-file-pdf', 'btn-secondary', '', () => this.exportScanReport(reportId, 'pdf')),
                    makeReportButton('Delete Report', 'fa-trash', 'btn-danger', '', () => this.deleteScanReport(reportId))
                );
                actionsCell.appendChild(actionsWrap);
                row.appendChild(actionsCell);
                tbody.appendChild(row);

                // Create mobile card
                if (cardsContainer) {
                    const card = document.createElement('div');
                    card.className = 'report-card';
                    const header = document.createElement('div');
                    header.className = 'report-card-header';
                    const heading = document.createElement('h4');
                    heading.textContent = scanType;
                    const statusBadge = document.createElement('span');
                    statusBadge.className = `badge ${badgeVariant}`;
                    statusBadge.textContent = String(report.status || '');
                    header.append(heading, statusBadge);

                    const info = document.createElement('div');
                    info.className = 'report-card-info';
                    const addMeta = (k, v) => {
                        const p = document.createElement('div');
                        const strong = document.createElement('strong');
                        strong.textContent = `${k}: `;
                        p.append(strong, String(v));
                        info.appendChild(p);
                    };
                    addMeta('Started', this.table.formatDate(report.start_time));
                    addMeta('Duration', report.duration_formatted || 'N/A');
                    addMeta('Files', filesInfo);
                    addMeta('Issues', issuesInfo);

                    const footer = document.createElement('div');
                    footer.className = 'report-card-footer';
                    const view = makeReportButton('View Details', 'fa-eye', 'btn-primary report-card-primary', 'View', () => this.viewScanReport(reportId));
                    const jsonBtn = makeReportButton('Export JSON', 'fa-file-code', 'btn-secondary', 'JSON', () => this.exportScanReport(reportId, 'json'));
                    const pdfBtn = makeReportButton('Export PDF', 'fa-file-pdf', 'btn-secondary', 'PDF', () => this.exportScanReport(reportId, 'pdf'));
                    const delBtn = makeReportButton('Delete Report', 'fa-trash', 'btn-danger', '', () => this.deleteScanReport(reportId));
                    footer.append(view, jsonBtn, pdfBtn, delBtn);
                    card.append(header, info, footer);
                    cardsContainer.appendChild(card);
                }
            });

            this.updateScanReportsPagination(data.page, data.pages, data.total);
            
        } catch (error) {
            this.showNotification('Failed to load scan reports', 'error');
        }
    }

    updateScanReportsPagination(currentPage, totalPages, totalItems) {
        const paginationContainer = document.querySelector('#scan-reports-pagination');
        if (!paginationContainer) return;

        const pagination = document.createElement('div');
        pagination.className = 'pagination';

        const info = document.createElement('span');
        info.className = 'pagination-info';
        info.textContent = `Total: ${Number(totalItems || 0).toLocaleString()} reports`;
        pagination.appendChild(info);

        const buttons = document.createElement('div');
        buttons.className = 'pagination-buttons';
        const addButton = (label, page, disabled = false) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'pagination-btn';
            button.textContent = label;
            button.disabled = disabled;
            if (!disabled) {
                button.addEventListener('click', () => this.loadScanReports(page));
            }
            buttons.appendChild(button);
        };
        addButton('Previous', currentPage - 1, currentPage <= 1);
        for (let i = 1; i <= totalPages; i++) {
            if (i === currentPage) {
                const current = document.createElement('button');
                current.type = 'button';
                current.className = 'pagination-btn pagination-current';
                current.setAttribute('aria-current', 'page');
                current.textContent = String(i);
                buttons.appendChild(current);
            } else if (i === 1 || i === totalPages || (i >= currentPage - 2 && i <= currentPage + 2)) {
                addButton(String(i), i);
            } else if (i === currentPage - 3 || i === currentPage + 3) {
                const ellipsis = document.createElement('span');
                ellipsis.className = 'text-muted';
                ellipsis.textContent = '...';
                buttons.appendChild(ellipsis);
            }
        }
        addButton('Next', currentPage + 1, currentPage >= totalPages);
        pagination.appendChild(buttons);
        paginationContainer.replaceChildren(pagination);
    }

    async viewScanReport(reportId) {
        try {
            const response = await fetch(`/api/scan-reports/${reportId}`);
            if (!response.ok) throw new Error('Failed to load report');
            
            const report = await response.json();
            
            // Create a detailed view modal
            let detailsHtml = '<div class="scan-report-details">';
            detailsHtml += '<h4>Report Details</h4>';
            detailsHtml += '<table class="table">';
            detailsHtml += `<tr><th>Report ID:</th><td>${escapeHtml(report.report_id)}</td></tr>`;
            detailsHtml += `<tr><th>Scan Type:</th><td>${escapeHtml(report.scan_type.replace('_', ' ').toUpperCase())}</td></tr>`;
            detailsHtml += `<tr><th>Status:</th><td>${escapeHtml(report.status)}</td></tr>`;
            detailsHtml += `<tr><th>Start Time:</th><td>${escapeHtml(new Date(report.start_time).toLocaleString())}</td></tr>`;
            detailsHtml += `<tr><th>End Time:</th><td>${escapeHtml(report.end_time ? new Date(report.end_time).toLocaleString() : 'N/A')}</td></tr>`;
            detailsHtml += `<tr><th>Duration:</th><td>${escapeHtml(report.duration_formatted || 'N/A')}</td></tr>`;
            
            if (report.directories_scanned && Array.isArray(report.directories_scanned) && report.directories_scanned.length > 0) {
                // Cleanup and file-changes reports store file lists (objects with
                // file_path/change_type) in this field; scan reports store paths
                const label = report.scan_type === 'cleanup' ? 'Orphaned Files:'
                    : report.scan_type === 'file_changes' ? 'Changed Files:'
                    : 'Directories:';
                const maxEntries = 100;
                const entries = report.directories_scanned.slice(0, maxEntries).map(entry => {
                    if (entry && typeof entry === 'object') {
                        const path = entry.file_path || JSON.stringify(entry);
                        return escapeHtml(entry.change_type ? `${path} (${entry.change_type})` : path);
                    }
                    return escapeHtml(String(entry));
                });
                if (report.directories_scanned.length > maxEntries) {
                    entries.push(`... and ${report.directories_scanned.length - maxEntries} more`);
                }
                detailsHtml += `<tr><th>${escapeHtml(label)}</th><td>${entries.join('<br>')}</td></tr>`;
            }
            
            detailsHtml += '</table>';
            
            if (report.summary) {
                detailsHtml += '<h4>Summary Statistics</h4>';
                detailsHtml += '<table class="table">';
                Object.entries(report.summary).forEach(([key, value]) => {
                    const label = key.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
                    detailsHtml += `<tr><th>${escapeHtml(label)}:</th><td>${escapeHtml(String(value))}</td></tr>`;
                });
                detailsHtml += '</table>';
            }
            
            detailsHtml += '</div>';
            
            const detailModal = document.createElement('div');
            detailModal.className = 'modal modal-nested scan-report-details-modal';
            detailModal.setAttribute('role', 'dialog');
            detailModal.setAttribute('aria-modal', 'true');
            detailModal.setAttribute('aria-labelledby', 'scan-report-details-title');
            detailModal.innerHTML = `
                <div class="modal-content">
                    <div class="modal-header">
                        <h3 class="modal-title" id="scan-report-details-title">Scan Report Details</h3>
                        <button type="button" class="modal-close" aria-label="Close">&times;</button>
                    </div>
                    <div class="modal-body">
                        ${detailsHtml}
                    </div>
                </div>
            `;

            document.body.appendChild(detailModal);

            const closeBtn = detailModal.querySelector('.modal-close');
            const closeDetail = () => this.closeModal(detailModal);
            closeBtn.onclick = closeDetail;
            detailModal.onclick = (e) => {
                if (e.target === detailModal) closeDetail();
            };
            this.openModal(detailModal, { nested: true, removeOnClose: true });
            
        } catch (error) {
            this.showNotification('Failed to load report details', 'error');
        }
    }

    async exportScanReport(reportId, format) {
        try {
            const endpoint = format === 'pdf' ? `/api/scan-reports/${reportId}/pdf` : `/api/scan-reports/${reportId}/export`;
            
            // Create a temporary link and click it to download
            const link = document.createElement('a');
            link.href = endpoint;
            link.download = `scan_report_${reportId}.${format}`;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            
            this.showNotification(`Exporting report as ${format.toUpperCase()}...`, 'info');
            
        } catch (error) {
            this.showNotification('Failed to export report', 'error');
        }
    }
    async deleteScanReport(reportId) {
        const confirmed = await this.showConfirmModal(
            'Delete Scan Report',
            'Delete this report? This cannot be undone.',
            { confirmText: 'Delete', danger: true }
        );
        if (!confirmed) return;

        try {
            const response = await fetch(`/api/scan-reports/${reportId}`, {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' }
            });

            if (!response.ok) throw new Error('Failed to delete report');

            await response.json();
            this.showNotification('Report deleted', 'success');
            await this.loadScanReports();
        } catch (error) {
            this.showNotification('Failed to delete report', 'error');
        }
    }

    // Report selection handling
    selectedReports = new Set();

    toggleAllReports(checked) {
        const checkboxes = document.querySelectorAll('#scan-reports-table tbody input[type="checkbox"]');
        checkboxes.forEach(cb => {
            cb.checked = checked;
            if (checked) {
                this.selectedReports.add(cb.dataset.reportId);
            } else {
                this.selectedReports.delete(cb.dataset.reportId);
            }
        });
        this.updateReportSelectionUI();
    }

    toggleReportSelection(reportId, checked) {
        if (checked) {
            this.selectedReports.add(reportId);
        } else {
            this.selectedReports.delete(reportId);
        }
        this.updateReportSelectionUI();
    }

    updateReportSelectionUI() {
        const downloadBtn = document.getElementById('downloadBtn');
        const deleteBtn = document.getElementById('deleteBtn');
        
        if (downloadBtn) downloadBtn.disabled = this.selectedReports.size === 0;
        if (deleteBtn) deleteBtn.disabled = this.selectedReports.size === 0;
        
        // Update select-all checkbox state
        const selectAllCheckbox = document.getElementById('select-all-reports');
        if (selectAllCheckbox) {
            const allCheckboxes = document.querySelectorAll('#scan-reports-table tbody input[type="checkbox"]');
            const checkedCount = document.querySelectorAll('#scan-reports-table tbody input[type="checkbox"]:checked').length;
            selectAllCheckbox.checked = allCheckboxes.length > 0 && checkedCount === allCheckboxes.length;
        }
    }

    async downloadSelectedReports(format) {
        if (this.selectedReports.size === 0) {
            this.showNotification('No reports selected', 'warning');
            return;
        }

        try {
            // Get filenames for selected reports using stored metadata when available
            const filenames = [];
            for (const reportId of this.selectedReports) {
                const cb = document.querySelector(`#scan-reports-table input[data-report-id="${CSS.escape(reportId)}"]`);
                const stored = cb && cb.dataset.filename ? cb.dataset.filename : '';
                filenames.push(stored || `scan_report_${reportId}.json`);
            }

            const response = await fetch('/api/reports/download-multiple', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    filenames: filenames,
                    format: format
                })
            });

            if (!response.ok) throw new Error('Download failed');

            // Get filename from content-disposition header
            const contentDisposition = response.headers.get('content-disposition');
            let filename = `pixelprobe_reports_${new Date().toISOString().slice(0,10)}.${format === 'pdf' ? 'pdf' : 'zip'}`;
            if (contentDisposition) {
                const match = contentDisposition.match(/filename="?(.+)"?/);
                if (match) filename = match[1];
            }

            // Download the file
            const blob = await response.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            window.URL.revokeObjectURL(url);
            document.body.removeChild(a);

            this.showNotification(`Downloaded ${this.selectedReports.size} report(s)`, 'success');
            this.selectedReports.clear();
            this.updateReportSelectionUI();
            // Clear the select-all checkbox
            const selectAllCheckbox = document.getElementById('select-all-reports');
            if (selectAllCheckbox) selectAllCheckbox.checked = false;
            // Close the dropdown
            const dropdown = document.getElementById('bulk-download-menu');
            if (dropdown) dropdown.style.display = 'none';
        } catch (error) {
            this.showNotification('Failed to download reports', 'error');
        }
    }

    async deleteSelectedReports() {
        if (this.selectedReports.size === 0) {
            this.showNotification('No reports selected', 'warning');
            return;
        }

        const count = this.selectedReports.size;
        const confirmed = await this.showConfirmModal(
            'Delete Scan Reports',
            `Delete ${count} selected report(s)? This cannot be undone.`,
            { confirmText: 'Delete', danger: true }
        );
        if (!confirmed) return;

        const deleteBtn = document.getElementById('deleteBtn');
        if (deleteBtn) deleteBtn.disabled = true;
        let failed = 0;
        try {
            for (const reportId of this.selectedReports) {
                const res = await fetch(`/api/scan-reports/${reportId}`, {
                    method: 'DELETE',
                    headers: { 'Content-Type': 'application/json' }
                });
                if (!res.ok) failed++;
            }

            if (failed > 0) {
                this.showNotification(`Deleted ${count - failed} of ${count} report(s)`, 'warning');
            } else {
                this.showNotification(`Deleted ${count} report(s)`, 'success');
            }
            this.selectedReports.clear();
            this.updateReportSelectionUI();
            const selectAllCheckbox = document.getElementById('select-all-reports');
            if (selectAllCheckbox) selectAllCheckbox.checked = false;
            await this.loadScanReports();
        } catch (error) {
            this.showNotification('Failed to delete reports', 'error');
        }
    }

    positionDropdownMenu(menu, trigger) {
        if (!menu || !trigger || typeof trigger.getBoundingClientRect !== 'function') return;
        menu.classList.remove('open-up');
        const triggerRect = trigger.getBoundingClientRect();
        const menuHeight = menu.offsetHeight || 160;
        const spaceBelow = window.innerHeight - triggerRect.bottom;
        if (spaceBelow < menuHeight + 12 && triggerRect.top > menuHeight + 12) {
            menu.classList.add('open-up');
        }
        if (triggerRect.left + 190 > window.innerWidth) {
            menu.classList.add('align-end');
        }
    }

    toggleDropdown(event, dropdownId) {
        event.stopPropagation();
        const dropdown = document.getElementById(dropdownId);
        if (!dropdown) return;
        const trigger = event.currentTarget || dropdown.previousElementSibling;
        const willOpen = dropdown.style.display === 'none' || dropdown.style.display === '';

        this.closeAllDropdowns();
        if (willOpen) {
            dropdown.style.display = 'block';
            if (trigger) trigger.setAttribute('aria-expanded', 'true');
            this.positionDropdownMenu(dropdown, trigger);

            const closeDropdown = (e) => {
                if (!e.target.closest('.dropdown')) {
                    this.closeAllDropdowns();
                    document.removeEventListener('click', closeDropdown);
                }
            };
            setTimeout(() => document.addEventListener('click', closeDropdown), 0);
        }
    }

    toggleExportMenu(event) {
        event.stopPropagation();
        const menu = document.getElementById('exportDropdownMenu');
        if (!menu) return;
        const trigger = event.currentTarget || menu.previousElementSibling;
        const willOpen = !menu.classList.contains('show');
        this.closeAllDropdowns();
        if (willOpen) {
            menu.classList.add('show');
            if (trigger) trigger.setAttribute('aria-expanded', 'true');
            this.positionDropdownMenu(menu, trigger);
            const closeMenu = (e) => {
                if (!e.target.closest('.export-dropdown')) {
                    menu.classList.remove('show');
                    if (trigger) trigger.setAttribute('aria-expanded', 'false');
                    document.removeEventListener('click', closeMenu);
                }
            };
            setTimeout(() => document.addEventListener('click', closeMenu), 0);
        }
    }

    async exportData(format = 'csv') {
        // Close the dropdown menu
        const menu = document.getElementById('exportDropdownMenu');
        if (menu) {
            menu.classList.remove('show');
        }
        
        try {
            // Show loading notification
            let itemDescription;
            if (this.table.selectedFiles.size > 0) {
                itemDescription = `${this.table.selectedFiles.size} selected files`;
            } else {
                const filterText = this.table.filter !== 'all' ? `${this.table.filter} files` : 'all files';
                const searchText = this.table.searchQuery ? ` matching "${this.table.searchQuery}"` : '';
                itemDescription = filterText + searchText;
            }
            
            const formatUpper = format.toUpperCase();
            this.showNotification(`Generating ${formatUpper} export for ${itemDescription}...`, 'info');
            
            let requestBody = {
                format: format
            };
            
            if (this.table.selectedFiles.size > 0) {
                // Export selected files
                requestBody.file_ids = Array.from(this.table.selectedFiles);
            } else {
                // Export all files in current filter/search
                requestBody.filter = this.table.filter;
                requestBody.search = this.table.searchQuery;
                if (this.table.filter === 'duplicates') requestBody.duplicate_mode = this.table.duplicateMode;
            }
            
            const response = await fetch('/api/export', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(requestBody)
            });

            if (response.ok) {
                const blob = await response.blob();
                const url = window.URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                
                // Set appropriate filename based on format
                const date = new Date().toISOString().split('T')[0];
                let filename = `pixelprobe_export_${date}`;
                if (format === 'json') {
                    filename += '.json';
                } else if (format === 'pdf') {
                    filename += '.pdf';
                } else {
                    filename += '.csv';
                }
                
                a.download = filename;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                window.URL.revokeObjectURL(url);
                
                this.showNotification(`${formatUpper} export complete`, 'success');
            } else if (response.status === 503) {
                this.showNotification('Duplicate index is initializing. Try the export again shortly.', 'warning');
            } else {
                throw new Error('Export failed');
            }
        } catch (error) {
            this.showNotification(`Failed to export ${format.toUpperCase()}`, 'error');
        }
    }


    async downloadFile(fileId) {
        window.location.href = `/api/download/${fileId}`;
    }

    async downloadSelected() {
        if (this.table.selectedFiles.size === 0) {
            this.showNotification('No files selected', 'warning');
            return;
        }

        if (this.table.selectedFiles.size > 10) {
            const confirmed = await this.showConfirmModal(
                'Download Files',
                `Download ${this.table.selectedFiles.size} selected files?`,
                { confirmText: 'Download' }
            );
            if (!confirmed) return;
        }

        // Download files one by one with a small delay
        const fileIds = Array.from(this.table.selectedFiles);
        for (let i = 0; i < fileIds.length; i++) {
            const fileId = fileIds[i];
            setTimeout(() => {
                const link = document.createElement('a');
                link.href = `/api/download/${fileId}`;
                link.download = '';
                document.body.appendChild(link);
                link.click();
                document.body.removeChild(link);
            }, i * 500); // 500ms delay between downloads
        }
        
        this.showNotification(`Downloading ${fileIds.length} files...`, 'info');
    }

    async rescanSelected() {
        if (this.table.selectedFiles.size === 0) {
            this.showNotification('No files selected', 'warning');
            return;
        }

        try {
            const fileIds = Array.from(this.table.selectedFiles);

            // Get file paths for the selected files
            const filePaths = [];
            for (const fileId of fileIds) {
                const response = await fetch(`/api/scan-results/${fileId}`);
                if (response.ok) {
                    const result = await response.json();
                    filePaths.push(result.file_path);
                }
            }

            // Send all files as one bulk rescan request to /scan-files-parallel
            // This scans the specific files directly without discovery phase
            const scanResponse = await this.api.request('/scan-files-parallel', {
                method: 'POST',
                body: JSON.stringify({
                    file_paths: filePaths,
                    force_rescan: true
                })
            });

            if (scanResponse) {
                this.showNotification(`Rescan started for ${filePaths.length} files`, 'success');
                this.progress.startMonitoring('scan');
            } else {
                throw new Error('Rescan failed');
            }
        } catch (error) {
            this.showNotification('Failed to start rescan', 'error');
        }
    }

    async orphanScanSelected() {
        if (this.table.selectedFiles.size === 0) {
            this.showNotification('No files selected', 'warning');
            return;
        }

        try {
            const fileIds = Array.from(this.table.selectedFiles);

            // Get file paths for the selected files
            const filePaths = [];
            for (const fileId of fileIds) {
                const response = await fetch(`/api/scan-results/${fileId}`);
                if (response.ok) {
                    const result = await response.json();
                    filePaths.push(result.file_path);
                }
            }

            // Start cleanup for selected files
            const response = await fetch('/api/cleanup-orphaned', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    file_paths: filePaths
                })
            });

            if (response.ok) {
                this.showNotification(`Cleanup started for ${fileIds.length} files`, 'success');
                this.progress.startedHere = false;
                this.progress.startMonitoring('cleanup');
            } else {
                throw new Error('Cleanup failed');
            }
        } catch (error) {
            this.showNotification('Failed to start cleanup', 'error');
        }
    }

    async changeCheckSelected() {
        if (this.table.selectedFiles.size === 0) {
            this.showNotification('No files selected', 'warning');
            return;
        }

        try {
            const fileIds = Array.from(this.table.selectedFiles);

            // Get file paths for the selected files
            const filePaths = [];
            for (const fileId of fileIds) {
                const response = await fetch(`/api/scan-results/${fileId}`);
                if (response.ok) {
                    const result = await response.json();
                    filePaths.push(result.file_path);
                }
            }

            // Start file changes check for selected files
            const response = await fetch('/api/file-changes', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    file_paths: filePaths
                })
            });

            if (response.ok) {
                this.showNotification(`Integrity check started for ${fileIds.length} files`, 'success');
                this.progress.startMonitoring('file-changes');
            } else {
                throw new Error('Integrity check failed');
            }
        } catch (error) {
            this.showNotification('Failed to start integrity check', 'error');
        }
    }

    closeAllDropdowns() {
        document.querySelectorAll('.dropdown-menu').forEach(menu => {
            menu.style.display = 'none';
            menu.classList.remove('open-up');
        });
        document.querySelectorAll('.export-dropdown-menu.show').forEach(menu => {
            menu.classList.remove('show', 'open-up');
        });
        document.querySelectorAll('[aria-haspopup="menu"][aria-expanded="true"]').forEach(trigger => {
            trigger.setAttribute('aria-expanded', 'false');
        });
    }

    toggleActionDropdown(event, dropdownId) {
        event.stopPropagation();
        const dropdown = document.getElementById(dropdownId);
        if (!dropdown) return;
        const trigger = event.currentTarget || dropdown.previousElementSibling;
        const willOpen = dropdown.style.display === 'none' || dropdown.style.display === '';

        this.closeAllDropdowns();

        if (willOpen) {
            dropdown.style.display = 'block';
            if (trigger) trigger.setAttribute('aria-expanded', 'true');
            if (typeof this.positionDropdownMenu === 'function') {
                this.positionDropdownMenu(dropdown, trigger);
            }
            const closeDropdown = (e) => {
                if (!e.target.closest('.action-dropdown')) {
                    this.closeAllDropdowns();
                    document.removeEventListener('click', closeDropdown);
                }
            };
            setTimeout(() => document.addEventListener('click', closeDropdown), 0);
        }
    }

    async viewScanOutput(fileId) {
        try {
            const response = await fetch(`/api/scan-results/${fileId}`);
            if (response.ok) {
                const file = await response.json();
                this.showScanOutputModal(file);
            } else {
                this.showNotification('Failed to load scan output', 'error');
            }
        } catch (error) {
            this.showNotification('Failed to load scan output', 'error');
        }
    }

    showScanOutputModal(file) {
        let modal = document.querySelector('#scan-output-modal');
        if (!modal) {
            modal = document.createElement('div');
            modal.id = 'scan-output-modal';
            modal.className = 'modal';
            modal.setAttribute('role', 'dialog');
            modal.setAttribute('aria-modal', 'true');
            modal.setAttribute('aria-labelledby', 'scan-output-modal-title');
            modal.innerHTML = `
                <div class="modal-content">
                    <div class="modal-header">
                        <div class="d-flex align-items-center gap-2">
                            <h3 class="modal-title" id="scan-output-modal-title">Scan Details</h3>
                            <span id="scan-output-status-badge" class="badge"></span>
                        </div>
                        <button type="button" class="modal-close" aria-label="Close">&times;</button>
                    </div>
                    <div class="modal-body"></div>
                </div>
            `;
            document.body.appendChild(modal);
        }

        const verdict = fileStatus(file);
        const statusBadge = modal.querySelector('#scan-output-status-badge');
        if (statusBadge) {
            statusBadge.className = `badge badge-${verdict.cls}`;
            statusBadge.textContent = verdict.text;
        }

        const modalBody = modal.querySelector('.modal-body');
        const details = fileDetailSections(file);
        const verdicts = details.filter(d => d.label !== 'Scan Output');
        const transcript = details.find(d => d.label === 'Scan Output');

        const detailsContainer = document.createElement('div');
        detailsContainer.className = 'scan-output-details';
        const metaCard = document.createElement('div');
        metaCard.className = 'detail-meta-card';
        const addMeta = (label, value, isMono = false) => {
            const k = document.createElement('span');
            k.className = 'detail-meta-k';
            k.textContent = label;
            const v = document.createElement('span');
            v.className = `detail-meta-v${isMono ? ' mono' : ''}`;
            v.textContent = value;
            metaCard.append(k, v);
        };
        addMeta('File', file.file_path, true);
        addMeta('Tool', file.scan_tool || 'N/A');
        addMeta('Scanned', file.scan_date ? new Date(file.scan_date).toLocaleString() : 'N/A');
        if (file.last_integrity_check_date) {
            addMeta('Last Integrity Check', new Date(file.last_integrity_check_date).toLocaleString());
        }
        detailsContainer.appendChild(metaCard);

        verdicts.forEach((detail) => {
            const section = document.createElement('section');
            section.className = `detail-section detail-${DETAIL_SEVERITY[detail.label] || 'neutral'}`;
            const label = document.createElement('h4');
            label.className = 'detail-label';
            label.textContent = detail.label;
            const output = document.createElement('pre');
            output.className = 'scan-output-text';
            output.textContent = detail.content;
            section.append(label, output);
            detailsContainer.appendChild(section);
        });
        if (transcript) {
            const transcriptDetails = document.createElement('details');
            transcriptDetails.className = 'detail-transcript';
            const summary = document.createElement('summary');
            summary.textContent = 'Full scan transcript';
            const output = document.createElement('pre');
            output.className = 'scan-output-text';
            output.textContent = transcript.content;
            transcriptDetails.append(summary, output);
            detailsContainer.appendChild(transcriptDetails);
        }
        if (details.length === 0) {
            const empty = document.createElement('p');
            empty.className = 'text-muted';
            empty.textContent = 'No scan output available.';
            detailsContainer.appendChild(empty);
        }
        modalBody.replaceChildren(detailsContainer);

        const closeBtn = modal.querySelector('.modal-close');
        if (closeBtn) closeBtn.onclick = () => this.closeModal(modal);
        modal.onclick = (e) => {
            if (e.target === modal) this.closeModal(modal);
        };
        this.openModal(modal);
    }

    async cancelCurrentOperation() {
        try {
            // Determine which operation is currently running and cancel it
            const operationType = this.progress.operationType;
            
            if (operationType === 'scan') {
                const status = await this.api.getScanStatus();
                if (status.is_scanning || status.is_running || status.is_active) {
                    const result = await this.api.cancelScan();
                    this.showNotification('Scan cancellation requested', 'info');
                } else {
                    this.showNotification('No scan is currently running', 'warning');
                }
            } else if (operationType === 'cleanup') {
                const status = await this.api.getCleanupStatus();
                if (status.is_running) {
                    await this.api.cancelCleanup();
                    this.showNotification('Cleanup cancellation requested', 'info');
                }
            } else if (operationType === 'file-changes') {
                const status = await this.api.getFileChangesStatus();
                if (status.is_running) {
                    await this.api.cancelFileChanges();
                    this.showNotification('Integrity scan cancellation requested', 'info');
                }
            } else {
                this.showNotification('No operation is currently running', 'warning');
            }
        } catch (error) {
            this.showNotification('Failed to cancel operation', 'error');
        }
    }

    // Schedule Management
    async showSchedules() {
        const modal = document.querySelector('#schedules-modal');
        if (!modal) return;

        this.openModal(modal);
        await this.loadSchedules();
    }

    async loadSchedules() {
        try {
            const response = await fetch('/api/schedules');
            const data = await response.json();

            const listContainer = document.querySelector('#schedules-list');
            if (!listContainer) return;

            listContainer.replaceChildren();
            if (!data.schedules || data.schedules.length === 0) {
                const empty = document.createElement('p');
                empty.className = 'text-muted';
                empty.textContent = 'No schedules configured.';
                listContainer.appendChild(empty);
                return;
            }
            const schedules = document.createElement('div');
            schedules.className = 'schedules-list';
            data.schedules.forEach((schedule) => schedules.appendChild(this.renderSchedule(schedule)));
            listContainer.appendChild(schedules);
        } catch (error) {
            this.showNotification('Failed to load schedules', 'error');
        }
    }

    renderSchedule(schedule) {
        const item = document.createElement('div');
        item.className = 'schedule-item';
        const header = document.createElement('div');
        header.className = 'schedule-header';
        const name = document.createElement('h4');
        name.textContent = schedule.name;
        const stateBadge = document.createElement('span');
        stateBadge.className = `badge ${schedule.is_active ? 'badge-success' : 'badge-warning'}`;
        stateBadge.textContent = schedule.is_active ? 'Active' : 'Paused';
        name.append(' ', stateBadge);

        const actions = document.createElement('div');
        actions.className = 'schedule-actions';
        const button = (classes, title, icon, handler) => {
            const element = document.createElement('button');
            element.type = 'button';
            element.className = `${classes} btn-icon-sq`;
            element.title = title;
            element.setAttribute('aria-label', title);
            element.innerHTML = `<i class="fas ${icon}" aria-hidden="true"></i>`;
            element.addEventListener('click', handler);
            return element;
        };
        actions.append(
            button('btn btn-sm btn-secondary', 'Edit Schedule', 'fa-edit', () => this.showEditSchedule(schedule.id)),
            button(`btn btn-sm ${schedule.has_healthcheck ? 'btn-success' : 'btn-info'}`, schedule.has_healthcheck ? (schedule.healthcheck_active ? 'Healthcheck Active' : 'Healthcheck Configured (Inactive)') : 'Configure Healthcheck', 'fa-heartbeat', () => this.showHealthcheckConfig(schedule.id, schedule.name)),
            button(`btn btn-sm ${schedule.is_active ? 'btn-warning' : 'btn-success'}`, schedule.is_active ? 'Disable Schedule' : 'Enable Schedule', schedule.is_active ? 'fa-pause' : 'fa-play', () => this.toggleSchedule(schedule.id, !schedule.is_active)),
            button('btn btn-sm btn-danger', 'Delete Schedule', 'fa-trash', () => this.deleteSchedule(schedule.id)),
        );
        header.append(name, actions);
        const info = document.createElement('div');
        info.className = 'schedule-info';
        const addDetail = (label, value, isCode = false) => {
            const paragraph = document.createElement('p');
            const strong = document.createElement('strong');
            strong.textContent = `${label}:`;
            if (isCode) {
                const code = document.createElement('code');
                code.textContent = value;
                paragraph.append(strong, ' ', code);
            } else {
                paragraph.append(strong, ` ${value}`);
            }
            info.appendChild(paragraph);
        };
        addDetail('Schedule', schedule.cron_expression, true);
        addDetail('Type', this.formatScanType(schedule.scan_type || 'normal'));
        if (schedule.time_budget_minutes) addDetail('Time Budget', `${schedule.time_budget_minutes} min/run`);
        addDetail('Next Run', schedule.next_run ? new Date(schedule.next_run).toLocaleString() : 'Not scheduled');
        addDetail('Last Run', schedule.last_run ? new Date(schedule.last_run).toLocaleString() : 'Never');
        if (schedule.scan_paths && schedule.scan_paths.length > 0) addDetail('Paths', schedule.scan_paths.join(', '), true);
        item.append(header, info);
        return item;
    }

    showAddSchedule() {
        const modal = document.querySelector('#add-schedule-modal');
        if (modal) {
            const form = document.querySelector('#add-schedule-form');
            if (form) form.reset();
            this.toggleScheduleInput();
            this.toggleBudgetInput();
            this.openModal(modal, { nested: true });
        }
    }

    toggleScheduleInput() {
        const scheduleType = document.querySelector('#schedule-type').value;
        const cronInput = document.querySelector('#cron-input');
        const intervalInput = document.querySelector('#interval-input');
        const cronField = document.querySelector('#cron-expression');
        const intervalField = document.querySelector('#interval-value');

        const isCron = scheduleType === 'cron';
        cronInput.style.display = isCron ? 'block' : 'none';
        intervalInput.style.display = isCron ? 'none' : 'block';
        if (cronField) cronField.required = isCron;
        if (intervalField) intervalField.required = !isCron;
    }

    toggleEditScheduleInput() {
        const scheduleType = document.querySelector('#edit-schedule-type').value;
        const cronInput = document.querySelector('#edit-cron-input');
        const intervalInput = document.querySelector('#edit-interval-input');
        const cronField = document.querySelector('#edit-cron-expression');
        const intervalField = document.querySelector('#edit-interval-value');

        const isCron = scheduleType === 'cron';
        cronInput.style.display = isCron ? 'block' : 'none';
        intervalInput.style.display = isCron ? 'none' : 'block';
        if (cronField) cronField.required = isCron;
        if (intervalField) intervalField.required = !isCron;
    }

    toggleBudgetInput(prefix = '') {
        const scanType = document.querySelector(`#${prefix}scan-type`).value;
        document.querySelector(`#${prefix}budget-input`).style.display =
            scanType === 'file_changes' ? 'block' : 'none';
    }

    parseIntervalExpression(expr) {
        const value = String(expr || '').trim();
        const canonical = value.match(/^interval:(hours|days|weeks):(\d+)$/i);
        if (canonical) {
            return { unit: canonical[1].toLowerCase(), amount: canonical[2] };
        }
        const legacy = value.match(/^(\d+)\s+(hour|day|week)s?$/i);
        if (legacy) {
            return { unit: `${legacy[2].toLowerCase()}s`, amount: legacy[1] };
        }
        return null;
    }

    async showEditSchedule(scheduleId) {
        try {
            const response = await fetch(`/api/schedules/${scheduleId}`);
            if (!response.ok) throw new Error('Failed to load schedule');

            const schedule = await response.json();

            document.getElementById('edit-schedule-id').value = schedule.id;
            document.getElementById('edit-schedule-name').value = schedule.name || '';
            document.getElementById('edit-scan-type').value = schedule.scan_type || 'normal';
            document.getElementById('edit-schedule-paths').value = schedule.scan_paths ? schedule.scan_paths.join('\n') : '';
            document.getElementById('edit-force-rescan').checked = schedule.force_rescan || false;
            document.getElementById('edit-is-active').checked = schedule.is_active !== undefined ? schedule.is_active : true;
            document.getElementById('edit-time-budget-minutes').value = schedule.time_budget_minutes || '';
            this.toggleBudgetInput('edit-');

            const cronExpression = schedule.cron_expression || '';
            const parsedInterval = this.parseIntervalExpression(cronExpression);

            if (!parsedInterval) {
                document.getElementById('edit-schedule-type').value = 'cron';
                document.getElementById('edit-cron-expression').value = cronExpression;
                document.getElementById('edit-interval-value').value = '';
            } else {
                document.getElementById('edit-schedule-type').value = 'interval';
                document.getElementById('edit-interval-value').value = parsedInterval.amount;
                document.getElementById('edit-interval-unit').value = parsedInterval.unit;
                document.getElementById('edit-cron-expression').value = '';
            }
            this.toggleEditScheduleInput();

            const form = document.getElementById('edit-schedule-form');
            form.onsubmit = async (e) => {
                e.preventDefault();
                await this.saveScheduleEdit();
            };

            this.openModal('edit-schedule-modal', { nested: true });
        } catch (error) {
            this.showNotification('Failed to load schedule', 'error');
        }
    }

    async saveScheduleEdit() {
        const submitBtn = document.querySelector('#edit-schedule-form button[type="submit"]');
        if (submitBtn) submitBtn.disabled = true;
        try {
            const scheduleId = document.getElementById('edit-schedule-id').value;
            const name = document.getElementById('edit-schedule-name').value;
            const scanType = document.getElementById('edit-scan-type').value;
            const paths = document.getElementById('edit-schedule-paths').value;
            const forceRescan = document.getElementById('edit-force-rescan').checked;
            const isActive = document.getElementById('edit-is-active').checked;
            const scheduleType = document.getElementById('edit-schedule-type').value;

            let cronExpression;
            if (scheduleType === 'cron') {
                cronExpression = document.getElementById('edit-cron-expression').value.trim();
            } else {
                const intervalValue = document.getElementById('edit-interval-value').value;
                const intervalUnit = document.getElementById('edit-interval-unit').value;
                cronExpression = `interval:${intervalUnit}:${intervalValue}`;
            }

            const scanPaths = paths.trim() ? paths.split('\n').map(p => p.trim()).filter(p => p) : [];
            const budgetValue = document.getElementById('edit-time-budget-minutes').value;
            const timeBudget = (scanType === 'file_changes' && budgetValue)
                ? parseInt(budgetValue, 10) : null;

            const response = await fetch(`/api/schedules/${scheduleId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: name,
                    cron_expression: cronExpression,
                    scan_type: scanType,
                    scan_paths: scanPaths,
                    force_rescan: forceRescan,
                    is_active: isActive,
                    time_budget_minutes: timeBudget
                })
            });

            if (response.ok) {
                this.showNotification('Schedule updated', 'success');
                this.closeModal('edit-schedule-modal');
                await this.loadSchedules();
            } else {
                const error = await response.json();
                throw new Error(error.error || 'Failed to update schedule');
            }
        } catch (error) {
            this.showNotification(`Failed to update schedule: ${error.message}`, 'error');
        } finally {
            if (submitBtn) submitBtn.disabled = false;
        }
    }

    async toggleSchedule(scheduleId, activate) {
        try {
            const response = await fetch(`/api/schedules/${scheduleId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ is_active: activate })
            });

            if (response.ok) {
                this.showNotification(`Schedule ${activate ? 'enabled' : 'disabled'}`, 'success');
                await this.loadSchedules();
            } else {
                throw new Error('Failed to update schedule');
            }
        } catch (error) {
            this.showNotification('Failed to update schedule', 'error');
        }
    }

    async deleteSchedule(scheduleId) {
        const confirmed = await this.showConfirmModal(
            'Delete Schedule',
            'Delete this schedule? This cannot be undone.',
            { confirmText: 'Delete', danger: true }
        );
        if (!confirmed) return;

        try {
            const response = await fetch(`/api/schedules/${scheduleId}`, {
                method: 'DELETE'
            });

            if (response.ok) {
                this.showNotification('Schedule deleted', 'success');
                await this.loadSchedules();
            } else {
                throw new Error('Failed to delete schedule');
            }
        } catch (error) {
            this.showNotification('Failed to delete schedule', 'error');
        }
    }

    // Healthcheck Management
    async showHealthcheckConfig(scheduleId, scheduleName) {
        const modal = document.querySelector('#healthcheck-modal');
        if (!modal) return;

        this.currentScheduleId = scheduleId;
        this.currentHealthcheckConfigId = null;

        const modalTitle = document.querySelector('#healthcheck-modal-title');
        if (modalTitle) {
            modalTitle.textContent = `Healthcheck: ${scheduleName}`;
        }

        await this.loadHealthcheckConfig(scheduleId);
        this.openModal(modal, { nested: true });
    }

    async loadHealthcheckConfig(scheduleId) {
        const deleteBtn = document.querySelector('#healthcheck-delete-btn');
        const testBtn = document.querySelector('#healthcheck-test-btn');
        const configIdInput = document.querySelector('#healthcheck-config-id');
        const statusDiv = document.querySelector('#healthcheck-status');

        try {
            const response = await fetch(`/api/healthcheck/schedule/${scheduleId}`);

            if (response.ok) {
                const config = await response.json();
                this.currentHealthcheckConfigId = config.id;
                if (configIdInput) configIdInput.value = String(config.id || '');

                document.querySelector('#healthcheck-url').value = config.healthcheck_url || '';
                document.querySelector('#healthcheck-active').checked = config.is_active !== false;
                document.querySelector('#send-start-ping').checked = config.send_start_ping !== false;
                document.querySelector('#send-success-ping').checked = config.send_success_ping !== false;
                document.querySelector('#send-failure-ping').checked = config.send_failure_ping !== false;
                document.querySelector('#include-report-data').checked = config.include_report_data !== false;

                if (deleteBtn) deleteBtn.style.display = 'inline-flex';
                if (testBtn) testBtn.style.display = 'inline-flex';

                if (statusDiv) {
                    if (config.last_ping_time) {
                        const lastPing = new Date(config.last_ping_time).toLocaleString();
                        const ok = config.last_ping_status === 'success';
                        statusDiv.className = `status-banner ${ok ? 'status-banner-success' : 'status-banner-danger'}`;
                        statusDiv.textContent = `Last ping: ${lastPing} (${config.last_ping_status || 'unknown'})`;
                        statusDiv.style.display = 'flex';
                    } else {
                        statusDiv.style.display = 'none';
                    }
                }
            } else if (response.status === 404) {
                this.currentHealthcheckConfigId = null;
                if (configIdInput) configIdInput.value = '';
                document.querySelector('#healthcheck-url').value = '';
                document.querySelector('#healthcheck-active').checked = true;
                document.querySelector('#send-start-ping').checked = true;
                document.querySelector('#send-success-ping').checked = true;
                document.querySelector('#send-failure-ping').checked = true;
                document.querySelector('#include-report-data').checked = true;

                if (deleteBtn) deleteBtn.style.display = 'none';
                if (testBtn) testBtn.style.display = 'none';
                if (statusDiv) statusDiv.style.display = 'none';
            }
        } catch (error) {
            this.showNotification('Failed to load healthcheck configuration', 'error');
        }
    }

    async saveHealthcheckConfig() {
        const scheduleId = this.currentScheduleId;
        if (!scheduleId) return;

        const url = document.querySelector('#healthcheck-url').value.trim();
        if (!url) {
            this.showNotification('Healthcheck URL is required', 'error');
            return;
        }

        const configData = {
            schedule_id: scheduleId,
            healthcheck_url: url,
            is_active: document.querySelector('#healthcheck-active').checked,
            send_start_ping: document.querySelector('#send-start-ping').checked,
            send_success_ping: document.querySelector('#send-success-ping').checked,
            send_failure_ping: document.querySelector('#send-failure-ping').checked,
            include_report_data: document.querySelector('#include-report-data').checked
        };

        try {
            const checkResponse = await fetch(`/api/healthcheck/schedule/${scheduleId}`);
            const method = checkResponse.ok ? 'PUT' : 'POST';
            const endpoint = checkResponse.ok ? `/api/healthcheck/${(await checkResponse.json()).id}` : '/api/healthcheck';

            const response = await fetch(endpoint, {
                method: method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(configData)
            });

            if (response.ok) {
                this.showNotification('Healthcheck configuration saved', 'success');
                this.closeModal('healthcheck-modal');
                await this.loadSchedules();
            } else {
                const error = await response.json();
                throw new Error(error.error || 'Failed to save configuration');
            }
        } catch (error) {
            this.showNotification(`Failed to save: ${error.message}`, 'error');
        }
    }

    async deleteHealthcheckConfig(configId) {
        const resolvedId = configId
            || this.currentHealthcheckConfigId
            || document.querySelector('#healthcheck-config-id')?.value;
        if (!resolvedId) return;

        const confirmed = await this.showConfirmModal(
            'Delete Healthcheck',
            'Delete this healthcheck configuration?',
            { confirmText: 'Delete', danger: true }
        );
        if (!confirmed) return;

        try {
            const response = await fetch(`/api/healthcheck/${resolvedId}`, {
                method: 'DELETE'
            });

            if (response.ok) {
                this.currentHealthcheckConfigId = null;
                this.showNotification('Healthcheck configuration deleted', 'success');
                this.closeModal('healthcheck-modal');
                await this.loadSchedules();
            } else {
                throw new Error('Failed to delete configuration');
            }
        } catch (error) {
            this.showNotification('Failed to delete configuration', 'error');
        }
    }

    async testHealthcheck() {
        const scheduleId = this.currentScheduleId;
        if (!scheduleId) return;

        const testBtn = document.querySelector('#healthcheck-test-btn');
        if (testBtn) testBtn.disabled = true;
        try {
            const checkResponse = await fetch(`/api/healthcheck/schedule/${scheduleId}`);
            if (!checkResponse.ok) {
                this.showNotification('Save the configuration before testing.', 'warning');
                return;
            }

            const config = await checkResponse.json();
            const response = await fetch(`/api/healthcheck/${config.id}/test`, {
                method: 'POST'
            });

            const result = await response.json();

            if (result.success) {
                this.showNotification('Test ping sent.', 'success');
                await this.loadHealthcheckConfig(scheduleId);
            } else {
                this.showNotification(`Test ping failed: ${result.message}`, 'error');
            }
        } catch (error) {
            this.showNotification('Failed to send test ping', 'error');
        } finally {
            if (testBtn) testBtn.disabled = false;
        }
    }

    // Tunables Management
    async showTunables() {
        const modal = document.querySelector('#tunables-modal');
        if (!modal) return;

        this.openModal(modal);
        await this.loadTunables();
    }

    async loadTunables() {
        const container = document.querySelector('#tunables-groups');
        if (!container) return;

        try {
            const response = await fetch('/api/settings');
            if (!response.ok) throw new Error('Request failed');
            const data = await response.json();
            container.innerHTML = data.groups.map(group => this.renderTunableGroup(group)).join('');
            container.querySelectorAll('[data-tunable-reset]').forEach(button => {
                button.addEventListener('click', () => this.resetTunable(button.dataset.tunableReset));
            });
            container.querySelectorAll('.tunable-switch input[type="checkbox"]').forEach(checkbox => {
                checkbox.addEventListener('change', () => {
                    const label = checkbox.closest('.tunable-switch');
                    const stateText = label?.querySelector('span');
                    if (stateText) stateText.textContent = checkbox.checked ? 'On' : 'Off';
                    if (label) label.classList.toggle('is-on', checkbox.checked);
                });
            });
            this.setTunablesStatus('');
        } catch (error) {
            console.error('Error loading tunables:', error);
            container.innerHTML =
                '<p class="tunables-error">Could not load settings. Check that the app can reach its database, then reopen this panel.</p>';
        }
    }

    renderTunableGroup(group) {
        return `
            <section class="tunable-group">
                <h4>${this.escapeHtml(group.label)}</h4>
                <p class="tunable-group-help">${this.escapeHtml(group.help)}</p>
                ${group.settings.map(s => this.renderTunable(s)).join('')}
            </section>
        `;
    }

    renderTunable(setting) {
        const key = String(setting.key || '');
        const type = ['bool', 'int', 'float'].includes(setting.type) ? setting.type : 'float';
        if (!/^[a-z][a-z0-9_.-]*$/i.test(key)) return '';
        const id = `tunable-${key.replace(/\./g, '-')}`;
        const min = setting.min !== null && setting.min !== '' && Number.isFinite(Number(setting.min))
            ? Number(setting.min) : null;
        const max = setting.max !== null && setting.max !== '' && Number.isFinite(Number(setting.max))
            ? Number(setting.max) : null;
        const changed = setting.is_default
            ? '<span></span>'
            : `<button type="button" class="tunable-reset" title="Restore the default"
                   data-tunable-reset="${escapeAttribute(key)}">Reset</button>`;
        const control = setting.type === 'bool'
            ? `<label class="tunable-switch${setting.value ? ' is-on' : ''}">
                   <input type="checkbox" id="${id}" data-key="${escapeAttribute(key)}"
                          data-type="bool" ${setting.value ? 'checked' : ''}>
                   <span>${setting.value ? 'On' : 'Off'}</span>
               </label>`
            : `<input type="number" id="${id}" class="form-control tunable-input"
                      data-key="${escapeAttribute(key)}" data-type="${type}"
                      value="${escapeAttribute(setting.value)}"
                      ${min !== null ? `min="${min}"` : ''}
                      ${max !== null ? `max="${max}"` : ''}
                      step="${type === 'int' ? '1' : 'any'}">
               <span class="tunable-unit">${setting.unit ? this.escapeHtml(setting.unit) : ''}</span>`;

        return `
            <div class="tunable-row">
                <div class="tunable-text">
                    <label class="tunable-label" for="${id}">${this.escapeHtml(setting.label)}</label>
                    <p class="tunable-help">${this.escapeHtml(setting.help)}</p>
                </div>
                <div class="tunable-control${type === 'bool' ? ' tunable-control-switch' : ''}">
                    ${control}
                    ${changed}
                </div>
            </div>
        `;
    }

    collectTunables() {
        const payload = {};
        document.querySelectorAll('#tunables-groups [data-key]').forEach(el => {
            payload[el.dataset.key] = el.dataset.type === 'bool' ? el.checked : el.value;
        });
        return payload;
    }

    setTunablesStatus(message, kind) {
        const status = document.querySelector('#tunables-status');
        if (!status) return;
        status.textContent = message || '';
        status.className = `tunables-status${kind ? ' tunables-status-' + kind : ''}`;
    }

    async saveTunables() {
        const button = document.querySelector('#tunables-save');
        if (button) button.disabled = true;
        this.setTunablesStatus('Saving...');

        try {
            const response = await fetch('/api/settings', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(this.collectTunables())
            });
            const data = await response.json();

            if (!response.ok) {
                // The API rejects the whole batch on one bad value, so nothing
                // was saved and the message names the setting at fault.
                this.setTunablesStatus(data.error || 'Nothing was saved.', 'error');
                return;
            }

            await this.loadTunables();
            this.setTunablesStatus('Saved. In effect from the next file scanned.', 'success');
            this.showNotification('Settings saved', 'success');
        } catch (error) {
            console.error('Error saving tunables:', error);
            this.setTunablesStatus('Could not reach the server. Nothing was saved.', 'error');
        } finally {
            if (button) button.disabled = false;
        }
    }

    async resetTunable(key) {
        try {
            const response = await fetch(`/api/settings/${encodeURIComponent(key)}`,
                                         { method: 'DELETE' });
            if (!response.ok) throw new Error('Request failed');
            await this.loadTunables();
            this.setTunablesStatus('Default restored.', 'success');
        } catch (error) {
            console.error('Error resetting tunable:', error);
            this.setTunablesStatus('Could not restore the default.', 'error');
        }
    }

    async showExclusions() {
        const modal = document.querySelector('#exclusions-modal');
        if (!modal) return;

        this.openModal(modal);
        await this.loadExclusions();
    }

    async loadExclusions() {
        try {
            const response = await fetch('/api/exclusions');
            if (!response.ok) throw new Error('Failed to load exclusions');
            const data = await response.json();
            
            this.renderExclusionList('#excluded-paths-list', data.paths, 'path', 'No excluded paths');
            this.renderExclusionList('#excluded-extensions-list', data.extensions, 'extension', 'No excluded extensions');
        } catch (error) {
            this.showNotification('Failed to load exclusions', 'error');
        }
    }

    renderExclusionList(selector, values, type, emptyMessage) {
        const container = document.querySelector(selector);
        if (!container) return;
        container.replaceChildren();
        if (!values || values.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'empty-state';
            empty.textContent = emptyMessage;
            container.appendChild(empty);
            return;
        }
        values.forEach((value) => {
            const item = document.createElement('div');
            item.className = 'exclusion-item';
            const label = document.createElement('span');
            label.textContent = value;
            const removeButton = document.createElement('button');
            removeButton.type = 'button';
            removeButton.className = 'btn btn-sm btn-danger btn-icon-sq';
            removeButton.title = `Remove ${type}`;
            removeButton.setAttribute('aria-label', `Remove ${type} ${value}`);
            removeButton.innerHTML = '<i class="fas fa-trash" aria-hidden="true"></i>';
            removeButton.addEventListener('click', () => this.removeExclusion(type, value));
            item.append(label, removeButton);
            container.appendChild(item);
        });
    }
    
    async addExclusion(type) {
        try {
            const inputId = type === 'path' ? 'new-excluded-path' : 'new-excluded-extension';
            const input = document.querySelector(`#${inputId}`);
            if (!input || !input.value.trim()) return;
            
            const value = input.value.trim();
            const response = await fetch(`/api/exclusions/${type}`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ item: value })
            });
            
            if (response.ok) {
                input.value = '';
                await this.loadExclusions();
                this.showNotification(`${type === 'path' ? 'Path' : 'Extension'} excluded`, 'success');
            } else {
                let data = null;
                try {
                    data = await response.json();
                } catch (parseError) {
                    // Non-JSON error body
                }
                const reason = data && typeof data.error === 'string' && data.error ? data.error : '';
                this.showNotification(reason || 'Failed to add exclusion', 'error');
            }
        } catch (error) {
            this.showNotification('Failed to add exclusion', 'error');
        }
    }
    
    async removeExclusion(type, value) {
        try {
            const response = await fetch(`/api/exclusions/${type}`, {
                method: 'DELETE',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ item: value })
            });
            
            if (response.ok) {
                await this.loadExclusions();
                this.showNotification(`${type === 'path' ? 'Path' : 'Extension'} removed from exclusions`, 'success');
            } else {
                throw new Error('Failed to remove exclusion');
            }
        } catch (error) {
            this.showNotification('Failed to remove exclusion', 'error');
        }
    }

    _resolveModalElement(modalOrId) {
        if (!modalOrId) return null;
        return typeof modalOrId === 'string' ? document.getElementById(modalOrId) : modalOrId;
    }

    _getFocusableElements(container) {
        if (!container) return [];
        const selector = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
        return Array.from(container.querySelectorAll(selector)).filter(el => {
            if (el.hidden) return false;
            return el.offsetParent !== null || getComputedStyle(el).display !== 'none';
        });
    }

    openModal(modalOrId, options = {}) {
        const modal = this._resolveModalElement(modalOrId);
        if (!modal) return;

        if (!this._openModals) this._openModals = [];
        if (!this._modalMeta) this._modalMeta = new WeakMap();

        const hasOpenBelow = this._openModals.some(m => m !== modal);
        if (options.nested || hasOpenBelow) {
            modal.classList.add('modal-nested');
        }

        const existingMeta = this._modalMeta.get(modal);
        this._modalMeta.set(modal, {
            opener: existingMeta?.opener || document.activeElement,
            onClose: options.onClose || null,
            removeOnClose: Boolean(options.removeOnClose)
        });

        this._openModals = this._openModals.filter(m => m !== modal);
        this._openModals.push(modal);
        modal.style.display = 'block';

        if (window.innerWidth > 768) {
            document.body.classList.add('modal-scroll-locked');
        }

        const focusables = this._getFocusableElements(modal);
        const preferred = focusables.find(el => !el.classList.contains('modal-close')) || focusables[0];
        if (preferred && typeof preferred.focus === 'function') {
            preferred.focus();
        }
    }

    closeModal(modalOrId) {
        const modal = this._resolveModalElement(modalOrId);
        if (!modal) return;

        if (modal.id === 'media-viewer-modal') this.previewRequestId = (this.previewRequestId || 0) + 1;
        this.stopModalMedia(modal);
        modal.style.display = 'none';
        if (modal.id !== 'confirm-modal') {
            modal.classList.remove('modal-nested');
        }

        if (this._openModals) {
            this._openModals = this._openModals.filter(m => m !== modal);
        }

        const meta = this._modalMeta ? this._modalMeta.get(modal) : null;
        if (this._modalMeta) this._modalMeta.delete(modal);

        if (meta && typeof meta.onClose === 'function') {
            meta.onClose();
        }
        if (meta && meta.removeOnClose && modal.isConnected) {
            modal.remove();
        }

        if (!this._openModals || this._openModals.length === 0) {
            document.body.classList.remove('modal-scroll-locked');
        }

        if (meta && meta.opener && meta.opener.isConnected && typeof meta.opener.focus === 'function') {
            meta.opener.focus();
        }
    }

    closeTopModal() {
        if (!this._openModals || this._openModals.length === 0) return false;
        const top = this._openModals[this._openModals.length - 1];
        if (top.id === 'confirm-modal') {
            this.hideConfirmModal(false);
        } else {
            this.closeModal(top);
        }
        return true;
    }

    handleGlobalKeydown(event) {
        if (event.key === 'Escape') {
            if (this.closeTopModal()) {
                event.preventDefault();
                return;
            }
            this.closeAllDropdowns();
            if (this.sidebar && window.innerWidth <= 768 && this.sidebar.sidebar?.classList.contains('active')) {
                this.sidebar.closeMobile();
            }
            return;
        }
        if (event.key === 'Tab' && this._openModals && this._openModals.length > 0) {
            const top = this._openModals[this._openModals.length - 1];
            const focusables = this._getFocusableElements(top);
            if (focusables.length === 0) return;
            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        }
    }

    stopModalMedia(modal) {
        // A hidden <video>/<audio> keeps playing audio in the background;
        // pause and detach sources so playback and buffering actually stop
        modal.querySelectorAll('video, audio').forEach((media) => {
            media.pause();
            media.removeAttribute('src');
            media.querySelectorAll('source').forEach((s) => s.removeAttribute('src'));
            media.load();
        });
    }

}

function bindTemplateActions() {
    fetch('/api/version').then(response => response.json()).then(data => {
        const version = document.getElementById('version-info');
        if (version) version.textContent = `v${data.version}`;
    }).catch(() => {});
    const actions = {
        showApiDocs: () => app.showApiDocs(), startScan: () => app.startScan(), scanPending: () => app.scanPending(), cleanupOrphaned: () => app.cleanupOrphaned(),
        checkFileChanges: () => app.checkFileChanges(), showSchedules: () => app.showSchedules(), showExclusions: () => app.showExclusions(),
        showSystemStats: () => app.showSystemStats(), showTrends: () => app.showTrends(), showScanReports: () => app.showScanReports(),
        showLogs: () => app.showLogs(), showTunables: () => app.showTunables(), cancelCurrentOperation: () => app.cancelCurrentOperation(),
        markSelectedAsGood: () => app.markSelectedAsGood(), rescanSelected: () => app.rescanSelected(), orphanScanSelected: () => app.orphanScanSelected(),
        changeCheckSelected: () => app.changeCheckSelected(), downloadSelected: () => app.downloadSelected(), toggleExportMenu: e => app.toggleExportMenu(e),
        exportData: (e, arg) => app.exportData(arg), loadScanReports: () => app.loadScanReports(), toggleDropdown: (e, arg) => app.toggleDropdown(e, arg),
        downloadSelectedReports: (e, arg) => app.downloadSelectedReports(arg), deleteSelectedReports: () => app.deleteSelectedReports(),
        toggleAllReports: e => app.toggleAllReports(e.target.checked), downloadLogs: () => app.downloadLogs(), purgeLogs: () => app.purgeLogs(),
        'logViewer-loadMore': () => app.logViewer.loadMore(), showAddSchedule: () => app.showAddSchedule(), toggleScheduleInput: () => app.toggleScheduleInput(),
        toggleBudgetInput: (e, arg) => app.toggleBudgetInput(arg), toggleEditScheduleInput: () => app.toggleEditScheduleInput(), saveTunables: () => app.saveTunables(),
        addExclusion: (e, arg) => app.addExclusion(arg), hideConfirmModal: (e, arg) => app.hideConfirmModal(arg === 'true'),
        deleteHealthcheckConfig: () => app.deleteHealthcheckConfig(), testHealthcheck: () => app.testHealthcheck(), saveHealthcheckConfig: () => app.saveHealthcheckConfig(),
        closeModal: (e, arg) => app.closeModal(arg), toggleActionDropdown: (e, arg) => app.toggleActionDropdown(e, arg),
        'auth-showUserManagement': () => AuthManager.showUserManagement(), 'auth-showApiTokens': () => AuthManager.showApiTokens(),
        'auth-showChangePassword': () => AuthManager.showChangePassword(), 'auth-logout': () => AuthManager.logout()
    };
    document.querySelectorAll('[data-action]').forEach(element => {
        const action = actions[element.dataset.action];
        if (!action) return;
        element.addEventListener(element.tagName === 'SELECT' || element.type === 'checkbox' ? 'change' : 'click', event => {
            if (element.tagName === 'A') event.preventDefault();
            action(event, element.dataset.actionArg);
        });
    });
}

// Initialize when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
    initializeMobileScrollLock();
    window.app = new PixelProbeApp();
    window.app.init();
    bindTemplateActions();
    
    // Unified modal close buttons and backdrop click routed through app.closeModal
    document.querySelectorAll('.modal-close').forEach(btn => {
        btn.addEventListener('click', function() {
            const modal = this.closest('.modal');
            if (!modal) return;
            if (modal.id === 'confirm-modal') {
                window.app.hideConfirmModal(false);
            } else {
                window.app.closeModal(modal);
            }
        });
    });

    document.querySelectorAll('.modal').forEach(modal => {
        modal.addEventListener('click', function(e) {
            if (e.target !== this) return;
            if (this.id === 'confirm-modal') {
                window.app.hideConfirmModal(false);
            } else {
                window.app.closeModal(this);
            }
        });
    });

    // Global Escape and modal Tab focus trap
    document.addEventListener('keydown', (e) => {
        if (window.app && typeof window.app.handleGlobalKeydown === 'function') {
            window.app.handleGlobalKeydown(e);
        }
    });

    // Setup add schedule form
    const addScheduleForm = document.querySelector('#add-schedule-form');
    if (addScheduleForm) {
        addScheduleForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const submitBtn = addScheduleForm.querySelector('button[type="submit"]');
            if (submitBtn) submitBtn.disabled = true;

            const scheduleType = document.querySelector('#schedule-type').value;
            let cronExpression = '';

            if (scheduleType === 'cron') {
                cronExpression = document.querySelector('#cron-expression').value.trim();
            } else {
                const value = document.querySelector('#interval-value').value;
                const unit = document.querySelector('#interval-unit').value;
                cronExpression = `interval:${unit}:${value}`;
            }

            const name = document.querySelector('#schedule-name').value;
            const pathsText = document.querySelector('#schedule-paths').value;
            const scanPaths = pathsText.trim() ? pathsText.split('\n').filter(p => p.trim()) : [];
            const scanType = document.querySelector('#scan-type').value;
            const budgetValue = document.querySelector('#time-budget-minutes').value;
            const timeBudget = (scanType === 'file_changes' && budgetValue)
                ? parseInt(budgetValue, 10) : null;

            try {
                const response = await fetch('/api/schedules', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        name: name,
                        cron_expression: cronExpression,
                        scan_paths: scanPaths,
                        scan_type: scanType,
                        time_budget_minutes: timeBudget
                    })
                });

                if (response.ok) {
                    app.showNotification('Schedule created', 'success');
                    app.closeModal('add-schedule-modal');
                    await app.loadSchedules();
                } else {
                    const error = await response.json();
                    throw new Error(error.error || 'Failed to create schedule');
                }
            } catch (error) {
                app.showNotification(error.message || 'Failed to create schedule', 'error');
            } finally {
                if (submitBtn) submitBtn.disabled = false;
            }
        });
    }
    
    // Setup exclusion input handlers
    const pathInput = document.querySelector('#new-excluded-path');
    const extensionInput = document.querySelector('#new-excluded-extension');
    
    if (pathInput) {
        pathInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                app.addExclusion('path');
            }
        });
    }
    
    if (extensionInput) {
        extensionInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                app.addExclusion('extension');
            }
        });
    }
});
