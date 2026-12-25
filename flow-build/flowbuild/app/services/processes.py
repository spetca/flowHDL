"""Process trees of tests and simulators, on macOS, Linux and Windows."""
from collections.abc import Iterable
import os
import signal
import threading

import psutil

MARKER = "FLOW_JOB"  # Every process inherits it from the job that started it.


def available_cores() -> int:
    try:
        return len(os.sched_getaffinity(0))
    except AttributeError:  # macOS and Windows
        return psutil.cpu_count() or 1


def installed_memory() -> int:
    return psutil.virtual_memory().total


def children_by_parent() -> dict[int, list[psutil.Process]]:
    """One scan of the running processes, which several trees can share."""
    children = {}
    for process in psutil.process_iter():
        try:
            children.setdefault(process.ppid(), []).append(process)
        except psutil.Error:
            pass
    return children


def marked(marker: str, since: float, processes: Iterable[psutil.Process]) -> list[psutil.Process]:
    """The processes that a job started, even when their parents have exited.

    macOS hides the environment of its own programs, such as /bin/sleep. Those are found through their
    parents and their process group only.
    """
    found = []
    for process in processes:
        try:
            if process.create_time() >= since and process.environ().get(MARKER) == marker:
                found.append(process)
        except (psutil.Error, OSError):
            pass  # It has exited or belongs to someone else.
    return found


class ProcessTree:
    """One process, started as a group leader on POSIX, and everything it has started.

    Descendants stay known after their parent exits, so a simulator cannot escape a stop
    because the script that launched it has already finished. With a marker, processes that were
    never seen next to their parent are found as well.
    """
    def __init__(self, pid, marker=None):
        self.pid = pid
        self.marker = marker
        self._since = 0.0
        self._lock = threading.Lock()  # The queue measures a tree while a request may stop it.
        self._known = {}
        try:
            process = psutil.Process(pid)
            self._since = process.create_time()
            self._known[pid, self._since] = process
        except psutil.Error:
            pass

    def _refresh(self, children):
        pending = list(self._known.items())
        while pending:
            key, process = pending.pop()
            try:
                if not process.is_running():  # Also false when the system reused the ID.
                    self._known.pop(key, None)
                    continue
                for child in children.get(process.pid, ()):
                    found = child.pid, child.create_time()
                    if found not in self._known and found[1] >= key[1]:
                        self._known[found] = child
                        pending.append((found, child))
            except psutil.Error:
                self._known.pop(key, None)

    def memory(self, children=None) -> int:
        with self._lock:
            self._refresh(children_by_parent() if children is None else children)
            total = 0
            for process in self._known.values():
                try:
                    total += process.memory_info().rss
                except psutil.Error:
                    pass
            return total

    def kill(self) -> None:
        with self._lock:
            for _ in range(5):  # A process may start another one while it is being stopped.
                children = children_by_parent()
                if self.marker:
                    for process in marked(self.marker, self._since, (p for group in children.values() for p in group)):
                        self._known.setdefault((process.pid, process.create_time()), process)
                self._refresh(children)
                if os.name == "posix":
                    try:
                        os.killpg(self.pid, signal.SIGKILL)
                    except (ProcessLookupError, PermissionError):
                        pass  # Every process of the group has exited.
                if not self._known:
                    return
                for process in self._known.values():
                    try:
                        process.kill()
                    except psutil.Error:
                        pass
                _, alive = psutil.wait_procs(list(self._known.values()), timeout=0.5)
                self._known = {key: process for key, process in self._known.items() if process in alive}


def kill_descendants() -> None:
    """End everything that the current process started."""
    current = psutil.Process()
    processes = current.children(recursive=True)
    if marker := os.environ.get(MARKER):
        processes += [p for p in marked(marker, current.create_time(), psutil.process_iter()) if p.pid != current.pid]
    for process in processes:
        try:
            process.kill()
        except psutil.Error:
            pass
