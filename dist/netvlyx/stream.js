// @vega-provider netvlyx
// @vega-version 1.0.3
"use strict";

var PLAY4U = "https://play4u.org";
var SEVEN_MOVIES = "https://7movies.la";
var STREAMRIP = "https://streamrip.fun";
var EMBED_HEADERS = { Referer: "https://netvlyx.pages.dev/" };
var SEVEN_HEADERS = { Referer: "https://7movies.la/" };

function decodeHashMeta(rawLink) {
  var hashIdx = rawLink.indexOf("#mome=");
  if (hashIdx === -1) return { cleanUrl: rawLink, meta: {} };
  var cleanUrl = rawLink.slice(0, hashIdx);
  var meta = {};
  try {
    meta = JSON.parse(decodeURIComponent(rawLink.slice(hashIdx + 6))) || {};
  } catch (_) {}
  return { cleanUrl: cleanUrl, meta: meta };
}

function buildPlay4uStream(cleanUrl, meta) {
  if (/^https?:\/\/(?:www\.)?play4u\.org\//i.test(cleanUrl)) {
    return {
      server: "Play4u Embed",
      quality: "Auto",
      link: cleanUrl,
      type: "embed",
      headers: EMBED_HEADERS
    };
  }
  var imdb = String((meta && meta.imdb) || "").trim();
  if (!/^tt\d+$/i.test(imdb)) return null;
  var season = Number(meta.season);
  var episode = Number(meta.episode);
  var embedUrl =
    Number.isInteger(season) && season > 0 && Number.isInteger(episode) && episode > 0
      ? PLAY4U + "/series/" + imdb + "/s-" + String(season).padStart(2, "0") + "/ep-" + String(episode).padStart(2, "0")
      : PLAY4U + "/" + imdb;
  return {
    server: "Play4u Embed",
    quality: "Auto",
    link: embedUrl,
    type: "embed",
    headers: EMBED_HEADERS
  };
}

function parseStreamripPage(html, $) {
  var seen = Object.create(null);
  var items = [];
  $("a[href]").each(function (_, el) {
    var href = ($(el).attr("href") || "").trim();
    if (!href) return;
    if (href.indexOf("/get?") !== 0 && href.indexOf(STREAMRIP + "/get?") !== 0) return;
    var fullUrl = href.indexOf("http") === 0 ? href : STREAMRIP + href;
    if (seen[fullUrl]) return;
    seen[fullUrl] = true;

    var topSpans = $(el).children("span");
    var quality = topSpans.eq(0).text().replace(/\s+/g, " ").trim() || "HD";
    var details = topSpans.eq(1).children("span");
    var server = details.eq(0).text().replace(/\s+/g, " ").trim() || "Mirror";
    var second = details.eq(1).text().replace(/\s+/g, " ").trim();
    var third = details.eq(2).text().replace(/\s+/g, " ").trim();
    var languages = third ? second : (/size|\b(?:mb|gb|tb)\b/i.test(second) ? "" : second);
    items.push({ url: fullUrl, quality: quality, server: server, languages: languages });
  });
  return items;
}

function normalizePlayableUrl(url) {
  if (!url) return "";
  try {
    var u = new URL(url);
    var host = u.hostname.toLowerCase();
    // Never leak unresolved streamrip /get redirector links
    if (/(?:^|\.)streamrip\.fun$/i.test(host) && u.pathname.indexOf("/get") === 0) {
      return "";
    }
    // Rewrite Pixeldrain web page links to direct file stream endpoints
    if (/(?:^|\.)pixeldrain\.[a-z0-9-]+$/i.test(host)) {
      var m = u.pathname.match(/^\/(?:u|file)\/([A-Za-z0-9_-]+)/);
      if (m && m[1]) return u.origin + "/api/file/" + m[1] + "?download";
    }
    // Skip countdown HTML hoster landing pages that Media3 cannot play directly
    if (/(?:^|\.)(hubcloud|hubdrive)\./i.test(host) && !/\.(?:mkv|mp4|m3u8|mpd|webm)(?:$|\?)/i.test(u.href)) {
      return "";
    }
    return u.href;
  } catch (_) {
    return "";
  }
}

function inferStreamType(url) {
  var lower = String(url || "").split("?")[0].toLowerCase();
  if (lower.endsWith(".m3u8")) return "hls";
  if (lower.endsWith(".mpd")) return "dash";
  if (lower.endsWith(".mp4") || lower.endsWith(".m4v")) return "mp4";
  if (lower.endsWith(".webm")) return "webm";
  return "mkv";
}

function serverPriority(item, preferredQuality) {
  var qScore = 4;
  var q = String(item.quality || "").toLowerCase();
  if (preferredQuality && q === preferredQuality.toLowerCase()) qScore = 0;
  else if (q === "1080p") qScore = 1;
  else if (q === "720p") qScore = 2;
  else if (q === "4k" || q === "2160p") qScore = 3;
  else if (q === "480p") qScore = 4;

  var urlLower = item.link.toLowerCase();
  var hostScore = 5;
  if (urlLower.indexOf("googleusercontent.com") !== -1) hostScore = 0;
  else if (urlLower.indexOf("pixeldrain.") !== -1) hostScore = 1;
  else if (urlLower.indexOf("workers.dev") !== -1) hostScore = 2;
  else if (urlLower.indexOf("r2.cloudflarestorage.com") !== -1) hostScore = 3;
  return qScore * 10 + hostScore;
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

async function resolveGetRedirect(getUrl, providerContext, signal) {
  var current = getUrl;
  var headers = Object.assign({}, providerContext.commonHeaders, {
    Referer: STREAMRIP + "/",
    Accept: "*/*"
  });
  for (var hop = 0; hop < 3; hop++) {
    var res = await fetch(current, {
      method: "GET",
      headers: headers,
      redirect: "manual",
      signal: signal
    });
    if (res.status === 429) {
      await sleep(450);
      res = await fetch(current, {
        method: "GET",
        headers: headers,
        redirect: "manual",
        signal: signal
      });
    }
    if (res.status === 429) {
      await sleep(900);
      res = await fetch(current, {
        method: "GET",
        headers: headers,
        redirect: "manual",
        signal: signal
      });
    }
    var location = res && res.headers && (res.headers.get("location") || res.headers.get("Location"));
    if (res.status >= 300 && res.status < 400 && location) {
      current = new URL(location, current).href;
      var norm = normalizePlayableUrl(current);
      if (norm !== current) return norm;
      if (
        current.indexOf("streamrip.fun/get") === -1 &&
        !/(?:^|\.)(?:hubcloud|hubdrive)\./i.test(new URL(current).hostname)
      ) {
        return current;
      }
      continue;
    }
    return "";
  }
  return normalizePlayableUrl(current);
}

async function resolveMirror(mirror, providerContext, signal) {
  try {
    var resolved = await resolveGetRedirect(mirror.url, providerContext, signal);
    if (!resolved) return null;
    var label = mirror.server || "Direct";
    if (mirror.languages) label += " (" + mirror.languages + ")";
    return {
      server: label,
      quality: mirror.quality || "HD",
      link: resolved,
      type: inferStreamType(resolved)
    };
  } catch (_) {
    return null;
  }
}

async function resolveSequentialPool(mirrors, providerContext, signal, concurrency, budgetMs) {
  var results = [];
  var idx = 0;
  var stopped = false;
  var limitMs = budgetMs || 3200;
  var timer = setTimeout(function () { stopped = true; }, limitMs);
  var workerCount = Math.min(concurrency || 3, mirrors.length);
  async function worker() {
    while (!stopped && idx < mirrors.length) {
      var mine = mirrors[idx++];
      var out = await resolveMirror(mine, providerContext, signal);
      if (out) results.push(out);
    }
  }
  try {
    var workers = [];
    for (var i = 0; i < workerCount; i++) workers.push(worker());
    await Promise.race([
      Promise.all(workers),
      new Promise(function (resolve) { setTimeout(resolve, limitMs); })
    ]);
  } finally {
    stopped = true;
    clearTimeout(timer);
  }
  return results;
}

function selectBalancedSiblings(allMirrors, clickedUrl, preferredQuality, limit) {
  var filtered = allMirrors.filter(function (m) {
    return m.url !== clickedUrl && !/harbor/i.test(m.server);
  });
  var picked = [];
  var byQuality = Object.create(null);
  filtered.forEach(function (m) {
    var q = m.quality || "HD";
    if (!byQuality[q]) byQuality[q] = [];
    byQuality[q].push(m);
  });
  var order = [];
  if (preferredQuality) order.push(preferredQuality);
  ["1080p", "720p", "4K", "480p", "HD"].forEach(function (q) {
    if (order.indexOf(q) === -1) order.push(q);
  });
  Object.keys(byQuality).forEach(function (q) {
    byQuality[q].sort(function (a, b) {
      var rank = function (srv) {
        var s = String(srv || "").toLowerCase();
        if (s.indexOf("beacon") !== -1) return 0;
        if (s.indexOf("atlas") !== -1) return 1;
        if (s.indexOf("nova") !== -1) return 2;
        if (s.indexOf("vault") !== -1) return 3;
        return 4;
      };
      return rank(a.server) - rank(b.server);
    });
    if (order.indexOf(q) === -1) order.push(q);
  });
  for (var round = 0; picked.length < limit; round++) {
    var added = false;
    for (var i = 0; i < order.length && picked.length < limit; i++) {
      var bucket = byQuality[order[i]];
      if (bucket && bucket[round]) {
        picked.push(bucket[round]);
        added = true;
      }
    }
    if (!added) break;
  }
  return picked;
}

function buildSevenMoviesBackups(cleanUrl, meta, typeHint) {
  var tmdb = String((meta && meta.tmdb) || "").trim();
  var isTv = typeHint === "series" || (Number(meta && meta.season) > 0 && Number(meta && meta.episode) > 0);
  var season = Number(meta && meta.season) || 1;
  var episode = Number(meta && meta.episode) || 1;

  var sevenMatch = cleanUrl.match(/7movies\.la\/(movie|tv)\/(\d+)/i);
  if (sevenMatch) {
    isTv = sevenMatch[1].toLowerCase() === "tv";
    if (!/^\d+$/.test(tmdb)) tmdb = sevenMatch[2];
    try {
      var u = new URL(cleanUrl);
      var qs = Number(u.searchParams.get("season"));
      var qe = Number(u.searchParams.get("episode"));
      if (qs > 0) season = qs;
      if (qe > 0) episode = qe;
    } catch (_) {}
  }

  if (!/^\d+$/.test(tmdb)) {
    var srMatch = String((meta && meta.pageUrl) || cleanUrl).match(/streamrip\.fun\/(?:movie|tv)\/(\d+)(?:\/(\d+)\/(\d+))?/i);
    if (srMatch) {
      tmdb = srMatch[1];
      if (srMatch[2] && srMatch[3]) {
        isTv = true;
        season = Number(srMatch[2]) || season;
        episode = Number(srMatch[3]) || episode;
      }
    }
  }

  if (!/^\d+$/.test(tmdb)) return [];

  if (isTv) {
    return [
      {
        server: "7Movies Backup (Player)",
        quality: "Auto",
        link: SEVEN_MOVIES + "/tv/" + tmdb + "/watch?season=" + season + "&episode=" + episode,
        type: "embed",
        headers: SEVEN_HEADERS
      },
      {
        server: "7Movies · Cinezo",
        quality: "Auto",
        link: "https://player.cinezo.live/embed/tv/" + tmdb + "/" + season + "/" + episode + "?autoplay=true",
        type: "embed",
        headers: SEVEN_HEADERS
      },
      {
        server: "7Movies · VidQueen",
        quality: "Auto",
        link: "https://player.vidqueen.st/embed/tv/" + tmdb + "/" + season + "/" + episode + "?primarycolor=e8e6e1&autoplay=true",
        type: "embed",
        headers: SEVEN_HEADERS
      },
      {
        server: "7Movies · Atlantic",
        quality: "Auto",
        link: "https://atlantic.st/embed/tv/" + tmdb + "/" + season + "/" + episode,
        type: "embed",
        headers: SEVEN_HEADERS
      },
      {
        server: "7Movies · Vidy",
        quality: "Auto",
        link: "https://www.vidy.st/tv/" + tmdb + "/" + season + "/" + episode + "?color=e8e6e1&autoplay=true",
        type: "embed",
        headers: SEVEN_HEADERS
      },
      {
        server: "7Movies · Vidly",
        quality: "Auto",
        link: "https://vidly.pro/tv/" + tmdb + "/" + season + "/" + episode + "?autoplay=true",
        type: "embed",
        headers: SEVEN_HEADERS
      }
    ];
  }

  return [
    {
      server: "7Movies Backup (Player)",
      quality: "Auto",
      link: SEVEN_MOVIES + "/movie/" + tmdb + "/watch",
      type: "embed",
      headers: SEVEN_HEADERS
    },
    {
      server: "7Movies · Cinezo",
      quality: "Auto",
      link: "https://player.cinezo.live/embed/movie/" + tmdb + "?autoplay=true",
      type: "embed",
      headers: SEVEN_HEADERS
    },
    {
      server: "7Movies · VidQueen",
      quality: "Auto",
      link: "https://player.vidqueen.st/embed/movie/" + tmdb + "?primarycolor=e8e6e1&autoplay=true",
      type: "embed",
      headers: SEVEN_HEADERS
    },
    {
      server: "7Movies · Atlantic",
      quality: "Auto",
      link: "https://atlantic.st/embed/movie/" + tmdb,
      type: "embed",
      headers: SEVEN_HEADERS
    },
    {
      server: "7Movies · Vidy",
      quality: "Auto",
      link: "https://www.vidy.st/movie/" + tmdb + "?color=e8e6e1&autoplay=true",
      type: "embed",
      headers: SEVEN_HEADERS
    },
    {
      server: "7Movies · Vidly",
      quality: "Auto",
      link: "https://vidly.pro/movie/" + tmdb + "?autoplay=true",
      type: "embed",
      headers: SEVEN_HEADERS
    }
  ];
}

exports.getStream = async function ({ link, type, signal, providerContext }) {
  var raw = String(link || "").trim();
  if (!raw) throw new Error("Missing stream link.");
  var decoded = decodeHashMeta(raw);
  var cleanUrl = decoded.cleanUrl;
  var meta = decoded.meta || {};
  var play4u = buildPlay4uStream(cleanUrl, meta);
  var sevenBackups = buildSevenMoviesBackups(cleanUrl, meta, type);
  var isDirectSevenClick = /^https?:\/\/(?:www\.)?7movies\.la\//i.test(cleanUrl);
  var isDirectPlay4uClick = /^https?:\/\/(?:www\.)?play4u\.org\//i.test(cleanUrl);
  var results = [];
  var seenUrls = Object.create(null);

  function pushUnique(item) {
    if (item && item.link && !seenUrls[item.link]) {
      seenUrls[item.link] = true;
      results.push(item);
    }
  }

  if (isDirectSevenClick) {
    sevenBackups.forEach(pushUnique);
    pushUnique(play4u);
    if (results.length) return results;
  }

  if (isDirectPlay4uClick) {
    pushUnique(play4u);
    sevenBackups.forEach(pushUnique);
    if (results.length) return results;
  }

  if (cleanUrl.indexOf("/get?") !== -1) {
    var primary = await resolveMirror(
      {
        url: cleanUrl,
        server: meta.server || "Mirror",
        quality: meta.quality || "HD",
        languages: meta.languages || ""
      },
      providerContext,
      signal
    );
    pushUnique(primary);

    if (meta.pageUrl) {
      try {
        var pageRes = await providerContext.axios.get(meta.pageUrl, {
          headers: Object.assign({}, providerContext.commonHeaders, {
            Accept: "text/html,application/xhtml+xml,*/*",
            Referer: STREAMRIP + "/"
          }),
          signal: signal,
          timeout: 4500
        });
        var $ = providerContext.cheerio.load(typeof pageRes.data === "string" ? pageRes.data : "");
        var siblings = selectBalancedSiblings(parseStreamripPage(pageRes.data, $), cleanUrl, meta.quality, 3);
        var settled = await resolveSequentialPool(siblings, providerContext, signal, 3, 3000);
        settled.sort(function (a, b) {
          return serverPriority(a, meta.quality) - serverPriority(b, meta.quality);
        });
        settled.forEach(pushUnique);
      } catch (_) {}
    }
    pushUnique(play4u);
    sevenBackups.forEach(pushUnique);
    if (results.length) return results;
    throw new Error("No direct playable stream returned by this mirror; try another mirror.");
  }

  pushUnique(play4u);
  var pageUrl = cleanUrl.indexOf("streamrip.fun/") !== -1 ? cleanUrl : (meta.pageUrl || "");
  if (pageUrl) {
    try {
      var targetRes = await providerContext.axios.get(pageUrl, {
        headers: Object.assign({}, providerContext.commonHeaders, {
          Accept: "text/html,application/xhtml+xml,*/*",
          Referer: STREAMRIP + "/"
        }),
        signal: signal,
        timeout: 3200
      });
      var $page = providerContext.cheerio.load(typeof targetRes.data === "string" ? targetRes.data : "");
      var mirrors = selectBalancedSiblings(parseStreamripPage(targetRes.data, $page), "", meta.quality || "1080p", 3);
      var resolvedList = await resolveSequentialPool(mirrors, providerContext, signal, 3, 2800);
      resolvedList.sort(function (a, b) {
        return serverPriority(a, meta.quality) - serverPriority(b, meta.quality);
      });
      resolvedList.forEach(pushUnique);
    } catch (_) {}
  }
  sevenBackups.forEach(pushUnique);

  if (results.length) return results;
  throw new Error("No streams available for this title.");
};
