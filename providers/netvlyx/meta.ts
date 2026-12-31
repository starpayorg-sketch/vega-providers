import { Info, Link, ProviderContext } from "../types";

const TMDB_PROXY = "https://netvlyx.pages.dev/api/tmdb";
const PLAY4U = "https://play4u.org";
const SEVEN_MOVIES = "https://7movies.la";
const STREAMRIP = "https://streamrip.fun";
const IMG_ORIGINAL = "https://image.tmdb.org/t/p/original";
const IMG_W500 = "https://image.tmdb.org/t/p/w500";
const IMG_W342 = "https://image.tmdb.org/t/p/w342";

function parseTarget(link: string): { mediaType: string; id: string } {
  const raw = String(link || "").trim();
  const m = raw.match(/\/(?:title\/)?(movie|tv)\/(\d+)/i);
  if (m) return { mediaType: m[1].toLowerCase(), id: m[2] };
  try {
    const u = new URL(raw, "https://netvlyx.pages.dev");
    const t = u.searchParams.get("type") || "movie";
    const id = u.searchParams.get("tmdb") || u.searchParams.get("id");
    if (id && /^\d+$/.test(id)) {
      return { mediaType: t === "series" || t === "tv" ? "tv" : "movie", id };
    }
  } catch {}
  throw new Error("Invalid NetVlyx title link: " + raw);
}

function pickBestLogo(logos: any[]): string | undefined {
  if (!Array.isArray(logos) || !logos.length) return undefined;
  const candidates = logos.filter((item) => item && item.file_path);
  if (!candidates.length) return undefined;
  const english = candidates.filter((l) => l.iso_639_1 === "en");
  let pool = english.length
    ? english
    : candidates.filter((l) => !l.iso_639_1);
  if (!pool.length) pool = candidates;
  pool.sort(
    (a, b) =>
      (b.vote_average || 0) - (a.vote_average || 0) ||
      (b.width || 0) - (a.width || 0),
  );
  return IMG_W500 + pool[0].file_path;
}

interface MirrorRow {
  quality: string;
  server: string;
  languages: string;
  size: string;
  link: string;
}

function parseStreamripMirrors(
  $: any,
  pageUrl: string,
  imdbId: string,
  tmdbId: string,
): MirrorRow[] {
  const seen: Record<string, boolean> = Object.create(null);
  const items: MirrorRow[] = [];
  $("a[href]").each((_: number, el: any) => {
    const href = ($(el).attr("href") || "").trim();
    if (!href) return;
    if (href.indexOf("/get?") !== 0 && href.indexOf(STREAMRIP + "/get?") !== 0) {
      return;
    }
    const fullUrl = href.indexOf("http") === 0 ? href : STREAMRIP + href;
    if (seen[fullUrl]) return;
    seen[fullUrl] = true;

    const topSpans = $(el).children("span");
    const quality = topSpans.eq(0).text().replace(/\s+/g, " ").trim() || "HD";
    const details = topSpans.eq(1).children("span");
    const server = details.eq(0).text().replace(/\s+/g, " ").trim() || "Mirror";
    const second = details.eq(1).text().replace(/\s+/g, " ").trim();
    const third = details.eq(2).text().replace(/\s+/g, " ").trim();
    let languages = "";
    let size = "";
    if (third) {
      languages = second;
      size = third;
    } else if (/size|\b(?:mb|gb|tb)\b/i.test(second)) {
      size = second;
    } else {
      languages = second;
    }

    const metaHash = encodeURIComponent(
      JSON.stringify({
        server,
        quality,
        languages,
        size,
        pageUrl,
        imdb: imdbId,
        tmdb: tmdbId,
      }),
    );

    items.push({
      quality,
      server,
      languages,
      size,
      link: fullUrl + "#mome=" + metaHash,
    });
  });
  return items;
}

function groupMovieLinks(mirrors: MirrorRow[]): Link[] {
  const order = ["4K", "2160p", "1080p", "720p", "480p", "360p", "HD"];
  const byQuality: Record<
    string,
    Array<{ title: string; link: string; type: "movie" | "series" }>
  > = Object.create(null);
  for (let i = 0; i < mirrors.length; i++) {
    const m = mirrors[i];
    const q = m.quality || "HD";
    if (!byQuality[q]) byQuality[q] = [];
    const labelParts = [m.server];
    if (m.languages) labelParts.push(m.languages);
    if (m.size && !/^size unknown$/i.test(m.size)) labelParts.push(m.size);
    byQuality[q].push({
      title: labelParts.join(" • "),
      link: m.link,
      type: "movie",
    });
  }
  const keys = Object.keys(byQuality).sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  return keys.map((q) => {
    const links = byQuality[q];
    return {
      title: `${q} (${links.length}${links.length === 1 ? " mirror" : " mirrors"})`,
      quality: q,
      directLinks: links,
    };
  });
}

export const getMeta = async function ({
  link,
  signal,
  providerContext,
}: {
  link: string;
  signal?: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Info> {
  const target = parseTarget(link);
  const detailsUrl = `${TMDB_PROXY}/${target.mediaType}/${target.id}?append_to_response=external_ids,credits,videos,images`;

  const res = await providerContext.axios.get(detailsUrl, {
    headers: {
      ...providerContext.commonHeaders,
      Accept: "application/json",
      Referer: "https://netvlyx.pages.dev/",
    },
    signal,
    timeout: 15000,
  });
  const data = (res && res.data) || {};
  const tmdbId = String(data.id || target.id);
  const imdbId = String(
    (data.external_ids && data.external_ids.imdb_id) || data.imdb_id || "",
  ).trim();
  const date = String(data.release_date || data.first_air_date || "");
  const year = date ? date.slice(0, 4) : "";
  const genres: string[] = Array.isArray(data.genres)
    ? data.genres.map((g: any) => g && g.name).filter(Boolean)
    : [];
  const cast: any[] = Array.isArray(data.credits && data.credits.cast)
    ? data.credits.cast
        .slice(0, 14)
        .map((c: any) => ({
          name: c.name,
          character: c.character || "",
          image: c.profile_path ? IMG_W342 + c.profile_path : "",
        }))
        .filter((c: any) => Boolean(c.name))
    : [];

  const poster = data.poster_path ? IMG_W500 + data.poster_path : "";
  const backdrop = data.backdrop_path ? IMG_ORIGINAL + data.backdrop_path : poster;
  const logo = pickBestLogo(data.images && data.images.logos);
  const rating =
    typeof data.vote_average === "number" && data.vote_average > 0
      ? data.vote_average.toFixed(1)
      : undefined;
  let linkList: Link[] = [];

  if (target.mediaType === "tv") {
    const seasons = Array.isArray(data.seasons) ? data.seasons : [];
    const regular = seasons.filter(
      (s: any) => s && Number(s.season_number) >= 1,
    );
    const chosen = regular.length ? regular : seasons;
    linkList = chosen.map((s: any) => {
      const num = Number(s.season_number);
      const epCount = Number(s.episode_count || 0);
      const qp =
        "season=" + num + (imdbId ? "&imdb=" + encodeURIComponent(imdbId) : "");
      return {
        title:
          "Season " + num + (epCount > 0 ? " • " + epCount + " Episodes" : ""),
        quality: epCount > 0 ? epCount + " EP" : "HD",
        episodesLink: `https://netvlyx.pages.dev/title/tv/${target.id}?${qp}`,
      };
    });
  } else {
    const pageUrl = `${STREAMRIP}/movie/${target.id}`;
    try {
      const pageRes = await providerContext.axios.get(pageUrl, {
        headers: {
          ...providerContext.commonHeaders,
          Accept: "text/html,application/xhtml+xml,*/*",
          Referer: STREAMRIP + "/",
        },
        signal,
        timeout: 15000,
      });
      const $ = providerContext.cheerio.load(
        typeof pageRes.data === "string" ? pageRes.data : "",
      );
      const mirrors = parseStreamripMirrors($, pageUrl, imdbId, tmdbId);
      linkList = groupMovieLinks(mirrors);
    } catch {
      linkList = [];
    }

    if (/^\d+$/.test(tmdbId)) {
      const sevenMeta = encodeURIComponent(
        JSON.stringify({
          server: "7Movies",
          quality: "Auto",
          imdb: imdbId,
          tmdb: tmdbId,
          type: "movie",
          pageUrl,
        }),
      );
      linkList.push({
        title: "7Movies Backup Player (Embed)",
        quality: "Auto",
        directLinks: [
          {
            title: "7Movies Embed · Multi-Server Backup",
            link: `${SEVEN_MOVIES}/movie/${tmdbId}/watch#mome=${sevenMeta}`,
            type: "movie",
          },
        ],
      });
    }

    if (/^tt\d+$/i.test(imdbId)) {
      const embedMeta = encodeURIComponent(
        JSON.stringify({
          server: "Play4u",
          quality: "Auto",
          imdb: imdbId,
          tmdb: tmdbId,
          pageUrl,
        }),
      );
      linkList.unshift({
        title: "Play4u Player (Embed)",
        quality: "Auto",
        directLinks: [
          {
            title: "Play4u Embed · Multi-Audio + Subtitles",
            link: `${PLAY4U}/${imdbId}#mome=${embedMeta}`,
            type: "movie",
          },
        ],
      });
    }
  }

  return {
    title: String(data.title || data.name || "Untitled"),
    synopsis: String(data.overview || ""),
    image: backdrop || poster,
    poster: poster || backdrop,
    logo,
    imdbId,
    tmdbId: String(data.id || target.id),
    year,
    rating,
    type: target.mediaType === "tv" ? "series" : "movie",
    tags: genres,
    genres,
    cast,
    linkList,
  } as Info;
};
