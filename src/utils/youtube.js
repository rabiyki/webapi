const { ax } = require("./http");
const { JERRY_HEADERS } = require("../config");
const CryptoJS = require("crypto-js");
const { createHash } = require("crypto");

// ━━━━━━━━━━━━━━━━━━━━━━━━━━
// FAST YOUTUBE SEARCH
// Races yt-search against a second
// source, and caches repeat queries
// so the same song returns instantly
// ━━━━━━━━━━━━━━━━━━━━━━━━━━

const searchCache = new Map();
const searchInflight = new Map(); // key -> Promise (requests in progress)
const SEARCH_CACHE_TTL = 20 * 60 * 1000;

function normalizeVideo(v) {
  return {
    title: v.title,
    url: v.url,
    videoId: v.videoId,
    duration: v.duration || v.timestamp,
    views: v.views,
    uploaded: v.uploaded || v.ago,
    thumbnail: v.thumbnail,
    author: { name: v.author?.name }
  };
}

async function searchViaDanzy(query) {
  const { data } = await ax.get(
    `https://api.danzy.web.id/api/search/yts?q=${encodeURIComponent(query)}`,
    { timeout: 8000 }
  );
  const v = data?.result?.[0];
  if (!data?.status || !v) throw new Error("no result");
  return normalizeVideo(v);
}

async function searchViaRabbit(query) {
  const { data } = await ax.get(
    `https://rabbitapi.nett.to/search/youtube?q=${encodeURIComponent(query)}&limit=1`,
    { timeout: 8000 }
  );
  const v = data?.result?.[0];
  if (!v) throw new Error("no result");
  return normalizeVideo(v);
}

// Direct YouTube scrape — no middleman API at all,
// parses ytInitialData straight off the results page
async function searchViaDirect(query) {
  const { data } = await ax.get("https://www.youtube.com/results", {
    params: { search_query: query },
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    },
    timeout: 8000
  });

  const match = data.match(/var ytInitialData = (.*?);<\/script>/s);
  if (!match) throw new Error("parse failed");

  const ytInitialData = JSON.parse(match[1]);
  const contents = ytInitialData.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents;
  if (!contents) throw new Error("no contents");

  const section = contents.find(c => c.itemSectionRenderer)?.itemSectionRenderer?.contents;
  if (!section) throw new Error("no section");

  const first = section.find(i => i.videoRenderer && i.videoRenderer.lengthText);
  if (!first) throw new Error("no result");

  const v = first.videoRenderer;

  return {
    title: v.title?.runs?.[0]?.text || "No Title",
    url: `https://youtu.be/${v.videoId}`,
    videoId: v.videoId,
    duration: v.lengthText?.simpleText || null,
    views: v.viewCountText?.simpleText || null,
    uploaded: v.publishedTimeText?.simpleText || null,
    thumbnail: v.thumbnail?.thumbnails?.slice(-1)[0]?.url || null,
    author: { name: null }
  };
}

async function fastYoutubeSearch(query) {
  const key = query.trim().toLowerCase();
  const cached = searchCache.get(key);
  if (cached && Date.now() - cached.time < SEARCH_CACHE_TTL) {
    return cached.video;
  }

  // Same query already being searched right now -> share that one lookup
  if (searchInflight.has(key)) return searchInflight.get(key);

  const p = Promise.any([
    searchViaDanzy(query),
    searchViaRabbit(query),
    searchViaDirect(query)
  ])
    .then(video => {
      searchCache.set(key, { video, time: Date.now() });
      return video;
    })
    .finally(() => searchInflight.delete(key));

  searchInflight.set(key, p);
  return p;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━
// SONG BACKENDS
//
// Order: Saif v3 -> Saif -> Nayan (one by one), then David,
// Savetube, Jerexd and Y2Down raced together via Promise.any()
// — whichever responds successfully FIRST is used.
//
// Jerry is kept as the FINAL fallback, only called if
// every single one of the raced backends fails.
//
// Both /api/song and /api/play call getSongResult() so
// any backend added here automatically applies to both.
// ━━━━━━━━━━━━━━━━━━━━━━━━━━

// --- Saif API (Heroku) ---
// The Heroku app link changes from time to time, so the live base URL is
// read from a GitHub raw file (cached 10 min). The last known base is the
// fallback if that file is unreachable or its link doesn't work.
// API keys: edit SAIF_DEFAULT_KEYS below, or set SAIF_API_KEYS="key1,key2" in the env.
// They are rotated round-robin; a key that hits its limit is skipped for
// 30 minutes and the next key is tried automatically.
const SAIF_BASE_JSON =
  "https://raw.githubusercontent.com/iTx-Sarkar/iTx-Sarkar/refs/heads/main/base.json";
const SAIF_FALLBACK_BASE = "https://saif-apis-ce176759cbda.herokuapp.com";
// Built-in keys (used when SAIF_API_KEYS env is not set). Add more here.
const SAIF_DEFAULT_KEYS = [
  "sk-46da4318dea078175b422817",
  "freekey"
];
const SAIF_KEYS = (process.env.SAIF_API_KEYS || SAIF_DEFAULT_KEYS.join(","))
  .split(",")
  .map(k => k.trim())
  .filter(Boolean);
const SAIF_BASE_TTL = 10 * 60 * 1000;
const SAIF_KEY_COOLDOWN = 30 * 60 * 1000;

let saifBaseCache = { bases: [], time: 0 };
const saifKeyBadUntil = new Map();
let saifKeyIdx = 0;

async function getSaifBases() {
  if (saifBaseCache.bases.length && Date.now() - saifBaseCache.time < SAIF_BASE_TTL) {
    return saifBaseCache.bases;
  }

  let found = [];
  try {
    const { data } = await ax.get(SAIF_BASE_JSON, {
      timeout: 5000,
      responseType: "text",
      transformResponse: [r => r],
      headers: { "Cache-Control": "no-cache" }
    });
    // The file isn't strict JSON, so just pull every URL out of the text
    found = (String(data).match(/https?:\/\/[^\s"',}\]]+/g) || []).map(u =>
      u.replace(/\/+$/, "")
    );
  } catch (_) {}

  const bases = [...new Set([...found, SAIF_FALLBACK_BASE])];
  // If the GitHub file couldn't be read, retry it again after ~1 min
  const time = found.length ? Date.now() : Date.now() - SAIF_BASE_TTL + 60 * 1000;
  saifBaseCache = { bases, time };
  return bases;
}

function saifKeyOrder(start) {
  const n = SAIF_KEYS.length;

  const order = [];
  for (let i = 0; i < n; i++) order.push(SAIF_KEYS[(start + i) % n]);

  const now = Date.now();
  const live = order.filter(k => (saifKeyBadUntil.get(k) || 0) < now);
  return live.length ? live : order; // all cooling down -> try anyway
}

function isSaifKeyProblem(e) {
  if (e?.keyProblem) return true;
  const st = e?.response?.status;
  if (st === 401 || st === 403 || st === 429) return true;
  let body = "";
  try { body = JSON.stringify(e?.response?.data || ""); } catch (_) {}
  return /limit|quota|api.?key/i.test(body);
}

function fmtDuration(sec) {
  if (typeof sec !== "number") return sec || null;
  const m = Math.floor(sec / 60);
  const r = Math.floor(sec % 60);
  return `${m}:${String(r).padStart(2, "0")}`;
}

async function fetchSaif(endpoint, url, source) {
  const bases = await getSaifBases();
  let lastErr = new Error("saif source unavailable");

  // rotate which key goes first, once per call (spreads the daily limit)
  const start = saifKeyIdx;
  saifKeyIdx = (saifKeyIdx + 1) % SAIF_KEYS.length;

  for (const base of bases) {
    for (const key of saifKeyOrder(start)) {
      try {
        const { data } = await ax.get(`${base}/api/download/${endpoint}`, {
          params: { key, url, type: "mp3", quality: "128" },
          headers: { "x-api-key": key, Accept: "application/json" },
          timeout: 20000
        });

        const d = data?.data;
        if (!data?.success || !d?.downloadUrl) {
          const err = new Error(data?.message || data?.error || "saif source unavailable");
          err.keyProblem = /limit|quota|key/i.test(err.message);
          throw err;
        }

        return {
          title: d.title,
          duration: fmtDuration(d.duration),
          quality: d.quality || null,
          thumbnail: d.thumbnail || null,
          downloadUrl: d.downloadUrl,
          source
        };
      } catch (e) {
        lastErr = e;
        if (isSaifKeyProblem(e)) {
          // limit / bad key -> cool this key down, try the next key
          saifKeyBadUntil.set(key, Date.now() + SAIF_KEY_COOLDOWN);
          continue;
        }
        break; // base/network problem -> try the next base URL
      }
    }
  }

  throw lastErr;
}

const fetchSongSaifV3 = url => fetchSaif("youtubev3", url, "saif-v3");
const fetchSongSaif = url => fetchSaif("youtube", url, "saif");

// --- Nayan (nayan-video-downloader.vercel.app) --- tried after the two Saif APIs
async function fetchSongNayan(url) {
  const { data: res } = await ax.get(
    "https://nayan-video-downloader.vercel.app/ytdown",
    {
      params: { url },
      headers: { Accept: "application/json" },
      timeout: 15000
    }
  );

  if (!res?.status || !res?.data?.audio) {
    throw new Error("nayan source unavailable");
  }

  const s = res.data;

  return {
    title: s.title,
    duration: s.duration || null,
    quality: s.quality || null,
    thumbnail: s.thumbnail || null,
    downloadUrl: s.audio,
    source: "nayan"
  };
}

async function fetchSongDavid(url) {
  const { data } = await ax.get(
    `https://apis.davidcyril.name.ng/download/savetube?url=${encodeURIComponent(url)}&format=mp3`,
    { timeout: 10000 }
  );

  if (!data?.success || !data?.data?.download_url) {
    throw new Error("source unavailable");
  }

  return {
    title: data.data.title,
    duration: data.data.duration,
    quality: data.data.quality,
    thumbnail: data.data.cover,
    downloadUrl: data.data.download_url,
    source: "david"
  };
}

// --- Savetube (media.savetube.vip) ---
const SAVETUBE_KEY = "C5D58EF67A7584E4A29F6C35BBC4EB12";

function savetubeDecrypt(base64) {
  const raw = Buffer.from(base64, "base64");
  const iv = raw.slice(0, 16);
  const encrypted = raw.slice(16);
  const key = CryptoJS.enc.Hex.parse(SAVETUBE_KEY);
  const decrypted = CryptoJS.AES.decrypt(
    { ciphertext: CryptoJS.lib.WordArray.create(encrypted) },
    key,
    {
      iv: CryptoJS.lib.WordArray.create(iv),
      mode: CryptoJS.mode.CBC,
      padding: CryptoJS.pad.Pkcs7
    }
  );
  return JSON.parse(decrypted.toString(CryptoJS.enc.Utf8));
}

async function fetchSongSavetube(url) {
  const { data: cdnData } = await ax.get(
    "https://media.savetube.vip/api/random-cdn",
    { timeout: 8000 }
  );
  const cdn = cdnData?.cdn;
  if (!cdn) throw new Error("no savetube cdn");

  const { data: infoRes } = await ax.post(
    `https://${cdn}/v2/info`,
    { url },
    { timeout: 10000 }
  );
  if (!infoRes?.status) throw new Error(infoRes?.message || "savetube info failed");

  const info = savetubeDecrypt(infoRes.data);

  const { data: dlRes } = await ax.post(
    `https://${cdn}/download`,
    { downloadType: "audio", quality: "128", key: info.key },
    { timeout: 10000 }
  );

  const downloadUrl = dlRes?.data?.downloadUrl;
  if (!downloadUrl) throw new Error("no savetube download url");

  return {
    title: info.title,
    duration: info.durationLabel,
    quality: "128kbps",
    thumbnail: info.thumbnail,
    downloadUrl,
    source: "savetube"
  };
}

// --- Jerexd (api.jerexd.my.id) ---
const JEREXD_API_KEY = "jere_xMwutZzgpBcl";

async function fetchSongJerexd(url) {
  const { data } = await ax.get(
    `https://api.jerexd.my.id/api/downloader/youtube?apikey=${JEREXD_API_KEY}&url=${encodeURIComponent(url)}&format=mp3`,
    { timeout: 12000 }
  );

  if (!data?.status || !data?.result?.download) {
    throw new Error("jerexd source unavailable");
  }

  return {
    title: data.result.title,
    duration: null,
    quality: null,
    thumbnail: null,
    downloadUrl: data.result.download,
    source: "jerexd"
  };
}

// --- Y2Down (y2down.cc / p.savenow.to) ---
// Flow: scrape API key -> PoW challenge -> solve -> verify (token)
//       -> start download -> poll progress until a URL is ready
const Y2_UA =
  "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Mobile Safari/537.36";

const Y2_HEADERS = {
  accept: "*/*",
  "accept-language": "en-US,en;q=0.9",
  origin: "https://y2down.cc",
  referer: "https://y2down.cc/",
  "sec-ch-ua": '"Chromium";v="139", "Not;A=Brand";v="99"',
  "sec-ch-ua-mobile": "?1",
  "sec-ch-ua-platform": '"Android"',
  "user-agent": Y2_UA
};

const Y2_KEY_TTL = 30 * 60 * 1000;
let y2KeyCache = { key: null, time: 0 };

async function y2GetApiKey() {
  if (y2KeyCache.key && Date.now() - y2KeyCache.time < Y2_KEY_TTL) {
    return y2KeyCache.key;
  }
  const { data } = await ax.get("https://y2down.cc/js/shared/savenow-api.js", {
    headers: { "user-agent": Y2_UA, referer: "https://y2down.cc/" },
    timeout: 8000
  });
  const m = String(data).match(/DEFAULT_API_KEY\s*=\s*["']([a-zA-Z0-9]+)["']/);
  if (!m) throw new Error("y2down api key not found");
  y2KeyCache = { key: m[1], time: Date.now() };
  return m[1];
}

// sha256(salt + ":" + nonce) must start with `difficulty` zeros.
// Yields to the event loop regularly so it never blocks other requests.
async function y2SolvePoW(salt, difficulty, ctrl) {
  const d = Number(difficulty);
  const prefix = "0".repeat(d);
  let nonce = 0;
  const startedAt = Date.now();

  while (true) {
    const hex = createHash("sha256").update(`${salt}:${nonce}`).digest("hex");
    if (hex.startsWith(prefix)) return nonce;
    nonce++;
    if (nonce % 5000 === 0) {
      if (ctrl?.cancelled) throw new Error("cancelled");
      if (Date.now() - startedAt > 15000) throw new Error("y2down pow timeout");
      await new Promise(r => setImmediate(r));
    }
  }
}

async function fetchSongY2Down(url, ctrl) {
  const apiKey = await y2GetApiKey();

  // 1. challenge
  const { data: ch } = await ax.get("https://p.savenow.to/api/pow/challenge", {
    headers: Y2_HEADERS,
    timeout: 8000
  });
  if (!ch?.salt) throw new Error("y2down challenge failed");

  // 2. solve
  const nonce = await y2SolvePoW(ch.salt, ch.difficulty, ctrl);

  // 3. verify -> bearer token
  const { data: ver } = await ax.post(
    "https://p.savenow.to/api/pow/verify",
    {
      salt: ch.salt,
      difficulty: ch.difficulty,
      expires_at: ch.expires_at,
      signature: ch.signature,
      nonce
    },
    {
      headers: { ...Y2_HEADERS, "content-type": "application/json", accept: "application/json" },
      timeout: 8000
    }
  );
  if (!ver?.success || !ver?.token) throw new Error("y2down verify failed");

  const authHeaders = { ...Y2_HEADERS, authorization: `Bearer ${ver.token}` };

  // 4. start download job
  const { data: job } = await ax.get(
    `https://p.savenow.to/api/v2/download?format=mp3&url=${encodeURIComponent(url)}&apikey=${apiKey}`,
    { headers: authHeaders, timeout: 10000 }
  );

  // Some responses may already contain the final link
  const direct = job?.url || job?.download_url;
  const progressId = job?.id || job?.progress_id || job?.stream_id || job?.download_id;
  if (direct) {
    return {
      title: job.title || null,
      duration: job.duration || null,
      quality: "128kbps",
      thumbnail: job.thumbnail || job.cover || null,
      downloadUrl: direct,
      source: "y2down"
    };
  }
  if (!progressId) throw new Error("y2down progress id missing");

  // 5. poll progress
  for (let i = 0; i < 25; i++) {
    if (ctrl?.cancelled) throw new Error("cancelled");
    await new Promise(r => setTimeout(r, 1500));

    const { data: d } = await ax.get(
      `https://p.savenow.to/api/progress?id=${progressId}`,
      { headers: authHeaders, timeout: 8000 }
    );

    const status = d?.status || d?.state;
    if (status === "error" || status === "failed") {
      throw new Error("y2down job failed");
    }

    const dl = d?.url || d?.download_url;
    if (dl) {
      return {
        title: d.title || job?.title || null,
        duration: d.duration || job?.duration || null,
        quality: "128kbps",
        thumbnail: d.thumbnail || d.cover || job?.thumbnail || null,
        downloadUrl: dl,
        source: "y2down"
      };
    }
  }

  throw new Error("y2down timeout");
}

async function fetchSongJerry(url) {
  const { data } = await ax.get(
    `https://jerrycoder.oggyapi.workers.dev/down/ytmp3?url=${encodeURIComponent(url)}`,
    { timeout: 15000, headers: JERRY_HEADERS }
  );

  if (data?.status !== "success" || !data?.url) {
    throw new Error("jerry source unavailable");
  }

  return {
    title: data.title,
    duration: data.duration,
    quality: data.quality,
    thumbnail: null,
    downloadUrl: data.url,
    source: "jerry"
  };
}

// Saif v3, Saif and Nayan are tried first, one after another.
// If all fail, David, Savetube, Jerexd and Y2Down race together —
// first successful response wins. Jerry is the last-resort
// fallback, only tried if all of those fail.
// `ctrl.cancelled` lets the slower Y2Down job stop polling
// as soon as another backend has already won.
async function resolveSong(videoUrl) {
  // Saif v3 -> Saif -> Nayan, one by one; on any error fall through
  for (const fn of [fetchSongSaifV3, fetchSongSaif, fetchSongNayan]) {
    try {
      return await fn(videoUrl);
    } catch (_) {}
  }

  const ctrl = { cancelled: false };

  try {
    return await Promise.any([
      fetchSongDavid(videoUrl),
      fetchSongSavetube(videoUrl),
      fetchSongJerexd(videoUrl),
      fetchSongY2Down(videoUrl, ctrl)
    ]);
  } catch (_) {
  } finally {
    ctrl.cancelled = true;
  }

  try {
    return await fetchSongJerry(videoUrl);
  } catch (_) {}

  throw new Error("all sources failed");
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━
// REQUEST DEDUP
// If the same song is requested 2-3 times at the same moment,
// only ONE real run of the backends happens; every caller
// gets that same result. The entry is removed as soon as the
// run finishes (success or fail), so later requests start fresh.
// ━━━━━━━━━━━━━━━━━━━━━━━━━━

const songInflight = new Map(); // key -> Promise (requests in progress)

function extractVideoId(u) {
  try {
    const x = new URL(u);
    const h = x.hostname.replace(/^www\.|^m\./, "");
    if (h === "youtu.be") return x.pathname.split("/")[1] || null;
    if (h.endsWith("youtube.com")) {
      if (x.searchParams.get("v")) return x.searchParams.get("v");
      const m = x.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{6,})/);
      if (m) return m[1];
    }
  } catch (_) {}
  return null;
}

function getSongResult(videoUrl) {
  // youtu.be/x?si=... and youtube.com/watch?v=x count as the same song
  const id = extractVideoId(videoUrl);
  const key = id ? `id:${id}` : `url:${String(videoUrl).trim()}`;

  if (songInflight.has(key)) return songInflight.get(key);

  const p = resolveSong(videoUrl).finally(() => songInflight.delete(key));
  songInflight.set(key, p);
  return p;
}

module.exports = {
  fastYoutubeSearch,
  getSongResult,
  fetchSongSaifV3,
  fetchSongSaif,
  fetchSongNayan,
  fetchSongDavid,
  fetchSongSavetube,
  fetchSongJerexd,
  fetchSongY2Down,
  fetchSongJerry
};
