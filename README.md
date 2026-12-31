# Moviebox API

A small JSON API over the MovieBox streaming backend (`h5-api.aoneroom.com`)
that powers movieboxonline.net, netnaija.film and officialmoviebox.com (all
three share the same backend). It searches titles, returns metadata, and
resolves direct MP4 URLs (360P-1080P) and subtitle files.

There is no shared public instance - clone the repo and run your own:

```bash
git clone https://github.com/kelvinodgar-tech/Moviebox-API.git
cd Moviebox-API
node server.js          # http://localhost:3000
```

`server.js` is a plain Node HTTP server with zero npm dependencies (Node 18+).
The same endpoints also run as Vercel serverless functions from `api/` - see
[Deploying](#deploying).

## Stream resolution

The web backend (`h5-api.aoneroom.com`) serves plain HTTP clients a short
placeholder video (an app upgrade notice of about 23 seconds) instead of the
real streams. Three lanes are used per request, in this order:

- the **web play** lane first: the player shaped request that unlocks every
  quality free (1080P/2160P included, no vipLocked entries). The full recipe
  is in [VIP quality unlock](#vip-quality-unlock-the-web-play-lane);
  `lib/webplay.js` implements it
- the **resource** lane through the backend's mobile API
  (`api6.aoneroom.com` and siblings), which signs every request with a
  visitor token plus a small header set - no browser or headless session
  needed. `lib/mobile.js` implements the signing. It returns direct MP4
  files, one per resolution (360P/480P/1080P where uploaded), and keys the
  caption list
- the **play info** lane returns adaptive DASH manifests as a fallback for
  titles whose other lanes are empty

One header detail when you fetch a returned file yourself: the resource
CDN (`bcdn*.hakunaymatata.com/resource/...`) serves its files to the
Android app user agent and refuses requests carrying the moviebox
Referer - send the app UA and no Referer (see `lib/mobile.js` for the
exact strings). Files outside `/resource/` want the `moviebox01.com`
Referer/Origin instead.

Catalog endpoints (`/api/search`, `/api/trending`, `/api/details`) use the
web backend directly and need nothing special.

## Endpoints

| Method | Path | Returns |
|--------|------|---------|
| GET | `/api/search?q=one+piece&limit=20` | titles matching a query |
| GET | `/api/trending?limit=20` | current trending movies and shows |
| GET | `/api/details?id=<detailPath>` | full metadata: synopsis, cast, dubs, seasons |
| GET | `/api/movie?id=<detailPath>` | MP4 URLs per quality for a movie |
| GET | `/api/tv?id=<detailPath>&season=1&episode=1` | MP4 URLs per quality for an episode |
| GET | `/api/subtitles?id=<detailPath>&season=1&episode=1` | subtitle files per language |
| GET | `/api/episode-matrix?id=<detailPath>&season=1&episode=1` | every audio language + every subtitle in one call |

Every endpoint answers `GET` (plus `OPTIONS` for CORS preflight), returns
JSON, and sends `Access-Control-Allow-Origin: *`.

**CAM titles.** Some upstream titles carry an inline camcorder-quality
marker, e.g. `"Forgotten Island[CAM]"` - a cinema-screen recording. The
marker stays in every `title` the API returns, every item also carries an
`isCam: true|false` flag, and `/api/movie` + `/api/tv` add a ready-to-use
`filename` per quality that keeps the marker (`"Forgotten Island[CAM]
1080P.mp4"`) so instant downloads save the file with the marker intact.
If you build a download UI on top of this API, surface the flag (or the
marker) on the download button itself so people can tell a camcorder copy
from a proper release before they download it.

`<detailPath>` is the slug the MovieBox sites use to identify a title (e.g.
`oppenheimer-Akh5Nrwl7o`). Get one from `/api/search` or `/api/trending`, then
use it with the other endpoints. For movies, omit `season`/`episode`.

### GET /api/search?q=...&limit=20&page=1

Searches movies and TV shows by title. Results come from movieboxonline.net's
own search backend, in the site's own relevance order, MERGED with the mobile
backend's search (the `source` field says which lanes answered). The two
backends prune different titles, so a franchise that one index refuses to
return is often right there in the other. The response also carries `total`
(full hit count), `hasMore`, and `suggestions` ("try also" words). A
page-scrape fallback kicks in if the web backend is unreachable.

```bash
curl "http://localhost:3000/api/search?q=one+piece&limit=3"
```

```json
{
  "query": "one piece",
  "count": 3,
  "total": 99,
  "hasMore": true,
  "results": [
    {
      "title": "One Piece",
      "subjectId": "2190807691784770592",
      "type": "tv",
      "detailPath": "one-piece-...",
      "genre": "Animation,Adventure",
      "releaseDate": "2023-08-31",
      "cover": "https://pbcdnw.aoneroom.com/image/...",
      "imdbRating": "8.7"
    }
  ]
}
```

### GET /api/trending?limit=20

The current trending list with rich fields (cover, rating, genre, country,
description, release date). `limit` is capped at 100.

### GET /api/details?id=...

Full details for one title: synopsis, genre, release date, duration, IMDB
rating, country, cover, trailer, the cast list, and the `dubs` array.
For TV shows it also returns the `seasons` list with episode counts and
available resolutions.

Each entry in `dubs` is one of:

- `kind: "dub"` - a dubbed audio track; get its files by calling `/api/movie`
  or `/api/tv` with the dub's own `detailPath`.
- `kind: "subtitle"` - a subtitle-language variant of the same title.
- `original: true` - the original-language track.

```bash
curl "http://localhost:3000/api/details?id=lucifer-UQASHYbVPB2"
```

```json
{
  "detailPath": "lucifer-UQASHYbVPB2",
  "type": "tv",
  "title": "Lucifer S1-S6",
  "imdbRatingValue": "8.1",
  "seasonCount": 6,
  "totalEpisodes": 93,
  "seasons": [{ "season": 1, "maxEp": 13, "resolutions": [360, 480, 720, 1080] }],
  "cast": [{ "name": "Tom Ellis", "character": "Lucifer Morningstar" }],
  "dubs": [{ "lanName": "English", "lanCode": "en", "original": true, "kind": "dub" }]
}
```

### GET /api/movie?id=...

Direct MP4 URLs for every available quality of a movie. Calling it on a TV
subject returns a `400` pointing at `/api/tv`.

The endpoint tries the backend's `/play` source first (1080P included, free
but rate-limited to roughly one successful call per 2-3 minutes per IP) and
falls back to `/download` (where 1080P comes back VIP-locked). The `source`
field tells you which one answered.

```bash
curl "http://localhost:3000/api/movie?id=oppenheimer-Akh5Nrwl7o"
```

```json
{
  "title": "Oppenheimer",
  "isCam": false,
  "camMarker": null,
  "type": "movie",
  "source": "play",
  "qualities": [
    { "resolution": 1080, "size_mb": 914.9, "codec": "h264", "vipLocked": false,
      "filename": "Oppenheimer 1080P.mp4",
      "url": "https://bcdnxw.hakunaymatata.com/resource/...mp4?sign=..." }
  ],
  "best_free": { "resolution": 1080, "size_mb": 914.9,
    "filename": "Oppenheimer 1080P.mp4", "url": "..." }
}
```

For a CAM copy the same response carries the marker everywhere:
`"title": "Forgotten Island[CAM]"`, `"isCam": true`, `"camMarker": "[CAM]"`,
and `"filename": "Forgotten Island[CAM] 1080P.mp4"` per quality.

### GET /api/tv?id=...&season=1&episode=1

Direct MP4 URLs for one episode of a TV show. `season` and `episode` default
to 1; the response also carries `available_seasons` (season number, episode
count, resolutions) so you can walk a whole show. Calling it on a movie
subject returns a `400` pointing at `/api/movie`.

```bash
curl "http://localhost:3000/api/tv?id=lucifer-UQASHYbVPB2&season=1&episode=1"
```

### GET /api/subtitles?id=...&season=1&episode=1

Subtitle files for a movie or episode, one per language. Each `url` points at
a `.srt` file on `cacdn.hakunaymatata.com` - a plain signed link that works
from any HTTP client without special headers.

```bash
curl "http://localhost:3000/api/subtitles?id=lucifer-UQASHYbVPB2&season=1&episode=1"
```

```json
{
  "title": "Lucifer S1-S6",
  "season": 1,
  "episode": 1,
  "captionCount": 10,
  "captions": [
    { "lan": "en", "lanName": "English",
      "url": "https://cacdn.hakunaymatata.com/subtitle/...srt?Policy=...",
      "size": 66895 }
  ]
}
```

### GET /api/episode-matrix?id=...&season=1&episode=1

The composite endpoint for multi-language clients: the FULL language matrix
for one episode (or a whole movie, omitting `season`/`episode`) in a single
call - no fan-out over `dubs` needed.

```bash
curl "http://localhost:3000/api/episode-matrix?id=demon-slayer-kimetsu-no-yaiba-english-cK8E2dUTaC8&season=1&episode=1"
```

```json
{
  "title": "Demon Slayer: Kimetsu no Yaiba [English] S1-S5",
  "type": "tv",
  "season": 1,
  "episode": 1,
  "languageCount": 8,
  "languages": [
    { "lanName": "Original Audio", "lanCode": "ja", "original": true, "kind": "original",
      "detailPath": "demon-slayer-...-OpOlWPwnoj4",
      "qualities": [
        { "resolution": 1080, "size_mb": 486.2, "url": "https://bcdnxw.hakunaymatata.com/...mp4?sign=..." }
      ] },
    { "lanName": "English", "lanCode": "en", "original": false, "kind": "dub",
      "detailPath": "demon-slayer-...-cK8E2dUTaC8",
      "qualities": [ { "resolution": 1080, "size_mb": 486.2, "url": "..." } ] }
  ],
  "subtitleCount": 13,
  "subtitles": [
    { "lanName": "English", "lanCode": "en",
      "url": "https://cacdn.hakunaymatata.com/subtitle/...srt?Policy=...",
      "size": 21312 }
  ],
  "fetchedAt": 1761600000,
  "ttlHint": 7200
}
```

Each entry in `languages` is one dub variant with its own playable
`qualities`. `subtitles` is the AGGREGATED set: captions collected from every
variant that has streams, deduped per language (the Original Audio variant
usually carries the richest caption set while dub variants carry none). The
CDN urls stay valid for hours - `ttlHint` advertises a conservative 7200
seconds; re-resolve after that instead of storing them.

## Typical workflow

```bash
# 1. Find the title
curl "http://localhost:3000/api/search?q=oppenheimer&limit=1"
#    -> detailPath: "oppenheimer-Akh5Nrwl7o"

# 2. Metadata + cast + dubs (seasons for TV)
curl "http://localhost:3000/api/details?id=oppenheimer-Akh5Nrwl7o"

# 3. Direct MP4 URLs (movie or episode)
curl "http://localhost:3000/api/movie?id=oppenheimer-Akh5Nrwl7o"
curl "http://localhost:3000/api/tv?id=lucifer-UQASHYbVPB2&season=1&episode=1"

# 4. Subtitles
curl "http://localhost:3000/api/subtitles?id=oppenheimer-Akh5Nrwl7o"

# Or get everything in ONE call (every audio language + every subtitle)
curl "http://localhost:3000/api/episode-matrix?id=oppenheimer-Akh5Nrwl7o"
```

## VIP quality unlock (the web play lane)

The play endpoint of the web backend decides per REQUEST which quality
rows are free: the JSON answer carries `vipLocked` flags per stream plus a
`freeNum` counter, and both flip based purely on the request shape - no
account, no Bearer token. Two findings drive `lib/webplay.js`:

1. **`X-Vip-Restrict: 0` versus 1.** Sending `X-Vip-Restrict: 1` is what
   MAKES the backend mark entries vipLocked. The same title, same episode,
   same token: with `0` every entry comes back free (freeNum 999, zero
   locked rows, 1080P and 2160P included); with `1` the high resolution rows
   flip to locked.
2. **The player header set unlocks the full list.** The query must carry
   `seep=all` (and `streamSignType=1`), plus the three `x-fetch*` headers
   the web player sends - each ending with ONE non breaking space (U+00A0):

   ```js
   {
     "x-fetc-url":    "h5sec\u00a0",
     "x-fetch-thief": "everyday\u00a0",
     "x-fetch-thief1": "everyday1\u00a0",
     "X-Vip-Restrict": "0",
   }
   ```

   Without the trailing non breaking spaces the lane answers the short
   placeholder list even with `seep=all` present.

One more rule the endpoint enforces: the `Referer` must be a detail page of
the SAME `detailPath` requested in the query
(`https://moviebox01.com/detail/<detailPath>`). A referer pointing at a
different subject still returns HTTP 200 - with zero streams, so the check
is easy to miss.

`lib/webplay.js` implements the full recipe with bounded retries (a rate
limited answer is a 200 with zero streams; one spaced retry separates that
from a language with no files). The `movie` and `tv` endpoints use it as
their first lane and report `"source": "webplay"` in the answer.

## Things to know

- **Resource files need the app user agent.** The MP4 links on
  `bcdn*.hakunaymatata.com/resource/...` are signed, but the CDN serves
  them to the Android app user agent and refuses requests carrying the
  moviebox Referer (428/429). Send the app UA and no Referer - the exact
  strings are in `lib/mobile.js` and `proxy.js`. Subtitle URLs have no
  such check.
- **Non-resource CDN files want the moviebox01 origin.** Files outside
  `/resource/` (the `/bt/` pool on `bcdn*.hakunaymatata.com` and friends)
  answer the `moviebox01.com` Referer/Origin and 429 the older
  `movieboxonline.net` referer on some edges. `proxy.js` sends the right
  pair per file kind.
- **Rate limits are real.** The web `/play` backend allows ~1 successful
  call per 2-3 minutes per IP; the mobile resource lane is more generous
  but still worth pacing. On a shared host everyone shares one egress IP.
- **The web backend gates plain clients.** Stream endpoints on
  `h5-api.aoneroom.com` answer plain HTTP clients with a short placeholder
  notice video; this API resolves through the mobile API instead (see
  [Stream resolution](#stream-resolution)) so no browser is needed.
- **Signed URLs expire.** Video links live for a few hours, subtitle links
  for days. Store `detailPath` values (they are stable) and re-resolve when
  needed.
- **Not every title has every quality.** Check the `qualities` array - and
  `resolutions` per season in `/api/details`.
- **CAM copies are flagged.** A title like `"Forgotten Island[CAM]"` is a
  camcorder recording: the marker stays in `title`, `isCam` is `true`, and
  the per-quality `filename` keeps the marker for downloads.
- **1080P and 2160P**: free through the web play lane (`"source":
  "webplay"`, see [VIP quality unlock](#vip-quality-unlock-the-web-play-lane)).
  The `vipLocked` flag stays on the rows of the other lanes so clients can
  tell them apart.

## Python scraper

`tools/moviebox_scraper.py` is a standalone, dependency-free (stdlib only)
CLI scraper for the same backend - useful for bulk jobs where the request
pattern of an HTTP API gets in the way:

```bash
python3 tools/moviebox_scraper.py --movie oppenheimer-Akh5Nrwl7o
python3 tools/moviebox_scraper.py --tv lucifer-UQASHYbVPB2 --seasons 1,2 --max-episodes 5
python3 tools/moviebox_scraper.py --trending --limit 10 --delay 5
```

Use `--delay 5` (seconds between calls) for bulk scraping to stay clear of
the rate limit. Run it with `--help` for the full list of options.

## Media proxy (optional)

`proxy.js` is a standalone companion server for the referer problem: browsers
fetching the MP4 links directly get 403/429 because they cannot send the
required Referer. The proxy relays the bytes with the right headers, Range
passthrough and clean download filenames:

```bash
node proxy.js            # PORT + PROXY_PATH env or config.json

# then
curl -OJ "http://localhost:3000/dl?url=<signed-mp4-url>&name=Movie_1080P.mp4"
```

Set `PROXY_PATH` (or `config.json`'s `pathPrefix`) to a random string to move
all routes under `/<prefix>/` so scanners cannot find the proxy. `url` must
point at an allowlisted CDN host; `dp` optionally rebuilds the Referer as the
matching play page.

Deploy it on any small Node host and keep the API itself on a serverless
platform - the API only ever moves JSON, the proxy only moves media bytes.

## Project layout

```
Moviebox-API/
|-- server.js              # standalone Node server (node server.js)
|-- proxy.js               # optional standalone media proxy (node proxy.js)
|-- api/                   # Vercel serverless entry points (thin wrappers)
|-- lib/                   # endpoint logic shared by server.js and api/
|-- tools/
|   `-- moviebox_scraper.py
|-- vercel.json
`-- package.json           # no dependencies, "type": "module"
```

## Deploying

**Anywhere Node runs** (a VPS, a container host, your laptop):

```bash
node server.js             # listens on $PORT, default 3000
```

**Vercel** - the `api/` directory is already in Vercel's serverless format:

```bash
npm i -g vercel
vercel                     # follow the prompts, framework preset: Other
```

Or import the GitHub repo at <https://vercel.com/new> and click Deploy. The
API then lives at `https://<your-project>.vercel.app/api/...`.

## License

MIT. Use it however you want.
