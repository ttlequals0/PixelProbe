"""Unit tests for path-boundary-safe prefix helpers"""

from pixelprobe.utils.paths import glob_has_literal_component, is_path_excluded, is_path_under, like_prefix


class TestIsPathUnder:

    def test_child_path_matches(self):
        assert is_path_under('/media/movies/film.mkv', '/media/movies') is True

    def test_exact_prefix_matches(self):
        assert is_path_under('/media/movies', '/media/movies') is True

    def test_sibling_directory_does_not_match(self):
        assert is_path_under('/media/movies2/film.mkv', '/media/movies') is False
        assert is_path_under('/media/movies2', '/media/movies') is False

    def test_trailing_slash_on_prefix(self):
        assert is_path_under('/media/movies/film.mkv', '/media/movies/') is True
        assert is_path_under('/media/movies2/film.mkv', '/media/movies/') is False

    def test_root_prefix(self):
        assert is_path_under('/anything', '/') is True

    def test_empty_inputs(self):
        assert is_path_under('', '/media') is False
        assert is_path_under('/media/x', '') is False


class TestLikePrefix:

    def test_plain_directory(self):
        assert like_prefix('/media/movies') == '/media/movies/%'

    def test_trailing_slash_stripped(self):
        assert like_prefix('/media/movies/') == '/media/movies/%'

    def test_percent_escaped(self):
        assert like_prefix('/media/100% legit') == '/media/100\\% legit/%'

    def test_underscore_escaped(self):
        assert like_prefix('/media/tv_shows') == '/media/tv\\_shows/%'

    def test_backslash_escaped(self):
        assert like_prefix('/media/back\\slash') == '/media/back\\\\slash/%'

    def test_sibling_cannot_match(self):
        # '/media/a/%' must not match '/media/abc/file'
        pattern = like_prefix('/media/a')
        assert pattern == '/media/a/%'
        assert not '/media/abc/file'.startswith(pattern[:-1])


class TestIsPathExcluded:

    def test_glob_excludes_matching_directory_and_descendants(self):
        assert is_path_excluded('/media/photo/album/@eaDir', '*/@eaDir')
        assert is_path_excluded('/media/photo/album/@eaDir/thumb.jpg', '*/@eaDir')

    def test_glob_does_not_exclude_parent_or_other_directories(self):
        assert not is_path_excluded('/media/photo/album', '*/@eaDir')
        assert not is_path_excluded('/media/photo/album/thumb.jpg', '*/@eaDir')

    def test_literal_exclusion_remains_boundary_safe(self):
        assert is_path_excluded('/media/photo/immich/thumbs/a.jpg',
                                '/media/photo/immich/thumbs')
        assert not is_path_excluded('/media/photo/immich/thumbstack/a.jpg',
                                    '/media/photo/immich/thumbs')


class TestGlobHasLiteralComponent:

    def test_overbroad_globs_rejected(self):
        for value in ('*', '/*', '*/*', '?', '/?/*', '**', '*/?', './*', '../*'):
            assert glob_has_literal_component(value) is False, value

    def test_globs_with_literal_segment_accepted(self):
        for value in ('*/@eaDir', '/media/*', '/media/*/@eaDir', '*/Movie [1080p]'):
            assert glob_has_literal_component(value) is True, value

    def test_partial_wildcard_segment_is_not_literal(self):
        assert glob_has_literal_component('*cache*') is False

    def test_literal_paths_unaffected(self):
        for value in ('/media/movies', 'movies', '/'):
            assert glob_has_literal_component(value) is True, value
