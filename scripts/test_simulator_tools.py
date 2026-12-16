"""Run with Python 3.11. Simulators need not be installed for these checks."""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'flow-build/flowbuild'))
from simulator_tools import inventory


class SimulatorTools(unittest.TestCase):
    def detect(self, *tools, cocotb=True):
        with patch('simulator_tools.shutil.which', side_effect=lambda name: name if name in tools else None), \
             patch('simulator_tools.importlib.util.find_spec', return_value=object() if cocotb else None):
            return inventory()

    def test_runner_required(self):
        self.assertEqual(self.detect('iverilog')['missing']['icarus'], ['vvp'])
        self.assertEqual(self.detect('iverilog', 'vvp')['missing']['icarus'], [])

    def test_compiler_required(self):
        self.assertEqual(self.detect('verilator', 'make')['missing']['verilator'], ['C++ compiler'])
        self.assertEqual(self.detect('verilator', 'make', 'clang++')['missing']['verilator'], [])

    def test_missing_driver_is_separate(self):
        result = self.detect('vsim', 'vlog', 'vlib', cocotb=False)
        self.assertFalse(result['cocotb'])
        self.assertEqual(result['missing']['questa'], [])


if __name__ == '__main__':
    unittest.main()
