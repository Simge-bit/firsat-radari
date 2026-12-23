"""Üyeler ve e-postayla giriş.

Site ücretsizdir. Ücretli dönemden kalan sütun ve tablolar (pro_bitis, raporlar, abonelik, satin_almalar, siparisler, bekleme) eski kayıtlar
silinmesin diye durur; bekleme dışında hiçbiri okunmaz.

Hesap bir e-posta adresidir; şifre yoktur. Giriş için adrese tek kullanımlık bir bağlantı gönderilir.
Veriler TURSO_URL ve TURSO_TOKEN verilmişse Turso'daki kalıcı veritabanında, verilmemişse yerel SQLite dosyasında durur
(IHRACBUL_DB ortam değişkeni ya da proje kökünde veri/uyeler.db). Ücretsiz barındırmada yerel dosya her yeniden başlatmada silinir.
"""

import hashlib
import hmac
import json
import os
import re
import secrets
import smtplib
import sqlite3
import ssl
import time
import urllib.error
import urllib.request
from email.message import EmailMessage
from pathlib import Path

ROOT = Path(__file__).resolve().parent
LOGIN_MINUTES = 20
EMAIL = re.compile(r"[^@\s]+@[^@\s]+\.[A-Za-z]{2,}")


SCHEMA = [
    """CREATE TABLE IF NOT EXISTS uyeler (eposta TEXT PRIMARY KEY, pro_bitis REAL NOT NULL DEFAULT 0, raporlar TEXT NOT NULL DEFAULT '[]', kayit REAL NOT NULL,
                                       ad TEXT, firma TEXT, sifre TEXT, abonelik TEXT, abonelik_durum TEXT, abonelik_bakildi REAL)""",
    "CREATE TABLE IF NOT EXISTS giris_kodlari (kod TEXT PRIMARY KEY, eposta TEXT NOT NULL, bitis REAL NOT NULL, kullanildi INTEGER NOT NULL DEFAULT 0)",
    """CREATE TABLE IF NOT EXISTS satin_almalar (id INTEGER PRIMARY KEY, eposta TEXT NOT NULL, tur TEXT NOT NULL, urun TEXT, tutar INTEGER NOT NULL,
                                              zaman REAL NOT NULL, saglayici TEXT NOT NULL, referans TEXT)""",
    """CREATE TABLE IF NOT EXISTS siparisler (id TEXT PRIMARY KEY, eposta TEXT NOT NULL, tur TEXT NOT NULL, urun TEXT, tutar INTEGER NOT NULL,
                                           zaman REAL NOT NULL, belirtec TEXT, odendi INTEGER NOT NULL DEFAULT 0)""",
]
SCHEMA.append("CREATE TABLE IF NOT EXISTS bekleme (eposta TEXT NOT NULL, tur TEXT NOT NULL, zaman REAL NOT NULL, PRIMARY KEY (eposta, tur))")
_ready = set()                              # tabloları kurulmuş veritabanları


class _Rows:
    """Uzak sorgunun sonucu; sqlite3 imlecinin bu dosyada kullanılan kısmı kadar davranır."""

    def __init__(self, rows, rowcount):
        self.rows, self.rowcount = rows, rowcount

    def fetchone(self):
        return self.rows[0] if self.rows else None

    def __iter__(self):
        return iter(self.rows)


class _Remote:
    """Turso'daki kalıcı veritabanı (SQLite uyumlu), HTTP üzerinden. Her komut ayrı bir istektir ve hemen kalıcıdır.

    Ücretsiz barındırmada sunucunun diski her yeniden başlatmada silindiği için üyeler burada tutulur.
    """

    def __init__(self, url, token):
        self.url, self.token = url.replace("libsql://", "https://").rstrip("/") + "/v2/pipeline", token

    def __enter__(self):
        return self

    def __exit__(self, *error):
        return False

    @staticmethod
    def _arg(value):
        if value is None:
            return {"type": "null"}
        if isinstance(value, bool) or isinstance(value, int):
            return {"type": "integer", "value": str(int(value))}
        if isinstance(value, float):
            return {"type": "float", "value": value}
        return {"type": "text", "value": str(value)}

    @staticmethod
    def _value(cell):
        kind = cell.get("type")
        return None if kind == "null" else int(cell["value"]) if kind == "integer" else float(cell["value"]) if kind == "float" else cell.get("value")

    def _send(self, statements):
        body = {"requests": [{"type": "execute", "stmt": {"sql": sql, "args": [self._arg(value) for value in params]}} for sql, params in statements]
                + [{"type": "close"}]}
        request = urllib.request.Request(self.url, data=json.dumps(body).encode(), headers={"Authorization": "Bearer " + self.token, "Content-Type": "application/json"})
        try:
            reply = json.loads(urllib.request.urlopen(request, timeout=20).read().decode("utf-8"))
        except (urllib.error.URLError, TimeoutError, ValueError) as error:
            raise RuntimeError(f"Üye veritabanına ulaşılamadı: {error}") from error
        results = []
        for item in reply["results"][:len(statements)]:
            if item.get("type") != "ok":
                raise RuntimeError("Üye veritabanı hatası: " + str((item.get("error") or {}).get("message")))
            result = item["response"]["result"]
            results.append(_Rows([tuple(self._value(cell) for cell in row) for row in result["rows"]], result.get("affected_row_count", 0)))
        return results

    def execute(self, sql, params=()):
        return self._send([(sql, tuple(params))])[0]

    def prepare(self):
        self._send([(sql, ()) for sql in SCHEMA])
        _migrate(self)


ADDED = {"ad": "TEXT", "firma": "TEXT", "sifre": "TEXT", "abonelik": "TEXT", "abonelik_durum": "TEXT", "abonelik_bakildi": "REAL"}


def _migrate(db):
    """Sonradan eklenen sütunlar: eski veritabanı (yerel dosya ya da uzak) açılışta tamamlanır."""
    columns = {row[1] for row in db.execute("PRAGMA table_info(uyeler)")}
    for name, kind in ADDED.items():
        if name not in columns:
            db.execute(f"ALTER TABLE uyeler ADD COLUMN {name} {kind}")


def _db():
    """Üye veritabanı bağlantısı: TURSO_URL ve TURSO_TOKEN verilmişse kalıcı uzak veritabanı, yoksa yerel SQLite dosyası."""
    if os.environ.get("TURSO_URL") and os.environ.get("TURSO_TOKEN"):
        remote = _Remote(os.environ["TURSO_URL"], os.environ["TURSO_TOKEN"])
        if remote.url not in _ready:
            remote.prepare()
            _ready.add(remote.url)
        return remote
    path = Path(os.environ.get("IHRACBUL_DB") or ROOT / "veri" / "uyeler.db")
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(path, timeout=10)
    if str(path) not in _ready:
        for statement in SCHEMA:
            connection.execute(statement)
        _migrate(connection)
        connection.commit()
        _ready.add(str(path))
    return connection


def persistent():
    """Üyeler kalıcı bir veritabanında mı? Değilse sunucu yeniden başladığında silinirler."""
    return bool(os.environ.get("TURSO_URL") and os.environ.get("TURSO_TOKEN"))


def normalize(email):
    """Geçerli e-postanın küçük harfli hali, değilse None."""
    email = (email or "").strip().lower()
    return email if len(email) <= 254 and EMAIL.fullmatch(email) else None


def _hash(password, salt=None):
    """Şifrenin saklanan hali: "tuz$özet". Şifrenin kendisi hiçbir yerde tutulmaz."""
    salt = salt or secrets.token_hex(16)
    digest = hashlib.scrypt(password.encode("utf-8"), salt=bytes.fromhex(salt), n=2 ** 14, r=8, p=1).hex()
    return salt + "$" + digest


def profile(email):
    """Üyenin görünen bilgileri: {"ad", "firma", "sifre_var"}. Üye yoksa boş."""
    with _db() as db:
        row = db.execute("SELECT ad, firma, sifre FROM uyeler WHERE eposta = ?", (email,)).fetchone()
    return {"ad": (row[0] or "") if row else "", "firma": (row[1] or "") if row else "", "sifre_var": bool(row and row[2])}


def register(email, name, company, password):
    """Yeni üye açar: "tamam". Adres kayıtlıysa "var" döner ve hiçbir şey değişmez.

    Şifresiz kayıt (ücretli dönemden kalan üye) da "var" sayılır: adresin sahibi olduğunu e-postadaki bağlantıyla
    kanıtlayıp şifresini hesabından belirler. Aksi halde başkası o adrese şifre koyup hesabı ele geçirebilirdi.
    """
    with _db() as db:
        added = db.execute("INSERT OR IGNORE INTO uyeler (eposta, kayit, ad, firma, sifre) VALUES (?, ?, ?, ?, ?)",
                           (email, time.time(), name, company, _hash(password))).rowcount
    if not added:
        return "var"
    return "tamam"


def check_password(email, password):
    with _db() as db:
        row = db.execute("SELECT sifre FROM uyeler WHERE eposta = ?", (email,)).fetchone()
    if not row or not row[0]:
        return False
    salt = row[0].split("$")[0]
    return hmac.compare_digest(row[0], _hash(password, salt))


def update_profile(email, name=None, company=None, password=None):
    """Giriş yapmış üyenin adını, firmasını ya da şifresini değiştirir; verilmeyen alan olduğu gibi kalır."""
    with _db() as db:
        db.execute("INSERT OR IGNORE INTO uyeler (eposta, kayit) VALUES (?, ?)", (email, time.time()))
        if name is not None:
            db.execute("UPDATE uyeler SET ad = ? WHERE eposta = ?", (name, email))
        if company is not None:
            db.execute("UPDATE uyeler SET firma = ? WHERE eposta = ?", (company, email))
        if password:
            db.execute("UPDATE uyeler SET sifre = ? WHERE eposta = ?", (_hash(password), email))


def overview():
    """Yönetim paneli için üyeler ve ücretli dönemde haber listesine yazılanlar, en yeniden eskiye."""
    with _db() as db:
        members = list(db.execute("SELECT eposta, ad, firma, kayit, sifre IS NOT NULL FROM uyeler ORDER BY kayit DESC LIMIT 1000"))
        waiting = list(db.execute("SELECT eposta, zaman FROM bekleme ORDER BY zaman DESC LIMIT 1000"))
    return {
        "uyeler": [{"eposta": row[0], "ad": row[1] or "", "firma": row[2] or "", "kayit": row[3], "sifre_var": bool(row[4])} for row in members],
        "bekleme": [dict(zip(("eposta", "zaman"), row)) for row in waiting],
    }


def delete_member(email):
    """Üyeyi ve giriş kodlarını siler. Satın alma kayıtları yasal saklama için durur."""
    with _db() as db:
        db.execute("DELETE FROM uyeler WHERE eposta = ?", (email,))
        db.execute("DELETE FROM giris_kodlari WHERE eposta = ?", (email,))


def login_code(email):
    """Tek kullanımlık giriş kodu üretir ve saklar."""
    code = secrets.token_urlsafe(32)
    with _db() as db:
        db.execute("DELETE FROM giris_kodlari WHERE bitis < ?", (time.time(),))
        db.execute("INSERT INTO giris_kodlari (kod, eposta, bitis) VALUES (?, ?, ?)", (code, email, time.time() + LOGIN_MINUTES * 60))
    return code


def redeem(code):
    """Giriş kodunu kullanır: geçerliyse e-postayı döner ve kodu bir daha kullanılmaz yapar; değilse None."""
    with _db() as db:
        row = db.execute("UPDATE giris_kodlari SET kullanildi = 1 WHERE kod = ? AND bitis > ? AND kullanildi = 0 RETURNING eposta",
                         (code or "", time.time())).fetchone()
    if not row:
        return None
    return row[0]


MAIL_API = "https://api.resend.com/emails"
MAIL_FROM = "İhraçbul <giris@ihracbul.com>"
MAIL_REPLY = "ihracbul@gmail.com"


def mail_configured():
    """Giriş e-postası gönderilebiliyor mu? Ücretsiz barındırma SMTP kapılarını kapattığı için asıl yol RESEND_API_KEY'dir."""
    return bool(os.environ.get("RESEND_API_KEY")) or all(os.environ.get(name) for name in ("SMTP_HOST", "SMTP_USER", "SMTP_PASS"))


def send_login(email, link):
    """Giriş bağlantısını e-postayla gönderir. Posta ayarlı değilse ya da gönderilemezse False."""
    if not mail_configured():
        return False
    subject = "İhraçbul giriş bağlantın"
    text = (f"Merhaba,\n\nİhraçbul'a giriş yapmak için aşağıdaki bağlantıya tıkla. Bağlantı {LOGIN_MINUTES} dakika boyunca geçerlidir "
            f"ve yalnızca bir kez kullanılabilir.\n\n{link}\n\nBu isteği sen yapmadıysan bu e-postayı dikkate almayabilirsin.\n\nİhraçbul")
    sender = os.environ.get("MAIL_FROM") or MAIL_FROM
    if os.environ.get("RESEND_API_KEY"):
        # E-posta hizmetine HTTPS ile gönderilir; hizmete yalnızca alıcının adresi ve bu ileti gider.
        body = json.dumps({"from": sender, "to": [email], "subject": subject, "text": text, "reply_to": MAIL_REPLY}).encode()
        request = urllib.request.Request(os.environ.get("MAIL_API") or MAIL_API, data=body, headers={
            "Authorization": "Bearer " + os.environ["RESEND_API_KEY"], "Content-Type": "application/json", "User-Agent": "ihracbul/1.0"})
        try:
            urllib.request.urlopen(request, timeout=20).read()
            return True
        except (urllib.error.URLError, TimeoutError) as error:
            print("Giriş e-postası gönderilemedi:", getattr(error, "code", ""), error, flush=True)
            return False
    message = EmailMessage()
    message["From"] = os.environ.get("MAIL_FROM") or os.environ["SMTP_USER"]
    message["To"] = email
    message["Subject"] = subject
    message.set_content(text)
    try:
        with smtplib.SMTP_SSL(os.environ["SMTP_HOST"], int(os.environ.get("SMTP_PORT", 465)), context=ssl.create_default_context(), timeout=20) as server:
            server.login(os.environ["SMTP_USER"], os.environ["SMTP_PASS"])
            server.send_message(message)
        return True
    except (OSError, smtplib.SMTPException):
        return False
