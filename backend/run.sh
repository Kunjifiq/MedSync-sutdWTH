#!/bin/bash
# Starts the backend on 0.0.0.0:8000 (reachable from the ESP32 over LAN).
set -e
cd "$(dirname "$0")"
if [ ! -x .venv/bin/uvicorn ]; then
  /opt/homebrew/bin/python3 -m venv .venv
  .venv/bin/pip install -q -r requirements.txt
fi
exec .venv/bin/uvicorn main:app --host 0.0.0.0 --port 8000
