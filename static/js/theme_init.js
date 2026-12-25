(function initPixelProbeTheme() {
    var theme = null;
    try {
        theme = window.localStorage.getItem('theme');
    } catch (err) {
        theme = null;
    }
    if (theme !== 'dark' && theme !== 'light') {
        var prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
        theme = prefersDark ? 'dark' : 'light';
    }
    var isDark = theme === 'dark';
    document.documentElement.classList.toggle('dark-mode', isDark);
    document.documentElement.dataset.theme = theme;
    if (document.body) {
        document.body.classList.toggle('dark-mode', isDark);
    } else {
        document.addEventListener('DOMContentLoaded', function syncBodyTheme() {
            if (document.body) {
                document.body.classList.toggle('dark-mode', document.documentElement.classList.contains('dark-mode'));
            }
        });
    }
})();
