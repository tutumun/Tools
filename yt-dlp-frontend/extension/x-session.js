const endpoints = ["https://api.x.com/1.1/", "https://x.com/i/api/graphql/"];
const cookieNames = ["auth_token", "ct0"];
export const xPermissions = {
  permissions: ["cookies"],
  origins: ["https://x.com/*", "https://api.x.com/*"],
};

export function isXPost(url) {
  if (!url) return false;
  const { protocol, hostname, port, pathname } = new URL(url);
  return protocol === "https:" && !port &&
    /^(?:(?:www|m|mobile)\.)?(?:x|twitter)\.com$/.test(hostname) &&
    /^\/(?:[a-z0-9_]+\/status|i\/web\/status|statuses)\/\d+(?:\/(?:video|photo)\/\d+)?\/?$/i.test(pathname);
}

export async function readXSession(extension, tabId) {
  const allowed = await extension.permissions.contains(xPermissions);
  if (!allowed) throw new Error("X のログイン状態を使うには、ブラウザーの権限を許可してください。");

  const stores = await extension.cookies.getAllCookieStores();
  const store = stores.find(({ tabIds }) => tabIds.includes(tabId));
  if (!store) throw new Error("元の X のタブから拡張機能を開き直してください。");

  const cookies = await Promise.all(endpoints.flatMap((url) => cookieNames.map((name) =>
    extension.cookies.get({ url, name, storeId: store.id })
  )));
  if (cookies.some((cookie) => !cookie?.value) || cookies[0].value !== cookies[2].value) {
    throw new Error("X のログイン情報を確認できませんでした。元のタブで X にログインし直してください。");
  }

  const unique = new Map();
  for (const { name, value, domain, path, hostOnly, expirationDate } of cookies) {
    const cookie = { name, value, domain, path, hostOnly, expires: Math.floor(expirationDate ?? 0) };
    unique.set(JSON.stringify([name, domain, path]), cookie);
  }
  return Array.from(unique.values());
}
