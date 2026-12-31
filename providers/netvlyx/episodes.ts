import { EpisodeLink, ProviderContext, SkipInterval } from "../types";

const TMDB_PROXY = "https://netvlyx.pages.dev/api/tmdb";
const STREAMRIP = "https://streamrip.fun";
const IMG_W500 = "https://image.tmdb.org/t/p/w500";
const INTRODB_API = "https://api.theintrodb.org/v2/media";

function parseSeasonUrl(rawUrl: string): {
  tmdbId: string;
  season: number;
  imdbId: string;
} {
  const m = String(rawUrl || "").match(/\/tv\/(\d+)/i);
  let tmdbId = m ? m[1] : "";
  let season = "1";
  let imdbId = "";
  try {
    const u = new URL(String(rawUrl || ""), "https://netvlyx.pages.dev");
    if (u.searchParams.get("season")) season = u.searchParams.get("season")!;
    if (u.searchParams.get("imdb")) imdbId = u.searchParams.get("imdb")!;
    if (!tmdbId && u.searchParams.get("tmdb")) {
      tmdbId = u.searchParams.get("tmdb")!;
    }
  } catch {}
  if (!tmdbId) throw new Error("Missing TMDB series ID in season link.");
  return { tmdbId, season: Number(season) || 1, imdbId };
}

async function fetchSkipTimings(
  imdbId: string,
  tmdbId: string,
  season: number,
  episode: number,
  axios: ProviderContext["axios"],
  signal?: AbortSignal,
): Promise<SkipInterval[]> {
  try {
    const params = new URLSearchParams();
    if (imdbId) params.set("imdb_id", imdbId);
    if (tmdbId) params.set("tmdb_id", String(tmdbId));
    params.set("season", String(season));
    params.set("episode", String(episode));
    const res = await axios.get(`${INTRODB_API}?${params.toString()}`, {
      headers: { Accept: "application/json" },
      signal,
      timeout: 1200,
    });
    const data = res && res.data;
    if (!data || typeof data !== "object") return [];
    const skip: SkipInterval[] = [];
    const mapCategory = (list: any[], label: string) => {
      if (!Array.isArray(list)) return;
      for (let i = 0; i < list.length; i++) {
        const row = list[i];
        if (!row || typeof row.end_ms !== "number") continue;
        const startMs = typeof row.start_ms === "number" ? row.start_ms : 0;
        if (row.end_ms > startMs) {
          skip.push({
            title: label,
            from: Number((startMs / 1000).toFixed(2)),
            to: Number((row.end_ms / 1000).toFixed(2)),
          });
        }
      }
    };
    mapCategory(data.intro, "Intro");
    mapCategory(data.recap, "Recap");
    mapCategory(data.credits, "Credits");
    mapCategory(data.preview, "Preview");
    return skip;
  } catch {
    return [];
  }
}

export const getEpisodes = async function ({
  url,
  signal,
  providerContext,
}: {
  url: string;
  signal?: AbortSignal;
  providerContext: ProviderContext;
}): Promise<EpisodeLink[]> {
  const info = parseSeasonUrl(url);
  const seasonUrl = `${TMDB_PROXY}/tv/${info.tmdbId}/season/${info.season}`;
  const res = await providerContext.axios.get(seasonUrl, {
    headers: {
      ...providerContext.commonHeaders,
      Accept: "application/json",
      Referer: "https://netvlyx.pages.dev/",
    },
    signal,
    timeout: 15000,
  });
  const episodes = Array.isArray(res && res.data && res.data.episodes)
    ? res.data.episodes
    : [];
  const today = new Date().toISOString().slice(0, 10);

  const filtered = episodes.filter((ep: any) => {
    if (!ep || !ep.episode_number) return false;
    if (ep.air_date && ep.air_date > today) return false;
    return true;
  });
  const list = filtered.length
    ? filtered
    : episodes.filter((ep: any) => ep && ep.episode_number);

  let skipEnabled = true;
  try {
    const stored = await providerContext.kvStore?.get("vega_skipTimings");
    if (stored === false) skipEnabled = false;
  } catch {}

  return Promise.all(
    list.map(async (ep: any) => {
      const epNum = Number(ep.episode_number);
      const title = "Episode " + epNum + (ep.name ? " · " + ep.name : "");
      let skip: SkipInterval[] = [];
      if (skipEnabled && (info.imdbId || info.tmdbId) && list.length <= 25) {
        skip = await fetchSkipTimings(
          info.imdbId,
          info.tmdbId,
          info.season,
          epNum,
          providerContext.axios,
          signal,
        );
      }
      const epPage = `${STREAMRIP}/tv/${info.tmdbId}/${info.season}/${epNum}`;
      const epMeta = encodeURIComponent(
        JSON.stringify({
          imdb: info.imdbId || "",
          tmdb: info.tmdbId,
          season: info.season,
          episode: epNum,
          pageUrl: epPage,
        }),
      );
      const item: EpisodeLink = {
        title,
        link: `${epPage}#mome=${epMeta}`,
        description: ep.overview || "",
        image: ep.still_path ? IMG_W500 + ep.still_path : "",
      };
      if (skip.length) item.skip = skip;
      return item;
    }),
  );
};
