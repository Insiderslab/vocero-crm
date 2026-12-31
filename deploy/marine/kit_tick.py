"""One La Bambola kit poll. A dedicated systemd credential is required."""
import json
import os
from pathlib import Path
import re
import sys
import urllib.request

ENDPOINT = "https://bambola.heili.cloud/api/marine?kitTick=1"


class RejectRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("unexpected redirect")


def run():
    token = (Path(os.environ["CREDENTIALS_DIRECTORY"]) / "kit-token").read_text(encoding="ascii").strip()
    if not re.fullmatch(r"[a-zA-Z0-9_-]{43}", token):
        raise ValueError("invalid credential")
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), RejectRedirects())
    request = urllib.request.Request(ENDPOINT, data=b"{}", headers={"Authorization": "Bearer " + token,
                                                                   "Content-Type": "application/json"})
    with opener.open(request, timeout=22) as response:
        if response.status != 200 or response.geturl() != ENDPOINT:
            raise ValueError("unexpected response")
        raw = response.read(257)
        if len(raw) > 256:
            raise ValueError("oversize response")
        result = json.loads(raw)
    if set(result) != {"status"} or result["status"] not in ("idle", "accepted", "uncertain", "suppressed"):
        raise ValueError("invalid reply")
    return result["status"]


if __name__ == "__main__":
    try:
        status = run()
    except Exception:
        sys.exit("Kit poll unavailable. Check the dedicated connection and worker configuration.")
    print(status)
    if status == "uncertain":
        sys.exit(2)
