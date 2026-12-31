// Web play lane for the MovieBox backend: the VIP quality unlock.
//
// The web player BFF endpoint /wefeed-h5api-bff/subject/play decides per
// request which quality rows are free and which are vipLocked. The answer
// carries data.vipLocked plus data.freeNum, and the decision is made from the
// REQUEST SHAPE, not from any account: the same title answers every quality
// free (freeNum 999, zero vipLocked rows, 1080P and 2160P included) when the
// request looks like the web player's own XHR, and answers a locked or short
// list otherwise. No Bearer token is needed.
//
// The request shape that unlocks the full set:
//   - the query carries seep=all and streamSignType=1
//   - X-Vip-Restrict: 0 (sending 1 is what CREATES vipLocked entries - the
//     same title flips to locked with that one header changed)
//   - the three x-fetch headers below, each ending in ONE non breaking space
//     (U+00A0) exactly as the player sends them - without the trailing space
//     the lane answers the short placeholder list
//   - Referer must be a detail page OF THE SAME detailPath that is requested
//     in the query (a referer pointing at a different subject returns HTTP
//     200 with zero streams - the referer is validated, not merely present)
//
// The lane also answers a data.dash array of adaptive manifests; only the
// direct MP4 file rows are returned here (same policy as the other lanes).

const WEB_API = "https://h5-api.aoneroom.com";
const WEB_SITE = "https://moviebox01.com";
const WEB_UA =
  "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36";

const RETRY_MS = [500, 1500, 3000];

function webPlayHeaders(detailPath) {
  return {
    Accept: "application/json",
    Referer: `${WEB_SITE}/detail/${detailPath}`,
    Origin: WEB_SITE,
    "User-Agent": WEB_UA,
    // the trailing \u00A0 is part of the value, not a typo
    "x-fetc-url": "h5sec\u00a0",
    "x-fetch-thief": "everyday\u00a0",
    "x-fetch-thief1": "everyday1\u00a0",
    "X-Vip-Restrict": "0",
  };
}

/** One web play call with bounded retries. 403/429/5xx answers and the
 *  rate limited "200 with zero streams" answer are retried a few times
 *  with spacing; a language with genuinely no files stays empty. */
async function webPlayRaw(subjectId, detailPath, se, ep, fetchImpl, timeoutMs) {
  const doFetch = fetchImpl || fetch;
  const qs = se && ep ? `se=${se}&ep=${ep}` : "";
  const url =
    `${WEB_API}/wefeed-h5api-bff/subject/play?seep=all&subjectId=${subjectId}` +
    `${qs ? `&${qs}` : ""}&detailPath=${encodeURIComponent(detailPath)}&streamSignType=1`;
  let emptyStreak = 0;
  for (let i = 0; i < RETRY_MS.length + 1; i++) {
    let res;
    try {
      res = await doFetch(url, {
        headers: webPlayHeaders(detailPath),
        signal: AbortSignal.timeout(timeoutMs || 15000),
      });
    } catch {
      res = null;
    }
    if (res && res.ok) {
      const body = await res.json().catch(() => null);
      if (body) {
        const d = body.data || body;
        const n = ((d && d.streams) || []).length + ((d && d.dash) || []).length;
        if (n === 0 && emptyStreak < 1) {
          emptyStreak++;
          await new Promise((r) => setTimeout(r, 800));
          i--;
          continue;
        }
        return { status: 200, body };
      }
    }
    if (!res || res.status === 403 || res.status === 429 || res.status >= 500) {
      if (i < RETRY_MS.length) await new Promise((r) => setTimeout(r, RETRY_MS[i]));
      continue;
    }
    return { status: res ? res.status : 502, body: null };
  }
  return { status: 502, body: null };
}

/** Quality rows from the web play lane, placeholder filtered, vipLocked
 *  rows dropped, best resolution first. Returns [] when the lane answers
 *  nothing usable. */
export async function webPlayStreams(subjectId, detailPath, se, ep, opts) {
  const o = opts || {};
  const r = await webPlayRaw(subjectId, detailPath, se && ep ? se : 0, se && ep ? ep : 0, o.fetchImpl, o.timeoutMs);
  if (r.status !== 200 || !r.body) return [];
  const d = r.body.data || r.body;
  const streams = (d && d.streams) || [];
  const out = [];
  for (const s of streams) {
    const url = String(s.url || "");
    // the upgrade notice placeholder (a ~23s clip on macdn.../other/) must
    // never surface as a quality row
    if (!url) continue;
    if (url.includes("macdn.aoneroom.com") && url.includes("/other/")) continue;
    if (s.vipLocked) continue;
    out.push({
      resolution: parseInt(String(s.resolutions || "").split(",")[0], 10) || 0,
      size_mb: Math.round(Number(s.size || 0) / 1e6 * 100) / 100,
      duration_sec: Number(s.duration) || 0,
      codec: s.codecName || "h264",
      url,
      vipLocked: false,
      videoId: String(s.id || ""),
      signCookie: "",
      source: "webplay",
    });
  }
  return out.sort((a, b) => b.resolution - a.resolution);
}
