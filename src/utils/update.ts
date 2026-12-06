// Update check: asks GitHub for the latest release tag. Sends nothing but the request itself; runs only on a button press.
const LATEST = "https://api.github.com/repos/krishnadobhal/Brokerboard/releases/latest";

const parts = (v: string) => v.replace(/^v/, "").split(".").map(Number);

export function isNewer(latest: string, current: string): boolean {
  const a = parts(latest), b = parts(current);
  if (a.some(Number.isNaN) || b.some(Number.isNaN)) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d > 0;
  }
  return false;
}

/** The newer release, or null when `current` is up to date. Throws when GitHub can't be reached. */
export async function checkForUpdate(current: string, fetcher: typeof fetch = fetch): Promise<{ version: string; url: string } | null> {
  const res = await fetcher(LATEST, { headers: { Accept: "application/vnd.github+json" } });
  if (!res.ok) throw new Error(`update check failed: ${res.status}`);
  const { tag_name, html_url } = await res.json();
  return isNewer(tag_name, current) ? { version: String(tag_name).replace(/^v/, ""), url: html_url } : null;
}
