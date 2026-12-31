import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch, MagicMock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import kit_tick


class KitTickTests(unittest.TestCase):
    def test_refuses_redirect(self):
        with self.assertRaises(ValueError):
            kit_tick.RejectRedirects().redirect_request(None)

    def test_worker(self):
        with patch.dict(os.environ, {"CREDENTIALS_DIRECTORY": "/synthetic"}), \
                patch.object(Path, "read_text", return_value="a" * 43), \
                patch.object(kit_tick.urllib.request, "build_opener") as build:
            op = build.return_value
            reply = MagicMock(status=200)
            op.open.return_value.__enter__.return_value = reply
            reply.geturl.return_value = kit_tick.ENDPOINT
            reply.read.return_value = b'{"status":"accepted"}'
            self.assertEqual(kit_tick.run(), "accepted")
            request = op.open.call_args.args[0]
            self.assertEqual(request.full_url, "https://bambola.heili.cloud/api/marine?kitTick=1")
            self.assertEqual(request.data, b"{}")
            self.assertNotIn("a" * 43, request.full_url)
            self.assertEqual(op.open.call_count, 1)
            for raw in (b'{"status":"sent"}', b'{"status":"idle","other":1}', b"x" * 257):
                reply.read.return_value = raw
                with self.assertRaises(ValueError):
                    kit_tick.run()


if __name__ == "__main__":
    unittest.main()
