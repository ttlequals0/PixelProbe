        let isFirstRun = false;
        let setupMode = false;

        // Theme management synced with theme_init.js and main app
        const themeToggle = document.getElementById('themeToggle');
        const themeIcon = document.getElementById('themeIcon');

        function applyLoginTheme(isDark) {
            document.documentElement.classList.toggle('dark-mode', isDark);
            document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
            document.body.classList.toggle('dark-mode', isDark);
            if (themeIcon) {
                themeIcon.className = isDark ? 'fas fa-sun' : 'fas fa-moon';
            }
            if (themeToggle) {
                themeToggle.setAttribute('aria-label', isDark ? 'Switch to light mode' : 'Switch to dark mode');
            }
        }

        const storedTheme = localStorage.getItem('theme');
        const initialDark = storedTheme === 'dark' || (
            storedTheme !== 'light' &&
            window.matchMedia &&
            window.matchMedia('(prefers-color-scheme: dark)').matches
        );
        applyLoginTheme(initialDark);

        if (themeToggle) {
            themeToggle.addEventListener('click', () => {
                const nextDark = !document.body.classList.contains('dark-mode');
                applyLoginTheme(nextDark);
                localStorage.setItem('theme', nextDark ? 'dark' : 'light');
            });
        }

        // Check authentication status on load
        window.addEventListener('DOMContentLoaded', async () => {
            try {
                const response = await fetch('/api/auth/status');
                const data = await response.json();

                if (data.authenticated) {
                    window.location.href = '/';
                    return;
                }

                if (data.first_run) {
                    isFirstRun = true;
                    setupMode = true;
                    document.getElementById('firstRunNotice').style.display = 'block';
                    document.getElementById('usernameGroup').style.display = 'none';
                    document.getElementById('rememberGroup').style.display = 'none';
                    document.getElementById('passwordRequirements').style.display = 'block';
                    document.getElementById('confirmPasswordGroup').style.display = 'block';
                    document.getElementById('confirmPassword').setAttribute('required', 'required');
                    document.getElementById('btnText').textContent = 'Create Admin Account';
                    document.getElementById('username').removeAttribute('required');
                    document.getElementById('password').setAttribute('autocomplete', 'new-password');
                }
            } catch (error) {
                console.error('Failed to check auth status:', error);
            }
        });

        document.getElementById('loginForm').addEventListener('submit', async (e) => {
            e.preventDefault();

            const errorDiv = document.getElementById('errorMessage');
            const successDiv = document.getElementById('successMessage');
            const submitBtn = document.getElementById('submitBtn');
            const btnText = document.getElementById('btnText');
            const spinner = document.getElementById('loadingSpinner');

            errorDiv.style.display = 'none';
            successDiv.style.display = 'none';

            const idleLabel = btnText.textContent;
            submitBtn.disabled = true;
            btnText.textContent = setupMode ? 'Saving...' : 'Signing in...';
            spinner.style.display = 'block';

            const password = document.getElementById('password').value;
            const confirmPassword = document.getElementById('confirmPassword').value;

            if (setupMode && password !== confirmPassword) {
                errorDiv.textContent = 'Passwords do not match';
                errorDiv.style.display = 'block';
                submitBtn.disabled = false;
                btnText.textContent = idleLabel;
                spinner.style.display = 'none';
                return;
            }

            try {
                let response;

                if (isFirstRun && setupMode) {
                    response = await fetch('/api/auth/setup', {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                        },
                        body: JSON.stringify({ password })
                    });
                } else {
                    const username = document.getElementById('username').value || 'admin';
                    const remember = document.getElementById('remember').checked;

                    response = await fetch('/api/auth/login', {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                        },
                        body: JSON.stringify({ username, password, remember })
                    });
                }

                const data = await response.json();

                if (response.ok) {
                    successDiv.textContent = data.message || 'Signed in.';
                    successDiv.style.display = 'block';

                    setTimeout(() => {
                        window.location.href = '/';
                    }, 500);
                } else {
                    if (data.first_setup) {
                        setupMode = true;
                        document.getElementById('firstRunNotice').style.display = 'block';
                        document.getElementById('firstRunNotice').innerHTML =
                            '<strong>First-time setup</strong><br>' +
                            'Set an admin password with at least 8 characters.';
                        document.getElementById('passwordRequirements').style.display = 'block';
                        document.getElementById('confirmPasswordGroup').style.display = 'block';
                        document.getElementById('confirmPassword').setAttribute('required', 'required');
                        btnText.textContent = 'Set Password';
                        document.getElementById('password').value = '';
                        document.getElementById('confirmPassword').value = '';
                        document.getElementById('password').setAttribute('autocomplete', 'new-password');
                        document.getElementById('password').focus();
                        return;
                    } else {
                        errorDiv.textContent = data.error || 'Login failed';
                        errorDiv.style.display = 'block';
                        btnText.textContent = idleLabel;
                    }
                }
            } catch (error) {
                errorDiv.textContent = 'Could not connect. Try again.';
                errorDiv.style.display = 'block';
                btnText.textContent = idleLabel;
                console.error('Login error:', error);
            } finally {
                submitBtn.disabled = false;
                spinner.style.display = 'none';
            }
        });

        // Auto-focus username or password field
        window.addEventListener('load', () => {
            if (isFirstRun || setupMode) {
                document.getElementById('password').focus();
            } else {
                document.getElementById('username').focus();
            }
        });
