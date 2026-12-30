// Better Auth signs cookies using padded Base64. URLSearchParams
// decodes the percent-encoded signature before we check its shape.
const TOKEN_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_+/-]+={0,2}$/;

const key = "larity.oauth-pending";
const lifetime = 10 * 60 * 1000;

let generation = 0;
export function cancelIntent(storage?: Storage) {
  generation++;
  try {
    (storage ?? localStorage).removeItem(key);
  } catch {
    // The generation also invalidates an in-flight response without storage.
  }
}
export function intentGeneration() {
  return generation;
}

export function beginIntent(storage: Storage) {
  generation++;
  const attempt = crypto.randomUUID();
  storage.setItem(
    key,
    JSON.stringify({ attempt, expires: Date.now() + lifetime })
  );
  return `larity://auth/callback?attempt=${attempt}`;
}

function callbackParams(url: string) {
  const parsed = new URL(url);
  if (
    parsed.protocol !== "larity:" ||
    parsed.host !== "auth" ||
    parsed.username ||
    parsed.password ||
    parsed.hash ||
    parsed.pathname !== "/callback"
  ) {
    return null;
  }
  const params = parsed.searchParams;
  if (
    params.getAll("attempt").length !== 1 ||
    params.getAll("token").length > 1
  ) {
    return null;
  }
  return params;
}

// Ignore unrelated links. A matching callback without a usable credential
// finishes the attempt with a visible error instead of leaving the user waiting.
export function consumeIntent(
  storage: Storage,
  url: string
): { token: string | null } | null {
  try {
    const params = callbackParams(url);
    if (!params) {
      return null;
    }
    const intent = JSON.parse(storage.getItem(key) ?? "null");
    if (!intent?.attempt || params.get("attempt") !== intent.attempt) {
      return null;
    }
    storage.removeItem(key);
    if (!Number.isFinite(intent.expires) || intent.expires <= Date.now()) {
      return null;
    }
    const token = params.get("token");
    if (
      params.has("error") ||
      !token ||
      token.length < 32 ||
      token.length > 512 ||
      !TOKEN_PATTERN.test(token)
    ) {
      return { token: null };
    }
    return { token };
  } catch {
    return null;
  }
}
