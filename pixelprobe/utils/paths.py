"""Path-boundary-safe prefix matching. Bare startswith/LIKE 'dir%' over-match
siblings: '/media/movies2' starts with '/media/movies'."""
import os
import re
from functools import lru_cache


def is_path_under(path, prefix):
    """True if path equals prefix or is underneath it (lexical comparison)."""
    if not path or not prefix:
        return False
    prefix = prefix.rstrip(os.sep) or os.sep
    if prefix == os.sep:
        return path.startswith(os.sep)
    return path == prefix or path.startswith(prefix + os.sep)


def is_path_excluded(path, exclusion):
    """Match a literal excluded directory or a glob against any path ancestor."""
    if not path or not exclusion:
        return False
    if '*' not in exclusion and '?' not in exclusion:
        return is_path_under(path, exclusion)

    candidate = os.path.normpath(path)
    pattern = os.path.normpath(exclusion)
    matcher = _path_glob_regex(pattern)
    while True:
        if matcher.fullmatch(candidate):
            return True
        parent = os.path.dirname(candidate)
        if parent == candidate:
            return False
        candidate = parent


def glob_has_literal_component(exclusion):
    """True for literal paths, or a glob with a '/' segment free of * and ?
    that is not a dot segment."""
    if '*' not in exclusion and '?' not in exclusion:
        return True
    return any(part and part not in ('.', '..') and '*' not in part and '?' not in part
               for part in exclusion.split('/'))


@lru_cache(maxsize=256)
def _path_glob_regex(pattern):
    expression = ''.join(
        '.*' if character == '*' else
        '.' if character == '?' else
        re.escape(character)
        for character in pattern
    )
    return re.compile(expression)


def like_prefix(directory_path):
    """SQL LIKE pattern for paths under a directory; callers must pass
    escape='\\\\' to .like()."""
    escaped = (directory_path
               .replace('\\', '\\\\')
               .replace('%', '\\%')
               .replace('_', '\\_'))
    return escaped.rstrip(os.sep) + os.sep + '%'
