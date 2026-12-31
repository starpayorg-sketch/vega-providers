// @vega-provider netvlyx
// @vega-version 1.0.1
"use strict";

var TMDB_PROXY = "https://netvlyx.pages.dev/api/tmdb";
var TMDB_IMAGE = "https://image.tmdb.org/t/p/w500";

var CATEGORIES = {
  trending: { path: "/trending/all/week", mediaType: "all", params: {} },
  movies: { path: "/discover/movie", mediaType: "movie", params: { sort_by: "popularity.desc", include_adult: "false" } },
  series: {
    path: "/discover/tv",
    mediaType: "tv",
    params: {
      sort_by: "popularity.desc",
      include_adult: "false",
      with_type: "4|2",
      without_genres: "10766,10767,10763,10764,10762",
      "vote_count.gte": "200",
      "vote_average.gte": "6.5"
    }
  },
  bollywood: { path: "/discover/movie", mediaType: "movie", params: { with_original_language: "hi", sort_by: "popularity.desc", include_adult: "false" } },
  hollywood: { path: "/discover/movie", mediaType: "movie", params: { with_original_language: "en", sort_by: "popularity.desc", include_adult: "false", "vote_count.gte": "200" } },
  "south-indian": { path: "/discover/movie", mediaType: "movie", params: { with_original_language: "ta|te|ml|kn", sort_by: "popularity.desc", include_adult: "false" } },
  kdrama: { path: "/discover/tv", mediaType: "tv", params: { with_original_language: "ko", sort_by: "popularity.desc", include_adult: "false" } },
  anime: { path: "/discover/tv", mediaType: "tv", params: { with_genres: "16", with_original_language: "ja", sort_by: "popularity.desc", include_adult: "false" } },
  "top-rated": { path: "/movie/top_rated", mediaType: "movie", params: {} }
};

function buildUrl(path, params) {
  var search = new URLSearchParams();
  Object.keys(params || {}).forEach(function (key) {
    if (params[key] !== undefined && params[key] !== null && params[key] !== "") {
      search.set(key, String(params[key]));
    }
  });
  var qs = search.toString();
  return TMDB_PROXY + path + (qs ? "?" + qs : "");
}

function mapResults(rows, fallbackType) {
  if (!Array.isArray(rows)) return [];
  var posts = [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!row || row.media_type === "person" || !row.id) continue;
    var posterPath = row.poster_path || row.backdrop_path || "";
    if (!posterPath) continue;
    var mediaType = row.media_type === "tv" || row.media_type === "movie" ? row.media_type : fallbackType;
    if (mediaType !== "movie" && mediaType !== "tv") continue;
    var title = String(row.title || row.name || row.original_title || row.original_name || "").trim();
    if (!title) continue;
    var date = String(row.release_date || row.first_air_date || "");
    var year = date ? date.slice(0, 4) : "";
    var rating = typeof row.vote_average === "number" && row.vote_average > 0 ? row.vote_average.toFixed(1) : "";
    var tag = rating ? rating + "★" : year || undefined;
    posts.push({
      title: title,
      link: "https://netvlyx.pages.dev/title/" + mediaType + "/" + row.id,
      image: TMDB_IMAGE + posterPath,
      type: mediaType === "tv" ? "series" : "movie",
      tag: tag
    });
  }
  return posts;
}

exports.getPosts = async function ({ filter, page, signal, providerContext }) {
  var pageNum = Math.max(1, Number(page) || 1);
  var key = String(filter || "trending").trim() || "trending";
  var path;
  var fallbackType;
  var params;

  if (key.indexOf("genre:") === 0) {
    var genreId = key.slice(6).trim();
    path = "/discover/movie";
    fallbackType = "movie";
    params = {
      with_genres: genreId,
      sort_by: "popularity.desc",
      include_adult: "false",
      "vote_count.gte": "100",
      page: pageNum
    };
  } else {
    var cfg = CATEGORIES[key] || CATEGORIES.trending;
    path = cfg.path;
    fallbackType = cfg.mediaType;
    params = Object.assign({}, cfg.params, { page: pageNum });
  }

  var url = buildUrl(path, params);
  var res = await providerContext.axios.get(url, {
    headers: Object.assign({}, providerContext.commonHeaders, {
      Accept: "application/json",
      Referer: "https://netvlyx.pages.dev/"
    }),
    signal: signal,
    timeout: 15000
  });
  return mapResults(res && res.data ? res.data.results : [], fallbackType);
};

exports.getSearchPosts = async function ({ searchQuery, page, signal, providerContext }) {
  var query = String(searchQuery || "").trim();
  if (!query) return [];
  var pageNum = Math.max(1, Number(page) || 1);
  var url = buildUrl("/search/multi", {
    query: query,
    include_adult: "false",
    page: pageNum
  });
  var res = await providerContext.axios.get(url, {
    headers: Object.assign({}, providerContext.commonHeaders, {
      Accept: "application/json",
      Referer: "https://netvlyx.pages.dev/"
    }),
    signal: signal,
    timeout: 15000
  });
  return mapResults(res && res.data ? res.data.results : [], "movie");
};
