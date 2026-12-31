#!/usr/bin/env python3
"""VoxelLive Control Bridge for a KiosPanel Python container.

Standard-library only. It stores read-only Minecraft/preset/Gift/overlay
snapshots. It deliberately accepts no TikTok account credentials, LIVE events,
chat data, or LIVE connect/disconnect commands.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

APP_VERSION = "1.0.0"
HOST = "0.0.0.0"
PORT = int(os.environ.get("PORT") or os.environ.get("SERVER_PORT") or "8000")
TOKEN = os.environ.get("VOXELLIVE_BRIDGE_TOKEN", "").strip()
DATA_DIR = Path(os.environ.get("VOXELLIVE_BRIDGE_DATA", "data"))
DATA_FILE = DATA_DIR / "devices.json"
DEVICE_AUTH_FILE = DATA_DIR / "device_auth.json"
PAIR_REQUESTS_FILE = DATA_DIR / "pair_requests.json"
PAIR_TTL_SECONDS = 600
PAIR_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
MAX_BODY = 32 * 1024
DEVICE_ID_RE = re.compile(r"^[A-Za-z0-9._:-]{3,100}$")
ALLOWED_ORIGINS = {
    "http://127.0.0.1:8766",
    "http://localhost:8766",
}
LOCK = threading.RLock()


def _read_store() -> dict:
    try:
        value = json.loads(DATA_FILE.read_text(encoding="utf-8"))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError, TypeError):
        return {}


def _write_store(value: dict) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    temporary = DATA_FILE.with_suffix(".json.tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(temporary, DATA_FILE)


def _read_json_dict(path: Path) -> dict:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError, TypeError):
        return {}


def _write_json_dict(path: Path, value: dict) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(temporary, path)


def _secret_hash(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _request_pairing(raw: dict) -> dict:
    snapshot = _normalise_snapshot(raw)
    pair_secret = str(raw.get("pair_secret") or "").strip()
    if len(pair_secret) < 32 or len(pair_secret) > 200:
        raise ValueError("pair_secret must contain 32-200 characters.")

    now = time.time()
    with LOCK:
        requests = _read_json_dict(PAIR_REQUESTS_FILE)
        requests = {
            code: item for code, item in requests.items()
            if isinstance(item, dict) and float(item.get("expires_at", 0)) > now
        }
        # Keep one active request per device to avoid confusing duplicate codes.
        requests = {
            code: item for code, item in requests.items()
            if item.get("device_id") != snapshot["device_id"]
        }
        if len(requests) >= 100:
            raise ValueError("Too many pending pairing requests. Try again later.")
        code = "".join(secrets.choice(PAIR_CODE_ALPHABET) for _ in range(8))
        while code in requests:
            code = "".join(secrets.choice(PAIR_CODE_ALPHABET) for _ in range(8))
        requests[code] = {
            "device_id": snapshot["device_id"],
            "device_name": snapshot["device_name"],
            "app_version": snapshot["app_version"],
            "pair_secret_hash": _secret_hash(pair_secret),
            "status": "pending",
            "created_at": now,
            "expires_at": now + PAIR_TTL_SECONDS,
        }
        _write_json_dict(PAIR_REQUESTS_FILE, requests)
    return {"ok": True, "code": code, "expires_in": PAIR_TTL_SECONDS}


def _approve_pairing(raw: dict) -> dict:
    code = _clean_text(raw.get("code"), 8).upper()
    now = time.time()
    with LOCK:
        requests = _read_json_dict(PAIR_REQUESTS_FILE)
        item = requests.get(code)
        if not isinstance(item, dict) or float(item.get("expires_at", 0)) <= now:
            raise ValueError("Pairing code not found or expired.")
        if item.get("status") != "pending":
            raise ValueError("Pairing code has already been processed.")
        device_token = secrets.token_urlsafe(48)
        auth_store = _read_json_dict(DEVICE_AUTH_FILE)
        auth_store[item["device_id"]] = {
            "token_hash": _secret_hash(device_token),
            "created_at": now,
        }
        item["status"] = "approved"
        # Temporary server-side handoff; the device can retrieve it once using
        # the pair_secret whose hash was stored with the request.
        item["handoff_token"] = device_token
        item["token_delivered"] = False
        _write_json_dict(DEVICE_AUTH_FILE, auth_store)
        _write_json_dict(PAIR_REQUESTS_FILE, requests)
    return {"ok": True, "device_id": item["device_id"], "message": "Device approved. It can now finish pairing."}


def _complete_pairing(raw: dict) -> dict:
    code = _clean_text(raw.get("code"), 8).upper()
    pair_secret = str(raw.get("pair_secret") or "").strip()
    if len(pair_secret) < 32:
        raise ValueError("Invalid pairing proof.")
    now = time.time()
    with LOCK:
        requests = _read_json_dict(PAIR_REQUESTS_FILE)
        item = requests.get(code)
        if not isinstance(item, dict) or float(item.get("expires_at", 0)) <= now:
            raise ValueError("Pairing code not found or expired.")
        if not hmac.compare_digest(str(item.get("pair_secret_hash", "")), _secret_hash(pair_secret)):
            raise ValueError("Pairing proof does not match this device.")
        if item.get("status") == "pending":
            return {"ok": True, "status": "pending"}
        if item.get("status") != "approved" or item.get("token_delivered"):
            return {"ok": True, "status": "complete"}
        device_token = str(item.get("handoff_token") or "")
        if not device_token:
            raise ValueError("Pairing token is no longer available. Request a new code.")
        item["handoff_token"] = ""
        item["token_delivered"] = True
        item["status"] = "complete"
        _write_json_dict(PAIR_REQUESTS_FILE, requests)
    return {"ok": True, "status": "approved", "device_token": device_token}


def _device_authorised(device_id: str, supplied_token: str) -> bool:
    if not device_id or not supplied_token:
        return False
    auth_store = _read_json_dict(DEVICE_AUTH_FILE)
    entry = auth_store.get(device_id)
    if not isinstance(entry, dict):
        return False
    expected_hash = str(entry.get("token_hash") or "")
    return bool(expected_hash) and hmac.compare_digest(expected_hash, _secret_hash(supplied_token))


def _clean_text(value, limit: int = 80) -> str:
    text = str(value or "")
    text = "".join(ch for ch in text if ch >= " " and ch not in "\x7f")
    return " ".join(text.split())[:limit]


def _normalise_snapshot(raw: dict) -> dict:
    device_id = _clean_text(raw.get("device_id"), 100)
    if not DEVICE_ID_RE.fullmatch(device_id):
        raise ValueError("device_id must contain 3-100 letters, numbers, dot, underscore, colon or dash.")

    def bounded_int(key: str, maximum: int = 100_000) -> int:
        try:
            value = int(raw.get(key, 0))
        except (TypeError, ValueError, OverflowError):
            value = 0
        return max(0, min(maximum, value))

    return {
        "device_id": device_id,
        "device_name": _clean_text(raw.get("device_name"), 60) or "VoxelLive device",
        "app_version": _clean_text(raw.get("app_version"), 24) or "unknown",
        "minecraft_connected": bool(raw.get("minecraft_connected", False)),
        "active_preset": _clean_text(raw.get("active_preset"), 60),
        "preset_count": bounded_int("preset_count", 500),
        "gift_count": bounded_int("gift_count"),
        "active_gift_count": bounded_int("active_gift_count"),
        "overlay_rule_count": bounded_int("overlay_rule_count"),
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "VoxelLiveControlBridge/" + APP_VERSION
    sys_version = ""

    def _cors(self) -> None:
        origin = self.headers.get("Origin", "")
        if origin in ALLOWED_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Max-Age", "600")

    def _json(self, status: int, payload: dict) -> None:
        encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.send_header("Cache-Control", "no-store")
        self._cors()
        self.end_headers()
        self.wfile.write(encoded)

    def _html(self, content: str) -> None:
        encoded = content.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(encoded)

    def _authorised(self) -> bool:
        supplied = self.headers.get("Authorization", "")
        expected = "Bearer " + TOKEN
        return bool(TOKEN) and hmac.compare_digest(supplied, expected)

    def _body(self) -> dict:
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise ValueError("Invalid Content-Length.")
        if size < 2 or size > MAX_BODY:
            raise ValueError("Request body must be between 2 and 32768 bytes.")
        try:
            value = json.loads(self.rfile.read(size).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ValueError("Request body must be valid UTF-8 JSON.")
        if not isinstance(value, dict):
            raise ValueError("JSON body must be an object.")
        return value

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self) -> None:
        path = urlparse(self.path).path
        if path == "/health":
            self._json(200, {"ok": True, "service": "VoxelLive Control Bridge", "version": APP_VERSION})
            return
        if path == "/":
            self._html(DASHBOARD_HTML)
            return
        if path.startswith("/api/"):
            if not self._authorised():
                self._json(401, {"ok": False, "message": "Missing or invalid admin token."})
                return
            if path == "/api/devices":
                with LOCK:
                    devices = list(_read_store().values())
                now = time.time()
                for item in devices:
                    item["online"] = now - float(item.get("last_seen", 0)) <= 30
                devices.sort(key=lambda item: float(item.get("last_seen", 0)), reverse=True)
                self._json(200, {"ok": True, "devices": devices})
                return
        self._json(404, {"ok": False, "message": "Not found."})

    def do_POST(self) -> None:
        path = urlparse(self.path).path
        try:
            raw = self._body()
            if path == "/api/pair/request":
                self._json(200, _request_pairing(raw))
                return
            if path == "/api/pair/complete":
                self._json(200, _complete_pairing(raw))
                return
            if path == "/api/pair/approve":
                if not self._authorised():
                    self._json(401, {"ok": False, "message": "Missing or invalid admin token."})
                    return
                self._json(200, _approve_pairing(raw))
                return
            if path != "/api/sync":
                self._json(404, {"ok": False, "message": "Not found."})
                return
            snapshot = _normalise_snapshot(raw)
            supplied = self.headers.get("Authorization", "")
            prefix = "Bearer "
            device_token = supplied[len(prefix):].strip() if supplied.startswith(prefix) else ""
            if not _device_authorised(snapshot["device_id"], device_token):
                self._json(401, {"ok": False, "message": "Device is not paired or its device token is invalid."})
                return
        except ValueError as exc:
            self._json(400, {"ok": False, "message": str(exc)})
            return
        snapshot["last_seen"] = time.time()
        with LOCK:
            store = _read_store()
            store[snapshot["device_id"]] = snapshot
            _write_store(store)
        self._json(200, {"ok": True, "device_id": snapshot["device_id"], "last_seen": snapshot["last_seen"]})

    def log_message(self, fmt: str, *args) -> None:
        # Avoid logging bearer tokens or request bodies.
        print("%s - %s" % (self.address_string(), fmt % args))


DASHBOARD_HTML = r"""<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>VoxelLive Control Bridge</title>
<style>
:root{color-scheme:dark;font-family:system-ui,Segoe UI,sans-serif;background:#0b0a12;color:#eeeaf8}
*{box-sizing:border-box}body{margin:0;padding:26px;background:radial-gradient(circle at top right,#211b34,#0b0a12 48%);min-height:100vh}
main{max-width:900px;margin:auto}.eyebrow{font:700 11px monospace;letter-spacing:2px;color:#b9a4ff}
h1{font-size:30px;margin:8px 0}p{color:#a39bb7;line-height:1.6}.card{margin-top:18px;padding:18px;border:1px solid #302a43;border-radius:14px;background:#171424}
input,button{padding:12px;border-radius:9px;border:1px solid #39314f;background:#100e1b;color:#eeeaf8;font:inherit}
input{width:min(480px,100%);margin:8px 0}button{background:#7651dc;border-color:#8b5cf6;cursor:pointer}
.device{padding:14px;margin:10px 0;border:1px solid #302a43;border-radius:10px;background:#100e1b}
.device-head{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}.pill{font:700 10px monospace;color:#cbbcff}.muted{color:#a39bb7;font-size:12px}
.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-top:12px}.metric{padding:10px;background:#171424;border-radius:8px;font-size:12px}
@media(max-width:620px){body{padding:14px}.grid{grid-template-columns:1fr 1fr}h1{font-size:24px}}
</style>
</head>
<body><main>
<div class="eyebrow">VOXELLIVE · KIOSPANEL BRIDGE</div><h1>Control Bridge</h1>
<p>Halaman status sinkronisasi perangkat VoxelLive. Data yang dikirim hanya status Minecraft, nama preset aktif, jumlah preset, Gift Mapping, dan aturan Overlay. Tidak menerima kredensial atau event TikTok.</p>
<section class="card">
<strong>Admin access</strong><br><input id="token" type="password" autocomplete="off" placeholder="Masukkan admin token dari Environment Variables">
<button id="load">Load devices</button>
<p class="muted" id="message">Master token hanya untuk admin di halaman server ini; jangan masukkan ke aplikasi VoxelLive atau bagikan ke pengguna lain.</p>
</section>
<section class="card">
<strong>Approve a device</strong>
<p class="muted">Minta kode pairing dari aplikasi VoxelLive, lalu masukkan kode tersebut di sini.</p>
<input id="pair-code" type="text" maxlength="8" autocomplete="off" placeholder="8-character pairing code" spellcheck="false">
<button id="approve">Approve device</button>
</section>
<section class="card"><strong>Connected devices</strong><div id="devices"><p class="muted">Masukkan admin token untuk melihat perangkat.</p></div></section>
</main>
<script>
const tokenInput=document.getElementById('token'),message=document.getElementById('message'),container=document.getElementById('devices');
tokenInput.value=sessionStorage.getItem('vxl_admin_token')||'';
function el(tag,text,cls){const node=document.createElement(tag);node.textContent=text;if(cls)node.className=cls;return node}
async function load(){
 const token=tokenInput.value.trim();if(!token){message.textContent='Masukkan admin token.';return}
 message.textContent='Memuat perangkat…';
 try{
  const res=await fetch('/api/devices',{headers:{Authorization:'Bearer '+token},cache:'no-store'});
  const data=await res.json();if(!res.ok||!data.ok)throw new Error(data.message||'Request gagal.');
  sessionStorage.setItem('vxl_admin_token',token);container.replaceChildren();
  if(!data.devices.length){container.append(el('p','Belum ada perangkat yang mengirim data.','muted'))}
  data.devices.forEach(device=>{
   const card=el('article','','device'),head=el('div','','device-head');
   head.append(el('strong',device.device_name||device.device_id),el('span',device.online?'ONLINE':'OFFLINE','pill'));
   card.append(head,el('p','ID: '+device.device_id,'muted'));
   const grid=el('div','','grid');
   grid.append(
    el('div',(device.minecraft_connected?'Connected':'Disconnected')+' · Minecraft','metric'),
    el('div',(device.active_preset||'—')+' · Preset','metric'),
    el('div',(device.active_gift_count||0)+'/'+(device.gift_count||0)+' · Gift aktif','metric'),
    el('div',(device.preset_count||0)+' · Total preset','metric'),
    el('div',(device.overlay_rule_count||0)+' · Overlay rules','metric'),
    el('div',new Date((device.last_seen||0)*1000).toLocaleString('id-ID')+' · Last sync','metric')
   );card.append(grid);container.append(card);
  });
  message.textContent='Terakhir diperbarui: '+new Date().toLocaleTimeString('id-ID');
 }catch(error){message.textContent=error.message}
}
async function approve(){
 const token=tokenInput.value.trim(),code=document.getElementById('pair-code').value.trim().toUpperCase();
 if(!token||!code){message.textContent='Masukkan admin token dan kode pairing.';return}
 message.textContent='Menyetujui perangkat…';
 try{
  const res=await fetch('/api/pair/approve',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({code})});
  const data=await res.json();if(!res.ok||!data.ok)throw new Error(data.message||'Pairing gagal.');
  document.getElementById('pair-code').value='';
  message.textContent='Perangkat '+data.device_id+' disetujui. Aplikasi akan menerima akses perangkat otomatis.';
  await load();
 }catch(error){message.textContent=error.message}
}
document.getElementById('load').addEventListener('click',load);
document.getElementById('approve').addEventListener('click',approve);
if(tokenInput.value)load();
</script>
</body></html>"""


def main() -> None:
    if len(TOKEN) < 32:
        raise SystemExit(
            "Set VOXELLIVE_BRIDGE_TOKEN to a private random secret with at least 32 characters."
        )
    if not 1 <= PORT <= 65535:
        raise SystemExit("PORT must be between 1 and 65535.")
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"VoxelLive Control Bridge {APP_VERSION} listening on {HOST}:{PORT}")
    print("Health endpoint: /health")
    print("Dashboard endpoint: /")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
