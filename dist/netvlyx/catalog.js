// @vega-provider netvlyx
// @vega-version 1.0.0
"use strict";

var catalog = [
  { title: "Trending Now", filter: "trending" },
  { title: "Popular Movies", filter: "movies" },
  { title: "Popular TV Series", filter: "series" },
  { title: "Bollywood Hits", filter: "bollywood" },
  { title: "Hollywood Blockbusters", filter: "hollywood" },
  { title: "South Indian Cinema", filter: "south-indian" },
  { title: "K-Drama", filter: "kdrama" },
  { title: "Anime", filter: "anime" },
  { title: "Top Rated Movies", filter: "top-rated" }
];

var genres = [
  { title: "Action", filter: "genre:28" },
  { title: "Adventure", filter: "genre:12" },
  { title: "Animation", filter: "genre:16" },
  { title: "Comedy", filter: "genre:35" },
  { title: "Crime", filter: "genre:80" },
  { title: "Documentary", filter: "genre:99" },
  { title: "Drama", filter: "genre:18" },
  { title: "Family", filter: "genre:10751" },
  { title: "Fantasy", filter: "genre:14" },
  { title: "Horror", filter: "genre:27" },
  { title: "Mystery", filter: "genre:9648" },
  { title: "Romance", filter: "genre:10749" },
  { title: "Sci-Fi", filter: "genre:878" },
  { title: "Thriller", filter: "genre:53" }
];

exports.catalog = catalog;
exports.genres = genres;
