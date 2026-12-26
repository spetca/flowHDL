"""One queue for everything that Flow runs on this computer.

Python tests, RTL checks and sweep cases each run in their own process. The queue starts as many as the
worker, memory and simulator limits allow. Tests and RTL checks go ahead of waiting sweep cases.
"""
import atexit
from collections import deque
from dataclasses import dataclass, field
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time

import psutil

from flow_runtime import job_progress
from flow_runtime.processes import MARKER, ProcessTree, available_cores, children_by_parent, installed_memory
from flow_runtime.sweeps import combination

MIB = 1024 * 1024
RESULT_LIMIT_MIB = 128  # Local desktop captures include full hardware history and VCD.
RESERVED_CORES = 2  # For the editor and the rest of the computer.
FIRST_ESTIMATE = 512 * MIB  # Until a similar job has finished.
SMALLEST_ESTIMATE = 64 * MIB
STUCK_SECONDS = 60
LEASE_SECONDS = 180  # A window that has gone away stops asking. Hidden windows still ask once a minute.
MEASURE_SECONDS = 0.25
BUILD_THREADS = 4  # Largest useful number for one Verilator build.
ROWS_PER_POLL = 2000
FAILED_CASE = {"status": "error", "metrics": {}, "clocks": 0, "captureHash": None}


@dataclass(frozen=True)
class Limits:
    """What the user allows. None means automatic for workers and memory, and no limit for time."""
    workers: int | None = None
    memory_mib: int | None = None
    time_seconds: float | None = None
    questa_runs: int = 1

    @classmethod
    def parse(cls, data):
        if not isinstance(data, dict):
            raise ValueError("Limits must be an object")

        def whole(key, low, high, label, default=None):
            value = data.get(key)
            if value is None:
                return default
            if type(value) is not int or not low <= value <= high:
                raise ValueError(f"{label} must be a whole number from {low} to {high}")
            return value
        return cls(workers=whole("workers", 1, available_cores(), "Workers"),
                   memory_mib=whole("memoryMiB", 256, installed_memory() // MIB, "The memory limit in MiB"),
                   time_seconds=whole("timeSeconds", 1, 365 * 86400, "The time limit in seconds"),
                   questa_runs=whole("questaRuns", 1, 1024, "QuestaSim runs", 1))


def automatic_workers():
    return max(1, available_cores() - RESERVED_CORES)


@dataclass(eq=False)
class Job:
    kind: str  # "script", "rtl" or "case"
    payload: Path
    directory: Path
    family: str  # Jobs that need about the same amount of memory.
    simulator: str | None = None
    coverage: bool = False
    case: dict | None = None
    sweep: "Sweep | None" = None
    time_seconds: float | None = None
    id: str = field(default_factory=lambda: secrets.token_hex(8))
    state: str = "queued"  # queued, running, done, stopping or stopped
    alone: bool = False
    cores: int = 1
    started: float = 0.0
    finished: float = 0.0
    memory: int = 0
    peak: int = 0
    process: subprocess.Popen | None = None
    tree: ProcessTree | None = None
    error: tuple[str, int] | None = None  # Message and HTTP status, when the queue ended the job.
    position: tuple[int, int] | None = None
    moved: float = 0.0
    lease: float | None = None
    ended: threading.Event = field(default_factory=threading.Event)

    @property
    def elapsed(self):
        return (self.finished or time.monotonic()) - self.started if self.started else 0.0

    def status(self):
        clock, clocks = self.position or (None, None)
        stuck = (self.state == "running" and self.position is not None and clock < clocks
                 and time.monotonic() - self.moved >= STUCK_SECONDS)
        return {"state": self.state, "elapsedMs": round(self.elapsed * 1000), "clock": clock, "clocks": clocks,
                "possiblyStuck": stuck, "restarted": self.alone, "memoryMiB": round(self.peak / MIB)}


@dataclass(eq=False)
class Sweep:
    payload: Path
    directory: Path
    family: str
    plan: dict
    simulator: str | None = None
    coverage: bool = False
    id: str = field(default_factory=lambda: secrets.token_hex(8))
    state: str = "queued"
    next: int = 0
    again: deque = field(default_factory=deque)
    running: dict = field(default_factory=dict)
    rows: list = field(default_factory=list)
    started: float = 0.0
    finished: float = 0.0
    build: dict | None = None
    line_coverage: dict | None = None
    coverage_valid: bool = True
    log: str = ""
    lease: float | None = None

    @property
    def waiting(self):
        return len(self.again) + self.plan["total"] - self.next

    def status(self, seen):
        elapsed = (self.finished or time.monotonic()) - self.started if self.started else 0.0
        return {"state": self.state, "elapsedMs": round(elapsed * 1000), "total": self.plan["total"],
                "finished": len(self.rows), "running": len(self.running),
                "possiblyStuck": any(job.status()["possiblyStuck"] for job in self.running.values()),
                "rows": self.rows[seen:seen + ROWS_PER_POLL], "build": self.build,
                "lineCoverage": self.line_coverage if self.coverage_valid else None}

    def add(self, row):
        """Keep one row. Move what every case shares, such as the build, into the sweep."""
        rtl = row.get("rtl")
        if rtl:
            build = rtl.pop("build")
            if build and self.build is None:
                self.build = build
            elif build and build != self.build:
                rtl.update(status="error", detail="The RTL build changed during the sweep. Run it again.")
            for item in rtl.pop("lineCoverage"):
                if self.line_coverage is None:
                    self.line_coverage = item
                elif (item["id"], item["total"]) != (self.line_coverage["id"], self.line_coverage["total"]):
                    self.coverage_valid = False
                else:
                    self.line_coverage = {**self.line_coverage,
                                          "hits": sorted({*self.line_coverage["hits"], *item["hits"]})}
        self.rows.append(row)


def _worker_environment(cores, marker):
    source_root = str(Path(__file__).resolve().parents[1])
    env = dict(os.environ)
    env["PYTHONPATH"] = source_root + os.pathsep + env.get("PYTHONPATH", "")
    env["PYTHONOPTIMIZE"] = "0"  # User assertions must not be optimized away.
    env["PYTHONIOENCODING"] = "utf-8"
    env["FLOW_BUILD_JOBS"] = str(cores)
    env[MARKER] = marker
    for name in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "VECLIB_MAXIMUM_THREADS"):
        env.setdefault(name, "1")  # A worker is one core.
    return env


def _remove_abandoned():
    """Delete the folders of Flow processes that ended without cleaning up."""
    for path in Path(tempfile.gettempdir()).glob("flow-jobs-*-*"):
        owner = path.name.split("-")[2]
        if owner.isdigit() and not psutil.pid_exists(int(owner)):
            shutil.rmtree(path, ignore_errors=True)


class JobQueue:
    def __init__(self, limits=Limits()):
        self.limits = limits
        self._lock = threading.RLock()
        self._wake = threading.Condition(self._lock)
        self._ordinary = deque()
        self._sweeps = deque()
        self._running = {}
        self._known = {}
        self._peaks = {}
        self._waiting = None
        self._closed = False
        self._measured = 0.0
        _remove_abandoned()
        self._root = Path(tempfile.mkdtemp(prefix=f"flow-jobs-{os.getpid()}-"))
        self._thread = threading.Thread(target=self._loop, name="flow-job-queue", daemon=True)
        self._thread.start()

    # ------------------------------------------------------------------ requests
    def _store(self, payload):
        directory = Path(tempfile.mkdtemp(prefix="job-", dir=self._root))
        path = directory / "payload.json"
        try:
            path.write_text(json.dumps(payload), encoding="utf-8")
        except OSError:
            shutil.rmtree(directory, ignore_errors=True)
            raise
        return directory, path

    @staticmethod
    def _family(kind, payload, simulator):
        design = json.dumps(payload.get("module"), sort_keys=True)
        script = payload.get("script", "")
        return hashlib.sha256(json.dumps([kind, design, script, simulator]).encode()).hexdigest()

    def submit(self, kind, payload, *, simulator=None, leased=False, time_seconds=None):
        """Add a test or an RTL check."""
        directory, path = self._store(payload)
        job = Job(kind, path, directory, self._family(kind, payload, simulator), simulator=simulator,
                  time_seconds=time_seconds)
        self._add(job, self._ordinary, leased)
        return job

    def submit_sweep(self, payload, plan, *, simulator=None, coverage=False, leased=False):
        """Add every case of a plan that the script returned."""
        directory, path = self._store({key: value for key, value in payload.items() if key != "case"})
        sweep = Sweep(path, directory, self._family("case", payload, simulator), plan, simulator, coverage)
        self._add(sweep, self._sweeps, leased)
        return sweep

    def _add(self, item, line, leased):
        with self._wake:
            if self._closed:
                raise RuntimeError("Flow is closing")
            item.lease = time.monotonic() + LEASE_SECONDS if leased else None
            self._known[item.id] = item
            line.append(item)
            self._wake.notify_all()

    def find(self, identity):
        with self._lock:
            return self._known.get(identity)

    def poll(self, seen):
        """``seen`` maps job IDs to the characters of log, or the rows of a sweep, that the caller has."""
        with self._lock:
            now, jobs = time.monotonic(), {}
            for identity, position in seen.items():
                item = self._known.get(identity)
                if item is None:
                    jobs[identity] = {"state": "lost"}
                    continue
                if item.lease is not None:
                    item.lease = now + LEASE_SECONDS
                jobs[identity] = item.status(position) if isinstance(item, Sweep) else {**item.status(), **self._log(item, position)}
            return {"jobs": jobs, "usage": self.usage()}

    @staticmethod
    def _log(job, position):
        if job.kind != "rtl":
            return {}
        try:
            with open(job.directory / "log", "rb") as file:
                file.seek(position)
                data = file.read(65536)
        except OSError:
            return {}
        # Leave a character that is only partly written for the next request.
        while data and job.state == "running":
            try:
                data.decode("utf-8")
                break
            except UnicodeDecodeError as error:
                if len(data) - error.start > 3:
                    break
                data = data[:error.start]
        return {"log": data.decode("utf-8", "replace"), "logPosition": position + len(data)}

    def usage(self):
        with self._lock:
            limit = self._memory_limit()
            return {"workers": self._workers(), "running": sum(job.cores for job in self._running.values()),
                    "memoryMiB": round(sum(job.memory for job in self._running.values()) / MIB), "memoryLimitMiB": limit // MIB,
                    "queued": len(self._ordinary) + sum(sweep.waiting for sweep in self._sweeps), "waitingFor": self._waiting,
                    "cores": available_cores(), "installedMiB": installed_memory() // MIB, "automaticWorkers": automatic_workers()}

    def set_limits(self, limits):
        """Running jobs finish. A lower limit holds back the next ones."""
        with self._wake:
            self.limits = limits
            self._wake.notify_all()

    def cancel(self, identities=None):
        """Stop jobs and sweeps at once. Their processes have ended when this returns.

        Until then they still count as running, so nothing takes their workers, memory or licenses.
        """
        with self._wake:
            known = list(self._known.values()) if identities is None else [self._known[i] for i in identities if i in self._known]
            items = [item for item in known if item.state not in ("done", "stopped")]
            jobs = []
            for item in items:
                line = self._sweeps if isinstance(item, Sweep) else self._ordinary
                if item in line:
                    line.remove(item)
                jobs += item.running.values() if isinstance(item, Sweep) else [item]
            for item in items + jobs:
                item.state = "stopping"
        for job in jobs:
            self._end_process(job)
            self._remove_work(job)
        with self._wake:
            for job in jobs:
                self._running.pop(job.id, None)
            for item in {item.id: item for item in items + jobs}.values():
                if item.state == "stopping":
                    item.state, item.finished = "stopped", time.monotonic()
                if isinstance(item, Sweep):
                    item.running = {}
            self._wake.notify_all()
        for job in jobs:
            job.ended.set()

    @staticmethod
    def _remove_work(job):
        """Delete what a job built or wrote. The result and the log of a test stay until it is forgotten."""
        shutil.rmtree(job.directory if job.sweep else job.directory / "work", ignore_errors=True)

    def forget(self, identities):
        """Delete the files of finished jobs."""
        with self._lock:
            items = [self._known.pop(i) for i in identities if i in self._known and self._known[i].state in ("done", "stopped")]
        for item in items:
            shutil.rmtree(item.directory, ignore_errors=True)

    def close(self):
        with self._wake:
            self._closed = True
            self._wake.notify_all()
        self.cancel()
        if self._thread is not threading.current_thread():
            self._thread.join(2)
        shutil.rmtree(self._root, ignore_errors=True)

    # ------------------------------------------------------------------ scheduling
    def _workers(self):
        return self.limits.workers or automatic_workers()

    def _memory_limit(self):
        return self.limits.memory_mib * MIB if self.limits.memory_mib else installed_memory() // 2

    def _loop(self):
        while True:
            with self._wake:
                if self._closed:
                    return
                self._wake.wait(0.05 if self._running else 5)
                if self._closed:
                    return
            try:
                self._collect()
                self._measure()
                self._expire()
                self._start_next()
            except Exception:  # The queue must survive one bad job.
                import traceback
                traceback.print_exc()

    def _collect(self):
        with self._lock:
            ended = [job for job in self._running.values() if job.state == "running" and job.process.poll() is not None]
        for job in ended:
            self._finish(job)

    def _finish(self, job, error=None):
        """Record the outcome of a job whose process has ended or must end now."""
        self._end_process(job)
        row = None
        try:
            if error is None:
                error, row = self._outcome(job)
        except (OSError, ValueError) as problem:
            error = (f"Could not read the result: {problem}", 500)
        if job.kind == "case" and error:
            row = {**FAILED_CASE, "error": error[0]}
        with self._wake:
            if job.state != "running":
                return  # Being stopped.
            self._running.pop(job.id, None)
            job.state, job.error, job.finished = "done", error, time.monotonic()
            self._peaks[job.family] = max(self._peaks.get(job.family, 0), job.peak)
            if row is not None:
                self._add_row(job, row)
            self._wake.notify_all()
        self._remove_work(job)
        job.ended.set()

    @staticmethod
    def _outcome(job):
        """The error of a job whose process has ended by itself, and the row of a sweep case."""
        result = job.directory / "result.json"
        if job.process.returncode or not result.exists():
            return ("RTL check ended without a result" if job.kind == "rtl" else "Script worker exited without a result", 500), None
        if result.stat().st_size > RESULT_LIMIT_MIB * MIB:
            return (f"Script result exceeds {RESULT_LIMIT_MIB} MiB. For large tests, use sim.simulate(..., capture='ports', "
                    "vcd=False) or reduce the number of clocks.", 422), None
        return None, json.loads(result.read_text(encoding="utf-8")) if job.kind == "case" else None

    def _add_row(self, job, row):
        sweep = job.sweep
        sweep.running.pop(job.id, None)
        sweep.add({**row, "index": job.case["index"], "values": job.case["values"], "durationMs": round(job.elapsed * 1000),
                   "memoryMiB": round(job.peak / MIB)})
        if not sweep.running and not sweep.waiting:
            sweep.state, sweep.finished = "done", time.monotonic()
            if sweep in self._sweeps:
                self._sweeps.remove(sweep)

    @staticmethod
    def _end_process(job):
        if job.tree:
            try:
                job.tree.kill()
            except (psutil.Error, OSError):
                job.process.kill()
        if job.process:
            job.process.stdin.close()
            job.process.wait()

    def _measure(self):
        now = time.monotonic()
        if now - self._measured < MEASURE_SECONDS:
            return
        self._measured = now
        with self._lock:
            running = [job for job in self._running.values() if job.state == "running"]
        children = children_by_parent() if running else {}
        for job in running:
            job.memory = job.tree.memory(children)
            job.peak = max(job.peak, job.memory)
            position = job_progress.read(job.directory / "progress")
            if position != job.position:
                job.position, job.moved = position, now
            limit = job.time_seconds or self.limits.time_seconds
            if limit and job.elapsed > limit:
                self._finish(job, (f"Stopped after the time limit of {limit:g} seconds", 408))
        self._enforce_memory()

    def _enforce_memory(self):
        limit = self._memory_limit()
        with self._lock:
            running = [job for job in self._running.values() if job.state == "running"]
        if sum(job.memory for job in running) <= limit:
            return
        largest = max(running, key=lambda job: job.memory)
        if len(running) == 1 or largest.memory > limit:
            self._finish(largest, (f"Out of memory. This job used {largest.memory / MIB:,.0f} MiB, and the limit for all "
                                   f"tests is {limit / MIB:,.0f} MiB.", 507))
            return
        # Several jobs together are too large. Give the largest one the computer to itself.
        self._end_process(largest)
        shutil.rmtree(largest.directory / "work", ignore_errors=True)
        with self._wake:
            if largest.state != "running":
                return
            self._running.pop(largest.id, None)
            self._peaks[largest.family] = max(self._peaks.get(largest.family, 0), largest.peak)
            if largest.sweep:
                largest.sweep.running.pop(largest.id, None)
                largest.sweep.again.append(largest)
                if largest.sweep not in self._sweeps:
                    self._sweeps.append(largest.sweep)
            else:
                self._ordinary.appendleft(largest)
            largest.state, largest.alone, largest.started, largest.memory, largest.position = "queued", True, 0.0, 0, None

    def _expire(self):
        now = time.monotonic()
        with self._lock:
            gone = [item.id for item in self._known.values() if item.lease is not None and item.lease < now]
        if gone:
            self.cancel(gone)
            self.forget(gone)

    def _estimate(self, job):
        peak = self._peaks.get(job.family)
        return FIRST_ESTIMATE if peak is None else max(SMALLEST_ESTIMATE, peak * 6 // 5)

    def _reason_to_wait(self, job):
        running = self._running.values()
        if not running:
            return None
        if job.alone or any(other.alone for other in running):
            return "memory"
        if job.simulator == "questa" and sum(other.simulator == "questa" for other in running) >= self.limits.questa_runs:
            return "questa"
        reserved = sum(max(other.memory, self._estimate(other)) for other in running)
        return "memory" if reserved + self._estimate(job) > self._memory_limit() else None

    def _candidates(self):
        yield from list(self._ordinary)
        for sweep in list(self._sweeps):
            if sweep.waiting:
                yield sweep.again[0] if sweep.again else self._case(sweep, sweep.next)

    def _case(self, sweep, index):
        case = {"index": index, "total": sweep.plan["total"], "values": combination(sweep.plan["values"], index)}
        return Job("case", sweep.payload, sweep.directory / f"case-{index}", sweep.family, simulator=sweep.simulator,
                   coverage=sweep.coverage, case=case, sweep=sweep)

    def _start_next(self):
        with self._lock:
            while True:
                self._waiting = None
                free = self._workers() - sum(job.cores for job in self._running.values())
                if free < 1 or self._closed:
                    return
                for job in self._candidates():
                    reason = self._reason_to_wait(job)
                    if reason is None:
                        break
                    self._waiting = self._waiting or reason
                    if reason == "memory":
                        return  # Smaller jobs behind it would keep the memory in use, and it would never start.
                else:
                    return
                self._take(job)
                self._start(job, self._build_threads(job, free))

    def _build_threads(self, job, free):
        """Share the free workers among the Verilator builds that could start now."""
        if job.simulator != "verilator":
            return 1
        waiting = sum(other.simulator == "verilator" for other in self._ordinary) + sum(
            sweep.waiting for sweep in self._sweeps if sweep.simulator == "verilator")
        return max(1, min(BUILD_THREADS, free // (waiting + 1)))

    def _take(self, job):
        sweep = job.sweep
        if sweep is None:
            self._ordinary.remove(job)
            return
        if sweep.again and sweep.again[0] is job:
            sweep.again.popleft()
        else:
            sweep.next += 1
        sweep.running[job.id] = job
        sweep.state, sweep.started = "running", sweep.started or time.monotonic()
        self._sweeps.rotate(-1)  # Sweeps take turns.

    def _start(self, job, cores):
        """Start the process of a job that has left the line. The job ends here if that fails."""
        options = ({"start_new_session": True} if os.name == "posix" else
                   {"creationflags": subprocess.BELOW_NORMAL_PRIORITY_CLASS | subprocess.CREATE_NO_WINDOW})
        try:
            job.directory.mkdir(exist_ok=True)
            for name in ("result.json", "progress"):  # From before a restart.
                (job.directory / name).unlink(missing_ok=True)
            (job.directory / "job.json").write_text(json.dumps({
                "kind": job.kind, "payload": str(job.payload), "case": job.case, "simulator": job.simulator,
                "coverage": job.coverage}), encoding="utf-8")
            with open(job.directory / "log", "wb") as log:
                job.process = subprocess.Popen([sys.executable, "-m", "flow_runtime.job_worker", str(job.directory)],
                    stdin=subprocess.PIPE, stdout=log, stderr=subprocess.STDOUT, cwd=job.directory,
                    env=_worker_environment(cores, job.id), **options)
        except Exception as error:  # Whatever the reason, nothing else would ever finish this job.
            job.state, job.finished = "done", time.monotonic()
            job.error = (f"Could not start the test process: {error}", 500)
            if job.sweep:
                self._add_row(job, {**FAILED_CASE, "error": job.error[0]})
            self._remove_work(job)
            job.ended.set()
            return
        job.tree = ProcessTree(job.process.pid, job.id)
        job.cores, job.state, job.started, job.moved = cores, "running", time.monotonic(), time.monotonic()
        self._running[job.id] = job


_queue = None
_queue_lock = threading.Lock()


def get_queue():
    """The queue of this process, started on first use."""
    global _queue
    with _queue_lock:
        if _queue is None:
            _queue = JobQueue()
            atexit.register(_queue.close)
        return _queue


def close_queue():
    if _queue is not None:
        _queue.close()
