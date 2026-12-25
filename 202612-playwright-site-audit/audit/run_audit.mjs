import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const args = process.argv.slice(2);
function getArg(flag, fallback) {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
}

const MODE = getArg("--mode", process.env.AUDIT_MODE || "daily");
const ONLY_SITE = (getArg("--site", process.env.ONLY_SITE || "all") || "all").trim().toLowerCase();
const CONFIG_PATH = process.env.SITES_CONFIG_PATH || "sites.json";
const OUT_DIR = path.resolve("out");
const SHOTS_DIR = path.join(OUT_DIR, "screenshots");

const BLOCKED_ANALYTICS = [
  "google-analytics.com",
  "googletagmanager.com",
  "analytics.google.com",
  "doubleclick.net",
  "stats.g.doubleclick.net",
  "region1.google-analytics.com",
];

const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const SKIP_SEO_EXT = /\.(xml|rss|json|txt|pdf|svg|png|jpe?g|webp|zip)$/i;
const SKIP_SCHEMES = /^(mailto:|tel:|javascript:|data:|blob:|#)/i;

function isBlockedAnalytics(urlStr) {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    return BLOCKED_ANALYTICS.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

function isSameOrigin(urlStr, baseOrigin) {
  try {
    return new URL(urlStr).origin === baseOrigin;
  } catch {
    return false;
  }
}

function slugFromUrl(urlStr) {
  const u = new URL(urlStr);
  const clean = u.pathname.replace(/^\/+|\/+$/g, "");
  return (clean || "home").replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 90);
}

function extractSecurityHeaders(headersObj) {
  const h = {};
  for (const [k, v] of Object.entries(headersObj || {})) {
    h[k.toLowerCase()] = v;
  }
  return {
    strictTransportSecurity: h["strict-transport-security"] || null,
    contentSecurityPolicy: h["content-security-policy"] || null,
    contentSecurityPolicyReportOnly: h["content-security-policy-report-only"] || null,
    xContentTypeOptions: h["x-content-type-options"] || null,
    xFrameOptions: h["x-frame-options"] || null,
    referrerPolicy: h["referrer-policy"] || null,
  };
}

async function fetchText(url, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": DESKTOP_UA },
      redirect: "follow",
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function discoverUrls(siteUrl, maxUrls = 150) {
  const origin = new URL(siteUrl).origin;
  const found = new Set([siteUrl.replace(/\/+$/, "") + "/"]);

  const candidates = [`${origin}/sitemap.xml`, `${origin}/sitemap-index.xml`];
  for (const sm of candidates) {
    const xml = await fetchText(sm);
    if (!xml) continue;
    const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1].trim());
    for (const loc of locs) {
      if (loc.endsWith(".xml")) {
        const child = await fetchText(loc);
        if (!child) continue;
        for (const cm of child.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
          if (isSameOrigin(cm[1], origin)) found.add(cm[1].trim());
        }
      } else if (isSameOrigin(loc, origin)) {
        found.add(loc);
      }
      if (found.size >= maxUrls) break;
    }
    if (found.size > 1) break;
  }
  return [...found].slice(0, maxUrls);
}

async function fetchWithRetry(url, opts = {}, retries = 1) {
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    try {
      const res = await fetch(url, {
        ...opts,
        headers: { "User-Agent": DESKTOP_UA, ...(opts.headers || {}) },
        signal: ctrl.signal,
      });
      return res;
    } catch (err) {
      lastErr = err;
      if (i < retries) await new Promise((r) => setTimeout(r, 800));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

async function probeExternal(url) {
  // Prefer HEAD, fall back to desktop-UA GET on 400/403/404/405/406/501 (e.g. PartnerStack HEAD 404)
  let res = await fetchWithRetry(url, { method: "HEAD", redirect: "follow" });
  if ([400, 403, 404, 405, 406, 501].includes(res.status)) {
    res = await fetchWithRetry(url, { method: "GET", redirect: "follow" });
  }
  return res.status;
}

async function checkLink(url) {
  if (!url || SKIP_SCHEMES.test(url)) return { bucket: "skip" };
  try {
    if (url.includes("/go/")) {
      const hop = await fetchWithRetry(url, { method: "GET", redirect: "manual" });
      const loc = hop.headers.get("location");
      const validRedirect = [301, 302, 307, 308].includes(hop.status) && /^https?:\/\//i.test(loc || "");
      if (!validRedirect) {
        return { bucket: "deadLinks", url, status: hop.status, error: "invalid_go_redirect" };
      }
      try {
        const destStatus = await probeExternal(loc);
        if (destStatus >= 400) {
          return { bucket: "externalWarnLinks", url, status: hop.status, targetUrl: loc, destStatus, error: `redirect_ok_target_${destStatus}` };
        }
        return { bucket: "ok", url, status: hop.status };
      } catch {
        return { bucket: "externalWarnLinks", url, status: hop.status, targetUrl: loc, destStatus: null, error: "redirect_ok_target_unreachable" };
      }
    }

    const status = await probeExternal(url);
    if (status === 404 || status === 410 || status >= 500) {
      return { bucket: "deadLinks", url, status, error: null };
    }
    if (status === 403 || status === 429) {
      return { bucket: "warnLinks", url, status, error: null };
    }
    return { bucket: "ok", url, status };
  } catch (err) {
    return { bucket: "warnLinks", url, status: null, error: String(err?.message || err) };
  }
}

async function scrollAndSettle(page) {
  await page.evaluate(async () => {
    const step = 700;
    const maxSteps = 28;
    for (let i = 0; i < maxSteps; i++) {
      window.scrollBy(0, step);
      await new Promise((r) => setTimeout(r, 180));
      if (window.scrollY + window.innerHeight >= document.body.scrollHeight) break;
    }
    const imgs = [...document.querySelectorAll("img")].filter((el) => {
      const src = el.getAttribute("src") || "";
      if (!src || src.startsWith("data:") || src.startsWith("blob:")) return false;
      const st = window.getComputedStyle(el);
      return st.display !== "none" && st.visibility !== "hidden" && el.naturalWidth !== 1;
    });
    await Promise.allSettled(
      imgs.map((img) =>
        img.complete
          ? img.decode?.().catch(() => {})
          : new Promise((resolve) => {
              img.addEventListener("load", () => img.decode?.().catch(() => {}).finally(resolve), { once: true });
              img.addEventListener("error", resolve, { once: true });
              setTimeout(resolve, 2500);
            })
      )
    );
    window.scrollTo(0, 0);
  });
}

async function auditSite(browser, site) {
  const origin = new URL(site.url).origin;
  const result = {
    id: site.id,
    name: site.name,
    url: site.url,
    optional: Boolean(site.optional),
    status: "ok",
    summary: {},
    deadLinks: [],
    warnLinks: [],
    externalWarnLinks: [],
    pages: [],
  };

  let homeRes;
  try {
    homeRes = await fetchWithRetry(site.url, { method: "GET", redirect: "follow" }, 1);
  } catch (err) {
    result.status = "unreachable";
    result.error = String(err?.cause?.code || err?.message || err);
    return result;
  }

  const homeHeaders = extractSecurityHeaders(Object.fromEntries(homeRes.headers.entries()));
  const urls = await discoverUrls(site.url, site.maxUrls || 150);

  const context = await browser.newContext({ userAgent: DESKTOP_UA, viewport: { width: 1440, height: 900 } });
  const mobileCtx = await browser.newContext({ userAgent: DESKTOP_UA, viewport: { width: 390, height: 844 }, isMobile: true });

  const goLinksFound = new Set();
  let total1pErrors = 0;
  let total3pWarnings = 0;
  let totalBrokenImgs = 0;
  let totalMissingSeo = 0;
  let shotsCaptured = 0;

  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    const page = await context.newPage();
    const blockedUrls = new Set();
    const consoleErrors = [];
    const failedRequests = [];
    const thirdPartyWarnings = [];

    await page.route("**/*", (route) => {
      const reqUrl = route.request().url();
      if (isBlockedAnalytics(reqUrl)) {
        blockedUrls.add(reqUrl);
        return route.abort();
      }
      return route.continue();
    });

    page.on("console", (msg) => {
      if (msg.type() !== "error") return;
      const locUrl = msg.location()?.url || "";
      if (locUrl && (blockedUrls.has(locUrl) || isBlockedAnalytics(locUrl))) return;
      const txt = msg.text();
      if (/net::ERR_FAILED/i.test(txt) && blockedUrls.size > 0 && !isSameOrigin(locUrl, origin)) return;
      if (locUrl && !isSameOrigin(locUrl, origin)) {
        thirdPartyWarnings.push(txt);
      } else {
        consoleErrors.push(txt);
      }
    });

    page.on("requestfailed", (req) => {
      const reqUrl = req.url();
      const errText = req.failure()?.errorText || "";
      if (blockedUrls.has(reqUrl) || isBlockedAnalytics(reqUrl)) return;
      if (errText === "net::ERR_ABORTED") return;
      if (!isSameOrigin(reqUrl, origin)) {
        thirdPartyWarnings.push(`${errText} ${reqUrl}`);
      } else {
        failedRequests.push(`${errText} ${reqUrl}`);
      }
    });

    let navResp = null;
    let loadError = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        navResp = await page.goto(url, { waitUntil: "load", timeout: 30000 });
        loadError = null;
        break;
      } catch (err) {
        loadError = String(err?.message || err);
        if (attempt === 0 && /Timeout/i.test(loadError)) {
          await new Promise((r) => setTimeout(r, 1000));
          continue;
        }
        break;
      }
    }

    const contentType = (navResp?.headers()?.["content-type"] || "").toLowerCase();
    const isHtml = contentType.includes("text/html") && !SKIP_SEO_EXT.test(new URL(url).pathname);

    if (!loadError && isHtml) {
      await scrollAndSettle(page);
    }

    const evalData = !loadError && isHtml
      ? await page.evaluate(() => {
          const brokenImgs = [...document.querySelectorAll("img")]
            .filter((el) => {
              const src = el.getAttribute("src") || "";
              if (!src || src.startsWith("data:") || src.startsWith("blob:")) return false;
              const st = window.getComputedStyle(el);
              if (st.display === "none" || st.visibility === "hidden") return false;
              if (el.naturalWidth === 1 && el.naturalHeight === 1) return false;
              return !el.complete || el.naturalWidth === 0;
            })
            .map((el) => el.getAttribute("src"));

          const links = [...document.querySelectorAll("a[href]")].map((a) => a.href);
          const robots = document.querySelector('meta[name="robots"]')?.getAttribute("content") || "";
          const title = document.title?.trim() || "";
          const metaDesc = document.querySelector('meta[name="description"]')?.getAttribute("content")?.trim() || "";
          const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute("href")?.trim() || "";
          const h1 = document.querySelector("h1")?.textContent?.trim() || "";
          return { brokenImgs, links, robots, title, metaDesc, canonical, h1 };
        })
      : { brokenImgs: [], links: [], robots: "", title: "", metaDesc: "", canonical: "", h1: "" };

    for (const l of evalData.links) {
      if (isSameOrigin(l, origin) && l.includes("/go/")) {
        goLinksFound.add(l);
      }
    }

    const isNoIndex = /noindex/i.test(evalData.robots);
    const isRedirect = navResp ? navResp.url() !== url && navResp.url() !== `${url}/` : false;
    const isIndexableHtml = isHtml && !isNoIndex && !isRedirect && !url.includes("/go/") && !url.endsWith("/404");

    const missingSeo = isIndexableHtml && (!evalData.title || !evalData.metaDesc || !evalData.canonical || !evalData.h1);
    if (missingSeo) totalMissingSeo += 1;

    total1pErrors += consoleErrors.length + failedRequests.length;
    total3pWarnings += thirdPartyWarnings.length;
    totalBrokenImgs += evalData.brokenImgs.length;

    const shouldShoot = isHtml && (MODE === "full" || i < 15);
    const shotPaths = {};
    if (shouldShoot && !loadError) {
      const slug = slugFromUrl(url);
      const dDir = path.join(SHOTS_DIR, site.id, "desktop");
      const mDir = path.join(SHOTS_DIR, site.id, "mobile");
      fs.mkdirSync(dDir, { recursive: true });
      fs.mkdirSync(mDir, { recursive: true });
      const dPath = path.join(dDir, `${slug}.jpg`);
      await page.screenshot({ path: dPath, fullPage: true, type: "jpeg", quality: 78 });
      shotPaths.desktop = path.relative(OUT_DIR, dPath);
      shotsCaptured += 1;

      const mPage = await mobileCtx.newPage();
      await mPage.route("**/*", (route) => (isBlockedAnalytics(route.request().url()) ? route.abort() : route.continue()));
      try {
        await mPage.goto(url, { waitUntil: "load", timeout: 30000 });
        await scrollAndSettle(mPage);
        const mPath = path.join(mDir, `${slug}.jpg`);
        await mPage.screenshot({ path: mPath, fullPage: true, type: "jpeg", quality: 78 });
        shotPaths.mobile = path.relative(OUT_DIR, mPath);
        shotsCaptured += 1;
      } catch {
        // Ignore single mobile screenshot failure so main audit keeps running
      } finally {
        await mPage.close();
      }
    }

    result.pages.push({
      url,
      status: navResp?.status() || null,
      isHtml,
      isIndexableHtml,
      loadError,
      brokenImages: evalData.brokenImgs,
      consoleErrors,
      failedRequests,
      thirdPartyWarnings,
      missingSeo,
      screenshots: shotPaths,
    });

    await page.close();
  }

  for (const linkUrl of goLinksFound) {
    const check = await checkLink(linkUrl);
    if (check.bucket === "deadLinks") result.deadLinks.push(check);
    else if (check.bucket === "warnLinks") result.warnLinks.push(check);
    else if (check.bucket === "externalWarnLinks") result.externalWarnLinks.push(check);
  }

  await context.close();
  await mobileCtx.close();

  result.summary = {
    statusLabel: `OK (${homeRes.status})`,
    totalUrls: urls.length,
    screenshotsCaptured: shotsCaptured,
    consoleAndPageErrors: total1pErrors,
    thirdPartyWarnings: total3pWarnings,
    brokenImages: totalBrokenImgs,
    deadLinks: result.deadLinks.length,
    warnLinks: result.warnLinks.length,
    externalWarnLinks: result.externalWarnLinks.length,
    missingSeoPages: totalMissingSeo,
    hasHsts: Boolean(homeHeaders.strictTransportSecurity),
    hasCsp: Boolean(homeHeaders.contentSecurityPolicy),
    hasCspReportOnly: Boolean(homeHeaders.contentSecurityPolicyReportOnly),
    securityHeaders: homeHeaders,
  };
  return result;
}

function buildSummaryMarkdown(report) {
  const lines = [
    `# Site Audit Report (${report.mode.toUpperCase()})`,
    "",
    `- **Timestamp:** ${report.timestamp}`,
    `- **Duration:** ${report.durationSec}s`,
    `- **Mode:** \`${report.mode}\``,
    `- **Site Filter:** \`${report.siteFilter}\``,
    "",
    "## Overview",
    "",
    "| Site | Status | URLs | Shots | 1P Errors | 3P Warn | Broken Imgs | Dead Links | Warn (403/429) | Ext /go Info | Missing SEO | HSTS / CSP |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
  ];
  for (const s of report.sites) {
    if (s.status !== "ok") {
      lines.push(`| ${s.name} (\`${s.url}\`) | Unreachable (${s.error}) | 0 | 0 | - | - | - | - | - | - | - | - |`);
      continue;
    }
    const sm = s.summary;
    const cspLabel = sm.hasCsp ? "Yes" : sm.hasCspReportOnly ? "Report-Only" : "No";
    lines.push(
      `| ${s.name} (\`${s.url}\`) | ${sm.statusLabel} | ${sm.totalUrls} | ${sm.screenshotsCaptured} | ${sm.consoleAndPageErrors} | ${sm.thirdPartyWarnings} | ${sm.brokenImages} | ${sm.deadLinks} | ${sm.warnLinks} | ${sm.externalWarnLinks} | ${sm.missingSeoPages} | ${sm.hasHsts ? "Yes" : "No"} / ${cspLabel} |`
    );
  }
  return lines.join("\n") + "\n";
}

async function main() {
  const t0 = Date.now();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf-8"));
  const selected = (cfg.sites || []).filter((s) => {
    if (ONLY_SITE === "all") return true;
    return [s.id, s.name, s.url].some((v) => String(v || "").toLowerCase().includes(ONLY_SITE));
  });

  if (!selected.length) {
    throw new Error(`No site matched filter '${ONLY_SITE}'`);
  }

  const browser = await chromium.launch({ headless: true });
  const siteResults = [];
  try {
    for (const site of selected) {
      console.log(`[audit] Scanning ${site.name} (${site.url}) ...`);
      siteResults.push(await auditSite(browser, site));
    }
  } finally {
    await browser.close();
  }

  const report = {
    mode: MODE,
    siteFilter: ONLY_SITE,
    timestamp: new Date().toISOString(),
    durationSec: Math.round((Date.now() - t0) / 1000),
    sites: siteResults,
  };

  fs.writeFileSync(path.join(OUT_DIR, "report.json"), JSON.stringify(report, null, 2), "utf-8");
  fs.writeFileSync(path.join(OUT_DIR, "summary.md"), buildSummaryMarkdown(report), "utf-8");
  console.log(`[done] Audit finished in ${report.durationSec}s -> ${OUT_DIR}`);
}

main().catch((err) => {
  console.error("[fatal]", err);
  process.exit(1);
});
