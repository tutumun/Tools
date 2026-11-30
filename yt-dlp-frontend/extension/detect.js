// This function is serialized by scripting.executeScript and runs in the source page.
export function detectMedia() {
  const candidates = new Map();
  const seen = new Set();
  const mediaPath = /\.(?:m3u8|mpd|mp4|webm|mov|m4v|ogv|mkv)$/i;
  const segmentPath = /(?:^|\/)(?:init|seg(?:ment)?|chunk|frag)(?:[-_.0-9]|$)/i;

  function add(raw, label, base, type = "") {
    if (!raw) return;
    try {
      const url = new URL(raw, base);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return;
      url.hash = "";
      const manifest = /\.(?:m3u8|mpd)$/i.test(url.pathname) ||
        /^(?:application\/(?:vnd\.apple\.mpegurl|x-mpegurl|dash\+xml))\b/i.test(type);
      const existing = candidates.get(url.href);
      if (existing && manifest) existing.manifest = true;
      if (!existing && candidates.size < 24) candidates.set(url.href, { url: url.href, label, manifest });
    } catch {
      // Ignore invalid URLs and browser-only sources such as blob URLs.
    }
  }

  function scan(doc) {
    if (!doc || seen.has(doc) || seen.size >= 12) return;
    seen.add(doc);
    for (const player of doc.querySelectorAll("video")) {
      add(player.currentSrc, "動画プレーヤー", doc.baseURI);
      add(player.getAttribute("src"), "動画プレーヤー", doc.baseURI);
      for (const source of player.querySelectorAll("source[src]")) {
        add(source.getAttribute("src"), "動画ソース", doc.baseURI, source.getAttribute("type"));
      }
    }
    for (const meta of doc.querySelectorAll(
      'meta[property="og:video"], meta[property="og:video:url"], meta[property="og:video:secure_url"], meta[itemprop="contentUrl"]'
    )) {
      add(meta.content, "動画のメタデータ", doc.baseURI);
    }
    for (const frame of doc.querySelectorAll("iframe")) {
      const source = frame.getAttribute("src");
      if (source) {
        try {
          const url = new URL(source, doc.baseURI);
          if (
            (/^(?:www\.)?youtube(?:-nocookie)?\.com$/i.test(url.hostname) && url.pathname.startsWith("/embed/")) ||
            (url.hostname === "player.vimeo.com" && url.pathname.startsWith("/video/")) ||
            (/^(?:www\.)?dailymotion\.com$/i.test(url.hostname) && url.pathname.startsWith("/embed/video/"))
          ) add(source, "埋め込みプレーヤー", doc.baseURI);
        } catch {
          // Ignore malformed iframe URLs.
        }
      }
      scan(frame.contentDocument);
    }
    for (const entry of doc.defaultView?.performance.getEntriesByType("resource") ?? []) {
      if (candidates.size >= 24) break;
      const path = new URL(entry.name).pathname;
      if (mediaPath.test(path) && !segmentPath.test(path)) {
        add(entry.name, "読み込み済みの動画・配信 URL", doc.baseURI);
      }
    }
  }

  scan(document);
  return Array.from(candidates.values());
}

// Only read rendition declarations. Playlist segments and DASH media are never fetched here.
export async function readManifestHeights(url) {
  function heightsIn(text) {
    const heights = [];
    if (text.trimStart().startsWith("#EXTM3U")) {
      for (const line of text.split(/\r?\n/)) {
        if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;
        const match = /(?:^|,)RESOLUTION=\d+x(\d+)(?:,|$)/i.exec(line.slice("#EXT-X-STREAM-INF:".length).trim());
        if (match) heights.push(Number(match[1]));
      }
    } else {
      const xml = new DOMParser().parseFromString(text, "application/xml");
      if (xml.documentElement.localName !== "MPD") return [];
      const hasProtection = (node) => Array.from(node.children)
        .some(({ localName }) => localName === "ContentProtection");
      for (const rendition of xml.getElementsByTagNameNS("*", "Representation")) {
        const group = rendition.parentElement;
        if (hasProtection(rendition) || hasProtection(group)) continue;
        const type = rendition.getAttribute("mimeType") ?? group.getAttribute("mimeType") ??
          rendition.getAttribute("contentType") ?? group.getAttribute("contentType");
        if (type && !/^video(?:\/|$)/i.test(type)) continue;
        heights.push(Number(rendition.getAttribute("height") ?? group.getAttribute("height")));
      }
    }
    return [...new Set(heights.filter((height) => Number.isInteger(height) && height > 0 && height <= 65535))]
      .sort((left, right) => right - left);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1500);
  try {
    const response = await fetch(url, { credentials: "omit", signal: controller.signal });
    if (!response.ok || !response.body) return [];
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 384 * 1024) return [];
      text += decoder.decode(value, { stream: true });
    }
    return heightsIn(text + decoder.decode());
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

// The player's response can be newer than the inline response after YouTube navigates in place.
export function readYouTubeHeights(expectedId) {
  const player = document.getElementById("movie_player");
  const responses = [globalThis.ytInitialPlayerResponse];
  try { responses.unshift(player?.getPlayerResponse?.()); } catch { /* The player may still be loading. */ }
  for (const response of responses) {
    if (response?.videoDetails?.videoId !== expectedId) continue;
    const { formats = [], adaptiveFormats = [] } = response.streamingData ?? {};
    const heights = [...formats, ...adaptiveFormats]
      .filter((format) => format?.mimeType?.startsWith("video/"))
      .map(({ height }) => height);
    if (heights.length) return heights;
  }
  return [];
}
