// Subtitles core: GET /api/subtitles?id=<detailPath>&season=1&episode=1
// Subtitle files for a movie or TV episode, one per language. For movies omit
// season/episode. `id` is the detailPath returned by /api/search or
// /api/trending.
//
// Flow: resolve a resource or stream id through the mobile API (the web
// play endpoint answers plain clients with a placeholder), then call the
// caption list. Each caption's `url` points at a .srt file on
// cacdn.hakunaymatata.com - a plain signed link that works from any HTTP
// client without special headers.

import { API, SITE, commonHeaders, fetchJson } from "./upstream.js";
import { isCam } from "./cam.js";
import { resourceQualitiesFor, mobilePlayInfo, mobileCaptions } from "./mobile.js";

/** Entry point. params: { id, season, episode } -> { status, body }. */
export async function run(params) {
  const detailPath = String(params.id || params.detailPath || "").trim();

  if (!detailPath) {
    return {
      status: 400,
      body: { error: "Missing id parameter. Example: /api/subtitles?id=lucifer-UQASHYbVPB2&season=1&episode=1" },
    };
  }

  // 1. Resolve the subject (movie vs tv decides the se/ep sent upstream).
  const detailResp = await fetchJson(
    `${API}/wefeed-h5api-bff/detail?detailPath=${encodeURIComponent(detailPath)}`,
    commonHeaders()
  );
  if (!detailResp.ok || !detailResp.data) {
    return { status: 502, body: { error: "Failed to fetch detail", detailPath, status: detailResp.status } };
  }
  const subject = detailResp.data?.data?.subject;
  if (!subject) {
    return { status: 404, body: { error: "Subject not found", detailPath } };
  }

  const isTv = subject.subjectType === 2;
  const season = isTv ? Math.max(parseInt(params.season) || 1, 1) : 0;
  const episode = isTv ? Math.max(parseInt(params.episode) || 1, 1) : 0;
  const subjectId = String(subject.subjectId);
  const title = subject.title || "";

  // 2. Resolve an id the caption list accepts: the episode's own resource
  // entry first, the play info stream id as fallback.
  let videoId = "";
  let streamSource = "";

  const files = await resourceQualitiesFor(subjectId, isTv, season || 0, episode || 0);
  const withRid = files.find((f) => f.videoId);
  if (withRid) {
    videoId = withRid.videoId;
    streamSource = "resource";
  }
  if (!videoId) {
    const pi = await mobilePlayInfo(subjectId, isTv ? season : null, isTv ? episode : null);
    const streams = (pi.body && pi.body.data && pi.body.data.streams) || [];
    if (streams.length) {
      videoId = String(streams[0].id || "");
      streamSource = "play";
    }
  }

  if (!videoId) {
    return {
      status: 404,
      body: {
        error: "No playable video id found. The play endpoint may be rate-limited; retry in 2-3 minutes.",
        detailPath,
        season,
        episode,
        title,
      },
    };
  }

  // 3. Fetch the caption list for that id through the mobile API.
  const capResp = await mobileCaptions(subjectId, videoId);
  const rawCaps = (capResp.body && capResp.body.data && capResp.body.data.extCaptions) || [];
  const captions = rawCaps.map((c) => ({
    id: String(c.id || ""),
    lan: c.lan || "",
    lanName: c.lanName || "",
    url: c.url || "",
    size: parseInt(c.size || 0),
    delay: c.delay || 0,
  })).filter((c) => c.url);

  return {
    status: 200,
    body: {
      detailPath,
      subjectId,
      title,
      isCam: isCam(title),
      type: isTv ? "tv" : "movie",
      season,
      episode,
      videoId,
      streamSource,
      captionCount: captions.length,
      captions,
    },
  };
}
