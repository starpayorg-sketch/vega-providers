import { Post, ProviderContext } from "../types";

const TMDB_PROXY = "https://netvlyx.pages.dev/api/tmdb";
const TMDB_IMAGE = "https://image.tmdb.org/t/p/w500";

const CATEGORIES: Record<
  string,
  { path: string; mediaType: string; params: Record<string, string> }
> = {
  trending: { path: "/trending/all/week", mediaType: "all", params: {} },
  movies: {
    path: "/discover/movie",
    mediaType: "movie",
    params: { sort_by: "popularity.desc", include_adult: "false" },
  },
  series: {
    path: "/discover/tv",
    mediaType: "tv",
    params: {
      sort_by: "popularity.desc",
      include_adult: "false",
      with_type: "4|2",
      without_genres: "10766,10767,10763,10764,10762",
      "vote_count.gte": "200",
      "vote_average.gte": "6.5",
    },
  },
  bollywood: {
    path: "/discover/movie",
    mediaType: "movie",
    params: {
      with_original_language: "hi",
      sort_by: "popularity.desc",
      include_adult: "false",
    },
  },
  hollywood: {
    path: "/discover/movie",
    mediaType: "movie",
    params: {
      with_original_language: "en",
      sort_by: "popularity.desc",
      include_adult: "false",
      "vote_count.gte": "200",
    },
  },
  "south-indian": {
    path: "/discover/movie",
    mediaType: "movie",
    params: {
      with_original_language: "ta|te|ml|kn",
      sort_by: "popularity.desc",
      include_adult: "false",
    },
  },
  kdrama: {
    path: "/discover/tv",
    mediaType: "tv",
    params: {
      with_original_language: "ko",
      sort_by: "popularity.desc",
      include_adult: "false",
    },
  },
  anime: {
    path: "/discover/tv",
    mediaType: "tv",
    params: {
      with_genres: "16",
      with_original_language: "ja",
      sort_by: "popularity.desc",
      include_adult: "false",
    },
  },
  "top-rated": { path: "/movie/top_rated", mediaType: "movie", params: {} },
};

function buildUrl(path: string, params: Record<string, string | number>): string {
  const search = new URLSearchParams();
  Object.keys(params || {}).forEach((key) => {
    const val = params[key];
    if (val !== undefined && val !== null && val !== "") {
      search.set(key, String(val));
    }
  });
  const qs = search.toString();
  return TMDB_PROXY + path + (qs ? "?" + qs : "");
}

function mapResults(rows: any[], fallbackType: string): Post[] {
  if (!Array.isArray(rows)) return [];
  const posts: Post[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.media_type === "person" || !row.id) continue;
    const posterPath = row.poster_path || row.backdrop_path || "";
    if (!posterPath) continue;
    const mediaType =
      row.media_type === "tv" || row.media_type === "movie"
        ? row.media_type
        : fallbackType;
    if (mediaType !== "movie" && mediaType !== "tv") continue;
    const title = String(
      row.title || row.name || row.original_title || row.original_name || "",
    ).trim();
    if (!title) continue;
    const date = String(row.release_date || row.first_air_date || "");
    const year = date ? date.slice(0, 4) : "";
    const rating =
      typeof row.vote_average === "number" && row.vote_average > 0
        ? row.vote_average.toFixed(1)
        : "";
    const tag = rating ? `${rating}★` : year || undefined;
    posts.push({
      title,
      link: `https://netvlyx.pages.dev/title/${mediaType}/${row.id}`,
      image: TMDB_IMAGE + posterPath,
      type: mediaType === "tv" ? "series" : "movie",
      tag,
    });
  }
  return posts;
}

export const getPosts = async function ({
  filter,
  page = 1,
  signal,
  providerContext,
}: {
  filter?: string;
  page?: number;
  signal?: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Post[]> {
  const pageNum = Math.max(1, Number(page) || 1);
  const key = String(filter || "trending").trim() || "trending";
  let path: string;
  let fallbackType: string;
  let params: Record<string, string | number>;

  if (key.indexOf("genre:") === 0) {
    const genreId = key.slice(6).trim();
    path = "/discover/movie";
    fallbackType = "movie";
    params = {
      with_genres: genreId,
      sort_by: "popularity.desc",
      include_adult: "false",
      "vote_count.gte": "100",
      page: pageNum,
    };
  } else {
    const cfg = CATEGORIES[key] || CATEGORIES.trending;
    path = cfg.path;
    fallbackType = cfg.mediaType;
    params = { ...cfg.params, page: pageNum };
  }

  const url = buildUrl(path, params);
  const res = await providerContext.axios.get(url, {
    headers: {
      ...providerContext.commonHeaders,
      Accept: "application/json",
      Referer: "https://netvlyx.pages.dev/",
    },
    signal,
    timeout: 15000,
  });
  return mapResults(res && res.data ? res.data.results : [], fallbackType);
};

export const getSearchPosts = async function ({
  searchQuery,
  page = 1,
  signal,
  providerContext,
}: {
  searchQuery: string;
  page?: number;
  signal?: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Post[]> {
  const query = String(searchQuery || "").trim();
  if (!query) return [];
  const pageNum = Math.max(1, Number(page) || 1);
  const url = buildUrl("/search/multi", {
    query,
    include_adult: "false",
    page: pageNum,
  });
  const res = await providerContext.axios.get(url, {
    headers: {
      ...providerContext.commonHeaders,
      Accept: "application/json",
      Referer: "https://netvlyx.pages.dev/",
    },
    signal,
    timeout: 15000,
  });
  return mapResults(res && res.data ? res.data.results : [], "movie");
};
