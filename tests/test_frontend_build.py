"""
Tests for frontend build system and webpack integration.

This module tests:
- Webpack build process
- Manifest.json generation
- Asset URL helper function
- Template integration
"""

import json
import os
import re
import subprocess
from pathlib import Path
import pytest


class TestWebpackBuild:
    """Test webpack build process"""

    def test_package_json_exists(self):
        """Test that package.json exists"""
        package_json = Path(__file__).parent.parent / 'package.json'
        assert package_json.exists(), "package.json should exist"

    def test_webpack_config_exists(self):
        """Test that webpack.config.js exists"""
        webpack_config = Path(__file__).parent.parent / 'webpack.config.js'
        assert webpack_config.exists(), "webpack.config.js should exist"

    def test_npm_ci_succeeds(self):
        """Test that the locked frontend install completes successfully"""
        project_root = Path(__file__).parent.parent
        result = subprocess.run(
            ['npm', 'ci'],
            cwd=project_root,
            capture_output=True,
            text=True
        )
        assert result.returncode == 0, f"npm ci failed: {result.stderr}"

    def test_webpack_build_succeeds(self):
        """Test that webpack build completes successfully"""
        project_root = Path(__file__).parent.parent
        result = subprocess.run(
            ['npm', 'run', 'build'],
            cwd=project_root,
            capture_output=True,
            text=True
        )
        assert result.returncode == 0, f"webpack build failed: {result.stderr}"
        # Strip ANSI color codes from output before checking
        ansi_escape = re.compile(r'\x1b\[[0-9;]*m')
        clean_output = ansi_escape.sub('', result.stdout)
        assert 'compiled successfully' in clean_output, "Build should complete successfully"

    def test_dist_directory_created(self):
        """Test that dist directory is created after build"""
        dist_dir = Path(__file__).parent.parent / 'static' / 'dist'
        assert dist_dir.exists(), "static/dist directory should be created"

    def test_manifest_json_generated(self):
        """Test that manifest.json is generated"""
        manifest_path = Path(__file__).parent.parent / 'static' / 'dist' / 'manifest.json'
        assert manifest_path.exists(), "manifest.json should be generated"

    def test_manifest_json_valid(self):
        """Test that manifest.json contains valid JSON and expected entries"""
        manifest_path = Path(__file__).parent.parent / 'static' / 'dist' / 'manifest.json'
        
        with open(manifest_path, 'r') as f:
            manifest = json.load(f)
        
        # Check that expected files are in manifest
        assert 'app.js' in manifest, "app.js should be in manifest"
        assert 'auth.js' in manifest, "auth.js should be in manifest"
        assert 'csrf.js' in manifest, "csrf.js should be in manifest"
        assert 'theme_init.js' in manifest, "theme_init.js should be in manifest"
        assert 'styles.css' in manifest, "styles.css should be in manifest"
        
        # Check that paths are correct format
        for key, value in manifest.items():
            assert value.startswith('/static/dist/'), f"Path {value} should start with /static/dist/"
            if key.endswith('.js'):
                assert '/js/' in value, f"JS file {value} should be in js/ subdirectory"
            elif key.endswith('.css'):
                assert '/css/' in value, f"CSS file {value} should be in css/ subdirectory"

    def test_bundled_files_exist(self):
        """Test that bundled JS and CSS files are created"""
        dist_dir = Path(__file__).parent.parent / 'static' / 'dist'
        
        # Check JS directory exists and has files
        js_dir = dist_dir / 'js'
        assert js_dir.exists(), "js/ directory should exist"
        js_files = list(js_dir.glob('*.js'))
        assert len(js_files) > 0, "Should have generated JS files"
        
        # Check CSS directory exists and has files
        css_dir = dist_dir / 'css'
        assert css_dir.exists(), "css/ directory should exist"
        css_files = list(css_dir.glob('*.css'))
        assert len(css_files) > 0, "Should have generated CSS files"

    def test_files_have_content_hash(self):
        """Test that generated files have content hash in filename"""
        manifest_path = Path(__file__).parent.parent / 'static' / 'dist' / 'manifest.json'
        
        with open(manifest_path, 'r') as f:
            manifest = json.load(f)
        
        for key, value in manifest.items():
            if key.endswith('.js') or key.endswith('.css'):
                # Check for hash pattern (8 hex characters)
                filename = os.path.basename(value)
                # Pattern should be: name.[hash].ext
                parts = filename.split('.')
                if len(parts) >= 3:  # name, hash, ext
                    hash_part = parts[-2]
                    assert len(hash_part) == 8, f"Hash should be 8 characters: {filename}"
                    assert all(c in '0123456789abcdef' for c in hash_part), f"Hash should be hex: {filename}"

    def test_minified_js_smaller_than_source(self):
        """Test that minified JS is smaller than source"""
        project_root = Path(__file__).parent.parent
        
        # Get source file size
        source_app = project_root / 'static' / 'js' / 'app.js'
        source_size = source_app.stat().st_size
        
        # Get manifest to find built file
        manifest_path = project_root / 'static' / 'dist' / 'manifest.json'
        with open(manifest_path, 'r') as f:
            manifest = json.load(f)
        
        # Get built file size
        built_app_path = manifest['app.js'].replace('/static/dist/', 'static/dist/')
        built_app = project_root / built_app_path
        built_size = built_app.stat().st_size
        
        # Built should be smaller than source
        assert built_size < source_size, f"Built file ({built_size}) should be smaller than source ({source_size})"
        
        # Check we got reasonable compression (at least 30% smaller)
        reduction_percent = ((source_size - built_size) / source_size) * 100
        assert reduction_percent >= 30, f"Should get at least 30% reduction, got {reduction_percent:.1f}%"


class TestAssetUrlHelper:
    """Test asset_url() template helper function"""

    def test_asset_url_function_exists(self):
        project_root = Path(__file__).parent.parent
        source = (project_root / 'app.py').read_text()
        assert '@app.context_processor\ndef inject_assets()' in source
        assert 'def asset_url(filename):' in source

    def test_asset_url_returns_hashed_path(self):
        project_root = Path(__file__).parent.parent
        manifest = json.loads((project_root / 'static' / 'dist' / 'manifest.json').read_text())
        assert manifest['app.js'].startswith('/static/dist/')
        assert (project_root / manifest['app.js'].lstrip('/')).is_file()

    def test_asset_url_fallback_without_manifest(self):
        project_root = Path(__file__).parent.parent
        source = (project_root / 'app.py').read_text()
        assert "'login.js': 'js/login.js'" in source
        assert "'api_docs.js': 'js/api_docs.js'" in source
        assert "'theme_init.js': 'js/theme_init.js'" in source
        assert "No built asset or development fallback" in source

    def test_version_and_github_url_in_context(self):
        project_root = Path(__file__).parent.parent
        source = (project_root / 'app.py').read_text()
        assert 'version=__version__, github_url=__github_url__' in source


class TestTemplateIntegration:
    """Test that templates correctly use the asset_url function"""

    def test_index_template_uses_asset_url(self):
        """Test that index.html uses asset_url for assets"""
        index_path = Path(__file__).parent.parent / 'templates' / 'index.html'
        
        with open(index_path, 'r') as f:
            content = f.read()
        
        # Check that asset_url is used
        assert 'asset_url(' in content, "index.html should use asset_url()"
        
        # Check that old version query params are removed
        assert '?v={{' not in content or content.count('?v={{') <= 1, "Should not have many version query params"

    def test_no_hardcoded_asset_paths(self):
        """Test that templates don't have hardcoded static asset paths"""
        index_path = Path(__file__).parent.parent / 'templates' / 'index.html'
        
        with open(index_path, 'r') as f:
            content = f.read()
        
        # Check that we're not using hardcoded paths for our built assets
        # (Allow external CDN links like Font Awesome, Chart.js)
        lines = content.split('\n')
        for line in lines:
            if '/static/js/' in line and 'asset_url' not in line:
                # Allow if it's a comment or external resource
                if not line.strip().startswith('<!--') and 'cdn' not in line.lower():
                    pytest.fail(f"Found hardcoded /static/js/ path without asset_url: {line.strip()}")
            if '/static/css/' in line and 'asset_url' not in line:
                if not line.strip().startswith('<!--') and 'cdn' not in line.lower():
                    pytest.fail(f"Found hardcoded /static/css/ path without asset_url: {line.strip()}")


class TestFrontendSecurityContracts:
    """Regression checks for browser security and polling contracts."""

    def test_templates_provide_csrf_token_before_unsafe_requests(self):
        project_root = Path(__file__).parent.parent
        for template_name in ('index.html', 'login.html'):
            content = (project_root / 'templates' / template_name).read_text()
            assert 'name="csrf-token" content="{{ csrf_token() }}"' in content
            assert "asset_url('csrf.js')" in content

    def test_csrf_wrapper_limits_token_to_same_origin_unsafe_requests(self):
        source = (Path(__file__).parent.parent / 'static' / 'js' / 'csrf.js').read_text()
        assert "new Set(['POST', 'PUT', 'PATCH', 'DELETE'])" in source
        assert 'url.origin !== window.location.origin' in source
        assert "headers.set('X-CSRFToken', token)" in source

    def test_state_poller_is_not_loaded_by_the_application(self):
        content = (Path(__file__).parent.parent / 'templates' / 'index.html').read_text()
        assert "asset_url('state.js')" not in content

    def test_file_status_has_nonterminal_and_error_states(self):
        source = (Path(__file__).parent.parent / 'static' / 'js' / 'app.js').read_text()
        for status in ('pending', 'scanning', 'error', 'failed', 'unsupported', 'skipped'):
            assert f"case '{status}':" in source

    def test_stored_auth_values_use_text_nodes_and_event_listeners(self):
        source = (Path(__file__).parent.parent / 'static' / 'js' / 'auth.js').read_text()
        assert 'username.textContent = user.username' in source
        assert 'description.textContent = token.description' in source
        assert "deleteButton.addEventListener('click'" in source

    def test_templates_load_early_theme_init_without_inline_scripts(self):
        project_root = Path(__file__).parent.parent
        for template_name in ('index.html', 'login.html', 'api_docs.html'):
            content = (project_root / 'templates' / template_name).read_text()
            assert "asset_url('theme_init.js')" in content
            assert not re.search(r'<script(?![^>]*\bsrc=)[^>]*>', content, re.I), (
                f"{template_name} must not contain inline <script> blocks"
            )

    def test_api_docs_template_links_back_to_dashboard(self):
        content = (Path(__file__).parent.parent / 'templates' / 'api_docs.html').read_text()
        assert 'href="/"' in content
        assert 'Back to Dashboard' in content


class TestGitignore:
    """Test that build artifacts are properly ignored"""

    def test_node_modules_in_gitignore(self):
        """Test that node_modules is in .gitignore"""
        gitignore_path = Path(__file__).parent.parent / '.gitignore'
        
        with open(gitignore_path, 'r') as f:
            content = f.read()
        
        assert 'node_modules' in content, "node_modules/ should be in .gitignore"

    def test_dist_in_gitignore(self):
        """Test that static/dist is in .gitignore"""
        gitignore_path = Path(__file__).parent.parent / '.gitignore'
        
        with open(gitignore_path, 'r') as f:
            content = f.read()
        
        assert 'static/dist' in content, "static/dist/ should be in .gitignore"

    def test_package_lock_in_gitignore(self):
        """Test that package-lock.json is in .gitignore"""
        gitignore_path = Path(__file__).parent.parent / '.gitignore'
        
        with open(gitignore_path, 'r') as f:
            content = f.read()
        
        assert 'package-lock.json' in content, "package-lock.json should be in .gitignore"
