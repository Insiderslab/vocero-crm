"""Only La Bambola. Cron runs this pinned file in a private, root-owned directory."""
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

ROOT = Path("/opt/bambola-arm/runtime/socios-20261229")
SCRIPT = ROOT / "avavit.py"
FETCH_SHA = "fabf212ec694af2550025c7bf1cbd853e6095ba6bb665215188937d771dc6034"
APP = "bambola-arm-app-1"
FETCH = ["/usr/bin/systemd-run", "--quiet", "--collect", "--wait", "--pipe", "--unit=bambola-directorio",
         "-p", "DynamicUser=yes", "-p", "PrivateTmp=yes", "-p", "ProtectHome=yes", "-p", "ProtectSystem=strict",
         "-p", "NoNewPrivileges=yes", "-p", "RuntimeMaxSec=45", "-p", "MemoryMax=96M", "-p", "CPUQuota=25%",
         "-p", "LoadCredential=worker:" + str(SCRIPT), "/usr/bin/python3", "-IB", "-c",
         'import os,runpy;runpy.run_path(os.environ["CREDENTIALS_DIRECTORY"]+"/worker",run_name="__main__")']

# This program runs as vocero. Untrusted bytes arrive on stdin, never in code, paths or argv.
INSTALL = r"""
const fs=require('node:fs'), name=process.argv[1], b=fs.readFileSync(0);
if (!['avavit.json','status.json'].includes(name) || process.getuid()===0 || b.length>524288) process.exit(1);
const dir=fs.openSync('/data/media/.turnos',fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);
const st=fs.fstatSync(dir);
if(st.uid!==process.getuid() || (st.mode&63))process.exit(2);
const base='/proc/self/fd/'+dir+'/', final=base+name;
const temp=base+'.avavit-'+require('node:crypto').randomUUID();
const fd=fs.openSync(temp,'wx',0o600);
try{fs.writeFileSync(fd,b);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
fs.renameSync(temp,final);
fs.fsyncSync(dir);
const read=fs.openSync(final,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
if(!fs.readFileSync(read).equals(b))process.exit(3);
fs.closeSync(read);fs.closeSync(dir);
"""


def check(ok):
    if not ok:
        raise RuntimeError("Directory precondition failed")


def target(app, image):
    labels = app["Config"]["Labels"]
    check(re.fullmatch(r"sha256:[a-f0-9]{64}", image) and app["Image"] == image)
    check(app["Name"] == "/" + APP and re.fullmatch(r"[a-f0-9]{64}", app["Id"]))
    check(app["State"]["Health"]["Status"] == "healthy" and app["Config"]["User"] == "vocero")
    check(labels["com.docker.compose.project"] == "bambola-arm" and labels["com.docker.compose.service"] == "app")
    check([(m.get("Name"), m["Destination"], m["RW"]) for m in app["Mounts"]] ==
          [("bambola-arm_bambola_media", "/data/media", True)])
    return app["Id"]


def publish(cid, name, data):
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
    check(len(raw) <= 524288)
    subprocess.run(["/usr/bin/docker", "exec", "-i", "--user", "vocero", cid, "node", "-e", INSTALL, name],
                   input=raw, check=True, capture_output=True, timeout=15)


def refresh(cid):
    stamp = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    publish(cid, "status.json", {"attemptedAt": stamp, "failed": True})
    result = subprocess.run(FETCH, timeout=55, stdin=subprocess.DEVNULL, capture_output=True, check=True)
    check(len(result.stdout) <= 524288)
    snapshot = json.loads(result.stdout)
    rows = snapshot["rows"]
    check(isinstance(rows, list) and 50 <= len(rows) <= 600)
    check(set(snapshot) == {"refreshedAt", "rows"} and stamp <= snapshot["refreshedAt"])
    for row in rows:
        check(set(row) == {"name", "state", "municipality", "host", "instagram"})
        check(all(isinstance(v, str) and len(v) <= 160 for v in row.values()))
    publish(cid, "avavit.json", snapshot)
    publish(cid, "status.json", {"attemptedAt": stamp, "failed": False})
    return len(rows)


def main():
    os.umask(0o077)
    check(ROOT.resolve() == ROOT and ROOT.stat().st_uid == 0 and not ROOT.stat().st_mode & 0o077)
    with (ROOT / "image").open("rb") as pin:
        fcntl.flock(pin, fcntl.LOCK_EX | fcntl.LOCK_NB)
        check(hashlib.sha256(SCRIPT.read_bytes()).hexdigest() == FETCH_SHA)
        app = json.loads(subprocess.check_output(["/usr/bin/docker", "inspect", APP], timeout=10))[0]
        print("Eligible businesses", refresh(target(app, pin.read().decode())))


if __name__ == "__main__":
    main()
