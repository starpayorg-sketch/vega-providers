import { EpisodeLink, ProviderContext } from "../types";
import { throwProviderError } from "../providerErrors";
import { getCinemetaMeta } from "../getCinemetaMeta";
import { enrichEpisodes, readEpisodeContext } from "./cinemeta";
import { enrichEpisodesWithSkipTimings } from "../theintrodb";
import { annotateEpisodeLinks } from "../tracking";

export const getEpisodes = async function ({
  url,
  providerContext,
}: {
  url: string;
  providerContext: ProviderContext;
}): Promise<EpisodeLink[]> {
  const { axios, cheerio, commonHeaders: headers } = providerContext;
  console.log("getEpisodeLinks", url);
  try {
    const context = readEpisodeContext(url);
    const res = await axios.get(context.requestUrl, {
      headers: {
        ...headers,
        Referer: new URL(context.requestUrl).origin + "/",
        "User-Agent":
          headers?.["User-Agent"] ||
          headers?.["user-agent"] ||
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0",
      },
      timeout: 10000,
    });
    const $ = cheerio.load(res.data);
    const container = $(
      ".entry-content,.entry-inner,main#main-content,main",
    ).first();
    container.find(".unili-content,.code-block-1").remove();
    const episodes: EpisodeLink[] = [];
    container.find("h3, h4, h5, p").each((index, element) => {
      const el = $(element);
      const text = el.text().trim();
      if (/episodes?\s*[:\d\-]/i.test(text) || /e\d{1,3}\b/i.test(text) || /^episode\s*\d+/i.test(text)) {
        const title = text
          .replace(/\s+/g, " ")
          .trim()
          .replace(/^[-:\s]+|[-:\s]+$/g, "")
          .replace(/^episodes?\s*:\s*/i, "Episode ");

        let nextP = el.next();
        while (nextP.length && !nextP.is("p") && !nextP.find("a[href]").length) {
          nextP = nextP.next();
        }

        const vcloudLink = nextP
          .find(
            "a[href*='vcloud'], a[href*='hubcloud'], a:contains('V-Cloud'), a:contains('HubCloud')",
          )
          .attr("href");
        const vegadriveLink = nextP
          .find("a[href*='vegadrive'], a:contains('Vega Drive')")
          .attr("href");
        let link = "";
        if (vcloudLink && vegadriveLink) {
          link = JSON.stringify({ hubcloud: vcloudLink, vegadrive: vegadriveLink });
        } else {
          link =
            vcloudLink ||
            vegadriveLink ||
            nextP.find("a[href*='fastdl']").attr("href") ||
            nextP.find(".btn-outline").parent().attr("href") ||
            nextP.find(".btn-outline").attr("href") ||
            nextP.find("a[href]").first().attr("href") ||
            "";
        }

        if (title && link && !episodes.some((e) => e.title === title)) {
          episodes.push({ title, link });
        }
      }
    });

    // Fallback for single-file / batch-pack Nexdrive pages without episode headings (e.g. HubCloud-Direct zip packs).
    if (episodes.length === 0) {
      const directCloud = container
        .find("a[href*='vcloud'], a[href*='hubcloud'], a:contains('V-Cloud'), a:contains('HubCloud')")
        .attr("href");
      const directVd = container
        .find("a[href*='vegadrive'], a:contains('Vega Drive')")
        .attr("href");
      const directFastdl = container
        .find("a[href*='fastdl'], a:contains('G-Direct')")
        .attr("href");
      const fallbackLink =
        directCloud && directVd
          ? JSON.stringify({ hubcloud: directCloud, vegadrive: directVd })
          : directCloud || directVd || directFastdl || "";
      if (fallbackLink) {
        const headingText = $("title, h1, .post-title").text();
        const isPack = /\b(?:zip|batch|complete\s*pack)\b/i.test(headingText);
        episodes.push({
          title: isPack ? "Complete Pack" : "Episode 1",
          link: fallbackLink,
        });
      }
    }

    const quickDownload = await providerContext.kvStore?.get<boolean>("vega_quickDownload");
    const skipTimings = await providerContext.kvStore?.get<boolean>("vega_skipTimings");

    if (!context.imdbId || !context.season) {
      return annotateEpisodeLinks(episodes, context.season).map((e) => ({
        ...e,
        quickDownload: quickDownload ?? true,
      }));
    }

    let enriched = annotateEpisodeLinks(episodes, context.season);
    try {
      const cinemeta = await getCinemetaMeta(
        context.imdbId,
        "series",
        providerContext,
      );
      if (cinemeta) {
        enriched = enrichEpisodes(episodes, cinemeta.videos || [], context.season);
      }
    } catch (e) {
      console.warn("Vega: Cinemeta episode lookup failed", e);
    }

    if (skipTimings ?? true) {
      try {
        enriched = await enrichEpisodesWithSkipTimings(
          enriched,
          context.imdbId,
          context.season,
          providerContext,
        );
      } catch (e) {
        console.warn("Vega: Skip timings lookup failed", e);
      }
    }

    return enriched.map((e) => ({
      ...e,
      quickDownload: quickDownload ?? true,
    }));
  } catch (err) {
    throwProviderError("Vega", "episodes", err);
  }
};
