"""Kalıcı uzak veritabanı (Turso), protokolünü taklit eden yerel bir sunucuya karşı. Çalıştırma: python3 -m unittest discover tests"""

import json
import os
import sqlite3
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

os.environ.setdefault("IHRACBUL_DB", os.path.join(tempfile.mkdtemp(), "test.db"))

import uyelik  # noqa: E402

TOKEN = "deneme-belirteci"
store = sqlite3.connect(":memory:", check_same_thread=False, isolation_level=None)
lock = threading.Lock()
seen = {"requests": 0}


class FakeTurso(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        seen["requests"] += 1
        results = []
        if self.path != "/v2/pipeline" or self.headers.get("Authorization") != "Bearer " + TOKEN:
            self.send_response(401)
            self.end_headers()
            return
        for request in body["requests"]:
            if request["type"] == "close":
                results.append({"type": "ok", "response": {"type": "close"}})
                continue
            args = [None if arg["type"] == "null" else int(arg["value"]) if arg["type"] == "integer" else arg["value"] for arg in request["stmt"]["args"]]
            try:
                with lock:
                    cursor = store.execute(request["stmt"]["sql"], args)
                    rows = cursor.fetchall()
                cell = lambda value: ({"type": "null"} if value is None else {"type": "integer", "value": str(value)} if isinstance(value, int)
                                      else {"type": "float", "value": value} if isinstance(value, float) else {"type": "text", "value": value})
                results.append({"type": "ok", "response": {"type": "execute", "result": {
                    "cols": [], "rows": [[cell(value) for value in row] for row in rows], "affected_row_count": max(cursor.rowcount, 0)}}})
            except sqlite3.Error as error:
                results.append({"type": "error", "error": {"message": str(error)}})
        data = json.dumps({"baton": None, "results": results}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class UzakVeritabani(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.service = ThreadingHTTPServer(("127.0.0.1", 0), FakeTurso)
        threading.Thread(target=cls.service.serve_forever, daemon=True).start()
        os.environ.update(TURSO_URL=f"http://127.0.0.1:{cls.service.server_port}", TURSO_TOKEN=TOKEN)

    @classmethod
    def tearDownClass(cls):
        del os.environ["TURSO_URL"], os.environ["TURSO_TOKEN"]
        cls.service.shutdown()

    def test_kalici_sayilir(self):
        self.assertTrue(uyelik.persistent())

    def test_kayit_giris_ve_profil(self):
        self.assertEqual(uyelik.register("uzak@firma.com", "Ayşe Yılmaz", "Yılmaz Gıda", "uzak-sifre-1"), "tamam")
        self.assertEqual(uyelik.register("uzak@firma.com", "Başkası", "", "baska-sifre-1"), "var")
        self.assertTrue(uyelik.check_password("uzak@firma.com", "uzak-sifre-1"))
        self.assertFalse(uyelik.check_password("uzak@firma.com", "baska-sifre-1"))
        self.assertEqual(uyelik.profile("uzak@firma.com"), {"ad": "Ayşe Yılmaz", "firma": "Yılmaz Gıda", "sifre_var": True})

    def test_giris_kodu_tek_kullanimlik(self):
        code = uyelik.login_code("kod@firma.com")
        self.assertEqual(uyelik.redeem(code), "kod@firma.com")
        self.assertIsNone(uyelik.redeem(code))
        self.assertIsNone(uyelik.redeem("uydurma"))

    def test_yerel_dosyaya_yazilmaz(self):
        uyelik.register("yalniz-uzak@firma.com", "A B", "", "sifre-123456")
        local = sqlite3.connect(os.environ["IHRACBUL_DB"])
        tables = {row[0] for row in local.execute("SELECT name FROM sqlite_master")}
        found = local.execute("SELECT 1 FROM uyeler WHERE eposta = 'yalniz-uzak@firma.com'").fetchone() if "uyeler" in tables else None
        self.assertIsNone(found)

    def test_yanlis_belirtec_hata_verir(self):
        os.environ["TURSO_TOKEN"] = "yanlis"
        try:
            with self.assertRaises(RuntimeError):
                uyelik.profile("kim@firma.com")
        finally:
            os.environ["TURSO_TOKEN"] = TOKEN


class Posta(unittest.TestCase):
    """Giriş e-postası, e-posta hizmetini taklit eden yerel bir sunucuya gönderilir."""

    sent = []

    class FakeMail(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            good = self.headers.get("Authorization") == "Bearer posta-anahtari"
            if good:
                Posta.sent.append(body)
            self.send_response(200 if good else 401)
            self.send_header("Content-Length", "2")
            self.end_headers()
            self.wfile.write(b"{}")

    @classmethod
    def setUpClass(cls):
        cls.service = ThreadingHTTPServer(("127.0.0.1", 0), cls.FakeMail)
        threading.Thread(target=cls.service.serve_forever, daemon=True).start()
        os.environ.update(RESEND_API_KEY="posta-anahtari", MAIL_API=f"http://127.0.0.1:{cls.service.server_port}/emails")

    @classmethod
    def tearDownClass(cls):
        del os.environ["RESEND_API_KEY"], os.environ["MAIL_API"]
        cls.service.shutdown()

    def test_giris_postasi_gider(self):
        self.assertTrue(uyelik.mail_configured())
        self.assertTrue(uyelik.send_login("alici@firma.com", "https://ihracbul.com/giris?k=abc"))
        mail = Posta.sent[-1]
        self.assertEqual(mail["to"], ["alici@firma.com"])
        self.assertIn("https://ihracbul.com/giris?k=abc", mail["text"])
        self.assertIn("ihracbul.com", mail["from"])

    def test_yanlis_anahtar_basarisiz_sayilir(self):
        os.environ["RESEND_API_KEY"] = "yanlis"
        try:
            self.assertFalse(uyelik.send_login("alici@firma.com", "https://ihracbul.com/giris?k=abc"))
        finally:
            os.environ["RESEND_API_KEY"] = "posta-anahtari"


if __name__ == "__main__":
    unittest.main()
