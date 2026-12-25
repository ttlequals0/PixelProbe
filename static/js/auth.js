/**
 * Authentication and User Management Module for PixelProbe
 */

const AuthManager = {
    currentUser: null,

    async init() {
        await this.checkAuthStatus();
        this.updateUI();
    },

    async checkAuthStatus() {
        try {
            const response = await fetch('/api/auth/status');
            const data = await response.json();

            if (!data.authenticated) {
                window.location.href = '/login';
                return;
            }

            this.currentUser = data.user;
            this.updateUserDisplay();
        } catch (error) {
            window.location.href = '/login';
        }
    },

    updateUI() {
        this.updateUserDisplay();
        document.querySelectorAll('.admin-only').forEach(el => {
            el.style.display = this.currentUser && this.currentUser.is_admin ? '' : 'none';
        });
    },

    updateUserDisplay() {
        const userDisplay = document.getElementById('currentUserDisplay');
        if (userDisplay && this.currentUser) {
            userDisplay.textContent = this.currentUser.username;
        }
    },

    async logout() {
        try {
            const response = await fetch('/api/auth/logout', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Accept': 'application/json' }
            });
            if (!response.ok) {
                this.showNotification('Logout failed. Your session is still active.', 'error');
                return;
            }
            this.redirectToLogin();
        } catch (error) {
            this.showNotification('Logout failed. Your session is still active.', 'error');
        }
    },

    redirectToLogin() {
        window.location.href = '/login';
    },

    openAuthModal(modal, options = {}) {
        if (window.app && typeof window.app.openModal === 'function') {
            window.app.openModal(modal, options);
        } else if (modal) {
            modal.style.display = 'block';
        }
    },

    closeAuthModal(modal) {
        if (window.app && typeof window.app.closeModal === 'function') {
            window.app.closeModal(modal);
        } else if (modal) {
            modal.style.display = 'none';
        }
    },

    async confirmAction(title, message, confirmText = 'Delete') {
        if (window.app && typeof window.app.showConfirmModal === 'function') {
            return window.app.showConfirmModal(title, message, { confirmText, danger: true });
        }
        return false;
    },

    async showUserManagement() {
        let modal = document.getElementById('userManagementModal');
        if (!modal) {
            modal = this.createUserManagementModal();
        }
        const usersList = document.getElementById('usersList');
        if (usersList) {
            usersList.innerHTML = '<div class="loading">Loading users...</div>';
        }
        this.openAuthModal(modal);
        await this.loadUsers();
    },

    async loadUsers() {
        const usersList = document.getElementById('usersList');
        if (!usersList) return;
        try {
            const response = await fetch('/api/users');
            if (response && response.ok === false) {
                throw new Error('Failed to load users');
            }
            const data = await response.json();
            const users = Array.isArray(data.users) ? data.users : [];
            usersList.replaceChildren();

            if (users.length === 0) {
                const empty = document.createElement('div');
                empty.className = 'entity-empty';
                empty.textContent = 'No users found.';
                usersList.appendChild(empty);
                return;
            }

            users.forEach(user => {
                const userItem = document.createElement('div');
                userItem.className = 'entity-item';

                const meta = document.createElement('div');
                meta.className = 'entity-meta';

                const titleRow = document.createElement('div');
                titleRow.className = 'entity-title-row';
                const username = document.createElement('strong');
                username.textContent = user.username;
                titleRow.appendChild(username);
                if (user.is_admin) {
                    const badge = document.createElement('span');
                    badge.className = 'badge badge-info';
                    badge.textContent = 'ADMIN';
                    titleRow.appendChild(badge);
                }

                const email = document.createElement('div');
                email.className = 'entity-sub';
                email.textContent = user.email || '';

                meta.append(titleRow, email);
                userItem.appendChild(meta);

                if (!this.currentUser || user.id !== this.currentUser.id) {
                    const deleteButton = document.createElement('button');
                    deleteButton.type = 'button';
                    deleteButton.className = 'btn btn-sm btn-danger btn-icon-sq';
                    deleteButton.title = 'Delete user';
                    deleteButton.setAttribute('aria-label', `Delete ${user.username}`);
                    deleteButton.innerHTML = '<i class="fas fa-trash" aria-hidden="true"></i>';
                    deleteButton.addEventListener('click', () => this.deleteUser(user.id));
                    userItem.appendChild(deleteButton);
                }
                usersList.appendChild(userItem);
            });
        } catch (error) {
            usersList.replaceChildren();
            const errEl = document.createElement('div');
            errEl.className = 'entity-empty text-danger';
            errEl.textContent = 'Could not load users.';
            usersList.appendChild(errEl);
            this.showNotification('Failed to load users', 'error');
        }
    },

    async createUser(event) {
        event.preventDefault();
        const form = event.target;
        const submitBtn = form.querySelector('button[type="submit"]');
        const formData = new FormData(form);
        if (submitBtn) submitBtn.disabled = true;

        try {
            const response = await fetch('/api/users', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    username: formData.get('username'),
                    email: formData.get('email'),
                    password: formData.get('password'),
                    is_admin: formData.get('is_admin') === 'on'
                })
            });

            if (response.ok) {
                form.reset();
                await this.loadUsers();
                this.showNotification('User created', 'success');
            } else {
                const error = await response.json();
                this.showNotification(error.error || 'Failed to create user', 'error');
            }
        } catch (error) {
            this.showNotification('Failed to create user', 'error');
        } finally {
            if (submitBtn) submitBtn.disabled = false;
        }
    },

    async deleteUser(userId) {
        const confirmed = await this.confirmAction(
            'Delete User',
            'Delete this user account? This cannot be undone.',
            'Delete'
        );
        if (!confirmed) return;

        try {
            const response = await fetch(`/api/users/${userId}`, {
                method: 'DELETE'
            });

            if (response.ok) {
                await this.loadUsers();
                this.showNotification('User deleted', 'success');
            } else {
                const error = await response.json();
                this.showNotification(error.error || 'Failed to delete user', 'error');
            }
        } catch (error) {
            this.showNotification('Failed to delete user', 'error');
        }
    },

    async showApiTokens() {
        let modal = document.getElementById('apiTokensModal');
        if (!modal) {
            modal = this.createApiTokensModal();
        }
        const tokensList = document.getElementById('tokensList');
        if (tokensList) {
            tokensList.innerHTML = '<div class="loading">Loading tokens...</div>';
        }
        this.openAuthModal(modal);
        await this.loadApiTokens();
    },

    async loadApiTokens() {
        const tokensList = document.getElementById('tokensList');
        if (!tokensList) return;
        try {
            const response = await fetch('/api/tokens');
            if (response && response.ok === false) {
                throw new Error('Failed to load tokens');
            }
            const data = await response.json();
            const tokens = Array.isArray(data.tokens) ? data.tokens : [];
            tokensList.replaceChildren();

            if (tokens.length === 0) {
                const empty = document.createElement('div');
                empty.className = 'entity-empty';
                empty.textContent = 'No API tokens created yet.';
                tokensList.appendChild(empty);
                return;
            }

            tokens.forEach(token => {
                const tokenItem = document.createElement('div');
                tokenItem.className = 'entity-item';

                const tokenDetails = [];
                tokenDetails.push(`Created: ${new Date(token.created_at).toLocaleDateString()}`);
                if (token.last_used) {
                    tokenDetails.push(`Last used: ${new Date(token.last_used).toLocaleDateString()}`);
                }
                if (token.expires_at) {
                    tokenDetails.push(`Expires: ${new Date(token.expires_at).toLocaleDateString()}`);
                }

                const meta = document.createElement('div');
                meta.className = 'entity-meta';
                const titleRow = document.createElement('div');
                titleRow.className = 'entity-title-row';
                const description = document.createElement('strong');
                description.textContent = token.description || 'Unnamed Token';
                titleRow.appendChild(description);

                const metadata = document.createElement('div');
                metadata.className = 'entity-sub';
                metadata.textContent = tokenDetails.join(' | ');

                meta.append(titleRow, metadata);

                const deleteButton = document.createElement('button');
                deleteButton.type = 'button';
                deleteButton.className = 'btn btn-sm btn-danger btn-icon-sq';
                deleteButton.title = 'Delete token';
                deleteButton.setAttribute('aria-label', `Delete token ${token.description || 'Unnamed Token'}`);
                deleteButton.innerHTML = '<i class="fas fa-trash" aria-hidden="true"></i>';
                deleteButton.addEventListener('click', () => this.deleteToken(token.id));

                tokenItem.append(meta, deleteButton);
                tokensList.appendChild(tokenItem);
            });
        } catch (error) {
            tokensList.replaceChildren();
            const errEl = document.createElement('div');
            errEl.className = 'entity-empty text-danger';
            errEl.textContent = 'Could not load API tokens.';
            tokensList.appendChild(errEl);
            this.showNotification('Failed to load API tokens', 'error');
        }
    },

    async createToken(event) {
        event.preventDefault();
        const form = event.target;
        const submitBtn = form.querySelector('button[type="submit"]');
        const formData = new FormData(form);
        if (submitBtn) submitBtn.disabled = true;

        try {
            const response = await fetch('/api/tokens', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    description: formData.get('description'),
                    expires_in_days: formData.get('expires_in_days') || null
                })
            });

            if (response.ok) {
                const data = await response.json();
                this.showTokenDisplay(data.token);
                form.reset();
                await this.loadApiTokens();
            } else {
                const error = await response.json();
                this.showNotification(error.error || 'Failed to create token', 'error');
            }
        } catch (error) {
            this.showNotification('Failed to create token', 'error');
        } finally {
            if (submitBtn) submitBtn.disabled = false;
        }
    },

    async deleteToken(tokenId) {
        const confirmed = await this.confirmAction(
            'Delete API Token',
            'Delete this API token? Clients using it will lose access.',
            'Delete'
        );
        if (!confirmed) return;

        try {
            const response = await fetch(`/api/tokens/${tokenId}`, {
                method: 'DELETE'
            });

            if (response.ok) {
                await this.loadApiTokens();
                this.showNotification('Token deleted', 'success');
            } else {
                const error = await response.json();
                this.showNotification(error.error || 'Failed to delete token', 'error');
            }
        } catch (error) {
            this.showNotification('Failed to delete token', 'error');
        }
    },

    showChangePassword() {
        let modal = document.getElementById('changePasswordModal');
        if (!modal) {
            modal = this.createChangePasswordModal();
        }
        const form = modal.querySelector('form');
        if (form) form.reset();
        this.openAuthModal(modal);
    },

    async changePassword(event) {
        event.preventDefault();
        const form = event.target;
        const submitBtn = form.querySelector('button[type="submit"]');
        const formData = new FormData(form);

        const newPassword = formData.get('new_password');
        const confirmPassword = formData.get('confirm_password');

        if (newPassword !== confirmPassword) {
            this.showNotification('Passwords do not match', 'error');
            return;
        }

        if (submitBtn) submitBtn.disabled = true;

        try {
            const response = await fetch(`/api/users/${this.currentUser.id}/password`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    current_password: formData.get('current_password'),
                    new_password: newPassword
                })
            });

            if (response.ok) {
                form.reset();
                this.closeAuthModal(document.getElementById('changePasswordModal'));
                this.showNotification('Password changed', 'success');
            } else {
                const error = await response.json();
                this.showNotification(error.error || 'Failed to change password', 'error');
            }
        } catch (error) {
            this.showNotification('Failed to change password', 'error');
        } finally {
            if (submitBtn) submitBtn.disabled = false;
        }
    },

    showNotification(message, type = 'info') {
        if (window.app && window.app.showNotification) {
            window.app.showNotification(message, type);
        }
    },

    showTokenDisplay(token) {
        const modal = document.createElement('div');
        modal.className = 'modal modal-nested';
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        modal.setAttribute('aria-labelledby', 'tokenCreatedTitle');
        modal.innerHTML = `
            <div class="modal-content">
                <div class="modal-header">
                    <h3 class="modal-title" id="tokenCreatedTitle">API Token Created</h3>
                    <button class="modal-close" type="button" aria-label="Close">&times;</button>
                </div>
                <div class="modal-body">
                    <div class="status-banner status-banner-warning">
                        <i class="fas fa-exclamation-triangle" aria-hidden="true"></i>
                        <span><strong>Copy this token now.</strong> It will not be shown again.</span>
                    </div>
                    <div class="token-copy-row">
                        <input type="text" readonly id="tokenValue" class="form-control" aria-label="Generated API token">
                        <button class="btn btn-primary btn-sm" type="button" id="copyTokenBtn">
                            <i class="fas fa-copy" aria-hidden="true"></i> Copy
                        </button>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(modal);
        const tokenInput = modal.querySelector('#tokenValue');
        const copyBtn = modal.querySelector('#copyTokenBtn');
        tokenInput.value = token;

        const closeAndRemove = () => {
            this.closeAuthModal(modal);
            modal.remove();
        };
        modal.querySelector('.modal-close').addEventListener('click', closeAndRemove);
        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeAndRemove();
        });
        copyBtn.addEventListener('click', () => this.copyToken(tokenInput, copyBtn));
        this.openAuthModal(modal, { nested: true, removeOnClose: true });
    },

    async copyToken(tokenInputEl = null, copyBtnEl = null) {
        const tokenInput = tokenInputEl || document.getElementById('tokenValue');
        if (!tokenInput) return;
        const value = tokenInput.value;
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(value);
            } else {
                tokenInput.select();
                document.execCommand('copy');
            }
            if (copyBtnEl) {
                copyBtnEl.innerHTML = '<i class="fas fa-check" aria-hidden="true"></i> Copied';
            }
            this.showNotification('Token copied to clipboard', 'success');
        } catch (error) {
            tokenInput.select();
            this.showNotification('Select the token and copy it manually', 'warning');
        }
    },

    createUserManagementModal() {
        const modal = document.createElement('div');
        modal.id = 'userManagementModal';
        modal.className = 'modal';
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        modal.setAttribute('aria-labelledby', 'userManagementTitle');
        modal.innerHTML = `
            <div class="modal-content">
                <div class="modal-header">
                    <h3 class="modal-title" id="userManagementTitle">User Management</h3>
                    <button class="modal-close" type="button" aria-label="Close">&times;</button>
                </div>
                <div class="modal-body">
                    <div class="entity-section">
                        <h4>Create New User</h4>
                        <form>
                            <div class="auth-form-grid">
                                <div class="form-group">
                                    <label for="new-user-username">Username</label>
                                    <input id="new-user-username" type="text" name="username" class="form-control" placeholder="jdoe" required autocomplete="off">
                                </div>
                                <div class="form-group">
                                    <label for="new-user-email">Email</label>
                                    <input id="new-user-email" type="email" name="email" class="form-control" placeholder="jdoe@example.com" required autocomplete="off">
                                </div>
                            </div>
                            <div class="form-group">
                                <label for="new-user-password">Password (min 8 characters)</label>
                                <input id="new-user-password" type="password" name="password" class="form-control" placeholder="Enter password" required minlength="8" autocomplete="new-password">
                            </div>
                            <div class="d-flex justify-content-between align-items-center gap-2">
                                <label class="form-check-line mb-0" for="new-user-admin">
                                    <input id="new-user-admin" type="checkbox" name="is_admin">
                                    <span>Admin Access</span>
                                </label>
                                <button type="submit" class="btn btn-primary btn-sm">
                                    <i class="fas fa-plus" aria-hidden="true"></i> Create User
                                </button>
                            </div>
                        </form>
                    </div>

                    <div class="entity-section">
                        <h4>Existing Users</h4>
                        <div id="usersList" class="entity-list">
                            <div class="loading">Loading...</div>
                        </div>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(modal);
        modal.querySelector('.modal-close').addEventListener('click', () => this.closeAuthModal(modal));
        modal.addEventListener('click', (e) => {
            if (e.target === modal) this.closeAuthModal(modal);
        });
        modal.querySelector('form').addEventListener('submit', (event) => this.createUser(event));
        return modal;
    },

    createApiTokensModal() {
        const modal = document.createElement('div');
        modal.id = 'apiTokensModal';
        modal.className = 'modal';
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        modal.setAttribute('aria-labelledby', 'apiTokensTitle');
        modal.innerHTML = `
            <div class="modal-content">
                <div class="modal-header">
                    <h3 class="modal-title" id="apiTokensTitle">API Tokens</h3>
                    <button class="modal-close" type="button" aria-label="Close">&times;</button>
                </div>
                <div class="modal-body">
                    <div class="entity-section">
                        <h4>Create New Token</h4>
                        <form>
                            <div class="token-form-row">
                                <div class="form-group token-desc-group">
                                    <label for="new-token-description">Description</label>
                                    <input id="new-token-description" type="text" name="description" class="form-control" placeholder="e.g. Home Assistant" required>
                                </div>
                                <div class="form-group token-days-group">
                                    <label for="new-token-days">Expires (days)</label>
                                    <input id="new-token-days" type="number" name="expires_in_days" class="form-control" placeholder="Never" min="1">
                                </div>
                                <button type="submit" class="btn btn-primary btn-sm">
                                    <i class="fas fa-plus" aria-hidden="true"></i> Add
                                </button>
                            </div>
                            <small class="form-text">Leave expiration empty for a token that never expires.</small>
                        </form>
                    </div>

                    <div class="entity-section">
                        <h4>Existing Tokens</h4>
                        <div id="tokensList" class="entity-list">
                            <div class="loading">Loading...</div>
                        </div>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(modal);
        modal.querySelector('.modal-close').addEventListener('click', () => this.closeAuthModal(modal));
        modal.addEventListener('click', (e) => {
            if (e.target === modal) this.closeAuthModal(modal);
        });
        modal.querySelector('form').addEventListener('submit', (event) => this.createToken(event));
        return modal;
    },

    createChangePasswordModal() {
        const modal = document.createElement('div');
        modal.id = 'changePasswordModal';
        modal.className = 'modal';
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        modal.setAttribute('aria-labelledby', 'changePasswordTitle');
        modal.innerHTML = `
            <div class="modal-content">
                <div class="modal-header">
                    <h3 class="modal-title" id="changePasswordTitle">Change Password</h3>
                    <button class="modal-close" type="button" aria-label="Close">&times;</button>
                </div>
                <form>
                    <div class="modal-body">
                        <div class="form-group">
                            <label for="current-password-input">Current Password</label>
                            <input id="current-password-input" type="password" name="current_password" class="form-control" placeholder="Enter current password" required autocomplete="current-password">
                        </div>
                        <div class="form-group">
                            <label for="new-password-input">New Password</label>
                            <input id="new-password-input" type="password" name="new_password" class="form-control" placeholder="Minimum 8 characters" required minlength="8" autocomplete="new-password">
                            <small class="form-text">Use at least 8 characters.</small>
                        </div>
                        <div class="form-group mb-0">
                            <label for="confirm-password-input">Confirm New Password</label>
                            <input id="confirm-password-input" type="password" name="confirm_password" class="form-control" placeholder="Re-enter new password" required minlength="8" autocomplete="new-password">
                        </div>
                    </div>
                    <div class="modal-footer modal-footer-end">
                        <button type="button" class="btn btn-secondary btn-sm" data-auth-close>Cancel</button>
                        <button type="submit" class="btn btn-primary btn-sm">
                            <i class="fas fa-lock" aria-hidden="true"></i> Update Password
                        </button>
                    </div>
                </form>
            </div>
        `;
        document.body.appendChild(modal);
        modal.querySelector('.modal-close').addEventListener('click', () => this.closeAuthModal(modal));
        modal.querySelector('[data-auth-close]').addEventListener('click', () => this.closeAuthModal(modal));
        modal.addEventListener('click', (e) => {
            if (e.target === modal) this.closeAuthModal(modal);
        });
        modal.querySelector('form').addEventListener('submit', (event) => this.changePassword(event));
        return modal;
    }
};

document.addEventListener('DOMContentLoaded', () => {
    AuthManager.init();
});

window.AuthManager = AuthManager;
