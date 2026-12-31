const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { buildSync, transformSync } = require("esbuild");
const cheerio = require("cheerio");

function loadBundledModule(entryRelPath, mocks = {}) {
  const result = buildSync({
    entryPoints: [path.join(__dirname, "..", entryRelPath)],
    bundle: true,
    format: "cjs",
    target: "es2015",
    write: false,
  });
  const mod = { exports: {} };
  const ctx = {
    module: mod,
    exports: mod.exports,
    require: (id) => {
      if (mocks[id]) return mocks[id];
      return require(id);
    },
    URL,
    URLSearchParams,
    AbortController,
    Response,
    Headers,
    atob: (s) => Buffer.from(s, "base64").toString("utf8"),
    btoa: (s) => Buffer.from(s, "utf8").toString("base64"),
    console: { log() {}, warn() {}, error() {} },
    fetch: mocks.fetch || (async () => new Response(JSON.stringify({ Vega: { url: "https://vegamoviez.im" } }), { status: 200, headers: { "Content-Type": "application/json" } })),
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(result.outputFiles[0].text, ctx);
  return mod.exports;
}

function loadHubcloud(fetchImpl) {
  const code = buildSync({
    entryPoints: [path.join(__dirname, "../providers/extractors/hubcloud.ts")],
    bundle: true,
    format: "cjs",
    target: "es2015",
    write: false,
  }).outputFiles[0].text;
  const mod = { exports: {} };
  vm.runInNewContext(code, {
    module: mod,
    exports: mod.exports,
    require,
    URL,
    atob: (s) => Buffer.from(s, "base64").toString("utf8"),
    console: { log() {}, warn() {}, error() {} },
    fetch: fetchImpl || (async () => { throw new Error("Unexpected fetch"); }),
  });
  return mod.exports.hubcloudExtractor;
}

function loadVegadrive() {
  const code = transformSync(
    fs.readFileSync(path.join(__dirname, "../providers/extractors/vegadrive.ts"), "utf8"),
    { loader: "ts", format: "cjs" },
  ).code;
  const mod = { exports: {} };
  const mocks = {
    "./buzzheavier": { buzzheavierExtractor: async () => null },
    "./transferit": { transferitExtractor: async () => null },
    "./gofile": { gofileExtractor: async () => null },
  };
  new Function("module", "exports", "require", code)(mod, mod.exports, (k) => mocks[k]);
  return mod.exports.vegadriveExtractor;
}

test("vega getMeta extracts series linkList from <hr>-less main-content pages", async () => {
  const { getMeta } = loadBundledModule("providers/vega/meta.ts");
  const html = `
    <html><body>
      <main id="main-content">
        <div class="vm3-premium-nav"><a href="https://rogmovies.hair">RogMovies</a></div>
        <h1 class="post-title">Download Hidden Marriage Love (Season 1) WebRip</h1>
        <h3>Series Info:</h3>
        <p><strong>Series Name:</strong> Hidden Marriage Love<br/><strong>Season:</strong> 1</p>
        <h3>Series-SYNOPSIS/PLOT:</h3>
        <p>Test plot summary.</p>
        <h2>Screenshots:</h2>
        <p><img src="https://img.example/poster.jpg" /></p>
        <h3><strong>Season 1 {Hindi-English} 720p WebRip x264 [50MB/E]</strong></h3>
        <p>
          <a href="https://nexdrive.beer/genxfm784776445352/">G-Direct [Instant]</a>
          <a href="https://nexdrive.beer/genxfm784776445353/">V-Cloud [Resumable]</a>
          <a href="https://nexdrive.beer/genxfm784776445362/">Batch/Zip [250MB]</a>
        </p>
        <h3><strong>Season 1 {Hindi-English} 1080p WebRip x264 [120MB/E]</strong></h3>
        <p>
          <a href="https://nexdrive.beer/genxfm784776445387/">G-Direct [Instant]</a>
          <a href="https://nexdrive.beer/genxfm784776445388/">V-Cloud [Resumable]</a>
        </p>
        <div class="tg-banner"><a href="https://vglist.lol/">Join Now</a></div>
      </main>
    </body></html>
  `;
  const info = await getMeta({
    link: "https://vegamoviez.im/download-hidden-marriage-love-season-1/",
    providerContext: {
      axios: {
        get: async (url) => {
          if (url.includes("cinemeta")) return { data: {} };
          return { data: html };
        },
      },
      cheerio,
      getBaseUrl: async () => "https://vegamoviez.im",
      commonHeaders: { "User-Agent": "test" },
    },
  });

  assert.equal(info.type, "series");
  assert.equal(info.linkList.length, 2);
  assert.equal(info.linkList[0].episodesLink, "https://nexdrive.beer/genxfm784776445353/");
  assert.equal(info.linkList[1].episodesLink, "https://nexdrive.beer/genxfm784776445388/");
});

test("vega getEpisodes extracts vcloud/hubcloud rows and falls back on single-pack zip pages", async () => {
  const { getEpisodes } = loadBundledModule("providers/vega/episodes.ts");
  const packHtml = `
    <html><head><title>12-12-12 (Season 1) Zip</title></head>
    <body><div class="entry-inner">
      <h4>Note: Use IDM</h4>
      <p><a href="https://hubcloud.mov/box/938gbzad92wmfyn"><button class="btn-outline">HubCloud-Direct</button></a></p>
    </div></body></html>
  `;
  const packEps = await getEpisodes({
    url: "https://nexdrive.baby/genxfm784776528189/",
    providerContext: {
      axios: { get: async () => ({ data: packHtml }) },
      cheerio,
      commonHeaders: { "User-Agent": "test" },
    },
  });
  assert.equal(packEps.length, 1);
  assert.equal(packEps[0].title, "Complete Pack");
  assert.equal(packEps[0].link, "https://hubcloud.mov/box/938gbzad92wmfyn");

  const multiHtml = `
    <html><body><div class="entry-inner">
      <h4>-:Episodes: 1:-</h4>
      <p><a href="https://vcloud.my/qe7l1hleeah7esb">V-Cloud [Resumable]</a></p>
      <h4>-:Episodes: 2:-</h4>
      <p><a href="https://hubcloud.mov/box/ep2">HubCloud-Direct</a></p>
    </div></body></html>
  `;
  const multiEps = await getEpisodes({
    url: "https://nexdrive.baby/genxfm784776445388/",
    providerContext: {
      axios: { get: async () => ({ data: multiHtml }) },
      cheerio,
      commonHeaders: { "User-Agent": "test" },
    },
  });
  assert.equal(multiEps.length, 2);
  assert.equal(multiEps[0].link, "https://vcloud.my/qe7l1hleeah7esb");
  assert.equal(multiEps[1].link, "https://hubcloud.mov/box/ep2");
});

test("vega getStream resolves direct fastdl G-Direct episode links", async () => {
  const { getStream } = loadBundledModule("providers/vega/stream.ts");
  const googleUrl = "https://video-downloads.googleusercontent.com/ADGPM2direct";
  const streams = await getStream({
    link: "https://fastdl.beer/embed?download=y6WMs8GlKxXale0OK7zvjuPA1",
    type: "series",
    signal: new AbortController().signal,
    providerContext: {
      axios: {
        get: async () => ({
          data: `<script>var reurl = "https://fastdl.beer/dl.php?link=${encodeURIComponent(googleUrl)}";</script>`,
        }),
      },
      cheerio,
      commonHeaders: { "User-Agent": "test" },
    },
  });

  assert.equal(streams.length, 1);
  assert.equal(streams[0].server, "Instant (Google CDN)");
  assert.equal(streams[0].link, googleUrl);
});

test("hubcloudExtractor decodes double atob, swaps pxl-1 decoy, drops 401/403 R2, and resolves transfer.it", async () => {
  const step2Url = "https://vcloud.my/qe7l1hleeah7esb?token=abc";
  const encodedStep2 = Buffer.from(Buffer.from(step2Url).toString("base64")).toString("base64");
  const step1Html = `<script>var url = atob(atob('${encodedStep2}'));</script>`;
  const step2Html = `
    <a href="https://pub-49bc80.r2.dev/dead?token=1" id="fsl" class="btn btn-success btn-lg h6">Download [FSL]</a>
    <a href="https://r2.cloudflarestorage.com/dead?X-Amz-Date=2026" class="btn btn-success btn-lg h6">Download [FSLv2]</a>
    <a href="https://pixeldrain.dev/u/negn6f" id="pxl-1" class="btn btn-success btn-lg h6">Download [PixelServer : 2]</a>
    <script>var pxl = "https://pixeldrain.dev/u/iDNAGG4H";</script>
    <a href="https://transfer.it/t/kzsbHWwFyR5R" class="btn btn-success btn-lg h6">Download [MGT Server]</a>
  `;

  const axios = async (url) => {
    if (url === "https://vcloud.my/qe7l1hleeah7esb") return { status: 200, data: step1Html };
    throw new Error(`Unexpected axios call: ${url}`);
  };
  axios.get = async (url) => {
    if (url === step2Url) return { status: 200, data: step2Html };
    if (url.includes("r2.dev")) {
      return { status: 403, headers: { "content-type": "text/html" }, data: "<html>Forbidden</html>" };
    }
    if (url.includes("r2.cloudflarestorage.com")) {
      return { status: 401, headers: { "content-type": "application/xml" }, data: "<Error/>" };
    }
    throw new Error(`Unexpected GET: ${url}`);
  };
  axios.post = async (url, body) => {
    assert.ok(url.includes("g.api.mega.co.nz"));
    if (body[0].a === "f") return { data: [{ f: [{ t: 0, h: "node1" }] }] };
    if (body[0].a === "g") return { data: [{ g: "https://fs.mega.co.nz/dl/file1" }] };
    throw new Error("Unexpected POST");
  };

  const extract = loadHubcloud();
  const streams = await extract(
    "https://vcloud.my/qe7l1hleeah7esb",
    new AbortController().signal,
    axios,
    cheerio,
    {},
    undefined,
    false,
    "vega",
  );

  assert.deepEqual(
    JSON.parse(JSON.stringify(streams.map((s) => [s.server, s.link]))),
    [
      ["Pixeldrain", "https://pixeldrain.dev/api/file/iDNAGG4H?download"],
      ["Transfer.it", "https://fs.mega.co.nz/dl/file1/video.mp4"],
    ],
  );
});

test("vegadriveExtractor uses pixeldrain.dev mirror", async () => {
  const extract = loadVegadrive();
  const streams = await extract(
    "https://one.vegadrive.me/s/share123",
    {
      get: async (url) => {
        if (url === "https://one.vegadrive.me/s/share123") return { status: 200, headers: {} };
        if (url.endsWith("/pixeldrain")) {
          return { status: 302, headers: { location: "https://pixeldrain.com/u/abc12345" } };
        }
        return { status: 404, headers: {} };
      },
    },
    { cheerio, commonHeaders: { "User-Agent": "test" } },
  );

  assert.equal(streams.length, 1);
  assert.equal(streams[0].server, "Pixeldrain");
  assert.equal(streams[0].link, "https://pixeldrain.dev/api/file/abc12345?download");
});
