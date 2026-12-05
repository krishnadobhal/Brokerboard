// Writes src/licenses.json: npm runtime deps (direct) + every Rust crate from cargo metadata.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const npm = Object.keys(pkg.dependencies).map((n) => {
  const p = JSON.parse(readFileSync(`node_modules/${n}/package.json`, "utf8"));
  return { name: n, version: p.version, license: p.license ?? "UNKNOWN", source: "npm" };
});
const meta = JSON.parse(execFileSync("cargo", ["metadata", "--format-version", "1", "--manifest-path", "src-tauri/Cargo.toml"], { maxBuffer: 1 << 28 }));
const rust = meta.packages
  .filter((p) => p.source) // drops the app crate itself
  .map((p) => ({ name: p.name, version: p.version, license: p.license ?? "UNKNOWN", source: "crates.io" }));
const all = [...npm, ...rust].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
writeFileSync("src/licenses.json", JSON.stringify(all, null, 1) + "\n");
console.log(`${all.length} packages`);
