"""Worker processes for the block steps (ADR-027, ADR-051): spawned (fork crashes on macOS once GDAL
or Apple's libraries have started threads), one BLAS / OpenMP / GDAL thread each."""

from __future__ import annotations

import multiprocessing
import os
import threading
import time
from collections.abc import Callable, Iterable, Iterator
from concurrent.futures import ProcessPoolExecutor, as_completed
from contextlib import contextmanager

WORKER_ENV = {
    # several workers each starting a thread per core made a block take ~5× as long
    "OMP_NUM_THREADS": "1",
    "OPENBLAS_NUM_THREADS": "1",
    "VECLIB_MAXIMUM_THREADS": "1",
    "MKL_NUM_THREADS": "1",
    "GDAL_NUM_THREADS": "1",
    # GDAL's default block cache is 5 % of the RAM in every worker
    "GDAL_CACHEMAX": "256",
}


@contextmanager
def _environ(env: dict[str, str]):
    """Set while the workers start: they inherit it."""
    saved = {k: os.environ.get(k) for k in env}
    os.environ.update(env)
    try:
        yield
    finally:
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def _start(parent: int, init: Callable | None, initargs: tuple) -> None:
    def watch():
        # a killed build leaves its workers waiting for jobs forever
        while os.getppid() == parent:
            time.sleep(5)
        os._exit(1)

    threading.Thread(target=watch, daemon=True).start()
    if init is not None:
        init(*initargs)


def run(
    fn: Callable,
    jobs: Iterable,
    workers: int,
    init: Callable | None = None,
    initargs: tuple = (),
) -> Iterator:
    """`fn(job)` for every job, results in completion order. `fn` and `init` must be importable
    (top level) and everything passed picklable. `init(*initargs)` runs once per worker: for what
    every job needs. With one worker (or one job) all of it runs in this process."""
    jobs = list(jobs)
    n = max(1, min(workers, len(jobs)))
    if n == 1:
        if init is not None:
            init(*initargs)
        yield from map(fn, jobs)
        return
    with _environ(WORKER_ENV):
        ex = ProcessPoolExecutor(
            n,
            mp_context=multiprocessing.get_context("spawn"),
            initializer=_start,
            initargs=(os.getpid(), init, initargs),
        )
        try:
            for f in as_completed([ex.submit(fn, j) for j in jobs]):
                yield f.result()
        finally:
            ex.shutdown(cancel_futures=True)
