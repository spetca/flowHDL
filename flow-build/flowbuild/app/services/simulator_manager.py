import subprocess
import tempfile
import os
import logging
import uuid
from concurrent.futures import ThreadPoolExecutor, TimeoutError

logger = logging.getLogger(__name__)

# Limit to 100 concurrent simulations
executor = ThreadPoolExecutor(max_workers=100)

class SimulatorManager:
    def __init__(self):
        self.supported_simulators = {
            "iverilog": self.run_iverilog
        }
        self.active_sessions = {}  # Store active step simulations

    def run_simulation(self, simulator_name, design_files, testbench, timeout=60):
        if simulator_name not in self.supported_simulators:
            raise ValueError(f"Simulator '{simulator_name}' is not supported.")

        future = executor.submit(self.supported_simulators[simulator_name], design_files, testbench)

        try:
            result = future.result(timeout=timeout)
            return result
        except TimeoutError:
            logger.error(f"Simulation timed out after {timeout} seconds.")
            return {"success": False, "error": f"Simulation timed out after {timeout} seconds."}
        except Exception as e:
            logger.error(f"Simulation error: {str(e)}")
            return {"success": False, "error": str(e)}

    def run_iverilog(self, design_files, testbench):
        session_id = str(uuid.uuid4())
        with tempfile.TemporaryDirectory(prefix=f"sim_{session_id}_") as tmpdir:
            # Write design files
            for file in design_files:
                design_path = os.path.join(tmpdir, file['filename'])
                with open(design_path, 'w') as f:
                    f.write(file['content'])

            # Write testbench
            tb_path = os.path.join(tmpdir, testbench['filename'])
            with open(tb_path, 'w') as f:
                f.write(testbench['content'])

            # Compile with iverilog (enable VCD generation)
            compile_cmd = ['iverilog', '-o', 'sim', '-g2012'] + \
                        [os.path.join(tmpdir, file['filename']) for file in design_files] + [tb_path]
            compile_proc = subprocess.run(compile_cmd, cwd=tmpdir, capture_output=True, text=True)

            if compile_proc.returncode != 0:
                logger.error(f"Compilation Error: {compile_proc.stderr}")
                return {"success": False, "error": compile_proc.stderr}

            # Run simulation
            sim_proc = subprocess.run(['vvp', 'sim'], cwd=tmpdir, capture_output=True, text=True)

            # Check for VCD file
            vcd_path = os.path.join(tmpdir, 'waveform.vcd')
            vcd_content = None
            if os.path.exists(vcd_path):
                with open(vcd_path, 'rb') as vcd_file:
                    vcd_content = vcd_file.read().decode('latin1')  # Return VCD content as text

            return {
                "success": True,
                "compile_output": compile_proc.stdout,
                "simulation_output": sim_proc.stdout,
                "vcd": vcd_content,
                "error": sim_proc.stderr if sim_proc.returncode != 0 else None
            }

    def start_step_simulation(self, simulator_name, design_files, testbench):
        if simulator_name != "iverilog":
            raise ValueError(f"Simulator '{simulator_name}' does not support step simulation.")

        session_id = str(uuid.uuid4())
        tmpdir = tempfile.mkdtemp(prefix=f"step_sim_{session_id}_")

        for file in design_files:
            with open(os.path.join(tmpdir, file['filename']), 'w') as f:
                f.write(file['content'])

        tb_path = os.path.join(tmpdir, testbench['filename'])
        with open(tb_path, 'w') as f:
            f.write(testbench['content'])

        compile_cmd = ['iverilog', '-o', 'sim', '-g2012'] + \
                    [os.path.join(tmpdir, file['filename']) for file in design_files] + [tb_path]
        compile_proc = subprocess.run(compile_cmd, cwd=tmpdir, capture_output=True, text=True)

        if compile_proc.returncode != 0:
            logger.error(f"Compilation Error: {compile_proc.stderr}")
            raise RuntimeError(f"Compilation failed: {compile_proc.stderr}")

        # Start the simulation in paused mode (`-g2012` allows `$stop`)
        sim_proc = subprocess.Popen(['vvp', 'sim'],
                                    cwd=tmpdir,
                                    stdin=subprocess.PIPE,
                                    stdout=subprocess.PIPE,
                                    stderr=subprocess.PIPE,
                                    text=True)

        self.active_sessions[session_id] = sim_proc
        return session_id

    def step_simulation(self, session_id):
        if session_id not in self.active_sessions:
            raise ValueError("Invalid session ID")

        sim_proc = self.active_sessions[session_id]

        # Send 'continue' to proceed one step
        sim_proc.stdin.write("continue\n")
        sim_proc.stdin.flush()

        # Read output until `$stop`
        step_output = []
        while True:
            line = sim_proc.stdout.readline()
            if not line:
                break
            step_output.append(line.strip())
            if "STEP" in line or "Simulation finished" in line:
                break

        return step_output
