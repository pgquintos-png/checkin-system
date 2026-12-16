from datetime import datetime

import keyring
import requests

KEYCHAIN_SERVICE = "Check-In Kiosk"
DEFAULT_INSTANCE = "https://zoox.service-now.com"
IN_STOCK_VALUE = "6"

SITES = {
    "bayside": {"name": "Bayside IT Helpdesk", "stockroomSysId": "f10869051b04715010b56208624bcb37", "locationSysId": "07d47e051bb3a11010b56208624bcb8e", "dymoPrinter": "Bayside"},
    "lincoln": {"name": "300 Lincoln Centre", "stockroomSysId": "076f50613bffe65010b5377aa5e45a09", "locationSysId": "13ffda38935d26d0e196383efaba10d5", "dymoPrinter": "DYMO LabelWriter 550 Turbo on DYMOLW550T2374ecE"},
    "chess": {"name": "Chess IT Helpdesk", "stockroomSysId": "6a28a9051b04715010b56208624bcb9e", "locationSysId": "6f013e411bb3a11010b56208624bcb44", "dymoPrinter": "DYMO_CHESS"},
    "clawiter": {"name": "Clawiter IT Helpdesk", "stockroomSysId": "b318ad811b9c66509f9f15ff034bcb95", "locationSysId": "9057e32fdbd6f51075bf0afed39619f1", "dymoPrinter": ""},
    "kato": {"name": "Kato IT Helpdesk", "stockroomSysId": "1d7829c11b9c66509f9f15ff034bcbbc", "locationSysId": "eaa7f2c51bb3a11010b56208624bcbbd", "dymoPrinter": ""},
    "sunset": {"name": "Sunset IT Helpdesk", "stockroomSysId": "181c31b71ba492d0826dece66e4bcb28", "locationSysId": "a6a7f2c51bb3a11010b56208624bcbcf", "dymoPrinter": ""},
}


class SnowError(Exception):
    pass


def get_credentials():
    return (
        keyring.get_password(KEYCHAIN_SERVICE, "snow-username") or "",
        keyring.get_password(KEYCHAIN_SERVICE, "snow-password") or "",
    )


def set_credentials(username, password):
    if username:
        keyring.set_password(KEYCHAIN_SERVICE, "snow-username", username)
    if password:
        keyring.set_password(KEYCHAIN_SERVICE, "snow-password", password)


def clear_credentials():
    for account in ("snow-username", "snow-password"):
        if keyring.get_password(KEYCHAIN_SERVICE, account):
            keyring.delete_password(KEYCHAIN_SERVICE, account)


def display_val(f):
    if f in (None, ""):
        return ""
    if isinstance(f, dict):
        return f.get("display_value") or f.get("value") or ""
    return str(f)


def raw_val(f):
    if f in (None, ""):
        return ""
    if isinstance(f, dict):
        return f.get("value") or ""
    return str(f)


def sanitize(value):
    return str(value or "").replace("^", "").strip()


class Snow:
    def __init__(self, instance):
        instance = (instance or DEFAULT_INSTANCE).strip().rstrip("/")
        if not instance.lower().startswith(("http://", "https://")):
            instance = "https://" + instance
        username, password = get_credentials()
        if not username or not password:
            raise SnowError("SETUP: ServiceNow username/password not set. Open Admin to add them.")
        self.instance = instance
        self.auth = (username, password)

    def fetch(self, method, path, params=None, payload=None):
        url = f"{self.instance}{path}"
        try:
            res = requests.request(
                method, url, params=params, json=payload, auth=self.auth, timeout=20,
                headers={"Accept": "application/json", "Content-Type": "application/json"},
            )
        except requests.RequestException as e:
            raise SnowError(f"NETWORK: {e}")
        if res.status_code == 401:
            raise SnowError("AUTH 401: Check the ServiceNow username / password in Admin.")
        if res.status_code == 403:
            raise SnowError("AUTH 403: Needs rest_service + asset_manager roles.")
        if res.status_code == 404:
            raise SnowError(f"NOT FOUND 404: Check the ServiceNow instance. URL: {url}")
        try:
            body = res.json()
        except ValueError:
            raise SnowError(f"PARSE: Non-JSON (HTTP {res.status_code}): {res.text[:300]}")
        if not 200 <= res.status_code < 300:
            raise SnowError(f"SNOW HTTP {res.status_code}: {(body.get('error') or {}).get('message') or res.text[:300]}")
        return body

    def asset_url(self, sys_id):
        return f"{self.instance}/nav_to.do?uri=alm_hardware.do?sys_id={sys_id}" if sys_id else ""

    def lookup(self, value, mode="tag"):
        value = sanitize(value)
        if not value:
            return None
        if mode == "serial":
            query = f"serial_number={value}"
            if len(value) > 1 and value[0].upper() == "S":
                query += f"^ORserial_number={value[1:]}"
        else:
            query = f"asset_tag={value}"
        body = self.fetch("GET", "/api/now/table/alm_hardware", params={
            "sysparm_query": query,
            "sysparm_limit": "1",
            "sysparm_display_value": "all",
            "sysparm_fields": "sys_id,display_name,asset_tag,model,model.manufacturer,serial_number,assigned_to,install_status,substatus",
        })
        rows = body.get("result") or []
        if not rows:
            return None
        r = rows[0]
        return {
            "sys_id": raw_val(r.get("sys_id")),
            "display_name": display_val(r.get("display_name")) or f"{display_val(r.get('asset_tag'))} - {display_val(r.get('model'))}",
            "tag": display_val(r.get("asset_tag")),
            "model": display_val(r.get("model")),
            "manufacturer": display_val(r.get("model.manufacturer")),
            "serial": display_val(r.get("serial_number")),
            "assigned_to": display_val(r.get("assigned_to")),
            "assigned_to_value": raw_val(r.get("assigned_to")),
            "status": display_val(r.get("install_status")),
            "substate": display_val(r.get("substatus")),
        }

    def lookup_auto(self, value):
        value = str(value or "").strip()
        if not value:
            return None
        first, second = ("tag", "serial") if value.isdigit() else ("serial", "tag")
        asset = self.lookup(value, first) or self.lookup(value, second)
        if asset:
            return asset
        if len(value) > 1 and value[0].upper() == "S":
            return self.lookup(value[1:], "serial") or self.lookup(value[1:], "tag")
        return None

    def search_users(self, query):
        if not isinstance(query, str):
            return []
        q = sanitize(query)
        if len(q) < 2:
            return []
        body = self.fetch("GET", "/api/now/table/sys_user", params={
            "sysparm_query": f"active=true^nameLIKE{q}^ORuser_nameLIKE{q}^ORemailLIKE{q}",
            "sysparm_limit": "10",
            "sysparm_display_value": "true",
            "sysparm_fields": "sys_id,name,user_name,email",
        })
        return [
            {"sys_id": u.get("sys_id", ""), "name": u.get("name", ""), "user_name": u.get("user_name", ""), "email": u.get("email", "")}
            for u in body.get("result") or []
        ]

    def check_in(self, site, data):
        if not data or not isinstance(data.get("assets"), list) or not data["assets"]:
            raise SnowError("checkIn: No assets.")
        if not data.get("userSysId") or not data.get("userName") or not data.get("userEmail"):
            raise SnowError("checkIn: Declared user required.")

        results, audit = [], []
        for a in data["assets"]:
            current = str(a.get("assigned_to_value") or "")
            mismatch = bool(current) and current != str(data["userSysId"])
            note = f"{site['name']} Kiosk Self-Service - Returned by {data['userName']} ({data['userEmail']})"
            if mismatch:
                note += f". Previously assigned to {a.get('assigned_to') or '(unknown)'}."
            entry = {
                "timestamp": datetime.now().strftime("%b %-d, %Y %-I:%M %p"),
                "user": f"{data['userName']} ({data['userEmail']})",
                "site": site["name"],
                "tag": a.get("tag") or "",
                "serial": a.get("serial") or "",
                "sys_id": a.get("sys_id") or "",
                "prior_assigned_to": a.get("assigned_to") or "",
                "mismatch": (a.get("assigned_to") or "(unknown)") if mismatch else "",
                "work_notes": note,
                "snow_url": self.asset_url(a.get("sys_id")),
            }
            try:
                if not a.get("sys_id"):
                    raise SnowError("Missing sys_id")
                offboard = a.get("mode") == "offboard"
                payload = {
                    "install_status": IN_STOCK_VALUE,
                    "substatus": "offboarding_hold" if offboard else "available",
                    "assigned_to": "",
                    "managed_by": "",
                    "work_notes": note,
                }
                if offboard:
                    del payload["assigned_to"]
                if site.get("stockroomSysId"):
                    payload["stockroom"] = site["stockroomSysId"]
                if site.get("locationSysId"):
                    payload["location"] = site["locationSysId"]
                self.fetch("PATCH", f"/api/now/table/alm_hardware/{a['sys_id']}", payload=payload)
                entry.update(success=True, error="")
                results.append({"tag": a.get("tag"), "success": True, "mismatch": mismatch})
            except SnowError as e:
                entry.update(success=False, error=str(e))
                results.append({"tag": a.get("tag"), "success": False, "error": str(e)})
            audit.append(entry)
        return results, audit

    def test(self):
        self.fetch("GET", "/api/now/table/alm_hardware", params={"sysparm_limit": "1", "sysparm_fields": "sys_id"})
