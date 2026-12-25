"""SQLAlchemy 2.1 maps a bare postgresql:// URL to psycopg 3; PixelProbe ships psycopg2."""
import os
import subprocess
import sys
from pathlib import Path

import pytest
from flask import Flask
from sqlalchemy.engine import make_url

from pixelprobe.config import Config


def test_config_uri_names_psycopg2_driver():
    assert make_url(Config.SQLALCHEMY_DATABASE_URI).get_driver_name() == 'psycopg2'


def test_init_app_uri_with_password_names_psycopg2_driver(monkeypatch):
    monkeypatch.setattr(Config, 'POSTGRES_PASSWORD', 'p@ss:w/rd')
    app = Flask(__name__)
    Config.init_app(app)
    uri = make_url(app.config['SQLALCHEMY_DATABASE_URI'])
    assert uri.get_driver_name() == 'psycopg2'
    assert uri.password == 'p@ss:w/rd'


@pytest.mark.skipif(not os.environ.get('PIXELPROBE_TEST_POSTGRES_URI'),
                    reason='PIXELPROBE_TEST_POSTGRES_URI not set')
def test_bare_database_url_override_is_made_explicit():
    database = make_url(os.environ['PIXELPROBE_TEST_POSTGRES_URI'])
    bare = database.set(drivername='postgresql').render_as_string(hide_password=False)
    env = dict(os.environ, DATABASE_URL=bare, SECRET_KEY='driver-test',
               POSTGRES_HOST=database.host, POSTGRES_PORT=str(database.port or 5432),
               POSTGRES_DB=database.database, POSTGRES_USER=database.username,
               POSTGRES_PASSWORD=database.password or '', SCHEDULER_ENABLED='false')
    root = Path(__file__).resolve().parents[1]
    result = subprocess.run(
        [sys.executable, '-c',
         "import app; print('URI=' + app.app.config['SQLALCHEMY_DATABASE_URI'])"],
        cwd=root, env=env, capture_output=True, text=True, timeout=120)
    uri_lines = [line for line in result.stdout.splitlines() if line.startswith('URI=')]
    assert uri_lines, result.stderr[-2000:]
    assert make_url(uri_lines[0][4:]).get_driver_name() == 'psycopg2'
