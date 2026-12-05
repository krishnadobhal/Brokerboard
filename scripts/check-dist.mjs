// After `pnpm build`: fonts must be bundled, never fetched from Google.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
const files = walk("dist");
const bad = files.filter((f) => /\.(html|css|js)$/.test(f) && /fonts\.(googleapis|gstatic)/.test(readFileSync(f, "utf8")));
if (bad.length) throw new Error(`remote font reference in: ${bad.join(", ")}`);
if (!files.some((f) => f.endsWith(".woff2"))) throw new Error("no bundled woff2 fonts in dist/");
console.log(`dist ok: ${files.filter((f) => f.endsWith(".woff2")).length} woff2, no remote fonts`);
