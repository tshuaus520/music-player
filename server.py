#!/usr/bin/env python3
"""极简网易云音乐播放器 — 本地后端

基于 NetEase-MusicBox(NEMbox) 的网易云 API 能力:
  扫码登录 / 我喜欢的歌单 / 搜索 / 每日推荐 / 播放链接 / 歌词
登录态持久化在 musicbox 数据目录(cookie.txt), 重启服务自动恢复。

运行: python3 server.py  ->  http://127.0.0.1:8765
"""

import base64
import functools
import io
import json
import threading

import qrcode
from qrcode.image.svg import SvgPathImage

from flask import Flask, jsonify, request, send_from_directory

from NEMbox.api import NetEase

HOST, PORT = "127.0.0.1", 8765

app = Flask(__name__, static_folder="web", static_url_path="")

ne = NetEase()
ne_lock = threading.Lock()


def api(fn):
    """统一加锁 + 异常兜底 (NEMbox 的 session/cookiejar 非线程安全)"""

    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        with ne_lock:
            try:
                return jsonify({"ok": True, "data": fn(*args, **kwargs)})
            except Exception as e:
                return jsonify({"ok": False, "error": str(e)}), 500

    return wrapper


def is_logged_in():
    return bool(ne._get_cookie_value("MUSIC_U"))


def ensure_guest():
    """未登录时确保有访客身份, 让搜索/推荐/播放免费歌曲可用"""
    if not is_logged_in() and not ne._get_cookie_value("MUSIC_A"):
        try:
            ne.register_anonimous()
        except Exception:
            pass


def account_info():
    if not is_logged_in():
        return {"loggedIn": False}
    info = ne.get_account_info()
    account = info.get("account") or {}
    profile = info.get("profile") or {}
    return {
        "loggedIn": bool(account.get("id")),
        "userId": account.get("id"),
        "nickname": profile.get("nickname", ""),
        "avatar": profile.get("avatarUrl", ""),
        "vip": bool((profile.get("vipType") or account.get("vipType") or 0)),
    }


def slim_song(s):
    """统一精简歌曲字段 (兼容新老接口字段)"""
    ars = s.get("ar") or s.get("artists") or []
    al = s.get("al") or s.get("album") or {}
    return {
        "id": s.get("id"),
        "name": s.get("name", ""),
        "artists": ", ".join(a.get("name") for a in ars if a.get("name")),
        "album": al.get("name", "") if isinstance(al, dict) else "",
        "pic": al.get("picUrl", "") if isinstance(al, dict) else "",
        "duration": int((s.get("dt") or s.get("duration") or 0) / 1000),
        "vip": bool(s.get("fee") in (1, 4)),  # 1: VIP, 4: 付费专辑
    }


def detail_by_ids(ids):
    """分批取歌曲详情"""
    out = []
    batch = 200
    for i in range(0, len(ids), batch):
        for s in ne.songs_detail(ids[i : i + batch]):
            slim = slim_song(s)
            if slim["id"]:
                out.append(slim)
    return out


# ---------- 登录 ----------


@app.get("/api/login/status")
@api
def login_status():
    return account_info()


@app.post("/api/login/qr")
@api
def login_qr():
    ensure_guest()
    unikey = ne.login_qr_key()
    if not unikey:
        raise RuntimeError("获取二维码失败, 请重试")
    url = ne.login_qr_url(unikey)
    buf = io.BytesIO()
    qrcode.make(url, image_factory=SvgPathImage, box_size=12, border=2).save(buf)
    svg = base64.b64encode(buf.getvalue()).decode()
    return {"key": unikey, "qr": f"data:image/svg+xml;base64,{svg}"}


@app.get("/api/login/qr/check")
@api
def login_qr_check():
    # code: 800 过期 / 801 待扫码 / 802 待确认 / 803 成功
    st = ne.login_qr_check(request.args.get("key", ""))
    code = st.get("code", 0)
    if code == 803:
        info = account_info()
        # 回填 musicbox 的用户缓存, 供红心等接口使用
        ne.storage.login("", "", info.get("userId", ""), info.get("nickname", ""))
        ne.storage.save()
        return {"code": code, "message": "登录成功", "account": info}
    return {"code": code, "message": st.get("message", "")}


@app.post("/api/logout")
@api
def logout():
    ne.logout()
    ensure_guest()
    return {"loggedIn": False}


# ---------- 我喜欢的歌单 ----------


@app.get("/api/liked")
@api
def liked():
    info = account_info()
    if not info.get("loggedIn"):
        return {"loginRequired": True, "songs": []}
    uid = info["userId"]
    playlists = ne.user_playlist(uid)
    liked_pl = next((p for p in playlists if "喜欢" in p.get("name", "")), None) or (
        playlists[0] if playlists else None
    )
    if not liked_pl:
        return {"loginRequired": False, "songs": []}
    track_ids = [t["id"] for t in ne.playlist_songlist(liked_pl["id"]) if t.get("id")]
    return {
        "loginRequired": False,
        "playlist": {"id": liked_pl["id"], "name": liked_pl.get("name", "")},
        "songs": detail_by_ids(track_ids),
    }


# ---------- 搜索 ----------


@app.get("/api/search")
@api
def search():
    ensure_guest()
    q = request.args.get("q", "").strip()
    if not q:
        return {"songs": []}
    result = ne.search(q, limit=60)
    return {"songs": [slim_song(s) for s in result.get("songs", [])]}


# ---------- 推荐 ----------


@app.get("/api/recommend")
@api
def recommend():
    if is_logged_in():
        songs = ne.recommend_playlist(limit=50)
        if songs:
            return {"title": "每日推荐", "songs": [slim_song(s) for s in songs]}
    # 未登录降级: 热歌榜
    ensure_guest()
    try:
        toplists = ne._toplists_cache or ne.fetch_toplists()
        ne._toplists_cache = toplists
        idx = next(
            (i for i, (name, _) in enumerate(toplists) if "热歌" in name), 2
        )
        songs = detail_by_ids([t["id"] for t in ne.top_songlist(idx)][:50])
        return {"title": "热歌榜 · 登录后可看每日推荐", "songs": songs}
    except Exception:
        return {"title": "热歌榜", "songs": []}


# ---------- 播放 ----------


@app.get("/api/song/url")
@api
def song_url():
    ensure_guest()
    sid = int(request.args.get("id", "0"))
    urls = ne.songs_url([sid])
    if not urls:
        return {"id": sid, "url": None}
    u = urls[0]
    return {
        "id": u.get("id"),
        "url": u.get("url"),
        "level": u.get("level") or "",
        "size": u.get("size") or 0,
        "unavailable": not bool(u.get("url")),
    }


@app.get("/api/song/detail")
@api
def song_detail():
    ensure_guest()
    sid = int(request.args.get("id", "0"))
    songs = ne.songs_detail([sid])
    return slim_song(songs[0]) if songs else {"id": sid, "pic": ""}


@app.get("/api/lyric")
@api
def lyric():
    ensure_guest()
    sid = int(request.args.get("id", "0"))
    return {"lyric": ne.song_lyric(sid) or []}


@app.post("/api/like")
@api
def like():
    sid = int(request.args.get("id", "0"))
    action = request.args.get("like", "true") == "true"
    return {"success": ne.song_like(sid, action)}


# ---------- 静态 ----------


@app.get("/")
def index():
    return send_from_directory("web", "index.html")


if __name__ == "__main__":
    ensure_guest()
    print(f"播放器已启动: http://{HOST}:{PORT}")
    app.run(host=HOST, port=PORT, threaded=True)
