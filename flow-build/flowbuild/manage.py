import argparse
import os
import signal
import sys
from app import create_app
from simulator_tools import add_tool_paths

add_tool_paths()
token = os.environ.pop('FLOW_API_TOKEN', '')
if len(token) < 32:
    raise RuntimeError("Launch through Flow or set a fresh FLOW_API_TOKEN of at least 32 characters")
app = create_app(token, os.environ.pop('FLOW_UI_ORIGIN', 'null'))
del token

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=3000)
    args = parser.parse_args()
    # Leave through the exit handlers, which stop running tests and simulators.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    app.run(host="127.0.0.1", port=args.port, debug=False)
