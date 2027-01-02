type StorageAdapter = Pick<Storage, "getItem" | "removeItem" | "setItem">;
interface VaultOptions {
  credential: (
    operation: "read" | "write" | "clear",
    token?: string
  ) => Promise<string | null>;
  origin: string;
  storage: () => StorageAdapter;
  unavailable: () => void;
}

export function createSessionVault({
  storage,
  credential,
  origin,
  unavailable,
}: VaultOptions) {
  const marker = `larity.vault.${origin}`;
  const legacy = "larity.session-token";
  let current: string | null = null;
  let generation = 0;
  let writes = Promise.resolve();

  function save(token: string | null) {
    current = token;
    const version = ++generation;
    writes = writes.then(async () => {
      try {
        const store = storage();
        store.removeItem(marker);
        store.removeItem(legacy);
        if (token) {
          await credential("write", token);
          if (generation === version) {
            store.setItem(marker, "1");
          }
        } else {
          await credential("clear");
        }
      } catch {
        unavailable();
      }
    });
    return writes;
  }

  async function hydrate() {
    const version = generation;
    try {
      const store = storage();
      const old = store.getItem(legacy);
      if (old) {
        await save(old);
        return;
      }
      if (store.getItem(marker)) {
        const value = await credential("read");
        if (generation === version) {
          current = value;
        }
      }
    } catch {
      unavailable();
    }
  }
  return { hydrate, save, read: () => current };
}
