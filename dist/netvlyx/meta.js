// @vega-provider netvlyx
// @vega-version 1.0.3
"use strict";

var TMDB_PROXY = "https://netvlyx.pages.dev/api/tmdb";
var PLAY4U = "https://play4u.org";
var SEVEN_MOVIES = "https://7movies.la";
var STREAMRIP = "https://streamrip.fun";
var IMG_ORIGINAL = "https://image.tmdb.org/t/p/original";
var IMG_W500 = "https://image.tmdb.org/t/p/w500";
var IMG_W342 = "https://image.tmdb.org/t/p/w342";

function parseTarget(link) {
  var raw = String(link || "").trim();
  var m = raw.match(/\/(?:title\/)?(movie|tv)\/(\d+)/i);
  if (m) return { mediaType: m[1].toLowerCase(), id: m[2] };
  try {
    var u = new URL(raw, "https://netvlyx.pages.dev");
    var t = u.searchParams.get("type") || "movie";
    var id = u.searchParams.get("tmdb") || u.searchParams.get("id");
    if (id && /^\d+$/.test(id)) {
      return { mediaType: t === "series" || t === "tv" ? "tv" : "movie", id: id };
    }
  } catch (_) {}
  throw new Error("Invalid NetVlyx title link: " + raw);
}

function pickBestLogo(logos) {
  if (!Array.isArray(logos) || !logos.length) return undefined;
  var candidates = logos.filter(function (item) {
    return item && item.file_path;
  });
  if (!candidates.length) return undefined;
  var english = candidates.filter(function (l) {
    return l.iso_639_1 === "en";
  });
  var pool = english.length ? english : candidates.filter(function (l) {
    return !l.iso_639_1;
  });
  if (!pool.length) pool = candidates;
  pool.sort(function (a, b) {
    return (b.vote_average || 0) - (a.vote_average || 0) || (b.width || 0) - (a.width || 0);
  });
  return IMG_W500 + pool[0].file_path;
}

function parseStreamripMirrors(html, $, pageUrl, imdbId, tmdbId) {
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
    var languages = "";
    var size = "";
    if (third) {
      languages = second;
      size = third;
    } else if (/size|\b(?:mb|gb|tb)\b/i.test(second)) {
      size = second;
    } else {
      languages = second;
    }

    var metaHash = encodeURIComponent(JSON.stringify({
      server: server,
      quality: quality,
      languages: languages,
      size: size,
      pageUrl: pageUrl,
      imdb: imdbId,
      tmdb: tmdbId
    }));

    items.push({
      quality: quality,
      server: server,
      languages: languages,
      size: size,
      link: fullUrl + "#mome=" + metaHash
    });
  });
  return items;
}

function groupMovieLinks(mirrors) {
  var order = ["4K", "2160p", "1080p", "720p", "480p", "360p", "HD"];
  var byQuality = Object.create(null);
  for (var i = 0; i < mirrors.length; i++) {
    var m = mirrors[i];
    var q = m.quality || "HD";
    if (!byQuality[q]) byQuality[q] = [];
    var labelParts = [m.server];
    if (m.languages) labelParts.push(m.languages);
    if (m.size && !/^size unknown$/i.test(m.size)) labelParts.push(m.size);
    byQuality[q].push({
      title: labelParts.join(" • "),
      link: m.link,
      type: "movie"
    });
  }
  var keys = Object.keys(byQuality).sort(function (a, b) {
    var ia = order.indexOf(a);
    var ib = order.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  return keys.map(function (q) {
    var links = byQuality[q];
    return {
      title: q + " (" + links.length + (links.length === 1 ? " mirror" : " mirrors") + ")",
      quality: q,
      directLinks: links
    };
  });
}

exports.getMeta = async function ({ link, signal, providerContext }) {
  var target = parseTarget(link);
  var detailsUrl =
    TMDB_PROXY + "/" + target.mediaType + "/" + target.id + "?append_to_response=external_ids,credits,videos,images";

  var res = await providerContext.axios.get(detailsUrl, {
    headers: Object.assign({}, providerContext.commonHeaders, {
      Accept: "application/json",
      Referer: "https://netvlyx.pages.dev/"
    }),
    signal: signal,
    timeout: 15000
  });
  var data = (res && res.data) || {};
  var tmdbId = String(data.id || target.id);
  var imdbId = String((data.external_ids && data.external_ids.imdb_id) || data.imdb_id || "").trim();
  var date = String(data.release_date || data.first_air_date || "");
  var year = date ? date.slice(0, 4) : "";
  var genres = Array.isArray(data.genres)
    ? data.genres.map(function (g) { return g && g.name; }).filter(Boolean)
    : [];
  var cast = Array.isArray(data.credits && data.credits.cast)
    ? data.credits.cast.slice(0, 14).map(function (c) {
        return {
          name: c.name,
          character: c.character || "",
          image: c.profile_path ? IMG_W342 + c.profile_path : ""
        };
      }).filter(function (c) { return Boolean(c.name); })
    : [];

  var poster = data.poster_path ? IMG_W500 + data.poster_path : "";
  var backdrop = data.backdrop_path ? IMG_ORIGINAL + data.backdrop_path : poster;
  var logo = pickBestLogo(data.images && data.images.logos);
  var rating = typeof data.vote_average === "number" && data.vote_average > 0 ? data.vote_average.toFixed(1) : undefined;
  var linkList = [];

  if (target.mediaType === "tv") {
    var seasons = Array.isArray(data.seasons) ? data.seasons : [];
    var regular = seasons.filter(function (s) { return s && Number(s.season_number) >= 1; });
    var chosen = regular.length ? regular : seasons;
    linkList = chosen.map(function (s) {
      var num = Number(s.season_number);
      var epCount = Number(s.episode_count || 0);
      var qp = "season=" + num + (imdbId ? "&imdb=" + encodeURIComponent(imdbId) : "");
      return {
        title: "Season " + num + (epCount > 0 ? " • " + epCount + " Episodes" : ""),
        quality: epCount > 0 ? epCount + " EP" : "HD",
        episodesLink: "https://netvlyx.pages.dev/title/tv/" + target.id + "?" + qp
      };
    });
  } else {
    var pageUrl = STREAMRIP + "/movie/" + target.id;
    try {
      var pageRes = await providerContext.axios.get(pageUrl, {
        headers: Object.assign({}, providerContext.commonHeaders, {
          Accept: "text/html,application/xhtml+xml,*/*",
          Referer: STREAMRIP + "/"
        }),
        signal: signal,
        timeout: 15000
      });
      var $ = providerContext.cheerio.load(typeof pageRes.data === "string" ? pageRes.data : "");
      var mirrors = parseStreamripMirrors(pageRes.data, $, pageUrl, imdbId, tmdbId);
      linkList = groupMovieLinks(mirrors);
    } catch (_) {
      linkList = [];
    }

    if (/^\d+$/.test(tmdbId)) {
      var sevenMeta = encodeURIComponent(JSON.stringify({
        server: "7Movies",
        quality: "Auto",
        imdb: imdbId,
        tmdb: tmdbId,
        type: "movie",
        pageUrl: pageUrl
      }));
      linkList.push({
        title: "7Movies Backup Player (Embed)",
        quality: "Auto",
        directLinks: [{
          title: "7Movies Embed · Multi-Server Backup",
          link: SEVEN_MOVIES + "/movie/" + tmdbId + "/watch#mome=" + sevenMeta,
          type: "movie"
        }]
      });
    }

    if (/^tt\d+$/i.test(imdbId)) {
      var embedMeta = encodeURIComponent(JSON.stringify({
        server: "Play4u",
        quality: "Auto",
        imdb: imdbId,
        tmdb: tmdbId,
        pageUrl: pageUrl
      }));
      linkList.unshift({
        title: "Play4u Player (Embed)",
        quality: "Auto",
        directLinks: [{
          title: "Play4u Embed · Multi-Audio + Subtitles",
          link: PLAY4U + "/" + imdbId + "#mome=" + embedMeta,
          type: "movie"
        }]
      });
    }
  }

  return {
    title: String(data.title || data.name || "Untitled"),
    synopsis: String(data.overview || ""),
    image: backdrop || poster,
    poster: poster || backdrop,
    logo: logo,
    imdbId: imdbId,
    tmdbId: String(data.id || target.id),
    year: year,
    rating: rating,
    type: target.mediaType === "tv" ? "series" : "movie",
    tags: genres,
    genres: genres,
    cast: cast,
    linkList: linkList
  };
};
