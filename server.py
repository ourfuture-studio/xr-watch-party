"""같이 보는 방 — 로컬 서버 (파이썬 표준 라이브러리 + cryptography).

방마다 접속자·대화·영상 상태를 관리하고, 서버→브라우저는 SSE(EventSource),
브라우저→서버는 POST /api/send 로 주고받는다. 음성(WebRTC) 연결 신호도 여기로 전달한다.
대화 기록은 logs/<방이름>.jsonl 에 한 줄씩 저장한다.

    python server.py
      PC  : http://localhost:8081/
      폰  : https://<PC IP>:8444/   (마이크·카메라는 HTTPS에서만)
"""
import argparse
import json
import queue
import re
import ssl
import sys
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parent
# HTTPS 인증서 도구는 같은 폴더의 cert.py
from cert import ensure_cert, lan_ips  # noqa: E402

LOG_DIR = ROOT / "logs"
SEATS = 8
REACTIONS = {"👏", "😂", "❤️", "😮", "🔥", "🙏"}
LAN = {"ips": [], "port": 0}


def clean(s, n):
    return re.sub(r"\s+", " ", str(s or "")).strip()[:n]


class Room:
    def __init__(self, name):
        self.name = name
        self.lock = threading.RLock()
        self.members = {}   # id -> {id, name, color, seat, mic}
        self.queues = {}    # id -> Queue (SSE 연결)
        self.video = None   # {id, playing, t, at}
        self.titles = {}
        self.log = []
        path = LOG_DIR / f"{name}.jsonl"
        if path.exists():
            for line in path.read_text(encoding="utf-8").splitlines():
                try:
                    e = json.loads(line)
                except ValueError:
                    continue
                if e.get("type") == "title":
                    self.titles[e["id"]] = e["title"]
                else:
                    self.log.append(e)

    def record(self, entry):
        with self.lock:
            if entry["type"] != "title":
                self.log.append(entry)
            LOG_DIR.mkdir(exist_ok=True)
            with open(LOG_DIR / f"{self.name}.jsonl", "a", encoding="utf-8") as f:
                f.write(json.dumps(entry, ensure_ascii=False) + "\n")

    def video_now(self):
        v = self.video
        if not v:
            return None
        t = v["t"] + (time.time() - v["at"] if v["playing"] else 0)
        return {"id": v["id"], "playing": v["playing"], "t": round(t, 2), "title": self.titles.get(v["id"], "")}

    def broadcast(self, msg, exclude=None):
        for mid, q in list(self.queues.items()):
            if mid != exclude:
                q.put(msg)

    def summary(self):
        with self.lock:
            v = self.video_now()
            return {"name": self.name, "count": len(self.members), "seats": SEATS,
                    "people": [m["name"] for m in self.members.values()],
                    "playing": (v["title"] or v["id"]) if v and v["playing"] else "",
                    "last": self.log[-1]["ts"] if self.log else 0}


rooms, rooms_lock = {}, threading.Lock()


def get_room(name):
    name = re.sub(r"[^0-9A-Za-z가-힣_-]", "", str(name or ""))[:30] or "lounge"
    with rooms_lock:
        if name not in rooms:
            rooms[name] = Room(name)
        return rooms[name]


def room_list():
    """지금 사람이 있는 방 + 기록이 남은 방. 사람 많은 방, 최근 방 순."""
    if LOG_DIR.exists():
        for p in LOG_DIR.glob("*.jsonl"):
            get_room(p.stem)
    with rooms_lock:
        rs = list(rooms.values())
    return sorted((r.summary() for r in rs), key=lambda s: (-s["count"], -s["last"]))


def handle(msg):
    room = get_room(msg.get("room"))
    mid = str(msg.get("from", ""))
    with room.lock:
        me = room.members.get(mid)
    if not me:
        return
    kind, now = msg.get("type"), time.time()
    if kind == "bye":  # 방 바꾸기·창 닫기: 기다리지 않고 바로 내보낸다
        q = room.queues.get(mid)
        if q:
            q.put(None)
        return
    base = {"from": mid, "name": me["name"], "color": me["color"], "ts": now}

    if kind in ("chat", "note", "link"):
        text = clean(msg.get("text"), 500)
        if not text:
            return
        e = {**base, "type": kind, "text": text}
        if msg.get("voice"):
            e["voice"] = True
        if kind == "link":
            url = clean(msg.get("url"), 500)
            if not re.match(r"https?://", url):
                return
            e["url"] = url
        v = room.video_now()
        if v:
            e["vid"], e["vt"] = v["id"], round(v["t"], 1)
        room.record(e)
        room.broadcast(e)

    elif kind == "sync":  # 재생·일시정지·이동·영상 바꾸기
        vid = str(msg.get("id", ""))
        if not re.fullmatch(r"[\w-]{11}", vid):
            return
        with room.lock:
            changed = not room.video or room.video["id"] != vid
            room.video = {"id": vid, "playing": bool(msg.get("playing")), "t": max(0.0, float(msg.get("t") or 0)), "at": now}
        room.broadcast({"type": "sync", "from": mid, "name": me["name"], **room.video_now()}, exclude=mid)
        if changed:
            e = {**base, "type": "video", "vid": vid}
            room.record(e)
            room.broadcast(e)

    elif kind == "title":
        vid, title = str(msg.get("id", "")), clean(msg.get("title"), 120)
        if re.fullmatch(r"[\w-]{11}", vid) and title and vid not in room.titles:
            room.titles[vid] = title
            room.record({"type": "title", "id": vid, "title": title, "ts": now})
            room.broadcast({"type": "title", "id": vid, "title": title})

    elif kind == "react" and msg.get("emoji") in REACTIONS:
        room.broadcast({"type": "react", "from": mid, "emoji": msg["emoji"]})

    elif kind == "mic":
        me["mic"] = bool(msg.get("on"))
        room.broadcast({"type": "mic", "from": mid, "on": me["mic"]})

    elif kind == "rtc":  # 음성 연결 신호는 받는 사람에게만
        q = room.queues.get(str(msg.get("to", "")))
        if q:
            q.put({"type": "rtc", "from": mid, **{k: msg.get(k) for k in ("key", "kind", "sdp", "candidate")}})


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript", ".json": "application/json"}

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        if "/api/" not in self.path:
            sys.stdout.write("  %s  %s\n" % (self.address_string(), fmt % args))
            sys.stdout.flush()

    def send_json(self, data, code=200):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        if u.path == "/api/events":
            return self.events(q)
        if u.path == "/api/state":
            room = get_room(q.get("room"))
            return self.send_json({"video": room.video_now(), "titles": room.titles})
        if u.path == "/api/log":
            room = get_room(q.get("room"))
            return self.send_json({"log": room.log, "titles": room.titles})
        if u.path == "/api/rooms":
            return self.send_json({"rooms": room_list()})
        if u.path == "/api/lan":
            return self.send_json(LAN)
        return super().do_GET()

    def do_POST(self):
        if urlparse(self.path).path != "/api/send":
            return self.send_json({"error": "not found"}, 404)
        n = int(self.headers.get("Content-Length") or 0)
        if n > 64_000:
            return self.send_json({"error": "too large"}, 413)
        try:
            handle(json.loads(self.rfile.read(n) or b"{}"))
        except (ValueError, TypeError):
            return self.send_json({"error": "bad request"}, 400)
        self.send_response(204)
        self.end_headers()

    def sse(self, msg):
        self.wfile.write(b"data: " + json.dumps(msg, ensure_ascii=False).encode() + b"\n\n")
        self.wfile.flush()

    def events(self, q):
        room = get_room(q.get("room"))
        mid = clean(q.get("id"), 64)
        if not mid:
            return self.send_json({"error": "id"}, 400)
        name = clean(q.get("name"), 16) or "손님"
        color = q.get("color", "")
        color = color if re.fullmatch(r"#[0-9a-fA-F]{6}", color) else "#6ea8ff"
        qu = queue.Queue()
        with room.lock:
            rejoin = mid in room.members
            if not rejoin:
                free = sorted(set(range(SEATS)) - {m["seat"] for m in room.members.values()})
                if not free:
                    return self.send_json({"error": "full"}, 503)
                room.members[mid] = {"id": mid, "name": name, "color": color, "seat": free[0], "mic": False}
            room.queues[mid] = qu
            hello = {"type": "hello", "you": room.members[mid], "members": list(room.members.values()),
                     "video": room.video_now(), "titles": room.titles, "log": room.log[-300:]}
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.end_headers()
        if not rejoin:
            e = {"type": "sys", "text": f"{name}님이 들어왔어요", "ts": time.time()}
            room.record(e)
            room.broadcast({"type": "join", "member": room.members[mid], "entry": e}, exclude=mid)
        try:
            self.sse(hello)
            while True:
                try:
                    m = qu.get(timeout=15)
                    if m is None:
                        break
                    self.sse(m)
                except queue.Empty:
                    self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
        except (OSError, ssl.SSLError):
            pass
        finally:
            with room.lock:
                member = room.members.pop(mid, None) if room.queues.get(mid) is qu else None
                if member:
                    del room.queues[mid]
            if member:
                e = {"type": "sys", "text": f"{member['name']}님이 나갔어요", "ts": time.time()}
                room.record(e)
                room.broadcast({"type": "leave", "id": mid, "entry": e})


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8444)
    ap.add_argument("--http-port", type=int, default=8081)
    args = ap.parse_args()

    ips = lan_ips()
    cert_p, key_p = ensure_cert(ips)
    LAN.update(ips=ips, port=args.port)
    handler = partial(Handler, directory=str(ROOT))

    httpd = ThreadingHTTPServer(("0.0.0.0", args.port), handler)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(cert_p, key_p)
    httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
    plain = ThreadingHTTPServer(("127.0.0.1", args.http_port), handler)
    for s in (httpd, plain):
        s.daemon_threads = True
    threading.Thread(target=plain.serve_forever, daemon=True).start()

    print("\n같이 보는 방 서버 실행 중 (끄기: Ctrl+C)")
    print(f"  PC   : http://localhost:{args.http_port}/")
    for ip in ips:
        print(f"  폰   : https://{ip}:{args.port}/   (같은 와이파이)")
    print("  처음 열 때 '안전하지 않음' 경고가 나오면 → 고급/세부사항 → 계속 방문\n")
    sys.stdout.flush()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
