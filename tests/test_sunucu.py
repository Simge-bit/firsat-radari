"""Üyelik ve herkese açık raporlar: belirteç, giriş, hesap ve günlük sınır. Çalıştırma: python3 -m unittest discover tests"""

import base64
import json
import os
import tempfile
import time
import unittest
import urllib.parse

os.environ["IHRACBUL_DB"] = os.path.join(tempfile.mkdtemp(), "test.db")
os.environ["IHRACBUL_SECRET"] = "test-anahtari"

import server  # noqa: E402
import uyelik  # noqa: E402

class Belirtec(unittest.TestCase):
    def test_imzali_belirtec_okunur(self):
        self.assertEqual(server.read_token(server.sign({"email": "a@b.com"})), {"email": "a@b.com"})

    def test_ucretli_donemden_kalan_belirtec_gecerli(self):
        self.assertEqual(server.read_token(server.sign({"email": "a@b.com", "pro": False, "pro_until": 0, "reports": ["570242"]})), {"email": "a@b.com"})

    def test_gecersiz_belirtec_uyesiz(self):
        for token in ("", "abc", "abc.def", None):
            self.assertEqual(server.read_token(token), {"email": ""})

    def test_oynanmis_belirtec_reddedilir(self):
        mark = server.sign({"email": "a@b.com"}).split(".")[1]
        forged = base64.urlsafe_b64encode(json.dumps({"email": "baska@b.com"}).encode()).decode().rstrip("=")
        self.assertEqual(server.read_token(forged + "." + mark), {"email": ""})

    def test_baska_anahtarla_imzalanan_reddedilir(self):
        token = server.sign({"email": "a@b.com"})
        os.environ["IHRACBUL_SECRET"] = "baska"
        try:
            self.assertEqual(server.read_token(token), {"email": ""})
        finally:
            os.environ["IHRACBUL_SECRET"] = "test-anahtari"


def sifresiz_uye(email):
    with uyelik._db() as db:
        db.execute("INSERT INTO uyeler (eposta, kayit) VALUES (?, ?)", (email, time.time()))


class Uyelik(unittest.TestCase):
    def test_eposta_dogrulama(self):
        self.assertEqual(uyelik.normalize("  Ad.Soyad@Firma.COM "), "ad.soyad@firma.com")
        for bad in ("", "ad", "ad@", "@firma.com", "ad@firma", "ad soyad@firma.com", None, "a" * 300 + "@b.com"):
            self.assertIsNone(uyelik.normalize(bad))

    def test_giris_kodu_tek_kullanimlik(self):
        code = uyelik.login_code("giris@ornek.com")
        self.assertEqual(uyelik.redeem(code), "giris@ornek.com")
        self.assertIsNone(uyelik.redeem(code))
        self.assertIsNone(uyelik.redeem("uydurma"))

    def test_giris_istegi_sinirlanir(self):
        key = ("eposta", "sinir@ornek.com")
        results = [server.throttled(key) for _ in range(server.LOGIN_PER_HOUR["eposta"] + 1)]
        self.assertEqual(results, [False] * server.LOGIN_PER_HOUR["eposta"] + [True])


class Hesap(unittest.TestCase):
    def test_kayit_ve_sifreyle_giris(self):
        self.assertEqual(uyelik.register("yeni@firma.com", "Ayşe Yılmaz", "Yılmaz Tekstil", "gizli-sifre-1"), "tamam")
        self.assertTrue(uyelik.check_password("yeni@firma.com", "gizli-sifre-1"))
        self.assertFalse(uyelik.check_password("yeni@firma.com", "yanlis-sifre"))
        self.assertEqual(uyelik.profile("yeni@firma.com"), {"ad": "Ayşe Yılmaz", "firma": "Yılmaz Tekstil", "sifre_var": True})

    def test_sifre_acik_saklanmaz(self):
        uyelik.register("sakli@firma.com", "A B", "", "cok-gizli-sifre")
        with uyelik._db() as db:
            stored = db.execute("SELECT sifre FROM uyeler WHERE eposta = ?", ("sakli@firma.com",)).fetchone()[0]
        self.assertNotIn("cok-gizli-sifre", stored)

    def test_kayitli_adrese_yeniden_kayit_olunamaz(self):
        uyelik.register("tek@firma.com", "A B", "", "ilk-sifre-123")
        self.assertEqual(uyelik.register("tek@firma.com", "Başkası", "", "ikinci-sifre"), "var")
        self.assertTrue(uyelik.check_password("tek@firma.com", "ilk-sifre-123"))

    def test_sifresiz_uye_sifreyle_ele_gecirilemez(self):
        sifresiz_uye("alici@firma.com")
        self.assertEqual(uyelik.register("alici@firma.com", "Saldırgan", "", "ele-gecirme-1"), "var")
        self.assertFalse(uyelik.check_password("alici@firma.com", "ele-gecirme-1"))
        self.assertFalse(uyelik.check_password("alici@firma.com", ""))

    def test_giris_yapan_sifre_belirleyebilir(self):
        sifresiz_uye("sonra@firma.com")
        uyelik.update_profile("sonra@firma.com", password="yeni-sifre-99")
        self.assertTrue(uyelik.check_password("sonra@firma.com", "yeni-sifre-99"))

    def test_oturum_ad_ve_firma_tasir(self):
        uyelik.register("oturum@firma.com", "Can Demir", "Demir Gıda", "sifre-12345")
        self.assertEqual((server.session("oturum@firma.com")["ad"], server.session("oturum@firma.com")["firma"]), ("Can Demir", "Demir Gıda"))




class Yonetim(unittest.TestCase):
    def setUp(self):
        os.environ["ADMIN_PASSWORD"] = "yonetim-sifresi"

    def tearDown(self):
        os.environ.pop("ADMIN_PASSWORD", None)

    def test_yonetim_belirteci_gecerli(self):
        self.assertTrue(server.is_admin(server.admin_token()))

    def test_uye_belirteci_yonetici_sayilmaz(self):
        self.assertFalse(server.is_admin(server.sign({"email": "a@b.com"})))
        self.assertFalse(server.is_admin(""))
        self.assertFalse(server.is_admin("uydurma.belirtec"))

    def test_suresi_dolan_oturum_kapanir(self):
        self.assertFalse(server.is_admin(server.sign({"yonetici": True, "bitis": time.time() - 1})))

    def test_sifre_tanimli_degilse_panel_kapali(self):
        token = server.admin_token()
        del os.environ["ADMIN_PASSWORD"]
        self.assertFalse(server.is_admin(token))

    def test_ozet_sifre_ozeti_icermez(self):
        uyelik.register("panel@firma.com", "Panel Üyesi", "", "panel-sifre-1")
        view = server.admin_view()
        member = next(item for item in view["uyeler"] if item["eposta"] == "panel@firma.com")
        self.assertEqual(set(member), {"eposta", "ad", "firma", "kayit", "sifre_var"})
        self.assertNotIn("$", json.dumps(view["uyeler"]))

    def test_silme(self):
        sifresiz_uye("biten@firma.com")
        uyelik.delete_member("biten@firma.com")
        self.assertNotIn("biten@firma.com", [item["eposta"] for item in uyelik.overview()["uyeler"]])


class Site(unittest.TestCase):
    """Çalışan sunucu: raporlar üyeliksiz tam gelir, ücretli dönemden bir şey kalmaz."""

    @classmethod
    def setUpClass(cls):
        import threading
        import urllib.request
        from http.server import ThreadingHTTPServer
        cls.site = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        threading.Thread(target=cls.site.serve_forever, daemon=True).start()
        cls.get = staticmethod(lambda code: json.loads(urllib.request.urlopen(f"http://127.0.0.1:{cls.site.server_port}/api/rapor?gtip={code}").read()))

    @classmethod
    def tearDownClass(cls):
        cls.site.shutdown()

    def test_raporlar_herkese_tam_gelir(self):
        for code in ("080222", "570242", "150920", "251512"):
            report = self.get(code)
            self.assertNotIn("kilitli", report)
            self.assertGreater(len(report["rows"]), 5)
            self.assertIn("rivals", report["rows"][1])

    def test_ucretli_donem_adresleri_ana_sayfaya_gider(self):
        import urllib.request
        for path in server.MOVED:
            with urllib.request.urlopen(f"http://127.0.0.1:{self.site.server_port}{path}") as response:
                self.assertEqual(urllib.parse.urlparse(response.url).path, "/", path)

    def test_odeme_uclari_kapali(self):
        for path in ("/api/odeme", "/api/bekleme", "/api/abonelik-iptal", "/api/demo-sifirla", "/odeme-sonuc"):
            self.assertEqual(self.post(path, {"tur": "single", "gtip": "570242", "eposta": "a@b.com", "onay": True})[0], 404, path)

    def test_sayfada_ucret_kalmadi(self):
        for name in ("index.html", "app.js", "belge.js", "yonetim.html", "yonetim.js"):
            text = (server.WEB / name).read_text(encoding="utf-8")
            self.assertNotRegex(text, r"\d TL\b|Satın al|Pro paket|Lansman|/paketler|iyzico|data-buy", name)

    def post(self, path, body):
        import urllib.error
        import urllib.request
        request = urllib.request.Request(f"http://127.0.0.1:{self.site.server_port}{path}", data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(request) as response:
                return response.status, json.loads(response.read())
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read())

    def test_profil_ad_ve_sifre_degisir(self):
        uyelik.register("profil@firma.com", "Eski Ad", "Eski Firma", "eski-sifre-12")
        token = server.session("profil@firma.com")["token"]
        status, body = self.post("/api/profil", {"t": token, "ad": "Yeni Ad", "firma": "Yeni Firma"})
        self.assertEqual((status, body["ad"], body["firma"]), (200, "Yeni Ad", "Yeni Firma"))
        self.assertEqual(self.post("/api/profil", {"t": token, "ad": "Yeni Ad", "sifre": "yeni-sifre-12"})[0], 403)
        self.assertEqual(self.post("/api/profil", {"t": token, "ad": "Yeni Ad", "sifre": "yeni-sifre-12", "eski": "yanlis"})[0], 403)
        self.assertTrue(uyelik.check_password("profil@firma.com", "eski-sifre-12"))
        self.assertEqual(self.post("/api/profil", {"t": token, "ad": "Yeni Ad", "sifre": "yeni-sifre-12", "eski": "eski-sifre-12"})[0], 200)
        self.assertTrue(uyelik.check_password("profil@firma.com", "yeni-sifre-12"))
        self.assertEqual(self.post("/api/profil", {"t": token, "ad": "  "})[0], 400)
        self.assertEqual(self.post("/api/profil", {"t": "sahte.belirtec", "ad": "X"})[0], 401)

    def test_acik_ornegin_kesiti_gelir(self):
        import urllib.request
        get = lambda code: json.loads(urllib.request.urlopen(f"http://127.0.0.1:{self.site.server_port}/api/ornek?gtip={code}").read())
        found = get("080222")
        self.assertEqual(set(found["kesit"]), {"satir", "agirlik"})
        self.assertGreater(len(found["rows"]), 30)
        # Ana sayfadaki hesap tablosu: ölçü puanı x ağırlık toplamı, gösterilen skoru vermeli.
        row, weights = found["kesit"]["satir"], found["kesit"]["agirlik"]
        self.assertAlmostEqual(100 * sum(weights[key] * row["z"][key] for key in weights), row["score"], places=6)
        self.assertNotIn("kesit", get("570242"))

    def test_her_sayfa_acilir(self):
        import urllib.request
        for path in server.PAGES + ["/yonetim", "/giris", "/rapor/080222", "/static/app.css", "/static/yonetim.js", "/robots.txt", "/sitemap.xml"]:
            with urllib.request.urlopen(f"http://127.0.0.1:{self.site.server_port}{path}") as response:
                self.assertEqual(response.status, 200, path)
                self.assertGreater(len(response.read()), 50, path)

    def test_kesit_urunu_sayfayla_ayni(self):
        script = (server.WEB / "app.js").read_text(encoding="utf-8")
        self.assertRegex(script, r'hs6: "%s"[^}]*kesit: true' % server.SHEET_SAMPLE)


class GunlukSinir(unittest.TestCase):
    """Bir ziyaretçi günde en çok DAILY_NEW yeni ürün açar. Rapor kurulumu taklit edilir; veri kaynağına gidilmez."""

    def setUp(self):
        self.real = server._report, server.comtrade.calls_today
        self.calls, self.cached = 0, set()

        def build(hs6, week):
            if hs6 not in self.cached:
                if getattr(server.comtrade._local, "offline", False):
                    raise server.comtrade.CacheMiss(hs6)
                self.calls += 10
                self.cached.add(hs6)
            return b"{}"
        server._report, server.comtrade.calls_today = build, lambda: self.calls
        server._opened.clear()

    def tearDown(self):
        server._report, server.comtrade.calls_today = self.real

    def fill(self, visitor):
        for index in range(server.DAILY_NEW):
            server.report(str(100000 + index), visitor)

    def test_sinirdan_sonra_yeni_urun_acilmaz(self):
        self.fill("bir")
        with self.assertRaises(server.LimitReached):
            server.report("222222", "bir")

    def test_acilmis_urun_sinira_takilmaz(self):
        self.fill("bir")
        server.report("100000", "bir")

    def test_sinir_kisiye_ozeldir(self):
        self.fill("bir")
        server.report("222222", "iki")


if __name__ == "__main__":
    unittest.main()
