"""Container HEALTHCHECK: healthy only when /api/health answers 200 with the model loaded.

Standard library only (the slim image has no curl). Honours PORT like deploy/start.sh.
"""
import json
import os
import sys
import urllib.request

port = os.getenv("PORT", "8000")
try:
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=4) as res:
        body = json.load(res)
    sys.exit(0 if res.status == 200 and body.get("model_loaded") else 1)
except Exception:  # noqa: BLE001 - any failure is "unhealthy"
    sys.exit(1)
