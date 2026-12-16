import csv
import hashlib
import hmac
import json
import os
import secrets
import socket
import sqlite3
import subprocess
import sys
import threading
import time
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape as xml_escape
from datetime import datetime
from functools import wraps
from pathlib import Path

import requests
import urllib3
from flask import Flask, Response, g, jsonify, redirect, request, session

import labels
import snow
from snow import SITES, Snow, SnowError

APP_NAME = "Check-In Kiosk"
DEFAULT_PIN = "1234"
PIN_ITERATIONS = 600_000
DYMO_BASE = "https://127.0.0.1:41951/DYMO/DLS/Printing"
DYMO_URL = f"{DYMO_BASE}/PrintLabel"
DYMO_HOST_APP = "/Applications/DYMO.WebApi.Mac.Host.app"
NO_PRINTER = "__none__"

BASE_DIR = Path(getattr(sys, "_MEIPASS", Path(__file__).parent))
WEB_DIR = BASE_DIR / "web"
DATA_DIR = Path.home() / "Library" / "Application Support" / APP_NAME
DATA_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = DATA_DIR / "kiosk.db"
DEFAULT_PIN_FILE = WEB_DIR / "default_pin.txt"
DEFAULT_ADMIN_PIN_FILE = WEB_DIR / "default_admin_pin.txt"

AUDIT_COLUMNS = [
    ("timestamp", "Timestamp"), ("user", "Declared User"), ("site", "Site"),
    ("tag", "Asset Tag"), ("serial", "Serial"), ("sys_id", "Sys ID"),
    ("prior_assigned_to", "Prior Assigned To"), ("mismatch", "Assigned-To Mismatch"),
    ("work_notes", "Work Notes"), ("success", "Success"), ("error", "Error"), ("snow_url", "SNOW URL"),
]

GOOGLE_SHIM = """<script>
window.google = { script: { run: (function make(ok, fail) {
  return new Proxy({}, { get: function (_, method) {
    if (method === 'withSuccessHandler') return function (fn) { return make(fn, fail); };
    if (method === 'withFailureHandler') return function (fn) { return make(ok, fn); };
    return function () {
      fetch('/rpc/' + method, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Array.prototype.slice.call(arguments)) })
        .then(function (r) { return r.json(); })
        .then(function (d) { if (d.error) { if (fail) fail(new Error(d.error)); } else if (ok) ok(d.result); })
        .catch(function (e) { if (fail) fail(e); });
    };
  } });
})() } };
</script>
"""

GOOGLE_FONT_LINES = [
    '<link rel="preconnect" href="https://fonts.googleapis.com">',
    '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>',
    '<link href="https://fonts.googleapis.com/css2?family=Nunito+Sans:wght@400;600;700;800;900&display=swap" rel="stylesheet">',
]

urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)

app = Flask(__name__, static_folder=None)
app.secret_key = secrets.token_hex(32)


def db():
    if "db" not in g:
        g.db = sqlite3.connect(DB_PATH)
        g.db.row_factory = sqlite3.Row
    return g.db


@app.teardown_appcontext
def close_db(_):
    conn = g.pop("db", None)
    if conn:
        conn.close()


def hash_pin(pin):
    salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", pin.encode(), bytes.fromhex(salt), PIN_ITERATIONS).hex()
    return f"pbkdf2_sha256${PIN_ITERATIONS}${salt}${digest}"


def is_pin_hash(value):
    return str(value or "").startswith("pbkdf2_sha256$")


def verify_pin(pin, stored):
    if not is_pin_hash(stored):
        return False
    _, iterations, salt, digest = stored.split("$")
    candidate = hashlib.pbkdf2_hmac("sha256", str(pin or "").encode(), bytes.fromhex(salt), int(iterations)).hex()
    return hmac.compare_digest(candidate, digest)


def bundled_hash(path):
    if path.exists():
        value = path.read_text().strip()
        if is_pin_hash(value):
            return value
    return None


def init_db():
    conn = sqlite3.connect(DB_PATH)
    conn.execute("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)")
    conn.execute(
        "CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, "
        + ", ".join(f"{c} TEXT" for c, _ in AUDIT_COLUMNS) + ")"
    )
    row = conn.execute("SELECT value FROM settings WHERE key='pin'").fetchone()
    if not row:
        conn.execute("INSERT INTO settings VALUES ('pin', ?)", (bundled_hash(DEFAULT_PIN_FILE) or hash_pin(DEFAULT_PIN),))
    elif not is_pin_hash(row[0]):
        conn.execute("UPDATE settings SET value=? WHERE key='pin'", (hash_pin(row[0]),))
    if not conn.execute("SELECT 1 FROM settings WHERE key='admin_pin'").fetchone():
        kiosk_pin = conn.execute("SELECT value FROM settings WHERE key='pin'").fetchone()[0]
        conn.execute("INSERT INTO settings VALUES ('admin_pin', ?)", (bundled_hash(DEFAULT_ADMIN_PIN_FILE) or kiosk_pin,))
    conn.execute("INSERT OR IGNORE INTO settings VALUES ('snow_instance', ?)", (snow.DEFAULT_INSTANCE,))
    conn.commit()
    conn.close()


def get_setting(key):
    row = db().execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    return row["value"] if row else None


def set_setting(key, value):
    db().execute("INSERT OR REPLACE INTO settings VALUES (?, ?)", (key, value))
    db().commit()


def current_site():
    key = get_setting("site")
    return (key, SITES[key]) if key in SITES else (None, None)


def label_model():
    raw = get_setting("label_template")
    try:
        return json.loads(raw) if raw else labels.DEFAULT_LABEL_MODEL
    except ValueError:
        return labels.DEFAULT_LABEL_MODEL


def dymo_running():
    try:
        return requests.get(f"{DYMO_BASE}/StatusConnected", timeout=2, verify=False).ok
    except requests.RequestException:
        return False


def ensure_dymo(wait=10):
    if dymo_running():
        return True
    if Path(DYMO_HOST_APP).exists():
        subprocess.run(["open", "-g", DYMO_HOST_APP], check=False)
        deadline = time.time() + wait
        while time.time() < deadline:
            time.sleep(1)
            if dymo_running():
                return True
    return False


def dymo_printer_info():
    try:
        res = requests.get(f"{DYMO_BASE}/GetPrinters", timeout=5, verify=False)
        root = ET.fromstring(res.text)
    except (requests.RequestException, ET.ParseError):
        return []
    printers = []
    for node in root:
        name = (node.findtext("Name") or "").strip()
        if name:
            connected = (node.findtext("IsConnected") or "true").strip().lower() == "true"
            printers.append({"name": name, "connected": connected})
    return printers


def dymo_printers():
    return [p["name"] for p in dymo_printer_info()]


def restart_dymo():
    subprocess.run(["pkill", "-f", "DYMO.WebApi.Mac.Host"], check=False)
    time.sleep(2)
    return ensure_dymo(wait=15)


def match_printer(key, site, names):
    saved = get_setting(f"dymo_printer:{key}")
    for candidate in (saved, site["dymoPrinter"]):
        if candidate and candidate in names:
            return candidate
    words = [key] + site["name"].split()
    for p in names:
        if any(len(w) > 3 and w.lower() in p.lower() for w in words):
            return p
    if len(names) == 1:
        return names[0]
    return ""


def resolve_printer(key, site):
    saved = get_setting(f"dymo_printer:{key}")
    if saved == NO_PRINTER:
        return ""
    if saved:
        return saved
    return match_printer(key, site, dymo_printers()) or site["dymoPrinter"]


def send_to_dymo(form):
    if not ensure_dymo():
        raise requests.ConnectionError("DYMO Web Service is not running")
    return requests.post(DYMO_URL, data=form, timeout=15, verify=False)


def print_test_label(printer):
    xml = labels.render(label_model(), labels.logo_data(BASE_DIR))
    fields = {
        "Asset": "TEST", "ReturnedBy": "Returned By: Test Print",
        "returnDate": datetime.now().strftime("%b %-d, %Y"), "reimage": "Reimage: Yes", "checkinType": "Returned",
    }
    for k, v in fields.items():
        xml = xml.replace("{{" + k + "}}", xml_escape(v, {'"': "&quot;", "'": "&apos;"}))
    try:
        res = send_to_dymo({"printerName": printer, "labelXml": xml, "labelSetXml": ""})
    except requests.RequestException as e:
        return f"DYMO Web Service not reachable ({e.__class__.__name__})"
    if not res.ok or "error" in res.text.lower():
        return f"DYMO HTTP {res.status_code}: {res.text[:200]}"
    return None


def find_ready_printer(key, site):
    printers = dymo_printer_info()
    name = match_printer(key, site, [p["name"] for p in printers])
    connected = any(p["name"] == name and p["connected"] for p in printers)
    return name, connected, printers


def troubleshoot_printer():
    key, site = current_site()
    if not site:
        raise SnowError("Choose a site first.")
    if get_setting(f"dymo_printer:{key}") == NO_PRINTER:
        return {"ok": False, "printer": "", "steps": [],
                "message": "Label printing is turned off for this site. Ask IT to pick a printer in Admin settings."}

    steps = []

    def step(label, ok):
        steps.append({"label": label, "ok": ok})

    if dymo_running():
        step("DYMO Web Service is running", True)
    elif ensure_dymo(wait=15):
        step("Started the DYMO Web Service", True)
    else:
        step("DYMO Web Service could not be started", False)
        return {"ok": False, "printer": "", "steps": steps,
                "message": "Open DYMO Connect on this Mac (install it if missing), then run the troubleshooter again."}

    name, connected, printers = find_ready_printer(key, site)
    if not connected:
        step("Printer wasn't ready, so the DYMO Web Service was restarted", restart_dymo())
        name, connected, printers = find_ready_printer(key, site)

    if not printers:
        step("No DYMO printers detected", False)
        return {"ok": False, "printer": "", "steps": steps,
                "message": "Check that the label printer is powered on and its USB or network cable is plugged in, then run the troubleshooter again."}
    step(f"Detected {len(printers)} printer{'s' if len(printers) != 1 else ''}: " + ", ".join(p["name"] for p in printers), True)

    if not name:
        step("Could not tell which printer belongs to this site", False)
        return {"ok": False, "printer": "", "steps": steps,
                "message": "Ask IT to choose the printer in Admin settings."}
    if not connected:
        step(f"{name} is not connected", False)
        return {"ok": False, "printer": name, "steps": steps,
                "message": "Turn the printer off and on, check its cable and that labels are loaded, then run the troubleshooter again."}

    saved = get_setting(f"dymo_printer:{key}")
    if saved and saved != name:
        step(f"Saved printer \"{saved}\" was not found, using {name} instead", True)
    step(f"{name} is connected and ready", True)
    return {"ok": True, "printer": name, "steps": steps, "message": "The printer is ready. Print a test label to confirm."}


def admin_required(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        if not session.get("admin"):
            return jsonify(error="ACCESS_DENIED"), 403
        return fn(*args, **kwargs)
    return wrapper


def render_page(filename, replacements):
    html = (WEB_DIR / filename).read_text()
    for line in GOOGLE_FONT_LINES:
        html = html.replace(line, "")
    for old, new in replacements.items():
        html = html.replace(old, new)
    html = html.replace("<script>", GOOGLE_SHIM + "<script>", 1)
    return Response(html, mimetype="text/html")


@app.get("/")
def index():
    key, site = current_site()
    if not session.get("kiosk") or not site:
        return redirect("/unlock")
    return render_page("checkin.html", {
        "'<?= token ?>'": json.dumps(key),
        "'<?= siteName ?>'": json.dumps(site["name"]),
        "'<?= dymoPrinter ?>'": json.dumps(resolve_printer(key, site)),
        "<?!= JSON.stringify(labelTemplateXml) ?>": json.dumps(labels.render(label_model(), labels.logo_data(BASE_DIR))),
        "'<?= execUrl ?>'": json.dumps("/lock"),
        f"'{DYMO_URL}'": json.dumps("/dymo/print"),
    })


@app.get("/unlock")
def unlock_page():
    return Response((WEB_DIR / "unlock.html").read_text(), mimetype="text/html")


@app.get("/lock")
def lock():
    if request.args.get("full"):
        session.clear()
    else:
        session.pop("unlocked", None)
        session.pop("admin", None)
    return redirect("/unlock")


@app.get("/resume")
def resume():
    session.pop("unlocked", None)
    session.pop("admin", None)
    return redirect("/")


@app.get("/api/sites")
def list_sites():
    if not session.get("unlocked"):
        return jsonify(error="ACCESS_DENIED"), 403
    return jsonify(
        current=get_setting("site"),
        sites=[{"key": k, "name": v["name"]} for k, v in SITES.items()],
    )


@app.post("/api/choose-site")
def choose_site():
    if not session.get("unlocked"):
        return jsonify(error="ACCESS_DENIED"), 403
    key = (request.json or {}).get("site")
    if key not in SITES:
        return jsonify(error="Unknown site"), 400
    set_setting("site", key)
    session["kiosk"] = True
    session.pop("unlocked", None)
    session.pop("admin", None)
    return jsonify(ok=True)


@app.get("/api/unlock")
def unlock_state():
    return jsonify(
        unlocked=bool(session.get("unlocked")),
        can_go_back=bool(session.get("kiosk") and current_site()[1]),
    )


@app.post("/api/unlock")
def unlock():
    if verify_pin((request.json or {}).get("pin"), get_setting("pin")):
        session["unlocked"] = True
        return jsonify(ok=True)
    time.sleep(1)
    return jsonify(error="Incorrect PIN"), 403


@app.get("/admin")
def admin_page():
    return Response((WEB_DIR / "admin.html").read_text(), mimetype="text/html")


@app.get("/label-editor")
def label_editor():
    if not session.get("admin"):
        return redirect("/admin")
    return render_page("labelEditor.html", {
        "'<?= adminToken ?>'": "''",
        "<?!= allowedFieldsJson ?>": json.dumps(labels.ALLOWED_FIELDS),
        "<?!= labelModelJson ?>": json.dumps(label_model()),
    })


def rpc_lookupAssetAuto(_token, value):
    return Snow(get_setting("snow_instance")).lookup_auto(value)


def rpc_searchUsers(_token, query):
    return Snow(get_setting("snow_instance")).search_users(query)


def rpc_checkIn(_token, data):
    _, site = current_site()
    if not site:
        raise SnowError("ACCESS_DENIED")
    results, audit = Snow(get_setting("snow_instance")).check_in(site, data)
    for e in audit:
        e["success"] = "yes" if e["success"] else "no"
        db().execute(
            f"INSERT INTO audit ({', '.join(c for c, _ in AUDIT_COLUMNS)}) VALUES ({', '.join('?' * len(AUDIT_COLUMNS))})",
            [e.get(c, "") for c, _ in AUDIT_COLUMNS],
        )
    db().commit()
    return results


def rpc_troubleshootPrinter(_token):
    return troubleshoot_printer()


def rpc_printTestLabel(_token, printer):
    if not printer:
        raise SnowError("No label printer found. Run the troubleshooter first.")
    error = print_test_label(printer)
    if error:
        raise SnowError(error)
    return True


def rpc_getLabelModel(_token):
    if not session.get("admin"):
        raise SnowError("ACCESS_DENIED")
    return label_model()


def rpc_saveLabelModel(_token, model):
    if not session.get("admin"):
        raise SnowError("ACCESS_DENIED")
    try:
        xml = labels.render(model, labels.logo_data(BASE_DIR))
    except ValueError as e:
        raise SnowError(str(e))
    set_setting("label_template", json.dumps(model))
    return xml


RPC = {name[4:]: fn for name, fn in globals().items() if name.startswith("rpc_")}


@app.post("/rpc/<method>")
def rpc(method):
    if not session.get("kiosk"):
        return jsonify(error="ACCESS_DENIED: Kiosk is locked. Restart and enter the PIN.")
    fn = RPC.get(method)
    if not fn:
        return jsonify(error=f"Unknown method {method}"), 404
    try:
        return jsonify(result=fn(*(request.json or [])))
    except SnowError as e:
        return jsonify(error=str(e))


@app.post("/dymo/print")
def dymo_print():
    try:
        res = send_to_dymo(request.form)
    except requests.RequestException as e:
        return Response(f"error: DYMO Web Service not reachable ({e.__class__.__name__})", status=502)
    return Response(res.text, status=res.status_code)


@app.get("/api/admin/session")
def admin_session():
    return jsonify(admin=bool(session.get("admin")))


@app.post("/api/admin/login")
def admin_login():
    if verify_pin((request.json or {}).get("pin"), get_setting("admin_pin")):
        session["admin"] = True
        session["unlocked"] = True
        return jsonify(ok=True)
    time.sleep(1)
    return jsonify(error="Incorrect admin password"), 403


@app.post("/api/admin/logout")
def admin_logout():
    session.pop("admin", None)
    return jsonify(ok=True)


@app.get("/api/admin/settings")
@admin_required
def get_settings():
    username, password = snow.get_credentials()
    return jsonify(
        site=get_setting("site"),
        sites=[{"key": k, "name": v["name"]} for k, v in SITES.items()],
        instance=get_setting("snow_instance"),
        username=username,
        has_password=bool(password),
    )


@app.post("/api/admin/settings")
@admin_required
def save_settings():
    data = request.json or {}
    if data.get("site") in SITES:
        set_setting("site", data["site"])
    if "instance" in data:
        set_setting("snow_instance", data["instance"].strip() or snow.DEFAULT_INSTANCE)
    if data.get("clear_credentials"):
        snow.clear_credentials()
    else:
        snow.set_credentials((data.get("username") or "").strip(), data.get("password") or "")
    if data.get("pin"):
        if not verify_pin(data.get("current_pin"), get_setting("pin")):
            time.sleep(1)
            return jsonify(error="Current kiosk PIN is incorrect"), 403
        if len(data["pin"]) < 4:
            return jsonify(error="Kiosk PIN must be at least 4 characters"), 400
        if verify_pin(data["pin"], get_setting("admin_pin")):
            return jsonify(error="Kiosk PIN must be different from the admin password"), 400
        set_setting("pin", hash_pin(data["pin"]))
    if data.get("admin_pin"):
        if not verify_pin(data.get("current_admin_pin"), get_setting("admin_pin")):
            time.sleep(1)
            return jsonify(error="Current admin password is incorrect"), 403
        if len(data["admin_pin"]) < 8:
            return jsonify(error="Admin password must be at least 8 characters"), 400
        if verify_pin(data["admin_pin"], get_setting("pin")):
            return jsonify(error="Admin password must be different from the kiosk PIN"), 400
        set_setting("admin_pin", hash_pin(data["admin_pin"]))
    return jsonify(ok=True)


@app.get("/api/admin/printers")
@admin_required
def printers():
    key, site = current_site()
    if not site:
        return jsonify(printers=[], selected="", resolved="", running=False)
    running = ensure_dymo(wait=8)
    return jsonify(
        printers=dymo_printers() if running else [],
        selected=get_setting(f"dymo_printer:{key}") or "",
        resolved=resolve_printer(key, site),
        running=running,
    )


@app.post("/api/admin/printer")
@admin_required
def save_printer():
    key, site = current_site()
    if not site:
        return jsonify(error="Choose a site first"), 400
    set_setting(f"dymo_printer:{key}", (request.json or {}).get("printer", ""))
    return jsonify(ok=True, resolved=resolve_printer(key, site))


@app.post("/api/admin/test-print")
@admin_required
def test_print():
    key, site = current_site()
    printer = resolve_printer(key, site) if site else ""
    if not printer:
        return jsonify(error="No label printer selected"), 400
    error = print_test_label(printer)
    if error:
        return jsonify(error=error), 502
    return jsonify(ok=True, printer=printer)


@app.post("/api/admin/test")
@admin_required
def test_connection():
    try:
        Snow(get_setting("snow_instance")).test()
    except SnowError as e:
        return jsonify(error=str(e)), 502
    return jsonify(ok=True)


@app.get("/api/admin/audit")
@admin_required
def audit_log():
    rows = db().execute("SELECT * FROM audit ORDER BY id DESC LIMIT 500").fetchall()
    return jsonify(columns=AUDIT_COLUMNS, rows=[dict(r) for r in rows])


@app.post("/api/admin/audit/export")
@admin_required
def export_audit():
    rows = db().execute("SELECT * FROM audit ORDER BY id").fetchall()
    path = Path.home() / "Downloads" / f"kiosk-audit-{datetime.now():%Y%m%d-%H%M%S}.csv"
    with open(path, "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow([h for _, h in AUDIT_COLUMNS])
        writer.writerows([[r[c] for c, _ in AUDIT_COLUMNS] for r in rows])
    return jsonify(ok=True, path=str(path))


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def main():
    import webview

    init_db()
    threading.Thread(target=ensure_dymo, daemon=True).start()
    port = free_port()
    threading.Thread(
        target=lambda: app.run(host="127.0.0.1", port=port, use_reloader=False), daemon=True
    ).start()
    webview.create_window(APP_NAME, f"http://127.0.0.1:{port}/", width=1400, height=900, min_size=(900, 600))
    webview.start()
    os._exit(0)


if __name__ == "__main__":
    main()
