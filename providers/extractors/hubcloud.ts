import { throwProviderError } from "../providerErrors";
import { ProviderContext } from "../types";
import { gofileExtractor } from "./gofile";
import { transferitExtractor } from "./transferit";

const HUBCLOUD_FALLBACK_HOSTS = [
  "hubcloud.mov",
  "hubcloud.club",
  "hubcloud.pw",
  "hubcloud.one",
];

function isHubCloudHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (!lower || lower.endsWith(".example")) return false;
  return /^(?:[^.]+\.)?hubcloud\.[a-z0-9-]+$/i.test(lower);
}

function isTboxLink(url: string, label: string = ""): boolean {
  return /\/drive\/zd\//i.test(url) || /\btbox\b/i.test(label);
}

function isHubCloudLandingUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (!isHubCloudHost(parsed.hostname)) return false;
    return (
      /^\/(?:drive|box)(?:\/|$)/i.test(parsed.pathname) ||
      parsed.searchParams.has("id")
    );
  } catch {
    return true;
  }
}

function unwrapQueryLink(url: string): string {
  const idx = url.indexOf("?link=");
  if (idx === -1) return url;
  let inner = url.slice(idx + 6);
  if (/^https?%3A/i.test(inner)) {
    try {
      inner = decodeURIComponent(inner);
    } catch {}
  }
  return /^https?:\/\//i.test(inner) ? inner : url;
}

function isHtmlResponse(headers: any, data?: unknown): boolean {
  if (headers) {
    const ct =
      typeof headers.get === "function"
        ? headers.get("content-type")
        : headers["content-type"] || headers["Content-Type"];
    if (
      typeof ct === "string" &&
      /text\/html|application\/xhtml\+xml/i.test(ct)
    ) {
      return true;
    }
  }
  return (
    typeof data === "string" && /^\s*(?:<!doctype|<html)\b/i.test(data)
  );
}

function isValidDirectGdriveUrl(
  candidate: string,
  originalLink: string,
): boolean {
  if (!candidate || candidate === originalLink) return false;
  if (!/^https?:\/\//i.test(candidate)) return false;
  if (isTboxLink(candidate)) return false;
  if (isHubCloudLandingUrl(candidate)) return false;
  return true;
}

async function resolveGdriveRedirect(
  link: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  axios: any,
): Promise<string | null> {
  const probeHeaders = { ...headers, Range: "bytes=0-0" };
  let cur = link;
  let sawHtml = false;
  let lastRedirectedUrl = "";

  try {
    for (let hop = 0; hop < 3; hop++) {
      const res = await axios.get(cur, {
        headers: probeHeaders,
        signal,
        maxRedirects: 0,
        validateStatus: (s: number) => s >= 200 && s < 400,
      });
      const location = res?.headers?.location || res?.headers?.Location;
      if (res?.status >= 300 && res?.status < 400 && location) {
        cur = new URL(String(location), cur).href;
        lastRedirectedUrl = cur;
        if (cur.includes("googleusercontent")) {
          const unwrapped = unwrapQueryLink(cur);
          return isValidDirectGdriveUrl(unwrapped, link) ? unwrapped : null;
        }
        continue;
      }

      if (isHtmlResponse(res?.headers, res?.data)) {
        sawHtml = true;
        return null;
      }

      const responseUrl =
        res?.request?.res?.responseUrl || res?.request?.responseURL;
      const finalUrl =
        typeof responseUrl === "string" && responseUrl ? responseUrl : cur;
      const unwrapped = unwrapQueryLink(finalUrl);
      if (isValidDirectGdriveUrl(unwrapped, link)) {
        return unwrapped;
      }
      break;
    }
  } catch (err: any) {
    if (isHtmlResponse(err?.response?.headers, err?.response?.data)) {
      sawHtml = true;
    }
  }

  if (sawHtml) return null;

  if (lastRedirectedUrl) {
    const unwrapped = unwrapQueryLink(lastRedirectedUrl);
    if (isValidDirectGdriveUrl(unwrapped, link)) {
      return unwrapped;
    }
  }

  try {
    if (typeof fetch !== "undefined") {
      const fRes = await fetch(link, {
        headers: probeHeaders,
        signal,
        redirect: "follow",
      });
      try {
        fRes.body?.cancel?.();
      } catch {}
      if (!fRes.ok || isHtmlResponse(fRes.headers)) {
        return null;
      }
      const unwrapped = unwrapQueryLink(fRes.url || "");
      if (isValidDirectGdriveUrl(unwrapped, link)) {
        return unwrapped;
      }
    }
  } catch {}

  return null;
}

async function fetchUrlWithWaf(
  targetUrl: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  axios: any,
  openWebView?: ProviderContext["openWebView"],
): Promise<any> {
  const targetBaseUrl = targetUrl.split("/").slice(0, 3).join("/");
  try {
    return await axios(`${targetUrl}`, { headers, signal });
  } catch (error: any) {
    if (error?.response?.status === 403) {
      if (openWebView) {
        console.log(
          `hubcloudExtractor: WAF detected (403) for ${targetUrl}, using solver...`,
        );
        const cleanHeaders = { ...headers, Referer: targetBaseUrl };

        const wafResult = await openWebView(targetBaseUrl, {
          title: "Solve the captcha below and click done",
          description: "Required to bypass anti-bot protection.",
          headers: cleanHeaders,
          waitForCookie: "cf_clearance",
          force: true,
        });
        if (wafResult.userAgent) headers["User-Agent"] = wafResult.userAgent;
        headers["Cookie"] =
          (headers["Cookie"] ? headers["Cookie"] + "; " : "") +
          wafResult.cookies;
        return await axios(`${targetUrl}`, { headers, signal });
      }
      console.log(
        `hubcloudExtractor: 403 Forbidden for ${targetUrl}, but openWebView solver is not available!`,
      );
    }
    throw error;
  }
}

async function fetchInitialHubCloudPage(
  initialLink: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  axios: any,
  openWebView?: ProviderContext["openWebView"],
): Promise<{ res: any; resolvedLink: string; baseUrl: string }> {
  const initialBaseUrl = initialLink.split("/").slice(0, 3).join("/");
  try {
    const res = await fetchUrlWithWaf(
      initialLink,
      headers,
      signal,
      axios,
      openWebView,
    );
    return { res, resolvedLink: initialLink, baseUrl: initialBaseUrl };
  } catch (initialError: any) {
    if (initialError?.response || signal?.aborted) {
      throw initialError;
    }

    let parsed: URL | null = null;
    try {
      parsed = new URL(initialLink);
    } catch {}

    if (!parsed || !isHubCloudHost(parsed.hostname)) {
      throw initialError;
    }

    const failedHost = parsed.hostname.toLowerCase();
    for (const host of HUBCLOUD_FALLBACK_HOSTS) {
      if (host.toLowerCase() === failedHost) continue;
      const candidateUrlObj = new URL(parsed.href);
      candidateUrlObj.hostname = host;
      const candidateUrl = candidateUrlObj.href;
      try {
        console.log(`hubcloudExtractor: retrying unreachable host on ${candidateUrl}`);
        const res = await fetchUrlWithWaf(
          candidateUrl,
          headers,
          signal,
          axios,
          openWebView,
        );
        return {
          res,
          resolvedLink: candidateUrl,
          baseUrl: candidateUrl.split("/").slice(0, 3).join("/"),
        };
      } catch (fallbackError: any) {
        if (fallbackError?.response?.status === 403 || signal?.aborted) {
          throw fallbackError;
        }
      }
    }

    throw initialError;
  }
}

function decodeBase64Flexible(value: string): string {
  if (!value) return "";
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const padLen = (4 - (normalized.length % 4)) % 4;
    return atob(normalized + "=".repeat(padLen));
  } catch {
    return "";
  }
}

const hubcloudDecode = function (value: string) {
  if (value === undefined) {
    return "";
  }
  return decodeBase64Flexible(value.toString());
};

const extractUrlFromScript = (html: string): string => {
  if (typeof html !== "string") return "";
  const doubleAtobMatch = html.match(
    /(?:var|let|const)\s+\w+\s*=\s*atob\(\s*atob\(\s*['"]([^'"]+)['"]\s*\)\s*\)/,
  );
  if (doubleAtobMatch?.[1]) {
    const decoded = decodeBase64Flexible(decodeBase64Flexible(doubleAtobMatch[1]));
    if (decoded) return decoded;
  }
  const singleAtobMatch = html.match(
    /(?:var|let|const)\s+url\s*=\s*atob\(\s*['"]([^'"]+)['"]\s*\)/,
  );
  if (singleAtobMatch?.[1]) {
    const decoded = decodeBase64Flexible(singleAtobMatch[1]);
    if (decoded) return decoded;
  }
  const plainMatch = html.match(/(?:var|let|const)\s+url\s*=\s*['"]([^'"]+)['"]/);
  return (
    hubcloudDecode(plainMatch?.[1]?.split("r=")?.[1] ?? "") ||
    plainMatch?.[1] ||
    ""
  );
};

async function verifyDirectMediaUrl(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  axios: any,
): Promise<boolean> {
  if (!axios || typeof axios.get !== "function") return true;
  try {
    const res = await axios.get(url, {
      headers: { ...headers, Range: "bytes=0-0" },
      signal,
      maxRedirects: 5,
      timeout: 3000,
      validateStatus: () => true,
    });
    const status = res?.status;
    if (typeof status === "number" && status >= 400) {
      return false;
    }
    if (isHtmlResponse(res?.headers, res?.data)) {
      return false;
    }
    const ctRaw =
      typeof res?.headers?.get === "function"
        ? res.headers.get("content-type")
        : res?.headers?.["content-type"] || res?.headers?.["Content-Type"];
    if (
      typeof ctRaw === "string" &&
      /application\/xml|text\/xml|application\/json/i.test(ctRaw)
    ) {
      return false;
    }
    return true;
  } catch (err: any) {
    if (typeof err?.response?.status === "number" && err.response.status >= 400) {
      return false;
    }
    const code = String(err?.code || err?.cause?.code || "");
    if (
      signal?.aborted ||
      /^(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|ECONNABORTED|ERR_NETWORK|UND_ERR_)/.test(
        code,
      )
    ) {
      return false;
    }
    return true;
  }
}

const getPixelDrainUrl = (html: string) => {
  const match = html.match(/var\s+pxl\s*=\s*['"]([^'"]+)['"];?/i);
  return match?.[1] || "";
};

const getRedirectedPixelDrainUrl = (
  ...htmlSources: Array<string | undefined>
) => {
  for (const html of htmlSources) {
    if (!html) {
      continue;
    }

    const redirectedUrl = getPixelDrainUrl(html);
    if (redirectedUrl) {
      return redirectedUrl;
    }
  }

  return "";
};



async function resolveGofileLink(
  gofileLink: string,
  axios: any,
  providerContext?: any,
) {
  try {
    const gofileUrl = new URL(gofileLink);
    const id = gofileUrl.pathname.split("/").filter(Boolean).pop();
    if (!id) return null;
    const gfResult = await gofileExtractor(id, axios, providerContext);
    if (!gfResult?.link || !gfResult?.token) return null;
    return {
      server: "Gofile",
      link: gfResult.link,
      type: "mkv",
      headers: {
        Referer: "https://gofile.io/",
        Cookie: `accountToken=${gfResult.token}`,
      },
    };
  } catch (error) {
    console.log("hubcloudExtractor: resolveGofileLink error:", error);
    return null;
  }
}

export async function hubcloudExtractor(
  link: string,
  signal: AbortSignal,
  axios: any,
  cheerio: any,
  headers: Record<string, string>,
  providerContext?: ProviderContext,
  isDownload?: boolean,
  providerValue?: string,
) {
  try {
    const reqHeaders: Record<string, string> = { ...headers };
    console.log("hubcloudExtractor", link);
    // console.log("headers", headers);
    const streamLinks: any[] = [];
    const openWebView = providerContext?.openWebView;

    const initialPage = await fetchInitialHubCloudPage(
      link,
      reqHeaders,
      signal,
      axios,
      openWebView,
    );
    const resolvedLink = initialPage.resolvedLink;
    const baseUrl = initialPage.baseUrl;
    const vLinkRes = initialPage.res;

    const vLinkText = vLinkRes.data;
    const $vLink = cheerio.load(vLinkText);

    // Check if initial page contains any direct Gofile download button/links
    const vLinkGofileBtns = $vLink("a[href*='gofile.io']");
    const preTasks: Array<Promise<any>> = [];
    for (const el of vLinkGofileBtns) {
      const gfHref = $vLink(el).attr("href");
      if (gfHref) {
        preTasks.push(resolveGofileLink(gfHref, axios, providerContext));
      }
    }

    let vcloudLink =
      extractUrlFromScript(vLinkText) ||
      $vLink("a#download[href]").attr("href") ||
      $vLink(".fa-file-download.fa-lg").parent().attr("href") ||
      resolvedLink;
    console.log("vcloudLink", vcloudLink);
    if (vcloudLink?.startsWith("/")) {
      vcloudLink = `${baseUrl}${vcloudLink}`;
      console.log("New vcloudLink", vcloudLink);
    }

    // If vcloudLink is directly a Gofile URL
    if (vcloudLink?.includes("gofile.io")) {
      preTasks.push(resolveGofileLink(vcloudLink, axios, providerContext));
    }

    let vcloudText = "";
    const step2Promise =
      vcloudLink && !vcloudLink.includes("gofile.io") && vcloudLink !== resolvedLink
        ? (async () => {
            try {
              const vcloudRes = await axios.get(vcloudLink, { headers: reqHeaders, signal });
              return typeof vcloudRes.data === "string" ? vcloudRes.data : "";
            } catch (error: any) {
              if (error.response?.status === 403 && openWebView) {
                console.log(
                  `hubcloudExtractor: WAF detected (403) for ${vcloudLink}, using solver...`,
                );
                const vcloudBaseUrl = vcloudLink.split("/").slice(0, 3).join("/");
                const cleanHeaders2 = { ...reqHeaders, Referer: vcloudBaseUrl };

                const wafResult = await openWebView(vcloudBaseUrl, {
                  title: "Solve the captcha below and click done",
                  description: "Required to bypass anti-bot protection.",
                  headers: cleanHeaders2,
                  waitForCookie: "cf_clearance",
                  force: true,
                });
                if (wafResult.userAgent) reqHeaders["User-Agent"] = wafResult.userAgent;
                reqHeaders["Cookie"] =
                  (reqHeaders["Cookie"] ? reqHeaders["Cookie"] + "; " : "") +
                  wafResult.cookies;
                const retryRes = await axios.get(vcloudLink, { headers: reqHeaders, signal });
                return typeof retryRes.data === "string" ? retryRes.data : "";
              }
              throw error;
            }
          })()
        : Promise.resolve("");

    const [preResults, fetchedVcloudText] = await Promise.all([
      Promise.all(preTasks),
      step2Promise,
    ]);
    for (const gfStream of preResults) {
      if (gfStream && !streamLinks.some((s) => s.link === gfStream.link)) {
        streamLinks.push(gfStream);
      }
    }
    vcloudText = fetchedVcloudText || (vcloudLink === resolvedLink ? vLinkText : "");
    const $ = cheerio.load(vcloudText);
    // console.log("vcloudRes", $.text());

    const seenHrefs = new Set<string>();
    const linkClass = $(
      ".btn-success.btn-lg.h6,.btn-danger,.btn-secondary,a.btn-primary.btn-lg,a.btn-info.btn-lg,a#pxl-1,a#fsl",
    );
    const redirectedPixelDrainUrl = getRedirectedPixelDrainUrl(
      vLinkText,
      vcloudText,
    );

    const buttonTasks: Array<Promise<any[]>> = [];
    for (const element of linkClass) {
      const itm = $(element);
      let link = (itm.attr("href") || "").trim();
      if (!link || link === "#" || link.startsWith("javascript:")) {
        continue;
      }
      if (seenHrefs.has(link)) continue;
      seenHrefs.add(link);

      switch (true) {
        case link.includes("pixeld"): {
          console.log("Pixeldrain link found:", link);
          if (!link.includes("api")) {
            if (
              redirectedPixelDrainUrl &&
              (link.includes("negn6f") || itm.attr("id") === "pxl-1")
            ) {
              console.log(
                "Special case for token negn6f",
                redirectedPixelDrainUrl,
              );
              link = redirectedPixelDrainUrl;
            }

            const token = link.split("/").pop()?.split("?")[0];
            const pdBase = link.split("/").slice(0, -2).join("/");
            link = `${pdBase}/api/file/${token}?download`;
          }
          streamLinks.push({ server: "Pixeldrain", link: link, type: "mkv" });
          break;
        }

        case link.includes(".dev") && !link.includes("/?id="): {
          const workerLink = link;
          buttonTasks.push(
            verifyDirectMediaUrl(workerLink, reqHeaders, signal, axios).then((ok) =>
              ok ? [{ server: "CF Worker", link: workerLink, type: "mkv" }] : [],
            ),
          );
          break;
        }

        case link.includes("hubcloud") || link.includes("/?id="): {
          if (isTboxLink(link, itm.text())) {
            console.log("hubcloudExtractor: skipping TBOX archive page:", link);
            break;
          }
          const gdriveCandidate = link;
          buttonTasks.push(
            (async () => {
              try {
                const newLink = await resolveGdriveRedirect(
                  gdriveCandidate,
                  reqHeaders,
                  signal,
                  axios,
                );
                if (newLink) {
                  return [
                    {
                      server: "GDrive (download only)",
                      link: newLink,
                      type: "mkv",
                    },
                  ];
                }
                console.log(
                  "hubcloudExtractor: skipping unresolved/HTML GDrive link:",
                  gdriveCandidate,
                );
              } catch (error) {
                console.log("hubcloudExtractor error in hubcloud link: ", error);
              }
              return [];
            })(),
          );
          break;
        }

        case link.includes("gofile.io"): {
          const gofileCandidate = link;
          buttonTasks.push(
            resolveGofileLink(gofileCandidate, axios, providerContext).then((gfStream) =>
              gfStream ? [gfStream] : [],
            ),
          );
          break;
        }

        case link.includes("transfer.it"): {
          const trMatch = link.match(/\/t\/([a-zA-Z0-9_-]+)/);
          if (trMatch?.[1]) {
            const transferId = trMatch[1];
            buttonTasks.push(
              transferitExtractor(transferId, axios, reqHeaders["User-Agent"])
                .then((ddl) =>
                  ddl ? [{ server: "Transfer.it", link: ddl, type: "mkv" }] : [],
                )
                .catch(() => []),
            );
          }
          break;
        }

        case link.includes("cloudflarestorage"): {
          const storageLink = link;
          buttonTasks.push(
            verifyDirectMediaUrl(storageLink, reqHeaders, signal, axios).then((ok) =>
              ok ? [{ server: "CF Storage", link: storageLink, type: "mkv" }] : [],
            ),
          );
          break;
        }

        case link.includes("fastdl") || link.includes("fsl."):
          streamLinks.push({ server: "FastDl", link: link, type: "mkv" });
          break;

        case link.includes("hubcdn") && !link.includes("/?id="):
          streamLinks.push({
            server: "HubCdn",
            link: link,
            type: "mkv",
          });
          break;

        default:
          if (link.includes(".mkv") || link.includes("?token=")) {
            const candidateUrl = link;
            buttonTasks.push(
              verifyDirectMediaUrl(candidateUrl, reqHeaders, signal, axios).then((ok) =>
                ok ? [{ server: "CF Worker", link: candidateUrl, type: "mkv" }] : [],
              ),
            );
          }
          break;
      }
    }

    if (buttonTasks.length > 0) {
      const settled = await Promise.all(buttonTasks);
      for (const batch of settled) {
        for (const item of batch) {
          if (item?.link && !streamLinks.some((s) => s.link === item.link)) {
            streamLinks.push(item);
          }
        }
      }
    }

    let preferredServer = "auto";
    try {
      const specificKey = providerValue
        ? `${providerValue}_preferredDownloadServer`
        : "";
      preferredServer = (
        (specificKey
          ? await providerContext?.kvStore?.get<string>(specificKey)
          : undefined) ||
        (await providerContext?.kvStore?.get<string>("preferredDownloadServer")) ||
        "auto"
      )
        .toLowerCase()
        .trim();
    } catch { }

    const getPriority = (serverName: string = "") => {
      const s = serverName.toLowerCase();
      if (
        isDownload &&
        preferredServer !== "auto" &&
        preferredServer !== "" &&
        s.includes(preferredServer)
      ) {
        return 0;
      }
      if (isDownload) {
        if (s.includes("cf storage") || s.includes("storage") || s.includes("resumable")) return 1;
        if (s.includes("gdrive") || s.includes("google") || s.includes("instant")) return 2;
        if (s.includes("pixeldrain")) return 3;
        if (s.includes("gofile")) return 4;
        if (s.includes("fastdl") || s.includes("fsl")) return 5;
        if (s.includes("hubcdn")) return 6;
        if (s.includes("cf worker") || s.includes("worker") || s.includes("fast cloud")) return 8;
        return 10;
      } else {
        if (s.includes("cf storage") || s.includes("storage")) return 1;
        if (s.includes("cf worker") || s.includes("worker") || s.includes("fast cloud")) return 2;
        if (s.includes("gofile")) return 3;
        if (s.includes("pixeldrain")) return 4;
        if (s.includes("fastdl") || s.includes("fsl")) return 5;
        if (s.includes("hubcdn")) return 6;
        if (s.includes("gdrive") || s.includes("google")) return 7;
        return 10;
      }
    };

    streamLinks.sort((a, b) => getPriority(a.server) - getPriority(b.server));



    console.log("streamLinks", streamLinks);
    return streamLinks;
  } catch (error: any) {
    throwProviderError("HubCloud", `extract ${link}`, error);
  }
}
