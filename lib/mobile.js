// Mobile API client for the MovieBox backend.
//
// The web backend started answering plain HTTP clients with a short
// placeholder video instead of the real streams. The Android app API
// (api6.aoneroom.com and its siblings) still serves the real files: it
// signs every request with a visitor token plus a small header set. This
// module implements that signing so any plain Node process can resolve
// streams, per-episode MP4 files and captions without a browser.
//
// Nothing here is stateful on disk: the visitor token is minted per
// process and refreshed when the backend rotates it.

import crypto from "node:crypto";

const HOSTS = [
  "https://api6.aoneroom.com",
  "https://api5.aoneroom.com",
  "https://api4.aoneroom.com",
  "https://api4sg.aoneroom.com",
  "https://api6sg.aoneroom.com",
  "https://api.inmoviebox.com",
];

const SIGN_SECRET = Buffer.from([
  0xef, 0xa8, 0x91, 0x97, 0x4e, 0xec, 0xd3, 0x14, 0x8d, 0xf6, 0x3a, 0xa6,
  0x11, 0x60, 0x2d, 0xef, 0xd1, 0x01, 0x25, 0x9b, 0xa5, 0x21, 0x02, 0x2c,
  0x57, 0xae, 0x05, 0x66, 0xbd, 0x8e,
]);
const CERT_SHA256 = "03d4b741632d136bc23e2de4c6adcdb7712f1980b619c183221801730bbd0410";
const BUILD_SALT = "oneroom";

const ANDROIDS = [
  ["9", "PQ3A.190605.03081104"],
  ["10", "QP1A.191005.007.A3"],
  ["11", "RP1A.200720.011"],
  ["12", "S1B.220414.015"],
  ["13", "TQ2A.230405.003"],
];
const DEVICES = [
  ["23078RKD5C", "Redmi"],
  ["2201117TY", "Redmi"],
  ["2201117TG", "Redmi"],
  ["22101316G", "Redmi"],
  ["21121210G", "Redmi"],
  ["M2012K11AG", "Redmi"],
  ["M2007J20CG", "Redmi"],
];
const VERSION_CODES = [50020117, 50020118, 50020119, 50020120, 50020121];

function randInt(max) { return crypto.randomInt(0, Math.max(1, max)); }
function spoofIp() { return `11.${randInt(223)}.${randInt(255)}.${randInt(255)}`; }

function makeIdentity() {
  const android = ANDROIDS[randInt(ANDROIDS.length)];
  const device = DEVICES[randInt(DEVICES.length)];
  const versionCode = VERSION_CODES[randInt(VERSION_CODES.length)];
  const net = randInt(2) ? "NETWORK_WIFI" : "NETWORK_MOBILE";
  const tz = ["Asia/Kolkata", "Asia/Tokyo", "America/New_York", "Europe/London"][randInt(4)];
  const ua = `com.community.oneroom/${versionCode} (Linux; U; Android ${android[0]}; en_US; ${device[0]}; Build/${android[1]}; Cronet/135.0.7012.3)`;
  const info = {
    package_name: "com.community.oneroom",
    version_name: "4.0.01.0813.03",
    version_code: versionCode,
    os: "android",
    os_version: android[0],
    install_ch: "ps",
    device_id: crypto.randomBytes(16).toString("hex"),
    install_store: "ps",
    gaid: crypto.randomUUID(),
    brand: device[1],
    model: device[0],
    system_language: "en",
    net,
    region: "US",
    timezone: tz,
    sp_code: "40401",
    "X-Play-Mode": "2",
  };
  return { ua, info };
}

const IDENT = makeIdentity();
const SPOOF = spoofIp();

function clientToken(ts) {
  const rev = String(ts).split("").reverse().join("");
  return `${ts},${crypto.createHash("md5").update(rev).digest("hex")}`;
}

function buildTag(ts) {
  const stamp = `${Math.floor(ts / 1000)}${String(ts % 1000).padStart(3, "0")}000${randInt(1000)}`;
  const h = crypto.createHash("md5").update(`${CERT_SHA256}${BUILD_SALT}${stamp}`).digest("hex");
  return `${stamp}.${h}`;
}

function sortedQuery(url) {
  const p = new URL(url);
  const parts = [];
  for (const [k, v] of [...p.searchParams.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    parts.push(`${k}=${v}`);
  }
  return parts.join("&");
}

function trSignature(method, url, body, ts) {
  const p = new URL(url);
  const canonUrl = p.pathname + (p.search ? `?${sortedQuery(url)}` : "");
  let bodyHash = "";
  let bodyLen = "";
  if (body != null) {
    const truncated = body.slice(0, 102400);
    bodyHash = crypto.createHash("md5").update(truncated).digest("hex");
    bodyLen = String(body.length);
  }
  const canonical = [
    method.toUpperCase(),
    "application/json",
    "application/json",
    bodyLen,
    String(ts),
    bodyHash,
    canonUrl,
  ].join("\n");
  const sig = crypto.createHmac("md5", SIGN_SECRET).update(canonical).digest("base64");
  return `${ts}|2|${sig}`;
}

function signedHeaders(method, path, body, token) {
  const ts = Date.now();
  const tag = buildTag(ts);
  const info = { ...IDENT.info, "X-Client-Build": tag };
  const h = {
    "User-Agent": IDENT.ua,
    Accept: "application/json",
    "Content-Type": "application/json",
    Connection: "keep-alive",
    "x-client-token": clientToken(ts),
    "x-tr-signature": trSignature(method, `https://x.invalid${path}`, body, ts),
    "x-client-build": tag,
    "x-client-info": JSON.stringify(info),
    "x-client-status": "0",
    "x-forwarded-for": SPOOF,
    "cloudfront-viewer-address": "0.0.0.0:443",
  };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

let token = "";
let tokenAt = 0;
let activeHost = -1;

async function rawCall(base, path, payload) {
  const body = payload != null ? JSON.stringify(payload) : null;
  const headers = signedHeaders(body != null ? "POST" : "GET", path, body, token);
  const res = await fetch(base + path, {
    method: body != null ? "POST" : "GET",
    headers,
    body: body || undefined,
    signal: AbortSignal.timeout(20000),
  });
  const xu = res.headers.get("x-user");
  if (xu) {
    try {
      const t = JSON.parse(xu).token;
      if (t) { token = t; tokenAt = Date.now(); }
    } catch {}
  }
  if (!res.ok) return { status: res.status, body: null };
  return { status: 200, body: await res.json().catch(() => null) };
}

async function login() {
  if (token && Date.now() - tokenAt < 6 * 3600 * 1000) return true;
  for (let i = 0; i < HOSTS.length; i++) {
    const base = HOSTS[(i + Math.max(activeHost, 0) + 1) % HOSTS.length];
    const r = await rawCall(base, "/wefeed-mobile-bff/user-api/visitor-login", {});
    if (r.status === 200 && r.body?.data?.token) {
      token = r.body.data.token;
      tokenAt = Date.now();
      activeHost = HOSTS.indexOf(base);
      return true;
    }
  }
  return false;
}

async function callApi(path, payload) {
  if (!(await login())) return { status: 503, body: null };
  const order = [];
  for (let i = 0; i < HOSTS.length; i++) order.push(HOSTS[(Math.max(activeHost, 0) + i) % HOSTS.length]);
  for (const base of order) {
    const r = await rawCall(base, path, payload);
    if (r.status === 200 && r.body) {
      activeHost = HOSTS.indexOf(base);
      if (r.body.code === 0 || r.body.data != null) return r;
      if (r.body.code === 441 || r.body.code === 401) {
        token = "";
        if (await login()) {
          const r2 = await rawCall(base, path, payload);
          if (r2.status === 200 && r2.body) return r2;
        }
        continue;
      }
      return r;
    }
  }
  return { status: 502, body: null };
}

/** Search the catalog. Returns the raw backend response. */
export async function mobileSearch(keyword, page = 1, perPage = 15) {
  return callApi("/wefeed-mobile-bff/subject-api/search/v2", { keyword, page, perPage, subjectType: 0 });
}

/** Subject metadata (dubs list, seasons, flags) for a subject id. */
export async function mobileGet(subjectId) {
  return callApi(`/wefeed-mobile-bff/subject-api/get?subjectId=${subjectId}`);
}

/** Season list for a TV subject. */
export async function mobileSeasonInfo(subjectId) {
  return callApi(`/wefeed-mobile-bff/subject-api/season-info?subjectId=${subjectId}`);
}

/** Adaptive streams (DASH manifests with their CDN cookie) for one
 *  subject. season/episode null fetches the movie shape. */
export async function mobilePlayInfo(subjectId, season, episode) {
  const p = season && episode
    ? `/wefeed-mobile-bff/subject-api/play-info/v2?subjectId=${subjectId}&se=${season}&ep=${episode}`
    : `/wefeed-mobile-bff/subject-api/play-info/v2?subjectId=${subjectId}`;
  return callApi(p);
}

/** One episode's MP4 files for a TV subject. */
export async function mobileResourceEpisode(subjectId, season, episode, resolution) {
  return callApi(`/wefeed-mobile-bff/subject-api/resource/v2?subjectId=${subjectId}&page=1&perPage=20&all=0&startPosition=${episode}&endPosition=${episode}&pagerMode=2&resolution=${resolution}&se=${season}&epFrom=${episode}&epTo=${episode}&isVip=true`);
}

/** MP4 files for a movie subject (one quality per resolution). */
export async function mobileResourceMovie(subjectId, resolution) {
  return callApi(`/wefeed-mobile-bff/subject-api/resource?subjectId=${subjectId}&page=1&perPage=20&resolution=${resolution}`);
}

/** Caption list (.srt urls) keyed by a stream or resource id. */
export async function mobileCaptions(subjectId, resourceId) {
  return callApi(`/wefeed-mobile-bff/subject-api/get-ext-captions?subjectId=${subjectId}&resourceId=${resourceId}`);
}

/* The web catalog's detailPath ends with the REVERSED base62 of the subject
 * id ("demon-slayer-kimetsu-no-yaiba-OpOlWPwnoj4" - the suffix reversed and
 * decoded IS the id). Any slug with the right suffix opens the same subject
 * page, so a subject found through the mobile search can address every web
 * lane (details, matrix, subtitles) directly. */
const B62_DIGITS = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
export function sidToDetailPath(sid, title) {
  let n = 0n;
  try { n = BigInt(String(sid)); } catch { return ""; }
  if (n <= 0n) return "";
  let b62 = "";
  while (n > 0n) {
    b62 = B62_DIGITS[Number(n % 62n)] + b62;
    n /= 62n;
  }
  const suffix = b62.split("").reverse().join("");
  const slug = String(title || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "s";
  return `${slug}-${suffix}`;
}

/** The upgrade-notice placeholder: a ~23s clip the CDN serves wherever a
 *  real file is missing. It must never surface as a quality row. */
export function isNoticeUrl(u) {
  const l = String(u || "").toLowerCase();
  return l.includes("macdn.aoneroom.com") && l.includes("/other/");
}

/** MP4 files for one episode (or a whole movie): the resource lane answers
 *  one quality per resolution probe; collect the distinct ones, best
 *  first. Each row carries the resource entry id as videoId (the caption
 *  list is keyed by it). */
export async function resourceQualitiesFor(subjectId, isTv, season, episode) {
  const found = new Map();
  for (const res of [360, 480, 1080]) {
    try {
      const r = isTv
        ? await mobileResourceEpisode(subjectId, season, episode, res)
        : await mobileResourceMovie(subjectId, res);
      const list = (r.body && r.body.data && r.body.data.list) || [];
      for (const x of list) {
        const link = String(x.resourceLink || "");
        if (!link || isNoticeUrl(link)) continue;
        const resolution = parseInt(x.resolution || 0, 10) || res;
        if (found.has(resolution)) continue;
        found.set(resolution, {
          resolution,
          size_mb: Math.round(Number(x.size || 0) / 1e6 * 100) / 100,
          duration_sec: x.duration || 0,
          codec: x.codecName || "h265",
          url: link,
          vipLocked: !!x.vipLocked,
          videoId: String(x.resourceId || ""),
          signCookie: "",
        });
      }
    } catch {}
  }
  return [...found.values()].sort((a, b) => b.resolution - a.resolution);
}

/** Adaptive (DASH) stream rows for one subject, placeholder filtered. */
export function dashQualities(streams) {
  const out = [];
  for (const s of streams || []) {
    const url = String(s.url || "");
    if (!url || isNoticeUrl(url)) continue;
    out.push({
      resolution: parseInt(String(s.resolutions || "").split(",")[0], 10) || 0,
      size_mb: Math.round(Number(s.size || 0) / 1e6 * 100) / 100,
      duration_sec: s.duration || 0,
      codec: s.codecName || "h265",
      url,
      vipLocked: !!s.vipLocked,
      signCookie: s.signCookie || "",
      videoId: String(s.id || ""),
    });
  }
  return out;
}
