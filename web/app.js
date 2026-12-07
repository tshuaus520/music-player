/* ===== 简乐 · 极简网易云播放器 ===== */

const $ = (sel) => document.querySelector(sel);

const audio = $("#audioEl");

const state = {
  account: { loggedIn: false },
  view: "liked",
  queue: [],          // 当前播放队列
  index: -1,
  current: null,      // 当前歌曲
  mode: "seq",        // seq | one | shuffle
  lists: { liked: null, search: null, recommend: null },
  likedIds: new Set(),
  lyrics: [],         // [{t, text}]
  qrTimer: null,
};

/* ---------- 工具 ---------- */

async function api(path, opts) {
  const resp = await fetch(path, opts);
  const data = await resp.json().catch(() => ({ ok: false, error: "响应解析失败" }));
  if (!data.ok) throw new Error(data.error || "请求失败");
  return data.data;
}

let toastTimer = null;
function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 2600);
}

function fmtTime(s) {
  s = Math.max(0, Math.floor(s || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}

// SVG 元素不支持 .hidden IDL 属性, 统一用 class 控制显隐
function setVis(el, visible) {
  el.classList.toggle("is-hidden", !visible);
}

/* ---------- 视图切换 ---------- */

const navBtns = document.querySelectorAll(".nav-item");
navBtns.forEach((b) =>
  b.addEventListener("click", () => setView(b.dataset.view))
);

function setView(view) {
  state.view = view;
  navBtns.forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  document
    .querySelectorAll(".view")
    .forEach((v) => v.classList.toggle("active", v.id === `view-${view}`));
  if (view === "recommend" && !state.lists.recommend) loadRecommend();
  if (view === "liked" && !state.lists.liked) loadLiked();
}

/* ---------- 列表渲染 ---------- */

function stateHTML(title, sub, actionLabel, actionId) {
  return `<div class="state">
    <div class="state-title">${esc(title)}</div>
    <div>${esc(sub)}</div>
    ${actionLabel ? `<button class="state-action" id="${actionId}">${esc(actionLabel)}</button>` : ""}
  </div>`;
}

function loadingHTML(text = "加载中…") {
  return `<div class="state"><div class="spinner"></div>${esc(text)}</div>`;
}

function songRowHTML(song, i, listName) {
  const liked = state.likedIds.has(song.id);
  const heart = `<svg viewBox="0 0 24 24" class="icon"><path d="${liked
    ? "M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"
    : "M16.5 3c-1.74 0-3.41.81-4.5 2.09C10.59 3.81 8.74 3 7 3 3.92 3 1.5 5.42 1.5 8.5c0 3.78 3.4 6.86 8.55 11.54L12 21.35l1.45-1.32C18.6 15.36 22 12.28 22 8.5 22 5.42 19.58 3 16.5 3zm-4.4 15.55l-.1.1-.1-.1C7.14 14.24 4 11.39 4 8.5 4 6.5 5.5 5 7.5 5c1.54 0 3.04.99 3.57 2.36h1.87C13.46 5.99 14.96 5 16.5 5c2 0 3.5 1.5 3.5 3.5 0 2.89-3.14 5.74-7.9 10.05z"
  }"/></svg>`;
  return `<div class="song-row" data-id="${song.id}" data-list="${listName}" data-index="${i}" role="button" tabindex="0">
    <span class="song-index">${i + 1}</span>
    <span class="song-name">${esc(song.name)}${song.vip ? '<span class="vip-tag">VIP</span>' : ""}</span>
    <span class="song-artist">${esc(song.artists)}</span>
    <span class="song-album">${esc(song.album)}</span>
    <span class="song-duration">${fmtTime(song.duration)}</span>
    <button class="song-like${liked ? " liked" : ""}" data-like="${song.id}" ${state.account.loggedIn ? "" : "disabled"} aria-label="红心">${heart}</button>
  </div>`;
}

function renderList(listName, songs) {
  const el = $(`#${listName}List`);
  if (!songs || !songs.length) {
    el.innerHTML = stateHTML("暂无内容", "没有找到歌曲", null, null);
    return;
  }
  el.innerHTML = songs.map((s, i) => songRowHTML(s, i, listName)).join("");
  markPlayingRow();
}

function markPlayingRow() {
  document.querySelectorAll(".song-row").forEach((row) => {
    const isCur =
      state.current && Number(row.dataset.id) === state.current.id;
    row.classList.toggle("playing", !!isCur);
  });
}

// 列表事件委托：行点击播放 / 键盘 Enter 播放 / 红心
document.querySelectorAll(".list").forEach((listEl) => {
  listEl.addEventListener("click", (e) => {
    const likeBtn = e.target.closest("[data-like]");
    if (likeBtn) {
      e.stopPropagation();
      toggleLike(likeBtn);
      return;
    }
    const row = e.target.closest(".song-row");
    if (row) playFromRow(row);
  });
  listEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const row = e.target.closest(".song-row");
      if (row) playFromRow(row);
    }
  });
});

function playFromRow(row) {
  const listName = row.dataset.list;
  const songs = state.lists[listName] || [];
  const index = Number(row.dataset.index);
  setQueue(songs, index);
}

/* ---------- 登录状态 ---------- */

async function refreshStatus() {
  state.account = await api("/api/login/status");
  const { loggedIn, nickname, avatar } = state.account;
  $("#userName").textContent = loggedIn ? nickname : "未登录";
  $("#userSub").textContent = loggedIn ? "已连接网易云账号" : "扫码连接网易云账号";
  setVis($("#avatarImg"), !!avatar);
  if (avatar) $("#avatarImg").src = avatar;
  setVis($("#avatarPlaceholder"), !avatar);
  // 红心按钮可用性随登录态更新
  document.querySelectorAll("[data-like]").forEach((b) => (b.disabled = !loggedIn));
}

$("#userBtn").addEventListener("click", () => {
  if (state.account.loggedIn) {
    if (confirm("退出登录并断开网易云账号？")) logout();
  } else {
    openQrModal();
  }
});

async function logout() {
  try {
    await api("/api/logout", { method: "POST" });
    state.account = { loggedIn: false };
    state.lists.liked = null;
    state.lists.recommend = null;
    state.likedIds = new Set();
    await refreshStatus();
    loadLiked();
    toast("已退出登录");
  } catch (e) {
    toast(e.message);
  }
}

/* ---------- 扫码登录 ---------- */

function openQrModal() {
  $("#qrOverlay").hidden = false;
  fetchQr();
}

function closeQrModal() {
  $("#qrOverlay").hidden = true;
  clearInterval(state.qrTimer);
  state.qrTimer = null;
}

$("#qrClose").addEventListener("click", closeQrModal);
$("#qrOverlay").addEventListener("click", (e) => {
  if (e.target.id === "qrOverlay") closeQrModal();
});

async function fetchQr() {
  $("#qrStatus").textContent = "正在获取二维码…";
  try {
    const d = await api("/api/login/qr", { method: "POST" });
    $("#qrImg").src = d.qr;
    $("#qrStatus").textContent = "请扫码";
    pollQr(d.key);
  } catch (e) {
    $("#qrStatus").textContent = e.message;
  }
}

function pollQr(key) {
  clearInterval(state.qrTimer);
  state.qrTimer = setInterval(async () => {
    try {
      const d = await api(`/api/login/qr/check?key=${key}`);
      const statusEl = $("#qrStatus");
      if (d.code === 800) {
        statusEl.textContent = "二维码已过期，正在刷新…";
        fetchQr();
      } else if (d.code === 801) {
        statusEl.textContent = "等待扫码…";
      } else if (d.code === 802) {
        statusEl.textContent = "已扫码，请在手机上确认";
      } else if (d.code === 803) {
        statusEl.textContent = "登录成功";
        statusEl.classList.add("ok");
        clearInterval(state.qrTimer);
        state.lists.liked = null;
        state.lists.recommend = null;
        setTimeout(async () => {
          closeQrModal();
          await refreshStatus();
          loadLiked();
          loadRecommend();
          toast(`欢迎，${d.account.nickname || ""}`);
        }, 600);
      }
    } catch (e) {
      // 网络抖动忽略，等待下一轮
    }
  }, 2000);
}

/* ---------- 数据加载 ---------- */

async function loadLiked() {
  const el = $("#likedList");
  if (!state.account.loggedIn) {
    $("#likedSub").textContent = "";
    el.innerHTML = stateHTML("连接账号后查看", "你的「我喜欢的音乐」歌单将显示在这里", "扫码登录", "likedLoginBtn");
    $("#likedLoginBtn").addEventListener("click", openQrModal);
    return;
  }
  el.innerHTML = loadingHTML("正在读取我喜欢的歌单…");
  try {
    const d = await api("/api/liked");
    if (d.loginRequired) {
      state.account.loggedIn = false;
      loadLiked();
      return;
    }
    state.lists.liked = d.songs;
    state.likedIds = new Set(d.songs.map((s) => s.id));
    $("#likedSub").textContent = `${d.playlist ? d.playlist.name + " · " : ""}共 ${d.songs.length} 首`;
    renderList("liked", d.songs);
  } catch (e) {
    el.innerHTML = stateHTML("加载失败", e.message, "重试", "likedRetryBtn");
    $("#likedRetryBtn").addEventListener("click", loadLiked);
  }
}

async function loadRecommend() {
  const el = $("#recommendList");
  el.innerHTML = loadingHTML("正在获取推荐…");
  try {
    const d = await api("/api/recommend");
    state.lists.recommend = d.songs;
    $("#recommendSub").textContent = d.title;
    renderList("recommend", d.songs);
  } catch (e) {
    el.innerHTML = stateHTML("加载失败", e.message, "重试", "recRetryBtn");
    $("#recRetryBtn").addEventListener("click", loadRecommend);
  }
}

$("#searchForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const q = $("#searchInput").value.trim();
  if (!q) return;
  const el = $("#searchList");
  el.innerHTML = loadingHTML("正在搜索…");
  try {
    const d = await api(`/api/search?q=${encodeURIComponent(q)}`);
    state.lists.search = d.songs;
    renderList("search", d.songs);
    if (!d.songs.length) {
      el.innerHTML = stateHTML("没有找到相关歌曲", `换个关键词试试，比如歌手名或歌名`, null, null);
    }
  } catch (err) {
    el.innerHTML = stateHTML("搜索失败", err.message, "重试", "searchRetryBtn");
    $("#searchRetryBtn").addEventListener("click", () => $("#searchForm").requestSubmit());
  }
});

/* ---------- 播放器 ---------- */

function setQueue(songs, index) {
  state.queue = songs;
  state.index = index;
  playCurrent();
}

async function playCurrent() {
  const song = state.queue[state.index];
  if (!song) return;
  state.current = song;
  markPlayingRow();
  updateNowPlayingMeta(song);
  try {
    const d = await api(`/api/song/url?id=${song.id}`);
    if (!d.url) {
      toast(`「${song.name}」暂无播放资源（版权或 VIP 限制）`);
      // 自动尝试下一首，避免连续失败死循环: 最多跳过队列长度次
      skipUnavailable(state.queue.length);
      return;
    }
    audio.src = d.url;
    audio.play().catch(() => {});
    loadLyrics(song.id);
    // 搜索结果不带封面, 播放时懒加载补齐
    if (!song.pic) {
      api(`/api/song/detail?id=${song.id}`)
        .then((detail) => {
          if (detail.pic && state.current === song) {
            song.pic = detail.pic;
            updateNowPlayingMeta(song);
          }
        })
        .catch(() => {});
    }
  } catch (e) {
    toast(e.message);
  }
}

function skipUnavailable(remaining) {
  if (remaining <= 0) {
    setPlayingUI(false);
    return;
  }
  state.index = nextIndex();
  const song = state.queue[state.index];
  state.current = song;
  markPlayingRow();
  updateNowPlayingMeta(song);
  api(`/api/song/url?id=${song.id}`).then((d) => {
    if (!d.url) {
      toast(`「${song.name}」暂无播放资源`);
      skipUnavailable(remaining - 1);
      return;
    }
    audio.src = d.url;
    audio.play().catch(() => {});
    loadLyrics(song.id);
  });
}

function nextIndex() {
  const len = state.queue.length;
  if (!len) return -1;
  if (state.mode === "shuffle") return Math.floor(Math.random() * len);
  return (state.index + 1) % len;
}

function prevIndex() {
  const len = state.queue.length;
  if (!len) return -1;
  return (state.index - 1 + len) % len;
}

$("#playBtn").addEventListener("click", () => {
  if (!audio.src && state.queue.length) {
    playCurrent();
    return;
  }
  if (audio.paused) audio.play();
  else audio.pause();
});

$("#prevBtn").addEventListener("click", () => {
  if (state.queue.length) {
    state.index = prevIndex();
    playCurrent();
  }
});

$("#nextBtn").addEventListener("click", () => {
  if (state.queue.length) {
    state.index = nextIndex();
    playCurrent();
  }
});

$("#modeBtn").addEventListener("click", () => {
  const order = ["seq", "one", "shuffle"];
  const labels = { seq: "顺序播放", one: "单曲循环", shuffle: "随机播放" };
  state.mode = order[(order.indexOf(state.mode) + 1) % order.length];
  $("#modeSeq").classList.toggle("is-hidden", state.mode !== "seq");
  $("#modeOne").classList.toggle("is-hidden", state.mode !== "one");
  $("#modeShuffle").classList.toggle("is-hidden", state.mode !== "shuffle");
  $("#modeBtn").title = labels[state.mode];
  toast(labels[state.mode]);
});

function setPlayingUI(playing) {
  setVis($("#playIcon"), !playing);
  setVis($("#pauseIcon"), playing);
}

audio.addEventListener("play", () => setPlayingUI(true));
audio.addEventListener("pause", () => setPlayingUI(false));
audio.addEventListener("ended", () => {
  if (state.mode === "one") {
    audio.currentTime = 0;
    audio.play();
  } else {
    state.index = nextIndex();
    playCurrent();
  }
});

audio.addEventListener("timeupdate", () => {
  const pct = audio.duration ? (audio.currentTime / audio.duration) * 100 : 0;
  $("#progressFill").style.width = `${pct}%`;
  $("#curTime").textContent = fmtTime(audio.currentTime);
  $("#durTime").textContent = fmtTime(audio.duration);
  syncLyrics(audio.currentTime);
});

$("#progressBar").addEventListener("click", (e) => {
  if (!audio.duration) return;
  const rect = e.currentTarget.getBoundingClientRect();
  const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  audio.currentTime = ratio * audio.duration;
});

audio.volume = 0.8;
$("#volumeSlider").addEventListener("input", (e) => {
  audio.volume = Number(e.target.value);
});

function updateNowPlayingMeta(song) {
  $("#npName").textContent = song.name;
  $("#npArtist").textContent = `${song.artists} · ${song.album}`;
  const hasPic = !!song.pic;
  setVis($("#npCover"), hasPic);
  setVis($("#npCoverPh"), !hasPic);
  if (hasPic) $("#npCover").src = song.pic;
  setVis($("#npBigCover"), hasPic);
  setVis($("#npBigCoverPh"), !hasPic);
  if (hasPic) $("#npBigCover").src = song.pic;
  $("#npBigName").textContent = song.name;
  $("#npBigArtist").textContent = `${song.artists} · ${song.album}`;
  document.title = `${song.name} - ${song.artists} · 简乐`;
}

// 空格播放/暂停
document.addEventListener("keydown", (e) => {
  if (e.code === "Space" && !["INPUT", "TEXTAREA"].includes(e.target.tagName)) {
    e.preventDefault();
    $("#playBtn").click();
  }
  if (e.key === "Escape") {
    if (!$("#npOverlay").hidden) closeNpOverlay();
    if (!$("#qrOverlay").hidden) closeQrModal();
  }
});

/* ---------- 正在播放 / 歌词 ---------- */

$("#npCoverBtn").addEventListener("click", () => {
  $("#npOverlay").hidden = false;
});
function closeNpOverlay() {
  $("#npOverlay").hidden = true;
}
$("#npClose").addEventListener("click", closeNpOverlay);
$("#npOverlay").addEventListener("click", (e) => {
  if (e.target.id === "npOverlay") closeNpOverlay();
});

function parseLrc(lines) {
  const out = [];
  for (const line of lines) {
    const m = line.match(/\[(\d+):(\d+(?:\.\d+)?)\](.*)/);
    if (m && m[3].trim()) {
      out.push({ t: Number(m[1]) * 60 + Number(m[2]), text: m[3].trim() });
    }
  }
  return out;
}

async function loadLyrics(id) {
  state.lyrics = [];
  const wrap = $("#lyricsWrap");
  wrap.innerHTML = `<p class="lyrics-empty">歌词加载中…</p>`;
  try {
    const d = await api(`/api/lyric?id=${id}`);
    state.lyrics = parseLrc(d.lyric || []);
    if (!state.lyrics.length) {
      wrap.innerHTML = `<p class="lyrics-empty">暂无歌词</p>`;
      return;
    }
    wrap.innerHTML = state.lyrics.map((l, i) => `<p data-li="${i}">${esc(l.text)}</p>`).join("");
    syncLyrics(audio.currentTime);
  } catch (e) {
    wrap.innerHTML = `<p class="lyrics-empty">暂无歌词</p>`;
  }
}

function syncLyrics(cur) {
  if (!state.lyrics.length) return;
  let active = 0;
  for (let i = 0; i < state.lyrics.length; i++) {
    if (cur >= state.lyrics[i].t) active = i;
    else break;
  }
  const wrap = $("#lyricsWrap");
  const lines = wrap.querySelectorAll("p");
  if (!lines.length) return;
  lines.forEach((p, i) => p.classList.toggle("active", i === active));
  const activeEl = lines[active];
  if (activeEl && wrap.scrollTop !== activeEl.offsetTop - wrap.clientHeight / 2 + 20) {
    wrap.scrollTop = activeEl.offsetTop - wrap.clientHeight / 2 + 20;
  }
}

/* ---------- 红心 ---------- */

async function toggleLike(btn) {
  const id = Number(btn.dataset.like);
  const liked = btn.classList.contains("liked");
  try {
    await api(`/api/like?id=${id}&like=${liked ? "false" : "true"}`, { method: "POST" });
    btn.classList.toggle("liked", !liked);
    if (!liked) state.likedIds.add(id);
    else state.likedIds.delete(id);
    toast(liked ? "已取消喜欢" : "已加入喜欢");
  } catch (e) {
    toast(e.message);
  }
}

/* ---------- 启动 ---------- */

(async function init() {
  try {
    await refreshStatus();
    setView(state.account.loggedIn ? "liked" : "search");
    loadRecommend();
    if (state.account.loggedIn) loadLiked();
    else loadLiked(); // 展示引导空态
  } catch (e) {
    toast(e.message);
  }
})();
