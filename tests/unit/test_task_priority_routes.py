"""Task priority must come from task_routes, not the deprecated task attribute."""

import os
import warnings
from contextlib import contextmanager
from unittest import mock

os.environ.setdefault('SECRET_KEY', 'test-secret-key')

import pytest
from celery.exceptions import CDeprecationWarning


EXPECTED = {
    'pixelprobe.tasks.scan_media_task': 3,
    'pixelprobe.tasks.scan_files_task': 3,
    'pixelprobe.tasks.check_file_exists_task': 6,
    'pixelprobe.tasks.calculate_file_hash_task': 7,
    'pixelprobe.tasks.run_retention_cleanup': 9,
}


@pytest.fixture
def celery_app(tasks_parallel_mod):
    from pixelprobe.celery_config import celery_app as app_
    import pixelprobe.tasks  # noqa: F401  (registers the tasks)
    return app_


@pytest.mark.parametrize('name,priority', sorted(EXPECTED.items()))
def test_route_resolves_priority_and_queue(celery_app, name, priority):
    route = celery_app.amqp.router.route({}, name)
    assert route['priority'] == priority
    assert route['queue'].name == 'pixelprobe'


def _task(name):
    # Module attribute, not celery_app.tasks: that would finalize the shared app
    import pixelprobe.tasks as t
    return getattr(t, name.rsplit('.', 1)[1])


def test_tasks_do_not_declare_priority_attribute(celery_app):
    for name in EXPECTED:
        assert _task(name).priority is None, name


@pytest.mark.parametrize('name', ['pixelprobe.tasks.health_check_task',
                                  'pixelprobe.tasks_parallel.process_chunk_task'])
def test_other_tasks_keep_default_priority_5(celery_app, name):
    assert celery_app.amqp.router.route({}, name)['priority'] == 5


def test_apply_async_sends_route_priority_without_deprecation_warning(celery_app):
    sent = {}

    def fake_send(producer, name, message, **options):
        sent[name] = options

    @contextmanager
    def fake_producer(*a, **k):
        yield mock.MagicMock()

    task = _task('pixelprobe.tasks.run_retention_cleanup')
    with warnings.catch_warnings():
        warnings.simplefilter('error')
        warnings.simplefilter('error', CDeprecationWarning)
        with mock.patch.object(celery_app.amqp, 'send_task_message', fake_send), \
                mock.patch.object(celery_app, 'producer_or_acquire', fake_producer):
            task.apply_async()
            task.s().apply_async()
    assert sent['pixelprobe.tasks.run_retention_cleanup']['priority'] == 9
    assert sent['pixelprobe.tasks.run_retention_cleanup']['queue'].name == 'pixelprobe'


def test_decorators_do_not_use_deprecated_task_attributes():
    import inspect
    import re
    import pixelprobe.tasks as t
    assert not re.search(r'^\s+priority=', inspect.getsource(t), re.M)
