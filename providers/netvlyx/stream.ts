import { ProviderContext, Stream } from "../types";

const PLAY4U = "https://play4u.org";
const STREAMRIP = "https://streamrip.fun";
const EMBED_HEADERS = { Referer: "https://netvlyx.pages.dev/" };

interface MirrorItem {
  url: string;
  quality: string;
  server: string;
  languages: string;
}

function decodeHashMeta(rawLink: string): {
  cleanUrl: string;
  meta: Record<string, any>;
} {
  const hashIdx = rawLink.indexOf("#mome=");
  if (hashIdx === -1) return { cleanUrl: rawLink, meta: {} };
  const cleanUrl = rawLink.slice(0, hashIdx);
  let meta: Record<string, any> = {};
  try {
    meta = JSON.parse(decodeURIComponent(rawLink.slice(hashIdx + 6))) || {};
  } catch {}
  return { cleanUrl, meta };
}

function buildPlay4uStream(
  cleanUrl: string,
  meta: Record<string, any>,
): Stream | null {
  if (/^https?:\/\/(?:www\.)?play4u\.org\//i.test(cleanUrl)) {
    return {
      server: "Play4u Embed",
      quality: "Auto",
      link: cleanUrl,
      type: "embed",
      headers: EMBED_HEADERS,
    };
  }
  const imdb = String(meta.imdb || "").trim();
  if (!/^tt\d+$/i.test(imdb)) return null;
  const season = Number(meta.season);
  const episode = Number(meta.episode);
  const embedUrl =
    Number.isInteger(season) &&
    season > 0 &&
    Number.isInteger(episode) &&
    episode > 0
      ? `${PLAY4U}/series/${imdb}/s-${String(season).padStart(2, "0")}/ep-${String(episode).padStart(2, "0")}`
      : `${PLAY4U}/${imdb}`;
  return {
    server: "Play4u Embed",
    quality: "Auto",
    link: embedUrl,
    type: "embed",
    headers: EMBED_HEADERS,
  };
}

function parseStreamripPage($: any): MirrorItem[] {
  const seen: Record<string, boolean> = Object.create(null);
  const items: MirrorItem[] = [];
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
    const languages = third
      ? second
      : /size|\b(?:mb|gb|tb)\b/i.test(second)
        ? ""
        : second;
    items.push({ url: fullUrl, quality, server, languages });
  });
  return items;
}

function normalizePlayableUrl(url: string): string {
  if (!url) return "";
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    // Never leak unresolved streamrip /get redirector links
    if (
      /(?:^|\.)streamrip\.fun$/i.test(host) &&
      u.pathname.indexOf("/get") === 0
    ) {
      return "";
    }
    // Rewrite Pixeldrain web page links to direct file stream endpoints
    if (/(?:^|\.)pixeldrain\.[a-z0-9-]+$/i.test(host)) {
      const m = u.pathname.match(/^\/(?:u|file)\/([A-Za-z0-9_-]+)/);
      if (m && m[1]) return u.origin + "/api/file/" + m[1] + "?download";
    }
    // Skip countdown HTML hoster landing pages that Media3 cannot play directly
    if (
      /(?:^|\.)(hubcloud|hubdrive)\./i.test(host) &&
      !/\.(?:mkv|mp4|m3u8|mpd|webm)(?:$|\?)/i.test(u.href)
    ) {
      return "";
    }
    return u.href;
  } catch {
    return "";
  }
}

function inferStreamType(url: string): string {
  const lower = String(url || "").split("?")[0].toLowerCase();
  if (lower.endsWith(".m3u8")) return "hls";
  if (lower.endsWith(".mpd")) return "dash";
  if (lower.endsWith(".mp4") || lower.endsWith(".m4v")) return "mp4";
  if (lower.endsWith(".webm")) return "webm";
  return "mkv";
}

function serverPriority(item: Stream, preferredQuality?: string): number {
  let qScore = 4;
  const q = String(item.quality || "").toLowerCase();
  if (preferredQuality && q === preferredQuality.toLowerCase()) qScore = 0;
  else if (q === "1080p") qScore = 1;
  else if (q === "720p") qScore = 2;
  else if (q === "4k" || q === "2160p") qScore = 3;
  else if (q === "480p") qScore = 4;

  const urlLower = item.link.toLowerCase();
  let hostScore = 5;
  if (urlLower.indexOf("googleusercontent.com") !== -1) hostScore = 0;
  else if (urlLower.indexOf("pixeldrain.") !== -1) hostScore = 1;
  else if (urlLower.indexOf("workers.dev") !== -1) hostScore = 2;
  else if (urlLower.indexOf("r2.cloudflarestorage.com") !== -1) hostScore = 3;
  return qScore * 10 + hostScore;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function resolveGetRedirect(
  getUrl: string,
  providerContext: ProviderContext,
  signal?: AbortSignal,
): Promise<string> {
  let current = getUrl;
  const headers: Record<string, string> = {
    ...(providerContext.commonHeaders as Record<string, string>),
    Referer: STREAMRIP + "/",
    Accept: "*/*",
  };
  for (let hop = 0; hop < 3; hop++) {
    let res = await fetch(current, {
      method: "GET",
      headers,
      redirect: "manual",
      signal,
    });
    if (res.status === 429) {
      await sleep(450);
      res = await fetch(current, {
        method: "GET",
        headers,
        redirect: "manual",
        signal,
      });
    }
    if (res.status === 429) {
      await sleep(900);
      res = await fetch(current, {
        method: "GET",
        headers,
        redirect: "manual",
        signal,
      });
    }
    const location =
      res &&
      res.headers &&
      (res.headers.get("location") || res.headers.get("Location"));
    if (res.status >= 300 && res.status < 400 && location) {
      current = new URL(location, current).href;
      const norm = normalizePlayableUrl(current);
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

async function resolveMirror(
  mirror: MirrorItem,
  providerContext: ProviderContext,
  signal?: AbortSignal,
): Promise<Stream | null> {
  try {
    const resolved = await resolveGetRedirect(
      mirror.url,
      providerContext,
      signal,
    );
    if (!resolved) return null;
    let label = mirror.server || "Direct";
    if (mirror.languages) label += " (" + mirror.languages + ")";
    return {
      server: label,
      quality: mirror.quality || "HD",
      link: resolved,
      type: inferStreamType(resolved),
    };
  } catch {
    return null;
  }
}

async function resolveSequentialPool(
  mirrors: MirrorItem[],
  providerContext: ProviderContext,
  signal: AbortSignal | undefined,
  concurrency: number,
): Promise<Stream[]> {
  const results: Stream[] = [];
  let idx = 0;
  const workerCount = Math.min(concurrency || 1, mirrors.length);
  async function worker() {
    while (idx < mirrors.length) {
      const mine = mirrors[idx++];
      const out = await resolveMirror(mine, providerContext, signal);
      if (out) results.push(out);
      await sleep(160);
    }
  }
  const workers: Promise<void>[] = [];
  for (let i = 0; i < workerCount; i++) workers.push(worker());
  await Promise.all(workers);
  return results;
}

function selectBalancedSiblings(
  allMirrors: MirrorItem[],
  clickedUrl: string,
  preferredQuality: string | undefined,
  limit: number,
): MirrorItem[] {
  const filtered = allMirrors.filter(
    (m) => m.url !== clickedUrl && !/harbor/i.test(m.server),
  );
  const picked: MirrorItem[] = [];
  const byQuality: Record<string, MirrorItem[]> = Object.create(null);
  filtered.forEach((m) => {
    const q = m.quality || "HD";
    if (!byQuality[q]) byQuality[q] = [];
    byQuality[q].push(m);
  });
  const order: string[] = [];
  if (preferredQuality) order.push(preferredQuality);
  ["1080p", "720p", "4K", "480p", "HD"].forEach((q) => {
    if (order.indexOf(q) === -1) order.push(q);
  });
  Object.keys(byQuality).forEach((q) => {
    byQuality[q].sort((a, b) => {
      const rank = (srv: string) => {
        const s = String(srv || "").toLowerCase();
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
  for (let round = 0; picked.length < limit; round++) {
    let added = false;
    for (let i = 0; i < order.length && picked.length < limit; i++) {
      const bucket = byQuality[order[i]];
      if (bucket && bucket[round]) {
        picked.push(bucket[round]);
        added = true;
      }
    }
    if (!added) break;
  }
  return picked;
}

export const getStream = async function ({
  link,
  signal,
  providerContext,
}: {
  link: string;
  signal?: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Stream[]> {
  const raw = String(link || "").trim();
  if (!raw) throw new Error("Missing stream link.");
  const decoded = decodeHashMeta(raw);
  const cleanUrl = decoded.cleanUrl;
  const meta = decoded.meta || {};
  const play4u = buildPlay4uStream(cleanUrl, meta);
  const results: Stream[] = [];
  const seenUrls: Record<string, boolean> = Object.create(null);

  const pushUnique = (item: Stream | null) => {
    if (item && item.link && !seenUrls[item.link]) {
      seenUrls[item.link] = true;
      results.push(item);
    }
  };

  if (cleanUrl.indexOf("/get?") !== -1) {
    const primary = await resolveMirror(
      {
        url: cleanUrl,
        server: meta.server || "Mirror",
        quality: meta.quality || "HD",
        languages: meta.languages || "",
      },
      providerContext,
      signal,
    );
    pushUnique(primary);

    if (meta.pageUrl) {
      try {
        const pageRes = await providerContext.axios.get(meta.pageUrl, {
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
        const siblings = selectBalancedSiblings(
          parseStreamripPage($),
          cleanUrl,
          meta.quality,
          5,
        );
        const settled = await resolveSequentialPool(
          siblings,
          providerContext,
          signal,
          1,
        );
        settled.sort(
          (a, b) =>
            serverPriority(a, meta.quality) - serverPriority(b, meta.quality),
        );
        settled.forEach(pushUnique);
      } catch {}
    }
    pushUnique(play4u);
    if (results.length) return results;
    throw new Error(
      "No direct playable stream returned by this mirror; try another mirror.",
    );
  }

  // Play4u embed card or TV episode: put Play4u Embed first, then direct Streamrip mirrors
  pushUnique(play4u);
  const pageUrl =
    cleanUrl.indexOf("streamrip.fun/") !== -1 ? cleanUrl : meta.pageUrl || "";
  if (pageUrl) {
    try {
      const targetRes = await providerContext.axios.get(pageUrl, {
        headers: {
          ...providerContext.commonHeaders,
          Accept: "text/html,application/xhtml+xml,*/*",
          Referer: STREAMRIP + "/",
        },
        signal,
        timeout: 15000,
      });
      const $page = providerContext.cheerio.load(
        typeof targetRes.data === "string" ? targetRes.data : "",
      );
      const mirrors = selectBalancedSiblings(
        parseStreamripPage($page),
        "",
        meta.quality || "1080p",
        6,
      );
      const resolvedList = await resolveSequentialPool(
        mirrors,
        providerContext,
        signal,
        1,
      );
      resolvedList.sort(
        (a, b) =>
          serverPriority(a, meta.quality) - serverPriority(b, meta.quality),
      );
      resolvedList.forEach(pushUnique);
    } catch {}
  }

  if (results.length) return results;
  throw new Error("No streams available for this title.");
};
