import { detectMedia, readManifestHeights, readYouTubeHeights } from "./detect.js";
import { isXPost, xPermissions } from "./x-session.js";

const extension = globalThis.browser ?? chrome;
const elements = Object.fromEntries(
  ["scan", "scan-status", "candidates", "download", "url", "x-login-option", "x-login", "x-permission",
    "quality", "inspect-quality", "quality-status",
    "start", "request-status", "folder", "pick-folder", "reset-folder", "settings-status", "host-status",
    "activity", "activity-status", "clear-jobs", "jobs"]
    .map((id) => [id, document.getElementById(id)])
);
const urlInput = elements.url;
let sourceTab;
let canUseX = false;
let jobs = [];
let clearingJobs = false;
let qualityContext;
let qualityRun = 0;
let qualitySupported;
let discovered = new Map();
let checkedManifests = new Set();
let manifestUrls = new Set();
const inspectedQualities = new Map();
let customFolder = "";
let defaultFolder = "Windows のダウンロード フォルダー";
let changingFolder = false;

function webUrl(raw) {
  try {
    const url = new URL(raw);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {
    // The input may be empty or incomplete.
  }
  return "";
}

function updateXControls() {
  const isPost = isXPost(webUrl(urlInput.value));
  elements["x-permission"].hidden = !isPost || canUseX;
  elements["x-login-option"].hidden = !isPost || !canUseX;
  if (!isPost || !canUseX) elements["x-login"].checked = false;
  updateQualityContext();
}

function sourceSelection() {
  const url = webUrl(urlInput.value.trim());
  return {
    url,
    tabId: sourceTab?.id,
    useXSession: canUseX && isXPost(url) && elements["x-login"].checked,
  };
}

function updateQualityContext() {
  const { url, tabId, useXSession } = sourceSelection();
  const key = JSON.stringify([url, tabId, useXSession]);
  if (key === qualityContext) return;
  qualityContext = key;
  qualityRun++;
  renderQualities(inspectedQualities.get(key) ?? discovered.get(url) ?? [], "");
  elements["inspect-quality"].disabled = !url || !Number.isInteger(tabId);
  feedback("quality-status", "");
  if (manifestUrls.has(url)) discoverManifest(url);
}

function renderQualities(heights, previous = elements.quality.value) {
  elements.quality.length = 1;
  for (const height of heights) {
    const option = document.createElement("option");
    option.value = String(height);
    option.textContent = `${height}p`;
    elements.quality.append(option);
  }
  if (heights.includes(Number(previous))) elements.quality.value = previous;
  elements.quality.disabled = !heights.length;
}

function recordHeights(url, heights, cache) {
  if (cache !== discovered) return;
  const { url: selected } = sourceSelection();
  const listed = [...new Set(heights.filter((height) => Number.isInteger(height) && height > 0 && height <= 65535))]
    .sort((left, right) => right - left);
  if (!listed.length) return;
  cache.set(url, listed);
  if (url === selected && !inspectedQualities.has(qualityContext)) renderQualities(listed);
}

async function discoverManifest(url) {
  if (checkedManifests.has(url)) return;
  checkedManifests.add(url);
  const cache = discovered;
  try {
    const [result] = await extension.scripting.executeScript({
      target: { tabId: sourceTab.id },
      func: readManifestHeights,
      args: [url],
    });
    recordHeights(url, result?.result ?? [], cache);
  } catch {
    // Sites may restrict manifest requests. The yt-dlp list remains available.
  }
}

async function discoverYouTube(pageUrl) {
  if (!pageUrl) return;
  const { hostname, pathname, searchParams } = new URL(pageUrl);
  const videoId = hostname === "youtu.be"
    ? pathname.split("/")[1]
    : /(?:^|\.)youtube(?:-nocookie)?\.com$/i.test(hostname)
      ? searchParams.get("v") || /^\/(?:shorts|live|embed)\/([a-z\d_-]+)/i.exec(pathname)?.[1]
      : null;
  if (!/^[a-z\d_-]{11}$/i.test(videoId ?? "")) return;
  const cache = discovered;
  try {
    const [result] = await extension.scripting.executeScript({
      target: { tabId: sourceTab.id },
      world: "MAIN",
      func: readYouTubeHeights,
      args: [videoId],
    });
    recordHeights(pageUrl, result?.result ?? [], cache);
  } catch {
    // Older Firefox releases do not support the main execution world.
  }
}

async function inspectQuality() {
  const request = sourceSelection();
  if (!request.url || !Number.isInteger(request.tabId)) return;
  if (qualitySupported === false) {
    feedback("quality-status", "画質選択を使うには setup.ps1 を再実行してください。", true);
    return;
  }

  const run = ++qualityRun;
  elements["inspect-quality"].disabled = true;
  feedback("quality-status", "画質を確認しています…");
  try {
    const response = await extension.runtime.sendMessage({ type: "inspect-formats", ...request });
    if (run !== qualityRun) return;
    if (response?.error) throw new Error(response.error);
    const heights = response?.heights?.length ? response.heights : discovered.get(request.url) ?? [];
    if (response?.heights?.length) inspectedQualities.set(qualityContext, heights);
    renderQualities(heights);
    feedback("quality-status", heights.length ? "" : "画質の候補を確認できませんでした。最高画質（自動）で保存できます。");
  } catch (error) {
    if (run === qualityRun) feedback("quality-status", error.message, true);
  } finally {
    if (run === qualityRun) elements["inspect-quality"].disabled = false;
  }
}

function selectCandidate(url) {
  urlInput.value = url;
  urlInput.setCustomValidity("");
  updateXControls();
  for (const button of elements.candidates.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.url === url));
  }
}

async function scan() {
  elements.scan.disabled = true;
  elements["scan-status"].hidden = false;
  elements["scan-status"].textContent = "検出しています…";
  const previousCandidates = Array.from(elements.candidates.querySelectorAll("button"));
  const candidates = [];
  let detectionFailed = false;
  let pageUrl = "";
  discovered = new Map();
  checkedManifests = new Set();
  manifestUrls = new Set();
  renderQualities(inspectedQualities.get(qualityContext) ?? []);

  try {
    [sourceTab] = await extension.tabs.query({ active: true, currentWindow: true });
    renderJobs();
    if (!Number.isInteger(sourceTab?.id)) throw new Error("No active tab");
    pageUrl = webUrl(sourceTab.url);
    if (pageUrl) {
      candidates.push({ url: pageUrl, label: "開いているページ", title: sourceTab.title });
      if (/\.(?:m3u8|mpd)$/i.test(new URL(pageUrl).pathname)) manifestUrls.add(pageUrl);
    }
    const [result] = await extension.scripting.executeScript({
      target: { tabId: sourceTab.id },
      func: detectMedia,
    });
    if (result?.error) throw new Error("Could not read page");
    for (const candidate of result?.result ?? []) {
      if (!candidates.some(({ url }) => url === candidate.url)) candidates.push(candidate);
      if (candidate.manifest) manifestUrls.add(candidate.url);
    }
  } catch {
    detectionFailed = true;
  }

  elements.candidates.replaceChildren();
  elements.candidates.hidden = !candidates.length;
  for (const candidate of candidates) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "candidate";
    button.dataset.url = candidate.url;
    button.title = candidate.url;
    const label = document.createElement("span");
    label.textContent = candidate.title || candidate.label;
    const url = document.createElement("span");
    url.textContent = candidate.url;
    button.append(label, url);
    button.addEventListener("click", () => selectCandidate(candidate.url));
    item.append(button);
    elements.candidates.append(item);
  }
  if (!urlInput.value || previousCandidates.some((button) => button.dataset.url === urlInput.value)) {
    selectCandidate(candidates.find((candidate) => candidate.url === urlInput.value)?.url ?? candidates[0]?.url ?? "");
  } else {
    selectCandidate(urlInput.value);
  }
  const scanStatus = elements["scan-status"];
  scanStatus.hidden = !detectionFailed && candidates.length > 1;
  scanStatus.textContent = candidates.length === 0
    ? "候補を検出できませんでした。下に URL を入力できます。"
    : "動画をページで再生してから再検出できます。";
  elements.scan.disabled = false;
  for (const url of [...manifestUrls].slice(0, 4)) discoverManifest(url);
  discoverYouTube(pageUrl);
}

function feedback(id, text, isError = false) {
  const element = elements[id];
  element.textContent = text;
  element.hidden = !text;
  element.classList.toggle("error", isError);
}

function renderJobs() {
  if (!sourceTab) return;
  const visibleJobs = jobs.filter(({ incognito }) => incognito === Boolean(sourceTab.incognito));
  elements.activity.hidden = !visibleJobs.length;
  elements["clear-jobs"].disabled = clearingJobs || !visibleJobs.some((job) => !job.active);
  const list = elements.jobs;
  const scroll = list.scrollTop;
  const rows = visibleJobs.map((job) => {
    const item = document.createElement("li");
    item.className = "job";
    const title = document.createElement("strong");
    title.className = "job-title";
    title.title = job.title;
    title.textContent = job.title;
    item.append(title);
    if (job.active) {
      const progress = document.createElement("progress");
      progress.max = 100;
      progress.setAttribute("aria-label", "ダウンロード進捗");
      if (job.percent !== undefined) progress.value = job.percent;
      item.append(progress);
    }
    const message = document.createElement("p");
    message.className = job.error ? "job-message error" : "job-message";
    message.textContent = job.message;
    item.append(message);
    if (job.files.length) {
      const files = document.createElement("ul");
      files.className = "files";
      for (const path of job.files) {
        const file = document.createElement("li");
        file.textContent = path;
        files.append(file);
      }
      item.append(files);
    }
    return item;
  });
  list.replaceChildren(...rows);
  list.scrollTop = scroll;
}

elements["clear-jobs"].addEventListener("click", async () => {
  clearingJobs = true;
  renderJobs();
  feedback("activity-status", "");
  try {
    const reply = await extension.runtime.sendMessage({ type: "clear-jobs", tabId: sourceTab.id });
    if (reply?.error) throw new Error(reply.error);
  } catch (error) {
    feedback("activity-status", `メッセージを消せませんでした。\n${error.message}`, true);
  } finally {
    clearingJobs = false;
    renderJobs();
  }
});

async function showHostStatus() {
  try {
    const reply = await extension.runtime.sendNativeMessage("local.tools.yt_dlp_frontend", { action: "check" });
    if (reply.type === "error") {
      feedback("host-status", reply.message, true);
    } else {
      qualitySupported = reply.qualitySelection === true;
      defaultFolder = reply.defaultFolder;
      renderFolder();
    }
  } catch {
    feedback("host-status", "ローカル連携に接続できません。setup.ps1 で登録してください。", true);
  }
}

async function download(event) {
  event.preventDefault();
  const request = sourceSelection();
  const { url, tabId } = request;
  if (!url) {
    urlInput.setCustomValidity("http または https の URL を入力してください。");
    urlInput.reportValidity();
    return;
  }
  if (!Number.isInteger(tabId)) {
    feedback("request-status", "ページを開いて、もう一度拡張機能を押してください。", true);
    return;
  }
  const title = Array.from(elements.candidates.querySelectorAll("button"))
    .find((button) => button.dataset.url === url)?.firstElementChild.textContent;

  elements.start.disabled = true;
  feedback("request-status", "");
  try {
    const response = await extension.runtime.sendMessage({
      type: "start-download",
      ...request,
      title,
      height: elements.quality.value ? Number(elements.quality.value) : null,
    });
    if (response?.error) throw new Error(response.error);
  } catch (error) {
    feedback("request-status", `開始できませんでした。\n${error.message}`, true);
  } finally {
    elements.start.disabled = false;
  }
}

async function refreshXPermissions() {
  canUseX = await extension.permissions.contains(xPermissions);
  updateXControls();
}

elements["x-permission"].addEventListener("click", async () => {
  try {
    canUseX = await extension.permissions.request(xPermissions);
    updateXControls();
    if (canUseX) {
      elements["x-login"].checked = isXPost(webUrl(urlInput.value));
      updateQualityContext();
    }
    else feedback("request-status", "X のログイン情報へのアクセスは許可されませんでした。", true);
  } catch (error) {
    feedback("request-status", error.message, true);
  }
});

urlInput.addEventListener("input", () => selectCandidate(urlInput.value));
elements["x-login"].addEventListener("change", updateQualityContext);
elements["inspect-quality"].addEventListener("click", inspectQuality);
elements.scan.addEventListener("click", scan);
elements.download.addEventListener("submit", download);
function renderFolder() {
  elements.folder.textContent = customFolder || defaultFolder;
  elements["pick-folder"].disabled = changingFolder;
  elements["reset-folder"].disabled = changingFolder || !customFolder;
}

async function changeFolder(type) {
  changingFolder = true;
  renderFolder();
  feedback("settings-status", "");
  try {
    const result = await extension.runtime.sendMessage({ type });
    if (result?.error) throw new Error(result.error);
    if (result?.ok) feedback("settings-status", "次のダウンロードから新しい保存先を使います。");
  } catch (error) {
    feedback("settings-status", `保存先を変更できませんでした。\n${error.message}`, true);
  } finally {
    changingFolder = false;
    renderFolder();
  }
}

elements["pick-folder"].addEventListener("click", () => changeFolder("pick-folder"));
elements["reset-folder"].addEventListener("click", () => changeFolder("reset-folder"));

let folderUpdated = false;
extension.storage.local.get("folder").then(({ folder = "" }) => {
  if (folderUpdated) return;
  customFolder = folder;
  renderFolder();
});

let receivedUpdate = false;
extension.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.folder) {
    folderUpdated = true;
    customFolder = changes.folder.newValue ?? "";
    renderFolder();
  }
  if (area !== "session" || !changes.jobs) return;
  receivedUpdate = true;
  jobs = changes.jobs.newValue ?? [];
  renderJobs();
});
extension.runtime.sendMessage({ type: "get-jobs" }).then((response) => {
  if (!receivedUpdate && response?.jobs) {
    jobs = response.jobs;
    renderJobs();
  }
}).catch((error) => feedback("request-status", error.message, true));

refreshXPermissions().catch(() => updateXControls());
scan();
showHostStatus();
