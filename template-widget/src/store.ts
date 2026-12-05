// Saved data. The host keeps it in its database for this app and this user, so it is still there after the app
// is closed. Values are JSON. The address is relative, so the same code works wherever the widget is served.
const url = (key: string) => `data/${encodeURIComponent(key)}`;

/** The saved value for `key`, or `fallback` when nothing is saved yet or the host cannot be reached. */
export async function load<T>(key: string, fallback: T): Promise<T> {
  try {
    const r = await fetch(url(key), { headers: { accept: "application/json" } });
    if (!r.ok) return fallback;
    const body = await r.json();
    return body && "value" in body ? (body.value as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Save `value` under `key`. Resolves to false when it could not be saved. */
export async function save(key: string, value: unknown): Promise<boolean> {
  try {
    const r = await fetch(url(key), { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value }) });
    return r.ok;
  } catch {
    return false;
  }
}

/** Forget what is saved under `key`. */
export async function remove(key: string): Promise<boolean> {
  try {
    return (await fetch(url(key), { method: "DELETE" })).ok;
  } catch {
    return false;
  }
}
