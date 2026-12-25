"""bcrypt 5 raises on passwords over 72 bytes; User must keep the legacy truncation."""
import bcrypt

from pixelprobe.auth import authenticate_user
from pixelprobe.models import db, User

LONG_ASCII = 'a' * 80
# 40 x 3-byte chars = 120 bytes; the 72-byte cut lands on a char boundary
LONG_UTF8 = '\u20ac' * 40
# 71 ASCII bytes + 3-byte char: the 72-byte cut splits the char
SPLIT_UTF8 = 'b' * 71 + '\u20ac' * 5


def _legacy_hash(password):
    # bcrypt 4 silently used the first 72 bytes
    return bcrypt.hashpw(password.encode('utf-8')[:72], bcrypt.gensalt()).decode('utf-8')


def test_set_password_over_72_bytes_does_not_raise():
    for pw in (LONG_ASCII, LONG_UTF8, SPLIT_UTF8):
        user = User(username='u', email='u@example.com')
        user.set_password(pw)
        assert user.check_password(pw)


def test_check_password_over_72_bytes_against_legacy_hash():
    for pw in (LONG_ASCII, LONG_UTF8, SPLIT_UTF8):
        user = User(username='u', email='u@example.com')
        user.password_hash = _legacy_hash(pw)
        assert user.check_password(pw)
        assert not user.check_password(pw[:10])


def test_truncation_is_by_bytes_not_characters():
    user = User(username='u', email='u@example.com')
    user.password_hash = _legacy_hash(LONG_UTF8)
    # same first 72 bytes (24 chars), different tail: bcrypt only ever saw 72 bytes
    assert user.check_password('\u20ac' * 24 + 'tail')
    assert not user.check_password('\u20ac' * 23)


def test_login_with_long_password_returns_user(app):
    with app.app_context():
        db.create_all()
        user = User(username='longpw', email='longpw@example.com')
        user.password_hash = _legacy_hash(SPLIT_UTF8)
        db.session.add(user)
        db.session.commit()
        assert authenticate_user('longpw', SPLIT_UTF8) is not None
        assert authenticate_user('longpw', 'nope') is None
