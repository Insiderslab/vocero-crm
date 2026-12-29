"""One-shot notification worker. Runs without Docker, app or database privileges."""
import base64
import json
import os
import re
import sys
import time
from http.client import HTTPSConnection
from pathlib import Path

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, utils

APP = "bambola.heili.cloud"
FCM = "fcm.googleapis.com"
DEVICE = re.compile(r"https://fcm[.]googleapis[.]com(/(?:fcm/send|wp)/[A-Za-z0-9_:-]{32,512})")
RECEIPT = re.compile(r"[A-Za-z0-9_-]{16,128}")


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def vapid(key, now):
    if not isinstance(key, ec.EllipticCurvePrivateKey) or not isinstance(key.curve, ec.SECP256R1):
        raise ValueError("invalid signing key")
    public = key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    claims = {"aud": "https://" + FCM, "exp": int(now) + 3600, "sub": "https://" + APP}
    token = b64(b'{"typ":"JWT","alg":"ES256"}') + "." + b64(json.dumps(claims).encode())
    r, s = utils.decode_dss_signature(key.sign(token.encode(), ec.ECDSA(hashes.SHA256())))
    sig = b64(r.to_bytes(32, "big") + s.to_bytes(32, "big"))
    return "vapid t=" + token + "." + sig + ", k=" + b64(public)


def post(host, path, body, headers):
    # No redirect handler, environment proxy, cookie jar, arbitrary host, or retries.
    conn = HTTPSConnection(host, timeout=8)
    try:
        conn.request("POST", path, body=body, headers=headers)
        response = conn.getresponse()
        return response.status, response.read(2049) if host == APP else b""
    finally:
        conn.close()


def run(config):
    key = serialization.load_pem_private_key(config["privateKey"].encode(), password=None)
    auth = vapid(key, time.time())
    token = config["token"]
    if not re.fullmatch(r"[a-zA-Z0-9_-]{43}", token):
        raise ValueError("invalid credential")

    def rpc(data):
        status, body = post(APP, "/api/marine?pulse=1", json.dumps(data).encode(),
                            {"Content-Type": "application/json", "Authorization": "Bearer " + token})
        if status != 200 or len(body) > 2048:
            raise RuntimeError("application unavailable")
        return json.loads(body)

    for _ in range(20):
        job = rpc({"action": "claim"})["job"]
        if job is None:
            return
        if set(job) != {"receipt", "endpoint"} or not RECEIPT.fullmatch(job["receipt"]):
            raise ValueError("invalid receipt")
        match = DEVICE.fullmatch(job["endpoint"])
        if not match:
            raise ValueError("unsupported endpoint")
        try:
            status, _ = post(FCM, match[1], b"", {"Authorization": auth, "TTL": "300", "Urgency": "normal"})
        except Exception:
            status = 0  # ambiguous delivery must not cause another send
        outcome = "accepted" if status in (200, 201, 202) else "gone" if status in (404, 410) else "failed"
        if rpc({"action": "ack", "receipt": job["receipt"], "outcome": outcome}) != {"ok": True}:
            raise RuntimeError("ack failed")
        if outcome == "failed":
            raise RuntimeError("provider unavailable")


if __name__ == "__main__":
    try:
        file = Path(os.environ["CREDENTIALS_DIRECTORY"]) / "push"
        run(json.loads(file.read_bytes()))
    except Exception:
        print("Turnos worker could not finish.", file=sys.stderr)
        sys.exit(1)
