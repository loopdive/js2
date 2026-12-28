import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// JSR takes less than 20 MB of unpacked files: https://jsr.io/docs/quotas-and-limits#other-limits
const budgetBytes = 19_500_000;
const files = ["README.md", "LICENSE", "THIRD_PARTY_NOTICES.md", "package.json", "jsr.json"];
const directories = ["dist"];

while (directories.length > 0) {
  const directory = directories.pop();
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) directories.push(path);
    else if (entry.isFile() && (path.endsWith(".js") || path.endsWith(".d.ts"))) files.push(path);
  }
}

const sizes = files.map((path) => ({ path, bytes: statSync(path).size }));
const totalBytes = sizes.reduce((total, file) => total + file.bytes, 0);
const largest = sizes.reduce((current, file) => (file.bytes > current.bytes ? file : current));

console.log(
  `JSR package budget: ${totalBytes.toLocaleString()} / ${budgetBytes.toLocaleString()} bytes; largest file: ${largest.path} (${largest.bytes.toLocaleString()} bytes)`,
);

if (totalBytes >= budgetBytes) {
  console.error("JSR package exceeds the release budget of 19.5 MB (JSR takes less than 20 MB). Refusing to publish.");
  process.exit(1);
}

// Fingerprint the same input set as the size check, independently of
// directory enumeration order or the registry's archive metadata.
if (process.env.GITHUB_STEP_SUMMARY) {
  const entries = files.sort().map((file) => [file, createHash("sha256").update(readFileSync(file)).digest("hex")]);
  const digest = createHash("sha256").update(JSON.stringify(entries)).digest("hex");
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `JSR input manifest SHA-256 ${digest} (${files.length} files)\n`);
}
