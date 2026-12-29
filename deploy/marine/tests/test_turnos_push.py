import importlib.util
import json
import unittest
from pathlib import Path
from unittest.mock import patch
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

spec = importlib.util.spec_from_file_location("turnos_push", Path(__file__).resolve().parents[1] / "turnos_push.py")
push = importlib.util.module_from_spec(spec)
spec.loader.exec_module(push)


class TestWorker(unittest.TestCase):
    def setUp(self):
        key = ec.generate_private_key(ec.SECP256R1())
        self.keys = dict(token="a"*43, privateKey=key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode())
        self.job = {"receipt": "r"*32, "endpoint": "https://fcm.googleapis.com/fcm/send/" + "a"*45}

    def response(self):
        return 200, json.dumps({"job":self.job}).encode()

    def test_idle(self):
        with patch.object(push, "post", return_value=(200,b'{"job":null}')) as post:
            push.run(self.keys)
            post.assert_called_once()
            self.assertEqual(post.call_args.args[0],push.APP)

    def test_claim_ack(self):
        for status, outcome in [(201,"accepted"),(410,"gone"),(404,"gone"),(307,"failed"),(429,"failed"),(0,"failed")]:
            with self.subTest(status=status), patch.object(push,"post",side_effect=[
                self.response(),(status,b"") if status else TimeoutError(),(200,b'{"ok":true}'),(200,b'{"job":null}')]) as post:
                if outcome=="failed":
                    with self.assertRaises(RuntimeError):
                        push.run(self.keys)
                else:
                    push.run(self.keys)
                sends=[c for c in post.call_args_list if c.args[0]==push.FCM]
                self.assertEqual(len(sends),1)
                self.assertEqual(sends[0].args[2],b"")
                self.assertTrue(sends[0].args[3]["Authorization"].startswith("vapid t="))
                self.assertEqual(json.loads(post.call_args_list[2].args[2]),
                                 {"action":"ack","receipt":self.job["receipt"],"outcome":outcome})

    def test_reject_foreign_hosts_and_paths(self):
        for url in ["https://evil.invalid/wp/"+"a"*60,self.job["endpoint"]+"?redirect=x",
                    self.job["endpoint"]+"/../a",self.job["endpoint"]+"\n",self.job["endpoint"].replace(".com",".com.evil")]:
            self.job["endpoint"]=url
            with patch.object(push,"post",return_value=self.response()) as post:
                with self.assertRaises(ValueError):
                    push.run(self.keys)
                post.assert_called_once()

    def test_response_limit_and_unauthorized(self):
        for response in [(200,b"x"*2049),(401,b""),(307,b"")]:
            with patch.object(push,"post",return_value=response) as post:
                with self.assertRaises(RuntimeError):
                    push.run(self.keys)
                post.assert_called_once()


if __name__=="__main__":
    unittest.main()
