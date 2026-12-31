// Links core: the shared engine behind /api/movie and /api/tv.
// Direct MP4 URLs for every quality (360P..1080P, and 2160P where uploaded)
// of a movie or a TV episode.
//
// Upstream strategy: the web play lane first (it answers the full free
// quality set, see lib/webplay.js), then the mobile API resource lane
// (real MP4 files, one per resolution), then /subject/play and
// /subject/download on the web backend as fallbacks.
//
// The returned URLs are signed CDN links that expire after a few hours - fetch
// them fresh when needed instead of storing them. The resource CDN serves
// its files to the Android app user agent; fetch them with that UA (see
// lib/mobile.js) or through a proxy that sets it.

import { API, SITE, commonHeaders, fetchJson } from "./upstream.js";
import { isCam, camMarker, downloadFilename } from "./cam.js";
import { resourceQualitiesFor, dashQualities, mobilePlayInfo } from "./mobile.js";
import { webPlayStreams } from "./webplay.js";

/** Fetch the subject + season info for a detailPath (or an error marker). */
async function fetchSubject(detailPath) {
  const resp = await fetchJson(
    `${API}/wefeed-h5api-bff/detail?detailPath=${encodeURIComponent(detailPath)}`,
    commonHeaders()
  );
  if (!resp.ok || !resp.data) {
    return { errorStatus: resp.status || 502 };
  }
  const subject = resp.data?.data?.subject;
  if (!subject) return { notFound: true };
  return { subject, resource: resp.data.data.resource || {} };
}

function normalizeQualities(streams) {
  return streams.map((s) => ({
    resolution: parseInt(s.resolutions || s.resolution || 0),
    size_mb: Math.round(parseInt(s.size || 0) / 1e6 * 100) / 100,
    duration_sec: s.duration || 0,
    codec: s.codecName || "h264",
    vipLocked: s.vipLocked || false,
    url: s.url || "",
  }));
}

/** Generic entry point. params: { id, season, episode } -> { status, body }.
 *  The subject's own type decides movie vs episode routing. */
export async function run(params) {
  const detailPath = String(params.id || params.detailPath || "").trim();

  if (!detailPath) {
    return {
      status: 400,
      body: { error: "Missing id parameter. Example: /api/links?id=oppenheimer-Akh5Nrwl7o" },
    };
  }

  const sub = await fetchSubject(detailPath);
  if (sub.errorStatus) {
    return { status: sub.errorStatus, body: { error: `Upstream returned ${sub.errorStatus}`, detailPath } };
  }
  if (sub.notFound) {
    return { status: 404, body: { error: "Subject not found", detailPath } };
  }

  const subject = sub.subject;
  const isTv = subject.subjectType === 2;
  const season = isTv ? Math.max(parseInt(params.season) || 1, 1) : 0;
  const episode = isTv ? Math.max(parseInt(params.episode) || 1, 1) : 0;

  /* web play lane first: the unlocked request shape answers every quality
   * free (1080P and 2160P included, no vipLocked rows) */
  let qualities = await webPlayStreams(String(subject.subjectId), detailPath, isTv ? season : 0, isTv ? episode : 0);
  let source = "webplay";

  if (qualities.length === 0) {
    /* mobile resource lane: direct MP4 files per resolution */
    qualities = await resourceQualitiesFor(String(subject.subjectId), isTv, season || 0, episode || 0);
    source = "resource";
  }

  if (qualities.length === 0) {
    const playReferer = `${SITE}/play/${detailPath}`;
    const playResp = await fetchJson(
      `${API}/wefeed-h5api-bff/subject/play?subjectId=${subject.subjectId}&se=${season}&ep=${episode}&detailPath=${encodeURIComponent(detailPath)}`,
      commonHeaders(playReferer)
    );

    let streams = playResp.data?.data?.streams || [];
    source = "play";

    if (streams.length === 0) {
      const dlResp = await fetchJson(
        `${SITE}/wefeed-h5api-bff/subject/download?subjectId=${subject.subjectId}&se=${season}&ep=${episode}&detailPath=${encodeURIComponent(detailPath)}`,
        commonHeaders(playReferer)
      );
      streams = (dlResp.data?.data?.downloads || []).map((d) => ({
        ...d,
        resolutions: String(d.resolution),
      }));
      source = "download";
    }
    qualities = normalizeQualities(streams);
  }
  // Instant-download filename per quality: keeps the title (and any CAM
  // marker) verbatim, e.g. "Forgotten Island[CAM] 1080P.mp4".
  const tvOpts = isTv ? { season, episode } : {};
  qualities.forEach((q) => {
    q.filename = downloadFilename(subject.title, q.resolution, tvOpts);
  });

  const body = {
    title: subject.title || "",
    isCam: isCam(subject.title),
    camMarker: camMarker(subject.title),
    subjectId: String(subject.subjectId || ""),
    detailPath,
    type: isTv ? "tv" : "movie",
    watch_url: `${SITE}/play/${detailPath}`,
    source,
    qualities,
    best_free: qualities
      .filter((q) => q.url && !q.vipLocked)
      .sort((a, b) => b.resolution - a.resolution)[0] || null,
  };

  if (isTv) {
    body.season = season;
    body.episode = episode;
    body.available_seasons = (sub.resource.seasons || []).map((s) => ({
      season: s.se,
      maxEp: s.maxEp,
      resolutions: (s.resolutions || []).map((r) => r.resolution),
    }));
  }

  return { status: 200, body };
}

/** /api/movie entry: same resolution, but rejects TV subjects so the split
 *  between the two endpoints stays obvious to API consumers. */
export async function runMovie(params) {
  const r = await run(params);
  if (r.status === 200 && r.body.type !== "movie") {
    return {
      status: 400,
      body: {
        error: `This subject is a ${r.body.type}. Use /api/tv with season and episode instead.`,
        detailPath: r.body.detailPath,
      },
    };
  }
  return r;
}

/** /api/tv entry: same resolution, but rejects movie subjects. */
export async function runTv(params) {
  const r = await run(params);
  if (r.status === 200 && r.body.type !== "tv") {
    return {
      status: 400,
      body: {
        error: `This subject is a ${r.body.type}. Use /api/movie instead.`,
        detailPath: r.body.detailPath,
      },
    };
  }
  return r;
}
