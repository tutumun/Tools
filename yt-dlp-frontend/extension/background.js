import { isXPost, readXSession } from "./x-session.js";

const extension = globalThis.browser ?? chrome;
const host = "local.tools.yt_dlp_frontend";
const popupUrl = extension.runtime.getURL("download.html");
let jobs = [];
let writes = Promise.resolve();
let folderPicker;

function saveJobs() {
  const snapshot = structuredClone(jobs);
  const write = writes.then(() => extension.storage.session.set({ jobs: snapshot }));
  writes = write.catch((error) => {
    console.error("Could not save download status", error);
  });
  return write;
}

const ready = extension.storage.session.get("jobs").then(({ jobs: saved = [] }) => {
  jobs = saved;
  const interrupted = jobs.filter((job) => job.active);
  for (const job of interrupted) {
    Object.assign(job, { active: false, error: true, message: "ローカル連携との接続が終了しました。" });
  }
  if (interrupted.length) return saveJobs().catch(() => {});
});

async function clearJobs(tabId) {
  const tab = await extension.tabs.get(tabId);
  const incognito = Boolean(tab.incognito);
  jobs = jobs.filter((job) => job.active || job.incognito !== incognito);
  await saveJobs();
  return { ok: true };
}

function videoTarget(url, useXSession) {
  const target = new URL(url);
  if (!["http:", "https:"].includes(target.protocol) || target.username || target.password) {
    throw new Error("http または https の URL を入力してください。");
  }
  const xPost = isXPost(target.href);
  if (useXSession && !xPost) throw new Error("X の投稿 URL を指定してください。");
  return { target, xPost };
}

async function nativeRequest(action, url, tabId, useXSession) {
  return useXSession
    ? { action: action + "-x", url, xCookies: await readXSession(extension, tabId) }
    : { action, url };
}

async function inspectFormats({ url, tabId, useXSession }) {
  const { target } = videoTarget(url, useXSession);
  const request = await nativeRequest("formats", target.href, tabId, useXSession);
  const response = await requestNative(request, ["formats"], "画質の取得");
  return { heights: response.heights };
}

// A native port keeps the background alive if its popup closes before the reply.
function requestNative(request, expected, description) {
  return new Promise((resolve, reject) => {
    const port = extension.runtime.connectNative(host);
    port.onMessage.addListener((reply) => {
      if (reply.type === "error") reject(new Error(reply.message));
      else if (expected.includes(reply.type)) resolve(reply);
      else return;
      port.disconnect();
    });
    port.onDisconnect.addListener(() => {
      const error = extension.runtime.lastError?.message ?? port.error?.message;
      reject(new Error(error ?? `${description}中にローカル連携との接続が終了しました。`));
    });
    try {
      port.postMessage(request);
    } catch (error) {
      port.disconnect();
      reject(error);
    }
  });
}

function pickFolder() {
  if (!folderPicker) {
    folderPicker = (async () => {
      const { folder = "" } = await extension.storage.local.get("folder");
      const response = await requestNative({ action: "pick-folder", folder }, ["folder", "cancelled"], "保存先の選択");
      if (response.type === "cancelled") return { cancelled: true };
      await extension.storage.local.set({ folder: response.folder });
      return { ok: true };
    })().finally(() => { folderPicker = undefined; });
  }
  return folderPicker;
}

async function startDownload({ url, title, tabId, useXSession, height }) {
  const { target, xPost } = videoTarget(url, useXSession);
  const [tab, { folder = "" }] = await Promise.all([
    extension.tabs.get(tabId),
    extension.storage.local.get("folder"),
  ]);
  const job = {
    title: typeof title === "string" && title.length ? title.slice(0, 300) : target.hostname,
    incognito: Boolean(tab.incognito),
    active: true,
    files: [],
    message: "yt-dlp に接続しています…",
  };
  const previous = jobs.filter((item) => !item.active && item.incognito === job.incognito);
  const discard = new Set(previous.slice(3));
  jobs = [job, ...jobs.filter((item) => !discard.has(item))];
  saveJobs();

  let port;
  function finish(message, error) {
    Object.assign(job, { active: false, error, message });
    saveJobs();
  }

  try {
    const request = await nativeRequest("download", target.href, tabId, useXSession);
    port = extension.runtime.connectNative(host);
    port.onMessage.addListener((reply) => {
      if (!job.active) return;
      if (reply.type === "started") {
        job.message = "動画の情報を取得しています…";
      } else if (reply.type === "progress") {
        const percent = /^\s*(\d+(?:\.\d+)?)%/.exec(reply.message);
        if (percent) job.percent = Number(percent[1]);
        job.message = reply.message;
      } else if (reply.type === "file") {
        job.files.push(reply.path);
      } else if (reply.type === "complete" || reply.type === "error") {
        let message = reply.message;
        if (xPost && !useXSession && message.includes("No video could be found in this tweet")) {
          message += "\nブラウザーで再生できる場合は、X のログイン状態を使って試してください。";
        }
        finish(message, reply.type === "error");
        port.disconnect();
        return;
      }
      saveJobs();
    });
    port.onDisconnect.addListener(() => {
      const error = extension.runtime.lastError?.message ?? port.error?.message;
      if (!job.active) return;
      finish(error
        ? `ローカル連携との接続が切れました。\n${error}`
        : "処理結果を受け取る前にローカル連携との接続が終了しました。", true);
    });
    port.postMessage({ ...request, folder, ...(height == null ? {} : { height }) });
  } catch (error) {
    finish(error.message, true);
    port?.disconnect();
  }
}

extension.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.url !== popupUrl) return;
  let result;
  if (message?.type === "start-download") {
    result = ready.then(() => startDownload(message)).then(() => ({ ok: true }));
  } else if (message?.type === "get-jobs") {
    result = ready.then(() => ({ jobs }));
  } else if (message?.type === "clear-jobs") {
    result = ready.then(() => clearJobs(message.tabId));
  } else if (message?.type === "inspect-formats") {
    result = inspectFormats(message);
  } else if (message?.type === "pick-folder") {
    result = pickFolder();
  } else if (message?.type === "reset-folder") {
    result = folderPicker
      ? Promise.reject(new Error("フォルダーの選択を閉じてからお試しください。"))
      : extension.storage.local.remove("folder").then(() => ({ ok: true }));
  } else {
    return;
  }
  result.then(reply, (error) => reply({ error: error.message }));
  return true;
});
