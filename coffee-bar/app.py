#!/usr/bin/env python3
"""Home Coffee Bar Menu & Guest Rating powered by Crema (read-only) with Guest PIN & Admin Settings."""

import hashlib
import hmac
import html
import json
import os
import queue
import secrets
import sqlite3
import threading
import time
import urllib.parse
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PORT = int(os.environ.get("PORT", "8792"))
CREMA_DB = os.environ.get("CREMA_DB", "/crema/crema.sqlite3")
CREMA_USER_ID = int(os.environ.get("CREMA_USER_ID", "2"))
BAR_DB = os.environ.get("BAR_DB", "/data/guestbar.sqlite3")
SESSION_SECRET = os.environ.get("SESSION_SECRET") or ""
STATIC_DIR = Path(__file__).parent / "static"

DEFAULT_DRINKS = [
    {"id": "espresso", "name": "Double Espresso", "desc": "18g in · ~36g out · rich, syrupy pure origin", "tag": "Hot", "enabled": True},
    {"id": "macchiato", "name": "Macchiato", "desc": "Double espresso stained with a dollop of velvety foam", "tag": "Hot", "enabled": True},
    {"id": "piccolo_bomb", "name": "Piccolo Bomb", "desc": "Short ristretto over condensed milk & warm steamed milk", "tag": "Sweet", "enabled": True},
    {"id": "cortado", "name": "Cortado", "desc": "Equal parts double espresso & warm silky milk", "tag": "Hot", "enabled": True},
    {"id": "flat_white", "name": "Flat White", "desc": "Double ristretto topped with fine, glossy microfoam", "tag": "House Fav", "enabled": True},
    {"id": "cappuccino", "name": "Cappuccino", "desc": "Double espresso, steamed milk & a thick, airy foam cap", "tag": "Hot", "enabled": True},
    {"id": "latte", "name": "Latte", "desc": "Double espresso mellowed with creamy steamed milk", "tag": "Hot", "enabled": True},
    {"id": "long_black", "name": "Long Black", "desc": "Hot water topped with a fresh double shot to keep the crema", "tag": "Hot", "enabled": True},
    {"id": "iced_latte", "name": "Iced Latte", "desc": "Double shot poured over cold milk and crystal ice", "tag": "Iced", "enabled": True},
    {"id": "americano", "name": "Iced Americano", "desc": "Crisp double espresso over chilled water and ice", "tag": "Iced", "enabled": True},
    {"id": "affogato", "name": "Affogato", "desc": "Hot double espresso poured over cold vanilla ice cream", "tag": "Dessert", "enabled": True},
    {"id": "pourover", "name": "V60 Pour-Over", "desc": "Clean hand-poured filter brew · bright clarity", "tag": "Filter", "enabled": False},
]

DEFAULT_MILKS = ["Whole Milk", "Oat Milk", "Black (No Milk)"]
TASTING_TAGS = ["Sweet", "Balanced", "Chocolatey", "Nutty", "Bright", "Floral", "Velvety", "Bold"]


def get_bar_db() -> sqlite3.Connection:
    Path(BAR_DB).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(BAR_DB, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    return conn


def init_bar_db() -> None:
    conn = get_bar_db()
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS guest_orders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            guest_name TEXT NOT NULL,
            bean_id INTEGER NOT NULL,
            bean_name TEXT NOT NULL,
            drink_name TEXT NOT NULL,
            milk TEXT NOT NULL,
            sugar TEXT NOT NULL DEFAULT 'No Sugar',
            status TEXT NOT NULL DEFAULT 'queued',
            created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS guest_ratings (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            guest_name TEXT NOT NULL,
            bean_id INTEGER NOT NULL,
            bean_name TEXT NOT NULL,
            drink_name TEXT NOT NULL,
            stars INTEGER NOT NULL,
            tags TEXT NOT NULL DEFAULT '',
            comment TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS bar_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        """
    )
    defaults = {
        "session_secret": secrets.token_hex(32),
        "pin_enabled": "1",
        "guest_pin": "2807",
        "pin_version": "1",
        "board_locked": "0",
        "bar_title": "Tavish's Coffee Bar",
        "bar_subtitle": "Live from Crema",
        "show_dial_in": "1",
        "show_remaining": "1",
        "drinks_json": json.dumps(DEFAULT_DRINKS),
        "milks_json": json.dumps(DEFAULT_MILKS),
        "admin_pin": "",
        "admin_version": "1",
    }
    for k, v in defaults.items():
        conn.execute("INSERT OR IGNORE INTO bar_settings (key, value) VALUES (?, ?)", (k, v))
    conn.commit()
    try:
        conn.execute("ALTER TABLE guest_orders ADD COLUMN sugar TEXT NOT NULL DEFAULT 'No Sugar'")
        conn.commit()
    except sqlite3.OperationalError:
        pass
    conn.close()


def get_settings(conn) -> dict[str, str]:
    rows = conn.execute("SELECT key, value FROM bar_settings").fetchall()
    return {r["key"]: r["value"] for r in rows}


def set_settings(conn, updates: dict[str, str]) -> None:
    for k, v in updates.items():
        conn.execute(
            "INSERT INTO bar_settings (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (k, str(v)),
        )
    conn.commit()


def effective_secret(conn) -> str:
    if SESSION_SECRET:
        return SESSION_SECRET
    row = conn.execute("SELECT value FROM bar_settings WHERE key = 'session_secret'").fetchone()
    return row["value"] if row else "fallback-secret"


def sign_token(val: str, secret: str) -> str:
    sig = hmac.new(secret.encode("utf-8"), val.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{val}.{sig}"


def verify_token(signed: str, secret: str) -> str | None:
    if "." not in signed:
        return None
    val, sig = signed.rsplit(".", 1)
    expected = hmac.new(secret.encode("utf-8"), val.encode("utf-8"), hashlib.sha256).hexdigest()
    if hmac.compare_digest(sig, expected):
        return val
    return None


def effective_internal_token(conn) -> str:
    env_tok = (os.environ.get("COFFEE_BAR_TOKEN") or "").strip()
    if env_tok:
        return env_tok
    tok_path = Path(BAR_DB).parent / ".internal_token"
    if tok_path.is_file():
        val = tok_path.read_text(encoding="utf-8").strip()
        if val:
            return val
    val = secrets.token_urlsafe(32)
    tok_path.write_text(val, encoding="utf-8")
    try:
        os.chmod(tok_path, 0o644)
    except OSError:
        pass
    return val


def query_crema_menu() -> dict:
    """Read active beans, bag remaining grams, and latest dial-in shot from Crema (read-only)."""
    beans_out = []
    stats = {"total_shots": 0, "active_beans": 0}
    if not Path(CREMA_DB).is_file():
        return {"beans": beans_out, "stats": stats}

    conn = sqlite3.connect(f"file:{CREMA_DB}?mode=ro&immutable=1", uri=True, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    try:
        stats["total_shots"] = conn.execute(
            "SELECT COUNT(*) FROM shots WHERE user_id = ? AND COALESCE(is_cafe, 0) = 0",
            (CREMA_USER_ID,),
        ).fetchone()[0]
        rows = conn.execute(
            """
            SELECT b.id, b.name, b.roaster, b.origin, b.process, b.varietal,
                   b.roast_level, b.roast_date, b.notes, b.bag_size_g,
                   COALESCE((SELECT SUM(s.dose_g) FROM shots s WHERE s.bean_id = b.id AND s.user_id = ? AND COALESCE(s.is_cafe, 0) = 0), 0) AS used_g,
                   (SELECT COUNT(*) FROM shots s WHERE s.bean_id = b.id AND s.user_id = ? AND COALESCE(s.is_cafe, 0) = 0) AS shot_count
            FROM beans b
            WHERE b.user_id = ? AND COALESCE(b.archived, 0) = 0
            ORDER BY b.id DESC
            """,
            (CREMA_USER_ID, CREMA_USER_ID, CREMA_USER_ID),
        ).fetchall()

        for b in rows:
            last = conn.execute(
                """
                SELECT method, dose_g, yield_g, time_s, grind, temp_c, rating,
                       flavor_tags, tasting_notes, machine, grinder, brewed_at
                FROM shots
                WHERE bean_id = ? AND user_id = ? AND COALESCE(is_cafe, 0) = 0
                ORDER BY id DESC LIMIT 1
                """,
                (b["id"], CREMA_USER_ID),
            ).fetchone()

            bag_g = float(b["bag_size_g"] or 0)
            used_g = float(b["used_g"] or 0)
            rem_g = max(0, round(bag_g - used_g)) if bag_g > 0 else None

            dial_in = None
            if last:
                dose = last["dose_g"]
                yld = last["yield_g"]
                ratio = f"1:{yld / dose:.1f}" if (dose and yld and dose > 0) else None
                dial_in = {
                    "method": last["method"] or "Espresso",
                    "dose_g": dose,
                    "yield_g": yld,
                    "time_s": last["time_s"],
                    "ratio": ratio,
                    "grind": last["grind"] or "",
                    "temp_c": last["temp_c"],
                    "rating": last["rating"],
                    "flavor_tags": last["flavor_tags"] or "",
                    "tasting_notes": last["tasting_notes"] or "",
                    "machine": last["machine"] or "",
                    "grinder": last["grinder"] or "",
                }

            beans_out.append(
                {
                    "id": b["id"],
                    "name": b["name"],
                    "roaster": b["roaster"] or "",
                    "origin": b["origin"] or "",
                    "process": b["process"] or "",
                    "varietal": b["varietal"] or "",
                    "roast_level": b["roast_level"] or "",
                    "roast_date": b["roast_date"] or "",
                    "notes": b["notes"] or "",
                    "bag_size_g": int(bag_g) if bag_g else None,
                    "remaining_g": rem_g,
                    "shot_count": b["shot_count"],
                    "dial_in": dial_in,
                }
            )
        stats["active_beans"] = len(beans_out)
    finally:
        conn.close()
    return {"beans": beans_out, "stats": stats}


def get_bar_snapshot(guest_unlocked: bool = False, is_admin: bool = False) -> dict:
    bconn = get_bar_db()
    try:
        cfg = get_settings(bconn)
        pin_enabled = cfg.get("pin_enabled", "1") == "1"
        board_locked = cfg.get("board_locked", "0") == "1"

        try:
            all_drinks = json.loads(cfg.get("drinks_json") or "[]")
        except ValueError:
            all_drinks = DEFAULT_DRINKS
        try:
            milks = json.loads(cfg.get("milks_json") or "[]")
        except ValueError:
            milks = DEFAULT_MILKS

        if pin_enabled and board_locked and not (guest_unlocked or is_admin):
            return {
                "locked": True,
                "barTitle": cfg.get("bar_title", "Tavish's Coffee Bar"),
                "barSubtitle": cfg.get("bar_subtitle", "Live from Crema"),
                "pinEnabled": True,
                "guestUnlocked": False,
                "isAdmin": False,
            }

        crema = query_crema_menu()
        show_dial = cfg.get("show_dial_in", "1") == "1"
        show_rem = cfg.get("show_remaining", "1") == "1"
        beans_view = []
        for b in crema["beans"]:
            bc = dict(b)
            if not show_dial:
                bc["dial_in"] = None
            if not show_rem:
                bc["remaining_g"] = None
            beans_view.append(bc)

        orders = [dict(r) for r in bconn.execute("SELECT * FROM guest_orders ORDER BY id DESC LIMIT 30").fetchall()]
        active_asc = [o for o in reversed(orders) if o.get("status") in ("queued", "pulling")]
        pos_map = {o["id"]: idx + 1 for idx, o in enumerate(active_asc)}
        for o in orders:
            o["queue_position"] = pos_map.get(o["id"])
        ratings = [dict(r) for r in bconn.execute("SELECT * FROM guest_ratings ORDER BY id DESC LIMIT 20").fetchall()]
        leaderboard = [
            dict(r)
            for r in bconn.execute(
                "SELECT bean_id, bean_name, ROUND(AVG(stars), 2) AS avg_stars, COUNT(*) AS count "
                "FROM guest_ratings GROUP BY bean_id, bean_name ORDER BY avg_stars DESC, count DESC"
            ).fetchall()
        ]
    finally:
        bconn.close()

    snap = {
        "locked": False,
        "barTitle": cfg.get("bar_title", "Tavish's Coffee Bar"),
        "barSubtitle": cfg.get("bar_subtitle", "Live from Crema"),
        "pinEnabled": pin_enabled,
        "pinRequired": pin_enabled,
        "pinLength": max(4, len(cfg.get("guest_pin", "2807"))),
        "boardLocked": board_locked,
        "showDialIn": show_dial,
        "showRemaining": show_rem,
        "guestUnlocked": guest_unlocked or not pin_enabled or is_admin,
        "isAdmin": is_admin,
        "beans": beans_view,
        "stats": crema["stats"],
        "drinks": [d for d in all_drinks if d.get("enabled", True)],
        "milks": milks,
        "tastingTags": TASTING_TAGS,
        "orders": orders,
        "ratings": ratings,
        "leaderboard": leaderboard,
    }
    if is_admin:
        snap["adminSettings"] = {
            "pinEnabled": pin_enabled,
            "guestPin": cfg.get("guest_pin", "2807"),
            "boardLocked": board_locked,
            "barTitle": cfg.get("bar_title", "Tavish's Coffee Bar"),
            "barSubtitle": cfg.get("bar_subtitle", "Live from Crema"),
            "showDialIn": show_dial,
            "showRemaining": show_rem,
            "allDrinks": all_drinks,
            "milks": milks,
            "hasCustomAdminPin": bool(cfg.get("admin_pin")),
        }
    return snap


class LiveHub:
    def __init__(self):
        self._lock = threading.Lock()
        self._subs: set[queue.Queue] = set()

    def subscribe(self) -> queue.Queue:
        q: queue.Queue = queue.Queue(maxsize=64)
        with self._lock:
            self._subs.add(q)
        return q

    def unsubscribe(self, q: queue.Queue) -> None:
        with self._lock:
            self._subs.discard(q)

    def broadcast(self, event: str, data: dict) -> None:
        msg = f"event: {event}\ndata: {json.dumps(data)}\n\n".encode("utf-8")
        with self._lock:
            subs = list(self._subs)
        for q in subs:
            try:
                q.put_nowait(msg)
            except queue.Full:
                pass


HUB = LiveHub()


class BarHandler(BaseHTTPRequestHandler):
    server_version = "coffee-bar-demo"
    sys_version = ""

    def log_message(self, fmt, *args):
        print("%s %s" % (self.address_string(), fmt % args), flush=True)

    def is_https(self) -> bool:
        return (self.headers.get("X-Forwarded-Proto") or "").lower() == "https"

    def parse_cookies(self) -> dict[str, str]:
        raw = self.headers.get("Cookie")
        if not raw:
            return {}
        jar = cookies.SimpleCookie()
        try:
            jar.load(raw)
        except cookies.CookieError:
            return {}
        return {k: v.value for k, v in jar.items()}

    def set_cookie_header(self, name: str, value: str, max_age: int) -> str:
        parts = [f"{name}={value}", "Path=/", f"Max-Age={max_age}", "HttpOnly", "SameSite=Lax"]
        if self.is_https():
            parts.append("Secure")
        return "; ".join(parts)

    def auth_state(self, conn) -> tuple[bool, bool]:
        cfg = get_settings(conn)
        secret = effective_secret(conn)
        cks = self.parse_cookies()
        now = int(time.time())

        guest_ok = False
        gval = verify_token(cks.get("bar_guest", ""), secret)
        if gval and gval.startswith("guest:"):
            parts = gval.split(":")
            if len(parts) == 3 and parts[1] == cfg.get("pin_version", "1") and int(parts[2]) > now:
                guest_ok = True

        admin_ok = False
        aval = verify_token(cks.get("bar_admin", ""), secret)
        if aval and aval.startswith("admin:"):
            parts = aval.split(":")
            if len(parts) == 3 and parts[1] == cfg.get("admin_version", "1") and int(parts[2]) > now:
                admin_ok = True

        return guest_ok, admin_ok

    def send_json(self, code: int, payload: dict, extra_headers: list[tuple[str, str]] | None = None):
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for k, v in extra_headers:
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(raw)

    def send_html(self, code: int, body: str):
        raw = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def read_json(self) -> dict | None:
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return None
        if n <= 0 or n > 128 * 1024:
            return None
        try:
            return json.loads(self.rfile.read(n).decode("utf-8", "replace"))
        except ValueError:
            return None

    def do_GET(self):
        path = urllib.parse.urlparse(self.path).path
        if path == "/healthz":
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"ok")
            return

        if path.startswith("/static/"):
            rel = path[len("/static/"):]
            target = (STATIC_DIR / rel).resolve()
            if STATIC_DIR.resolve() not in target.parents or not target.is_file():
                return self.send_html(404, "Not found")
            ctype = (
                "text/css; charset=utf-8" if target.suffix == ".css" else
                "application/javascript; charset=utf-8" if target.suffix == ".js" else
                "font/woff2" if target.suffix == ".woff2" else
                "font/ttf" if target.suffix == ".ttf" else
                "application/octet-stream"
            )
            raw = target.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return

        if path == "/api/internal/state":
            conn = get_bar_db()
            try:
                tok = self.headers.get("X-Bar-Token") or ""
                if not hmac.compare_digest(tok, effective_internal_token(conn)):
                    return self.send_json(403, {"ok": False, "error": "Forbidden"})
            finally:
                conn.close()
            return self.send_json(200, get_bar_snapshot(guest_unlocked=True, is_admin=True))

        if path == "/api/state":
            conn = get_bar_db()
            try:
                g_ok, a_ok = self.auth_state(conn)
            finally:
                conn.close()
            return self.send_json(200, get_bar_snapshot(guest_unlocked=g_ok, is_admin=a_ok))

        if path == "/api/events":
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "keep-alive")
            self.end_headers()
            q = HUB.subscribe()
            try:
                self.wfile.write(b"event: hello\ndata: {}\n\n")
                self.wfile.flush()
                while True:
                    try:
                        chunk = q.get(timeout=15)
                        self.wfile.write(chunk)
                        self.wfile.flush()
                    except queue.Empty:
                        self.wfile.write(b": keepalive\n\n")
                        self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
            finally:
                HUB.unsubscribe(q)
            return

        if path in ("/", "/guest"):
            return self.send_html(200, self.render_shell("guest"))

        if path in ("/machine", "/barista"):
            return self.send_html(200, self.render_shell("machine"))

        return self.send_html(404, "Not found")

    def do_POST(self):
        path = urllib.parse.urlparse(self.path).path
        data = self.read_json()
        if data is None:
            return self.send_json(400, {"ok": False, "error": "Invalid JSON"})

        conn = get_bar_db()
        try:
            g_ok, a_ok = self.auth_state(conn)
            cfg = get_settings(conn)
            secret = effective_secret(conn)
            pin_req = cfg.get("pin_enabled", "1") == "1"

            if path == "/api/guest/unlock":
                pin = str(data.get("pin") or "").strip()
                if not hmac.compare_digest(pin, cfg.get("guest_pin", "2807")):
                    return self.send_json(403, {"ok": False, "error": "Incorrect Guest PIN."})
                tok = sign_token(f"guest:{cfg.get('pin_version', '1')}:{int(time.time()) + 7 * 86400}", secret)
                hdrs = [("Set-Cookie", self.set_cookie_header("bar_guest", tok, 7 * 86400))]
                return self.send_json(200, {"ok": True, "state": get_bar_snapshot(guest_unlocked=True, is_admin=a_ok)}, hdrs)

            if path in ("/api/orders", "/api/ratings"):
                if pin_req and not (g_ok or a_ok):
                    return self.send_json(403, {"ok": False, "error": "Guest PIN required."})

                if path == "/api/orders":
                    guest = (str(data.get("guest_name") or "").strip()[:40]) or "Guest"
                    bean_name = str(data.get("bean_name") or "").strip()[:100]
                    drink_name = str(data.get("drink_name") or "").strip()[:60]
                    milk = str(data.get("milk") or "Whole Milk").strip()[:40]
                    sugar = str(data.get("sugar") or "No Sugar").strip()[:20]
                    if sugar not in ("No Sugar", "Sugar"):
                        sugar = "No Sugar"
                    try:
                        bean_id = int(data.get("bean_id") or 0)
                    except (TypeError, ValueError):
                        bean_id = 0
                    if not bean_name or not drink_name:
                        return self.send_json(400, {"ok": False, "error": "Pick a bean and a drink."})
                    cur = conn.execute(
                        "INSERT INTO guest_orders (guest_name, bean_id, bean_name, drink_name, milk, sugar, status, created_at) "
                        "VALUES (?, ?, ?, ?, ?, ?, 'queued', ?)",
                        (guest, bean_id, bean_name, drink_name, milk, sugar, int(time.time())),
                    )
                    new_id = cur.lastrowid
                    conn.commit()
                    HUB.broadcast("refresh", {})
                    return self.send_json(200, {"ok": True, "orderId": new_id, "state": get_bar_snapshot(guest_unlocked=g_ok, is_admin=a_ok)})

                guest = (str(data.get("guest_name") or "").strip()[:40]) or "Guest"
                bean_name = str(data.get("bean_name") or "").strip()[:100]
                drink_name = str(data.get("drink_name") or "Espresso").strip()[:60]
                comment = str(data.get("comment") or "").strip()[:240]
                tags = ", ".join(str(t).strip()[:24] for t in (data.get("tags") or []) if str(t).strip())
                try:
                    bean_id = int(data.get("bean_id") or 0)
                    stars = max(1, min(5, int(data.get("stars") or 5)))
                except (TypeError, ValueError):
                    return self.send_json(400, {"ok": False, "error": "Invalid rating"})
                if not bean_name:
                    return self.send_json(400, {"ok": False, "error": "Pick a bean."})
                conn.execute(
                    "INSERT INTO guest_ratings (guest_name, bean_id, bean_name, drink_name, stars, tags, comment, created_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (guest, bean_id, bean_name, drink_name, stars, tags, comment, int(time.time())),
                )
                conn.commit()
                HUB.broadcast("refresh", {})
                return self.send_json(200, {"ok": True, "state": get_bar_snapshot(guest_unlocked=g_ok, is_admin=a_ok)})

            if path == "/api/machine/order":
                oid = int(data.get("id") or 0)
                st = str(data.get("status") or "").strip()
                if oid and st in ("queued", "pulling", "ready", "served"):
                    conn.execute("UPDATE guest_orders SET status = ? WHERE id = ?", (st, oid))
                    conn.commit()
                    HUB.broadcast("refresh", {})
                    return self.send_json(200, {"ok": True, "state": get_bar_snapshot(guest_unlocked=True, is_admin=True)})
                return self.send_json(400, {"ok": False, "error": "Invalid order or status."})

            if path == "/api/machine/clear":
                conn.execute("DELETE FROM guest_orders WHERE status = 'served'")
                conn.commit()
                HUB.broadcast("refresh", {})
                return self.send_json(200, {"ok": True, "state": get_bar_snapshot(guest_unlocked=True, is_admin=True)})

            if path == "/api/internal/settings":
                tok = self.headers.get("X-Bar-Token") or ""
                if not hmac.compare_digest(tok, effective_internal_token(conn)):
                    return self.send_json(403, {"ok": False, "error": "Forbidden"})
                if data.get("clearServed"):
                    conn.execute("DELETE FROM guest_orders WHERE status = 'served'")
                    conn.commit()
                if data.get("orderStatus") and isinstance(data["orderStatus"], dict):
                    oid = int(data["orderStatus"].get("id") or 0)
                    st = data["orderStatus"].get("status")
                    if oid and st in ("queued", "pulling", "pulled", "ready", "served"):
                        conn.execute("UPDATE guest_orders SET status = ? WHERE id = ?", (st, oid))
                        conn.commit()
                if data.get("deleteRatingId"):
                    conn.execute("DELETE FROM guest_ratings WHERE id = ?", (int(data["deleteRatingId"]),))
                    conn.commit()
                updates = {}
                if "pinEnabled" in data:
                    updates["pin_enabled"] = "1" if data["pinEnabled"] else "0"
                if "boardLocked" in data:
                    updates["board_locked"] = "1" if data["boardLocked"] else "0"
                if "showDialIn" in data:
                    updates["show_dial_in"] = "1" if data["showDialIn"] else "0"
                if "showRemaining" in data:
                    updates["show_remaining"] = "1" if data["showRemaining"] else "0"
                if "barTitle" in data and str(data["barTitle"]).strip():
                    updates["bar_title"] = str(data["barTitle"]).strip()[:80]
                if "barSubtitle" in data:
                    updates["bar_subtitle"] = str(data["barSubtitle"]).strip()[:100]
                if "guestPin" in data:
                    gp = str(data["guestPin"]).strip()
                    if len(gp) < 4 or len(gp) > 16:
                        return self.send_json(400, {"ok": False, "error": "Guest PIN must be 4-16 characters."})
                    if gp != cfg.get("guest_pin"):
                        updates["guest_pin"] = gp
                        updates["pin_version"] = str(int(cfg.get("pin_version", "1")) + 1)
                if data.get("rotateGuestSessions"):
                    updates["pin_version"] = str(int(cfg.get("pin_version", "1")) + 1)
                if "allDrinks" in data and isinstance(data["allDrinks"], list):
                    updates["drinks_json"] = json.dumps(data["allDrinks"])
                if "milks" in data and isinstance(data["milks"], list):
                    cleaned_milks = [str(m).strip()[:40] for m in data["milks"] if str(m).strip()]
                    if cleaned_milks:
                        updates["milks_json"] = json.dumps(cleaned_milks)
                if updates:
                    set_settings(conn, updates)
                HUB.broadcast("refresh", {})
                return self.send_json(200, {"ok": True, "state": get_bar_snapshot(guest_unlocked=True, is_admin=True)})

            return self.send_json(404, {"ok": False, "error": "Unknown endpoint"})
        finally:
            conn.close()

    def render_shell(self, mode: str) -> str:
        title = "Machine Queue | Coffee Bar" if mode == "machine" else "Tavish's Coffee Bar"
        host = html.escape(self.headers.get("Host") or f"10.0.1.15:{PORT}", quote=True)
        badge = '<span class="station-badge">MACHINE STATION</span>' if mode == "machine" else '<span class="live-badge"><span class="live-dot"></span>LIVE BAR</span>'
        return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,600&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/static/styles.css?v=6">
</head>
<body data-mode="{mode}" data-host="{host}">
<div class="bar-shell">
  <header class="bar-top">
    <div class="brand">
      <div class="brand-mark"></div>
      <div>
        <strong id="top-title">Tavish's Coffee Bar</strong>
        <div class="muted-sm" id="top-sub">Loading…</div>
      </div>
    </div>
    {badge}
  </header>
  <main id="app"></main>
</div>
<script src="/static/app.js?v=6"></script>
</body>
</html>"""


class ReusableServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


if __name__ == "__main__":
    init_bar_db()
    print(f"Coffee Bar Demo listening on :{PORT} (Crema DB: {CREMA_DB})", flush=True)
    ReusableServer(("0.0.0.0", PORT), BarHandler).serve_forever()
