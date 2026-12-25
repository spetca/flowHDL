"""Run tests, sweeps and RTL checks through the local queue, and check its limits and its cleanup.

With --rtl, also replay a sweep in Icarus Verilog.
"""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import textwrap
import threading
import time
import unittest
from unittest import mock

import psutil

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "flow-build/flowbuild"
sys.path.insert(0, str(BACKEND))
from app import internal_client
from app.routes import scripts
from app.services import job_queue
from app.services.job_queue import MIB, JobQueue, Limits
from app.services.script_worker import execute

RTL = "--rtl" in sys.argv
MODULE = json.loads((ROOT / "flow-hdl/public/coreModules/frequency_translator.json").read_text(encoding="utf-8"))
SIMULATE = 'run = sim.simulate({"x": [1, 2, 3], "tuning": [0] * 3, "phase_offset": [0] * 3})\n'
ALLOCATE = "import time\nblock = bytearray(%d * 1024 * 1024)\nfor i in range(0, len(block), 4096): block[i] = 1\ntime.sleep(%s)\n"


def payload(script, **more):
    return {"module": MODULE, "script": "# flow:script-v1\n" + textwrap.dedent(script), "legacy": False, **more}


def until(condition, seconds=60):
    end = time.monotonic() + seconds
    while not (value := condition()):
        if time.monotonic() > end:
            raise AssertionError("Timed out")
        time.sleep(0.02)
    return value


class QueueCase(unittest.TestCase):
    limits = Limits(workers=2)

    def setUp(self):
        self.queue = JobQueue(self.limits)
        self.addCleanup(self.queue.close)
        patch = mock.patch.object(job_queue, "_queue", self.queue)
        patch.start()
        self.addCleanup(patch.stop)

    def submit(self, script, **more):
        return self.queue.submit("script", payload(script), **more)

    def result(self, job):
        self.assertTrue(job.ended.wait(90))
        return scripts._wait(job)

    def sweep(self, script, **more):
        plan = self.result(self.submit(script))[0]["sweep"]
        return self.queue.submit_sweep(payload(script), plan, **more)

    def rows(self, sweep):
        until(lambda: sweep.state == "done")
        return sorted(sweep.status(0)["rows"], key=lambda row: row["index"])


class Scheduling(QueueCase):
    def test_runs_side_by_side_up_to_the_worker_limit(self):
        jobs = [self.submit("import time; time.sleep(1.5)") for _ in range(4)]
        most = 0
        while not all(job.ended.is_set() for job in jobs):
            most = max(most, self.queue.usage()["running"])
            time.sleep(0.02)
        self.assertEqual(most, 2)
        self.assertTrue(all(self.result(job)[0]["pass"] for job in jobs))

    def test_parallel_and_serial_signals_are_identical(self):
        scripts = [f'sim.simulate({{"x": [{n}, {n + 1}], "tuning": [{n << 24}] * 2, "phase_offset": [0] * 2}})' for n in range(4)]
        recorded = []
        for workers in (1, 2):
            self.queue.set_limits(Limits(workers=workers))
            jobs = [self.submit(script) for script in scripts]
            recorded.append([self.result(job)[0]["captures"][0]["signals"] for job in jobs])
        self.assertEqual(*recorded)
        self.assertNotEqual(recorded[0][0], recorded[0][1])

    def test_a_new_worker_limit_applies_without_stopping_jobs(self):
        jobs = [self.submit("import time; time.sleep(1.5)") for _ in range(4)]
        until(lambda: self.queue.usage()["running"] == 2)
        first = [job for job in jobs if job.state == "running"]
        self.queue.set_limits(Limits(workers=1))
        until(lambda: any(job.ended.is_set() for job in first))
        while not all(job.ended.is_set() for job in jobs):
            if all(job.ended.is_set() for job in first):
                self.assertLessEqual(self.queue.usage()["running"], 1)
            time.sleep(0.02)
        self.assertTrue(all(self.result(job)[0]["pass"] for job in jobs))

    def test_tests_go_ahead_of_waiting_sweep_cases(self):
        sweep = self.sweep("import time\np = sweep(n=range(8))\ntime.sleep(0.5)")
        until(lambda: len(sweep.running) == 2)
        test = self.submit("pass")
        self.assertTrue(self.result(test)[0]["pass"])
        self.assertLess(len(sweep.rows), 6)
        self.assertEqual(len(self.rows(sweep)), 8)

    def test_a_failure_does_not_stop_the_others(self):
        jobs = [self.submit(script) for script in ("assert False", "import os; os._exit(3)", "pass")]
        failed, crashed, passed = map(self.result, jobs)
        self.assertEqual(failed[0]["failureKind"], "assertion")
        self.assertEqual(crashed[1], 500)
        self.assertTrue(passed[0]["pass"])

    def test_no_time_limit_unless_the_user_sets_one(self):
        self.assertIsNone(Limits().time_seconds)
        self.queue.set_limits(Limits(workers=2, time_seconds=1))
        result, status = self.result(self.submit("while True: pass"))
        self.assertEqual(status, 408)
        self.assertIn("time limit of 1 second", result["error"])

    def test_questa_runs_stay_within_the_licenses(self):
        blocked = "import time; time.sleep(1)"
        first, second = (self.submit(blocked, simulator="questa") for _ in range(2))
        other = self.submit("pass")
        until(lambda: first.state == "running")
        self.assertTrue(self.result(other)[0]["pass"])
        self.assertEqual(second.state, "queued")
        until(lambda: self.queue.usage()["waitingFor"] == "questa")
        self.result(second)

    def test_verilator_builds_share_the_free_workers(self):
        self.queue.close()
        job = job_queue.Job("rtl", Path(), Path(), "", simulator="verilator")
        self.assertEqual(self.queue._build_threads(job, 8), 4)
        self.queue._ordinary.extend([job] * 3)
        self.assertEqual(self.queue._build_threads(job, 8), 2)
        self.queue._ordinary.extend([job] * 9)
        self.assertEqual(self.queue._build_threads(job, 8), 1)
        self.queue._ordinary.clear()

    def test_reports_the_current_clock(self):
        job = self.submit('zero = [0] * 6000\nsim.simulate({"x": zero, "tuning": zero, "phase_offset": zero}, vcd=False)')
        until(lambda: job.position or job.ended.is_set())
        self.assertEqual(job.position[1], 6000)
        self.assertFalse(job.status()["possiblyStuck"])
        with mock.patch.object(job_queue, "STUCK_SECONDS", -1):
            self.assertEqual(job.status()["possiblyStuck"], job.state == "running" and job.position[0] < 6000)
        self.assertTrue(self.result(job)[0]["pass"])


class Memory(QueueCase):
    def test_a_job_above_the_limit_ends_alone(self):
        self.queue.set_limits(Limits(workers=2, memory_mib=400))
        large, small = self.submit(ALLOCATE % (600, 30)), self.submit("pass")
        result, status = self.result(large)
        self.assertEqual(status, 507)
        self.assertIn("Out of memory", result["error"])
        self.assertTrue(self.result(small)[0]["pass"])

    def test_an_oversized_suite_stays_within_the_limit(self):
        # Together the first two exceed the limit. Each one fits.
        self.queue.set_limits(Limits(workers=2, memory_mib=700))
        with mock.patch.object(job_queue, "FIRST_ESTIMATE", 64 * MIB):
            jobs = [self.submit(ALLOCATE % (400, 2) + f"# {n}") for n in range(3)]
            results = [self.result(job) for job in jobs]
        self.assertTrue(all(result["pass"] for result, _ in results), [r["error"] for r, _ in results if r.get("error")])
        self.assertTrue(any(job.alone for job in jobs))

    def test_finished_cases_teach_the_estimate(self):
        self.queue.set_limits(Limits(workers=2, memory_mib=700))
        with mock.patch.object(job_queue, "FIRST_ESTIMATE", 700 * MIB):
            sweep = self.sweep("p = sweep(n=range(5))\n" + ALLOCATE % (400, 1))
            most = 0
            while sweep.state != "done":
                most = max(most, len(sweep.running))
                time.sleep(0.02)
        self.assertEqual(most, 1)
        self.assertEqual({row["status"] for row in sweep.rows}, {"pass"})


class Cleanup(QueueCase):
    # The grandchild has its own session and outlives its parent.
    ESCAPE = """
        import pathlib, subprocess, sys, time
        code = "import subprocess, sys, time; p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(600)'], start_new_session=True); print(p.pid, flush=True); time.sleep(600)"
        child = subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE, text=True)
        pathlib.Path(%r).write_text(f"{child.pid} {child.stdout.readline()}")
        time.sleep(%s)
    """

    def start(self, seconds=600):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        file = Path(directory.name) / "pids"
        job = self.submit(self.ESCAPE % (str(file), seconds))
        until(lambda: file.exists() and len(file.read_text().split()) == 2)
        processes = [psutil.Process(int(pid)) for pid in file.read_text().split()]
        return job, processes

    def assertGone(self, processes):
        until(lambda: not any(p.is_running() and p.status() != psutil.STATUS_ZOMBIE for p in processes), 10)

    def test_stop_ends_every_process_at_once(self):
        job, processes = self.start()
        waiting = [self.submit("pass") for _ in range(3)]
        processes.append(psutil.Process(job.process.pid))
        begin = time.monotonic()
        self.queue.cancel()
        self.assertLess(time.monotonic() - begin, 5)
        self.assertEqual(job.state, "stopped")
        self.assertGone(processes)
        self.assertEqual(self.queue.usage()["queued"], 0)
        self.assertTrue(all(item.state in ("stopped", "done") for item in waiting))
        self.assertTrue(self.result(self.submit("pass"))[0]["pass"])

    def test_a_stopping_job_keeps_its_worker(self):
        self.queue.set_limits(Limits(workers=1))
        end = JobQueue._end_process
        hold = threading.Event()
        self.addCleanup(hold.set)

        def slowly(job):
            if job is first or job in cases:
                hold.wait(30)
            end(job)
        script = "import time; time.sleep(600)"
        plan = self.sweep("p = sweep(n=range(3))").plan
        self.queue.cancel()
        cases = []
        with mock.patch.object(JobQueue, "_end_process", staticmethod(slowly)):
            for sweep in (False, True):
                hold.clear()
                first = (self.queue.submit_sweep(payload("p = sweep(n=range(3))\n" + script), plan, simulator="questa") if sweep
                         else self.submit(script, simulator="questa"))
                until(lambda: first.state == "running")
                cases = list(first.running.values()) if sweep else []
                stop = threading.Thread(target=self.queue.cancel, args=([first.id],))
                stop.start()
                until(lambda: first.state == "stopping")
                second = self.submit("pass", simulator="questa")
                time.sleep(0.5)
                self.assertEqual((second.state, self.queue.usage()["running"]), ("queued", 1))
                self.queue.forget([first.id])  # Too early. Its files are still in use.
                self.assertIs(self.queue.find(first.id), first)
                hold.set()
                stop.join(30)
                self.assertEqual(first.state, "stopped")
                self.assertTrue(self.result(second)[0]["pass"])

    def test_a_finished_test_leaves_nothing_running(self):
        job, processes = self.start(seconds=1)
        self.assertTrue(self.result(job)[0]["pass"])
        self.assertGone(processes)

    def test_a_detached_process_ends_with_its_test(self):
        # Neither lives long enough next to its parent for the queue to see it there.
        sleep = "[sys.executable, '-c', 'import time; time.sleep(600)']"
        orphan = f"import subprocess, sys; print(subprocess.Popen({sleep}, start_new_session=True, stdout=subprocess.DEVNULL).pid)"
        for start in (f"pid = subprocess.Popen({sleep}, start_new_session=True).pid",
                      f"pid = int(subprocess.run([sys.executable, '-c', {orphan!r}], stdout=subprocess.PIPE).stdout)"):
            for end, passes in (("", True), ("; os._exit(3)", False)):
                with self.subTest(start=start, end=end), tempfile.TemporaryDirectory() as directory:
                    file = Path(directory) / "pid"
                    result, _ = self.result(self.submit(
                        f"import os, pathlib, subprocess, sys\n{start}\npathlib.Path({str(file)!r}).write_text(str(pid)){end}"))
                    self.assertEqual(result.get("pass", False), passes, result)
                    pid = int(file.read_text())
                    self.assertFalse(psutil.pid_exists(pid) and psutil.Process(pid).status() != psutil.STATUS_ZOMBIE)

    def test_a_job_that_cannot_start_ends_with_an_error(self):
        sweep = self.sweep("p = sweep(n=range(3))")
        self.rows(sweep)
        write = Path.write_text

        def full(path, *args, **options):
            if path.name == "job.json":
                raise OSError(28, "No space left on device")
            return write(path, *args, **options)
        with mock.patch.object(Path, "write_text", full):
            result, status = self.result(self.submit("pass"))
            self.assertEqual(status, 500)
            self.assertIn("No space left", result["error"])
            broken = self.queue.submit_sweep(payload("p = sweep(n=range(3))"), sweep.plan)
            self.assertEqual([row["status"] for row in self.rows(broken)], ["error"] * 3)
        self.assertTrue(self.result(self.submit("pass"))[0]["pass"])

    def test_an_unreadable_result_ends_with_an_error(self):
        sweep = self.sweep("p = sweep(n=range(2))")
        self.rows(sweep)
        with mock.patch.object(JobQueue, "_outcome", side_effect=OSError("Input/output error")):
            self.assertIn("Input/output error", self.result(self.submit("pass"))[0]["error"])
            broken = self.queue.submit_sweep(payload("p = sweep(n=range(2))"), sweep.plan)
            self.assertEqual([row["status"] for row in self.rows(broken)], ["error"] * 2)
        self.assertTrue(self.result(self.submit("pass"))[0]["pass"])

    def test_stopping_a_sweep_keeps_finished_rows(self):
        sweep = self.sweep("import time\np = sweep(n=range(40))\ntime.sleep(0.2)")
        until(lambda: len(sweep.rows) >= 2)
        self.queue.cancel([sweep.id])
        count = len(sweep.rows)
        self.assertEqual(sweep.state, "stopped")
        time.sleep(0.5)
        self.assertEqual(len(sweep.rows), count)
        self.assertEqual(self.queue.usage()["running"], 0)

    def test_jobs_end_when_flow_crashes(self):
        code = f"""
import json, sys, time
sys.path.insert(0, {str(BACKEND)!r})
from app.services.job_queue import JobQueue
queue = JobQueue()
job = queue.submit("script", json.load(sys.stdin))
while job.process is None: time.sleep(0.01)
time.sleep(1.5)
print(job.process.pid, queue._root, flush=True)
time.sleep(600)
"""
        flow = subprocess.Popen([sys.executable, "-c", code], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        json.dump(payload("import time; time.sleep(600)"), flow.stdin)  # Too long for a command line on Windows.
        flow.stdin.close()
        pid, folder = flow.stdout.readline().split(maxsplit=1)
        worker = psutil.Process(int(pid))
        flow.kill()
        flow.wait()
        flow.stdout.close()
        self.assertGone([worker])
        job_queue._remove_abandoned()
        self.assertFalse(Path(folder.strip()).exists())

    def test_jobs_end_when_the_window_is_gone(self):
        job = self.submit("import time; time.sleep(600)", leased=True)
        until(lambda: job.state == "running")
        job.lease = 0
        until(lambda: job.state == "stopped")
        until(lambda: self.queue.find(job.id) is None)


class Sweeps(QueueCase):
    def test_every_combination_runs_once_with_its_values(self):
        sweep = self.sweep("""
            import numpy as np
            p = sweep(gain=[1, 2.5], mode=np.array([3, 4]), seed=range(2))
            meta["product"] = float(p.gain * p.mode) + p.seed
            assert p.gain < 2 or p.seed == 0
            """)
        rows = self.rows(sweep)
        self.assertEqual([row["values"] for row in rows], [[g, m, s] for g in (1, 2.5) for m in (3, 4) for s in range(2)])
        self.assertEqual([row["metrics"]["product"] for row in rows], [g * m + s for g in (1, 2.5) for m in (3, 4) for s in range(2)])
        self.assertEqual([row["status"] for row in rows], ["pass"] * 4 + ["pass", "fail"] * 2)
        self.assertIn("assert p.gain", rows[5]["error"])

    def test_a_case_can_run_again_with_every_signal(self):
        script = "p = sweep(n=[1, 2, 3])\n" + SIMULATE.replace("[1, 2, 3]", "[p.n] * 3") + "meta['n'] = p.n\n"
        sweep = self.sweep(script)
        row = self.rows(sweep)[1]
        again = execute(payload(script, case={"index": 1, "total": 3, "values": [2]}))
        self.assertTrue(again["pass"])
        self.assertEqual(again["metadata"]["n"], 2)
        self.assertEqual(again["captures"][0]["signals"]["x_re"], ["2"] * 3)
        from app.services.job_worker import capture_digest
        self.assertEqual(capture_digest(again["captures"]), row["captureHash"])
        self.assertNotIn("captures", row)

    def test_a_seed_reproduces_its_case(self):
        script = "import numpy as np\np = sweep(seed=range(3))\nmeta['draw'] = float(np.random.default_rng(p.seed).random())"
        first, second = ([row["metrics"]["draw"] for row in self.rows(self.sweep(script))] for _ in range(2))
        self.assertEqual(first, second)
        self.assertEqual(len(set(first)), 3)

    def test_rejects_a_sweep_that_cannot_run(self):
        for call, message in (("sweep()", "at least one name"), ("sweep(a=[])", "no values"), ("sweep(a='xy')", "a list of values"),
                              ("sweep(a=5)", "a list of values"), ("sweep(a=range(1000), b=range(1000))", "1,000,000 cases"),
                              ("import itertools; sweep(a=itertools.count())", "cases")):
            result = execute(payload(call))
            self.assertIn(message, result["error"], call)
            self.assertNotIn("sweep", result)
        case = {"index": 0, "total": 2, "values": [1]}
        self.assertIn("once", execute(payload("sweep(a=[1, 2]); sweep(a=[1, 2])", case=case))["error"])
        self.assertIn("different values", execute(payload("sweep(a=[7, 2])", case=case))["error"])
        self.assertIn("did not call sweep()", execute(payload("pass", case=case))["error"])

    def test_handlers_in_a_script_do_not_hide_the_sweep(self):
        result = execute(payload("try:\n    p = sweep(a=[1, 2])\nexcept Exception:\n    pass"))
        self.assertEqual(result["sweep"]["total"], 2)

    @unittest.skipUnless(RTL, "needs --rtl")
    def test_replays_each_case_in_a_simulator(self):
        sweep = self.sweep("p = sweep(n=[1, 2, 3])\n" + SIMULATE.replace("[1, 2, 3]", "[p.n] * 3"), simulator="icarus")
        rows = self.rows(sweep)
        self.assertEqual([(row["rtl"]["status"], row["rtl"]["samples"]) for row in rows], [("match", 3)] * 3, rows)
        self.assertEqual(sweep.build["tool"], scripts._wait(self.queue.submit("rtl", self.recording(), simulator="icarus"))[0]["result"]["build"]["tool"])

    def recording(self, change=None):
        capture = execute(payload(SIMULATE))["captures"][0]
        if change:
            capture["signals"][change][-1] = "12345"
        return {**capture, "simulator": "icarus", "reset": []}

    @unittest.skipUnless(RTL, "needs --rtl")
    def test_reports_the_first_difference_and_the_log(self):
        name = next(pin["name"] for channel in self.recording()["channels"] if channel["role"] == "output" for pin in channel["physical"])
        job = self.queue.submit("rtl", self.recording(name), simulator="icarus")
        self.assertTrue(job.ended.wait(60))
        polled = self.queue.poll({job.id: 0})["jobs"][job.id]
        self.assertIn("flow_cocotb.replay_vectors passed", polled["log"])
        self.assertEqual(self.queue.poll({job.id: polled["logPosition"]})["jobs"][job.id]["log"], "")
        self.assertEqual(scripts._wait(job)[0]["result"]["mismatch"]["sample"], 3)


    @unittest.skipUnless(RTL, "needs --rtl")
    def test_a_stopped_check_leaves_no_files(self):
        shared = set(Path(tempfile.gettempdir()).iterdir())
        recording = self.recording()
        # Long enough to stop during the build or the simulation.
        recording.update(clocks=60000, signals={name: ["0"] * 60000 for name in recording["signals"]})
        script = "p = sweep(n=range(2))\nzero = [0] * 20000\nsim.simulate({'x': zero, 'tuning': zero, 'phase_offset': zero}, vcd=False)"
        plan = self.sweep(script).plan
        for start in (lambda: self.queue.submit("rtl", recording, simulator="icarus"),
                      lambda: self.queue.submit_sweep(payload(script), plan, simulator="icarus")):
            job = start()
            until(lambda: next(job.directory.rglob("vectors.json"), None))
            self.queue.cancel([job.id])
            self.assertEqual([path for path in job.directory.rglob("*") if path.suffix in (".v", ".json") and path.name not in ("payload.json", "job.json")], [])
            self.queue.forget([job.id])
            self.assertFalse(job.directory.exists())
        self.assertEqual([path for path in set(Path(tempfile.gettempdir()).iterdir()) - shared if path.name.startswith("flow-cosim-")], [])


class Interface(QueueCase):
    def setUp(self):
        super().setUp()
        self.client = internal_client()

    def post(self, path, body):
        response = self.client.post("/api/scripts/" + path, json=body)
        return response.status_code, response.get_json()

    def test_a_sweep_from_submission_to_rows(self):
        body = payload("p = sweep(n=range(3))\nassert p.n < 2", trusted=True)
        status, answer = self.post("jobs", {"kind": "script", "payload": body})
        self.assertEqual(status, 200)
        until(lambda: self.post("jobs/poll", {"seen": {answer["id"]: 0}})[1]["jobs"][answer["id"]]["state"] == "done")
        with self.client.get(f"/api/scripts/jobs/{answer['id']}/result") as response:
            plan = response.get_json()["sweep"]
        _, sweep = self.post("jobs", {"kind": "sweep", "payload": body, "plan": plan})
        until(lambda: self.post("jobs/poll", {"seen": {sweep["id"]: 0}})[1]["jobs"][sweep["id"]]["state"] == "done")
        final = self.post("jobs/poll", {"seen": {sweep["id"]: 1}})[1]
        self.assertEqual((final["jobs"][sweep["id"]]["finished"], len(final["jobs"][sweep["id"]]["rows"])), (3, 2))
        self.assertEqual(self.post("jobs/forget", {"ids": [answer["id"], sweep["id"]]})[0], 200)
        self.assertEqual(self.post("jobs/poll", {"seen": {sweep["id"]: 0}})[1]["jobs"][sweep["id"]]["state"], "lost")

    def test_needs_consent_and_valid_requests(self):
        body = payload("pass")
        self.assertEqual(self.post("jobs", {"kind": "script", "payload": body})[0], 403)
        self.assertEqual(self.post("run", body)[0], 403)
        body["trusted"] = True
        for bad in ({}, {"kind": "other"}, {"kind": "sweep", "payload": body}, {"kind": "rtl", "payload": {}},
                    {"kind": "sweep", "payload": body, "plan": {"names": ["a"], "values": [[1, 2]], "total": 3}},
                    {"kind": "script", "payload": {**body, "case": {"index": 2, "total": 2, "values": []}}}):
            self.assertIn(self.post("jobs", bad)[0], (403, 422), bad)
        self.assertEqual(self.post("run", body)[1]["pass"], True)
        self.assertEqual(self.post("jobs/poll", {"seen": {"x": -1}})[0], 422)
        self.assertEqual(self.client.get("/api/scripts/jobs/none/result").status_code, 404)

    def test_limits(self):
        for bad in ({"workers": 0}, {"workers": 10**6}, {"workers": True}, {"memoryMiB": 1}, {"timeSeconds": 0}, {"questaRuns": 0}, []):
            self.assertEqual(self.post("limits", bad)[0], 422, bad)
        status, usage = self.post("limits", {"workers": 1, "memoryMiB": 512})
        self.assertEqual((status, usage["workers"], usage["memoryLimitMiB"]), (200, 1, 512))
        usage = self.post("limits", {})[1]
        self.assertEqual(usage["workers"], max(1, usage["cores"] - 2))
        self.assertEqual(usage["memoryLimitMiB"], psutil.virtual_memory().total // 2 // MIB)


if __name__ == "__main__":
    unittest.main(argv=[arg for arg in sys.argv if arg != "--rtl"])
