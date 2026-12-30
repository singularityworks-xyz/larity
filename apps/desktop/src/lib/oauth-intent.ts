import { isValidCallbackUrl, parseCallbackToken } from "./session-token";

const key = "larity.oauth-pending";
const lifetime = 10 * 60 * 1000;

export function beginIntent(storage: Storage) {
  const attempt = crypto.randomUUID();
  storage.setItem(
    key,
    JSON.stringify({ attempt, expires: Date.now() + lifetime })
  );
  return `larity://auth/callback?attempt=${attempt}`;
}

export function consumeIntent(storage: Storage, url: string): string | null {
  if (!isValidCallbackUrl(url)) {
    return null;
  }
  const token = parseCallbackToken(url);
  if (!token) {
    return null;
  }
  try {
    const intent = JSON.parse(storage.getItem(key) ?? "null");
    if (
      !(intent && Number.isFinite(intent.expires)) ||
      intent.expires <= Date.now()
    ) {
      storage.removeItem(key);
      return null;
    }
    const params = new URL(url).searchParams;
    if (
      !intent.attempt ||
      params.get("attempt") !== intent.attempt ||
      params.getAll("token").length !== 1 ||
      params.getAll("attempt").length !== 1
    ) {
      return null;
    }
    storage.removeItem(key);
    return token;
  } catch {
    return null;
  }
}
