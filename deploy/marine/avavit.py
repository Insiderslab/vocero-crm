"""Read the public association table once. Never follow member or redirect URLs."""
from datetime import datetime, timezone
from html.parser import HTMLParser
import json
import re
import unicodedata
import urllib.request
from urllib.parse import urlsplit

SOURCE = "https://avavit.org/grupo-avavit-miembros/"
MAX_BYTES = 1_000_000


class FixedSource(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("unexpected redirect")


class Members(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rows = []
        self.row = self.cell = None

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self.row = []
        elif tag in ("td", "th") and self.row is not None:
            self.cell = []

    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data)

    def handle_endtag(self, tag):
        if tag in ("td", "th") and self.cell is not None:
            self.row.append(" ".join("".join(self.cell).split()))
            self.cell = None
        elif tag == "tr" and self.row is not None:
            self.rows.append(self.row)
            self.row = self.cell = None


def normalize(value):
    return re.sub("[^a-z0-9]", "", unicodedata.normalize("NFD", value.lower()))


def domain(value):
    try:
        u = urlsplit(value.lower() if "://" in value else "https://" + value.lower())
        if u.scheme not in ("https", "http") or u.username or u.password or u.port:
            return ""
        host = (u.hostname or "").removeprefix("www.")
    except ValueError:
        return ""
    if not re.fullmatch(r"(?=.{4,160}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,20}", host):
        return ""
    if host in {"instagram.com", "facebook.com", "wa.me", "tiktok.com", "linktr.ee", "bit.ly"}:
        return ""
    return host


def parse(page):
    table = Members()
    table.feed(page)
    table.close()
    header = ["asociado", "estado", "municipio", "direccion", "pagweb", "instagram", "twitter"]
    if not table.rows or [normalize(x) for x in table.rows[0][:7]] != header:
        raise ValueError("unexpected directory format")
    rows, seen = [], set()
    for fields in table.rows[1:]:
        if len(fields) not in (7, 8):
            continue
        name, state, municipality = fields[:3]
        if any(not normalize(v) or len(v) > 120 or any(c in "<>@" or unicodedata.category(c).startswith("C") for c in v)
               for v in (name, state, municipality)):
            continue
        host = domain(fields[4])
        handle = fields[5].lower().removeprefix("@")
        if not re.fullmatch(r"[a-z0-9_][a-z0-9._]{0,28}[a-z0-9_]", handle) or handle in {"no", "ninguno", "n.a", "na"}:
            handle = ""
        if not host and not handle:
            continue
        keys = {"n:" + normalize(name)}
        if host:
            keys.add("h:" + host)
        if handle:
            keys.add("i:" + handle)
        if seen.intersection(keys):
            continue
        seen.update(keys)
        rows.append(dict(name=name, state=state, municipality=municipality, host=host, instagram=handle))
    if not 50 <= len(rows) <= 600:
        raise ValueError("unexpected directory size")
    return rows


def fetch():
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), FixedSource())
    request = urllib.request.Request(SOURCE, headers={
        "User-Agent": "LaBambola/1.0 (+https://bambola.heili.cloud)", "Accept": "text/html"})
    with opener.open(request, timeout=12) as res:
        if res.status != 200 or res.geturl() != SOURCE or res.headers.get_content_type() != "text/html":
            raise ValueError("unexpected directory response")
        raw = res.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ValueError("directory too large")
    rows = parse(raw.decode("utf8"))
    return dict(refreshedAt=datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"), rows=rows)


if __name__ == "__main__":
    print(json.dumps(fetch(), ensure_ascii=False))
