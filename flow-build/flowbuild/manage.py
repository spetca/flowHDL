import argparse
from app import create_app
from simulator_tools import add_tool_paths

add_tool_paths()
app = create_app()

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=3000)
    args = parser.parse_args()
    app.run(host="127.0.0.1", port=args.port, debug=False)
