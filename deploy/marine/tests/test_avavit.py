from pathlib import Path
import json
import sys
import types
import unittest
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import avavit
if sys.platform == "win32":
    sys.modules.setdefault("fcntl", types.ModuleType("fcntl"))
import avavit_job as job


def fixture(count=50):
    def row(fields):
        return "<tr>" + "".join("<td>" + f + "</td>" for f in fields) + "</tr>"
    return row(["ASOCIADO", "ESTADO", "MUNICIPIO", "DIRECCIÓN", "PÁG WEB", "INSTAGRAM", "TWITTER"]) + "".join(
        row([f"Empresa {i}", "Falcón", "Silva", "Excluded address", f"https://www.a{i}.example/path", f"@demo{i}", ""])
        for i in range(count))


class DirectoryTests(unittest.TestCase):
    def test_allowed_fields(self):
        items = avavit.parse(fixture(51).replace("Empresa 50", "Émpresa 0"))
        self.assertEqual(len(items), 50)
        self.assertEqual(items[0], dict(name="Empresa 0", state="Falcón", municipality="Silva",
                                        host="a0.example", instagram="demo0"))

    def test_layout_and_minimum(self):
        for markup in (fixture(49), fixture().replace("ESTADO", "TELEFONO"), "<script>bad</script>"):
            with self.assertRaises(ValueError):
                avavit.parse(markup)

    def test_no_other_hosts(self):
        with self.assertRaises(ValueError):
            avavit.FixedSource().redirect_request(None)
        for value in ("127.0.0.1", "https://a@b.example", "file:///test", "https://instagram.com/foo"):
            self.assertEqual(avavit.domain(value), "")

    def test_last_good_preserved(self):
        for payload in (b"{}", b"a"*524289, b'{"rows":[]}'):
            with patch.object(job, "publish") as put, patch.object(job.subprocess, "run") as run:
                run.return_value.stdout = payload
                with self.assertRaises((KeyError, RuntimeError)):
                    job.refresh("fixture")
                self.assertEqual(put.call_count, 1)
                self.assertEqual(put.call_args.args[1], "status.json")
                self.assertTrue(put.call_args.args[2]["failed"])

    def test_refresh_order(self):
        data = {"rows": avavit.parse(fixture()), "refreshedAt": "2099-01-01T00:00:00Z"}
        with patch.object(job, "publish") as put, patch.object(job.subprocess, "run") as run:
            run.return_value.stdout = json.dumps(data).encode()
            self.assertEqual(job.refresh("fixture"), 50)
            self.assertEqual([x.args[1] for x in put.call_args_list], ["status.json", "avavit.json", "status.json"])
            self.assertFalse(put.call_args.args[2]["failed"])

    def test_pinned_target(self):
        image = "sha256:" + "a"*64
        app = dict(Name="/"+job.APP, Id="a"*64, Image=image, State=dict(Health=dict(Status="healthy")),
                   Config=dict(Labels={"com.docker.compose.project":"bambola-arm","com.docker.compose.service":"app"},
                               User="vocero"),
                   Mounts=[dict(Name="bambola-arm_bambola_media", Destination="/data/media", RW=True)])
        self.assertEqual(job.target(app, image), app["Id"])
        for field in ({"Image":"changed"}, {"Mounts":[]}, {"Name":"/wrong"}):
            with self.assertRaises(RuntimeError):
                job.target({**app, **field}, image)


if __name__ == "__main__":
    unittest.main()
