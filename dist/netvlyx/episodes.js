// @vega-provider netvlyx
// @vega-version 1.0.3
"use strict";

var TMDB_PROXY = "https://netvlyx.pages.dev/api/tmdb";
var STREAMRIP = "https://streamrip.fun";
var IMG_W500 = "https://image.tmdb.org/t/p/w500";
var INTRODB_API = "https://api.theintrodb.org/v2/media";

function parseSeasonUrl(rawUrl) {
  var m = String(rawUrl || "").match(/\/tv\/(\d+)/i);
  var tmdbId = m ? m[1] : "";
  var season = "1";
  var imdbId = "";
  try {
    var u = new URL(String(rawUrl || ""), "https://netvlyx.pages.dev");
    if (u.searchParams.get("season")) season = u.searchParams.get("season");
    if (u.searchParams.get("imdb")) imdbId = u.searchParams.get("imdb");
    if (!tmdbId && u.searchParams.get("tmdb")) tmdbId = u.searchParams.get("tmdb");
  } catch (_) {}
  if (!tmdbId) throw new Error("Missing TMDB series ID in season link.");
  return { tmdbId: tmdbId, season: Number(season) || 1, imdbId: imdbId };
}

async function fetchSkipTimings(imdbId, tmdbId, season, episode, axios, signal) {
  try {
    var params = new URLSearchParams();
    if (imdbId) params.set("imdb_id", imdbId);
    if (tmdbId) params.set("tmdb_id", String(tmdbId));
    params.set("season", String(season));
    params.set("episode", String(episode));
    var res = await axios.get(INTRODB_API + "?" + params.toString(), {
      headers: { Accept: "application/json" },
      signal: signal,
      timeout: 1200
    });
    var data = res && res.data;
    if (!data || typeof data !== "object") return [];
    var skip = [];
    var mapCategory = function (list, label) {
      if (!Array.isArray(list)) return;
      for (var i = 0; i < list.length; i++) {
        var row = list[i];
        if (!row || typeof row.end_ms !== "number") continue;
        var startMs = typeof row.start_ms === "number" ? row.start_ms : 0;
        if (row.end_ms > startMs) {
          skip.push({
            title: label,
            from: Number((startMs / 1000).toFixed(2)),
            to: Number((row.end_ms / 1000).toFixed(2))
          });
        }
      }
    };
    mapCategory(data.intro, "Intro");
    mapCategory(data.recap, "Recap");
    mapCategory(data.credits, "Credits");
    mapCategory(data.preview, "Preview");
    return skip;
  } catch (_) {
    return [];
  }
}

exports.getEpisodes = async function ({ url, signal, providerContext }) {
  var info = parseSeasonUrl(url);
  var seasonUrl = TMDB_PROXY + "/tv/" + info.tmdbId + "/season/" + info.season;
  var res = await providerContext.axios.get(seasonUrl, {
    headers: Object.assign({}, providerContext.commonHeaders, {
      Accept: "application/json",
      Referer: "https://netvlyx.pages.dev/"
    }),
    signal: signal,
    timeout: 15000
  });
  var episodes = Array.isArray(res && res.data && res.data.episodes) ? res.data.episodes : [];
  var today = new Date().toISOString().slice(0, 10);

  var filtered = episodes.filter(function (ep) {
    if (!ep || !ep.episode_number) return false;
    if (ep.air_date && ep.air_date > today) return false;
    return true;
  });
  var list = filtered.length ? filtered : episodes.filter(function (ep) { return ep && ep.episode_number; });

  var skipEnabled = true;
  try {
    var stored = await providerContext.kvStore.get("vega_skipTimings");
    if (stored === false) skipEnabled = false;
  } catch (_) {}

  return Promise.all(
    list.map(async function (ep) {
      var epNum = Number(ep.episode_number);
      var title = "Episode " + epNum + (ep.name ? " · " + ep.name : "");
      var skip = [];
      if (skipEnabled && (info.imdbId || info.tmdbId) && list.length <= 25) {
        skip = await fetchSkipTimings(info.imdbId, info.tmdbId, info.season, epNum, providerContext.axios, signal);
      }
      var epPage = STREAMRIP + "/tv/" + info.tmdbId + "/" + info.season + "/" + epNum;
      var epMeta = encodeURIComponent(JSON.stringify({
        imdb: info.imdbId || "",
        tmdb: info.tmdbId,
        season: info.season,
        episode: epNum,
        pageUrl: epPage
      }));
      var item = {
        title: title,
        link: epPage + "#mome=" + epMeta,
        description: ep.overview || "",
        image: ep.still_path ? IMG_W500 + ep.still_path : ""
      };
      if (skip.length) item.skip = skip;
      return item;
    })
  );
};
