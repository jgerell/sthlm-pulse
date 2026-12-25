// The address holds the view, the time and the station, so it can be shared.


/** Reads a value from the address, e.g. #karta=…&tid=08:00&hallplats=Slussen. */
export function hashValue(key: string): string | null {
  const part = location.hash.slice(1).split("&").find((p) => p.startsWith(`${key}=`));
  if (!part) return null;
  try {
    return decodeURIComponent(part.slice(key.length + 1));
  } catch {
    return null;
  }
}

const hashPending = new Map<string, string | null>();
let hashTimer: ReturnType<typeof setTimeout> | undefined;

/** Writes it back, in batches, since browsers limit how often the address may change. */
export function setHash(key: string, value: string | null): void {
  hashPending.set(key, value);
  clearTimeout(hashTimer);
  hashTimer = setTimeout(() => {
    const parts = location.hash.slice(1).split("&").filter((p) => p && !hashPending.has(p.split("=")[0]!));
    for (const [k, v] of hashPending) if (v !== null) parts.push(`${k}=${encodeURIComponent(v).replace("%3A", ":")}`);
    hashPending.clear();
    history.replaceState(history.state, "", parts.length ? `#${parts.join("&")}` : location.pathname + location.search);
  }, 400);
}
