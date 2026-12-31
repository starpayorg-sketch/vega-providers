import { ProviderContext, Stream } from "../types";
import { hubcloudExtractor } from "../extractors/hubcloud";
import { vegadriveExtractor } from "../extractors/vegadrive";
import { throwProviderError } from "../providerErrors";

const headers = {
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
  "Cache-Control": "no-store",
  "Accept-Language": "en-US,en;q=0.9",
  DNT: "1",
  "sec-ch-ua":
    '"Not_A Brand";v="8", "Chromium";v="120", "Microsoft Edge";v="120"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Windows"',
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "none",
  "Upgrade-Insecure-Requests": "1",
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0",
};

function isDownloadOnlyServer(server: string = ""): boolean {
  const s = server.toLowerCase();
  return (
    s.includes("google cdn") ||
    s.includes("download only") ||
    s.includes("gdrive")
  );
}

async function orderVegaStreams(
  streams: Stream[],
  providerContext: ProviderContext,
  isDownload?: boolean,
): Promise<Stream[]> {
  if (streams.length <= 1) return streams;

  if (!isDownload) {
    const playable: Stream[] = [];
    const downloadOnly: Stream[] = [];
    for (const stream of streams) {
      if (isDownloadOnlyServer(stream.server)) {
        downloadOnly.push(stream);
      } else {
        playable.push(stream);
      }
    }
    return [...playable, ...downloadOnly];
  }

  let preferredServer = "auto";
  try {
    preferredServer = (
      (await providerContext?.kvStore?.get<string>("vega_preferredDownloadServer")) ||
      (await providerContext?.kvStore?.get<string>("preferredDownloadServer")) ||
      "auto"
    )
      .toLowerCase()
      .trim();
  } catch {}

  if (!preferredServer || preferredServer === "auto") {
    return streams;
  }

  const preferred: Stream[] = [];
  const rest: Stream[] = [];
  for (const stream of streams) {
    if ((stream.server || "").toLowerCase().includes(preferredServer)) {
      preferred.push(stream);
    } else {
      rest.push(stream);
    }
  }
  return [...preferred, ...rest];
}

function extractFastdlStream(html: unknown): Stream | null {
  if (typeof html !== "string") return null;
  const m = html.match(/reurl\s*=\s*["']([^"']+)["']/);
  if (!m?.[1]) return null;
  let targetUrl = m[1];
  if (targetUrl.includes("link=")) {
    const raw = targetUrl.split("link=")[1];
    try {
      targetUrl = decodeURIComponent(raw);
    } catch {
      targetUrl = raw;
    }
  }
  if (!targetUrl.includes("googleusercontent.com") && !targetUrl.startsWith("http")) {
    return null;
  }
  return {
    server: "Instant (Google CDN)",
    link: targetUrl,
    type: "mkv",
  };
}

async function resolveFastdlUrl(
  fastdlUrl: string,
  referer: string,
  axios: ProviderContext["axios"],
  commonHeaders: Record<string, string>,
  signal: AbortSignal,
): Promise<Stream | null> {
  try {
    const fastdlRes = await axios.get(fastdlUrl, {
      headers: { ...commonHeaders, Referer: referer },
      signal,
      timeout: 7000,
    });
    return extractFastdlStream(fastdlRes.data);
  } catch (e: any) {
    console.log("FastDL error:", e?.message);
    return null;
  }
}

export async function getStream({
  link,
  type,
  signal,
  providerContext,
  isDownload,
}: {
  link: string;
  type: string;
  signal: AbortSignal;
  providerContext: ProviderContext;
  isDownload?: boolean;
}) {
  const { axios, cheerio, commonHeaders } = providerContext;
  try {
    const streamLinks: Stream[] = [];
    const pushUnique = (items: Array<Stream | null | undefined> | undefined) => {
      if (!Array.isArray(items)) return;
      for (const s of items) {
        if (s?.link && !streamLinks.some((existing) => existing.link === s.link)) {
          streamLinks.push(s);
        }
      }
    };
    console.log("dotlink", link);

    let hubcloudUrl = link;
    let vegadriveUrl = "";

    if (link.startsWith("{") && link.endsWith("}")) {
      try {
        const parsed = JSON.parse(link);
        if (parsed.hubcloud) hubcloudUrl = parsed.hubcloud;
        if (parsed.vegadrive) vegadriveUrl = parsed.vegadrive;
      } catch (e) {
        // Ignore json parse error
      }
    } else if (link.includes("vegadrive") || link.includes("one.vegadrive")) {
      vegadriveUrl = link;
      hubcloudUrl = "";
    }

    // Direct fastdl episode links (from G-Direct [Instant] lists) resolve straight to Google CDN.
    if (!vegadriveUrl && /fastdl\./i.test(hubcloudUrl)) {
      const directFastdl = await resolveFastdlUrl(
        hubcloudUrl,
        hubcloudUrl.split("/").slice(0, 3).join("/"),
        axios,
        commonHeaders,
        signal,
      );
      if (directFastdl) {
        return await orderVegaStreams([directFastdl], providerContext, isDownload);
      }
    }

    if (vegadriveUrl && hubcloudUrl) {
      const [vdStreams, hcStreams] = await Promise.all([
        vegadriveExtractor(vegadriveUrl, axios, providerContext).catch((e: any) => {
          console.log("vegadrive error:", e?.message);
          return [] as Stream[];
        }),
        hubcloudExtractor(
          hubcloudUrl,
          signal,
          axios,
          cheerio,
          commonHeaders,
          providerContext,
          isDownload,
          "vega",
        ).catch((e: any) => {
          console.log("hubcloud error:", e?.message);
          return [] as Stream[];
        }),
      ]);
      pushUnique(vdStreams);
      pushUnique(hcStreams);
      if (streamLinks.length > 0) {
        return await orderVegaStreams(streamLinks, providerContext, isDownload);
      }
      return [];
    }

    if (vegadriveUrl) {
      try {
        pushUnique(await vegadriveExtractor(vegadriveUrl, axios, providerContext));
      } catch (e: any) {
        console.log("vegadrive error:", e?.message);
      }
    }

    if (!hubcloudUrl) {
      if (streamLinks.length > 0) {
        return await orderVegaStreams(streamLinks, providerContext, isDownload);
      }
    }

    link = hubcloudUrl;

    if (!link.includes("cloud")) {
      try {
        const dotlinkRes = await axios.get(link, {
          headers: { ...commonHeaders, Referer: link.split("/").slice(0, 3).join("/") },
          signal,
          timeout: 8000,
        });
        const dotlinkText = dotlinkRes.data;
        const inlineFastdl = extractFastdlStream(dotlinkText);
        if (inlineFastdl) {
          pushUnique([inlineFastdl]);
        }

        const $ = cheerio.load(dotlinkText);

        // 1. FastDL / G-Direct (Instant Google CDN stream)
        const gDirectLink = $(
          "a:contains('G-Direct'), a:contains('Instant'), a[href*='fastdl']",
        ).attr("href");

        // 2. V-Cloud / HubCloud & VegaDrive
        const pageVdLink = $(
          "a:contains('Vega Drive'), a[href*='vegadrive']",
        ).attr("href");
        const vcloudAnchor = $(
          "a:contains('V-Cloud'), a:contains('HubCloud'), a[href*='vcloud'], a[href*='hubcloud']",
        );
        const vlink =
          vcloudAnchor.attr("href") ||
          (typeof dotlinkText === "string"
            ? (dotlinkText.match(/<a\s+href="([^"]*cloud\.[^"]*)"/i) || [])[1]
            : undefined);

        // 3. Filepress link
        const filepressAnchor = $(
          '.btn.btn-sm.btn-outline[style*="rgb(252,185,0)"], a:contains("Filepress"), a[href*="filepress"], a[href*="filebee"]',
        ).first();
        const filepressLink =
          filepressAnchor.attr("href") || filepressAnchor.parent().attr("href");

        const [fastdlStream, vdStreams, hcStreams, fpStream] = await Promise.all([
          !inlineFastdl && gDirectLink
            ? resolveFastdlUrl(gDirectLink, link, axios, commonHeaders, signal)
            : Promise.resolve(null),
          pageVdLink
            ? vegadriveExtractor(pageVdLink, axios, providerContext).catch((e: any) => {
                console.log("vegadrive dotlink error:", e?.message);
                return [] as Stream[];
              })
            : Promise.resolve([] as Stream[]),
          vlink
            ? hubcloudExtractor(
                vlink,
                signal,
                axios,
                cheerio,
                commonHeaders,
                providerContext,
                isDownload,
                "vega",
              ).catch((e: any) => {
                console.log("HubCloud vcloud error:", e?.message);
                return [] as Stream[];
              })
            : Promise.resolve([] as Stream[]),
          (async (): Promise<Stream | null> => {
            if (!filepressLink) return null;
            try {
              const filepressID = filepressLink.split("/").pop();
              const filepressBaseUrl = filepressLink.split("/").slice(0, -2).join("/");
              const filepressTokenRes = await axios.post(
                filepressBaseUrl + "/api/file/downlaod/",
                {
                  id: filepressID,
                  method: "indexDownlaod",
                  captchaValue: null,
                },
                {
                  headers: {
                    "Content-Type": "application/json",
                    Referer: filepressBaseUrl,
                  },
                  signal,
                  timeout: 3500,
                },
              );
              if (filepressTokenRes.data?.status) {
                const filepressToken = filepressTokenRes.data?.data;
                const filepressStreamLink = await axios.post(
                  filepressBaseUrl + "/api/file/downlaod2/",
                  {
                    id: filepressToken,
                    method: "indexDownlaod",
                    captchaValue: null,
                  },
                  {
                    headers: {
                      "Content-Type": "application/json",
                      Referer: filepressBaseUrl,
                    },
                    signal,
                    timeout: 3500,
                  },
                );
                if (filepressStreamLink.data?.data?.[0]) {
                  return {
                    server: "filepress",
                    link: filepressStreamLink.data.data[0],
                    type: "mkv",
                  };
                }
              }
            } catch (error: any) {
              console.log("filepress error:", error?.message);
            }
            return null;
          })(),
        ]);

        // Deterministic order preserves existing playback/download ranking without sequential stalls.
        pushUnique([fastdlStream]);
        pushUnique(vdStreams);
        pushUnique(hcStreams);
        pushUnique([fpStream]);
      } catch (err: any) {
        console.log("dotlink error:", err?.message);
      }
    } else {
      const hcStreams = await hubcloudExtractor(
        link,
        signal,
        axios,
        cheerio,
        commonHeaders,
        providerContext,
        isDownload,
        "vega",
      );
      if (Array.isArray(hcStreams)) {
        streamLinks.push(...hcStreams);
      }
    }

    if (streamLinks.length > 0) {
      return await orderVegaStreams(streamLinks, providerContext, isDownload);
    }

    const fallbackStreams = await hubcloudExtractor(
      link,
      signal,
      axios,
      cheerio,
      commonHeaders,
      providerContext,
      isDownload,
      "vega",
    );
    return Array.isArray(fallbackStreams)
      ? await orderVegaStreams(fallbackStreams, providerContext, isDownload)
      : fallbackStreams;
  } catch (error: any) {
    throwProviderError("Vega", "stream", error);
  }
}
