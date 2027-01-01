// Writes a copy of the compiler bundle in which every top-level function of the given source files throws at once.
// If the measured programs still compile to the same bytes, none of them uses those files.
//   node stub.mjs <bundle> <out bundle> <file with one source path per line>
import fs from "node:fs";
const [bundle, outPath, listPath] = process.argv.slice(2);
const targets = new Set(fs.readFileSync(listPath, "utf8").split("\n").filter(Boolean));
const lines = fs.readFileSync(bundle, "utf8").split("\n");
const outDir = process.cwd() + "/.tmp/plan/b/out/";
const load = new Uint8Array(lines.length);
for (const f of fs.readdirSync(outDir).filter((f) => f.startsWith("load."))) {
  const a = fs.readFileSync(outDir + f);
  for (let i = 0; i < a.length; i++) if (a[i]) load[i] = 1;
}
let file,
  stubbed = 0,
  keptForLoad = 0,
  files = new Set();
for (let i = 0; i < lines.length; i++) {
  const m = /^(?:  )?\/\/ ((?:src|packages|node_modules|scripts|tests|benchmarks)\/\S+\.(?:ts|js|mjs|cjs|json))$/.exec(
    lines[i],
  );
  if (m) {
    file = m[1];
    continue;
  }
  if (!targets.has(file)) continue;
  if (!/^(?:async )?function\*? [\w$]+\(/.test(lines[i])) continue;
  if (load[i]) {
    keptForLoad++;
    continue;
  } // called while the compiler loads
  let at = i;
  while (at < lines.length && !/\{$/.test(lines[at])) at++;
  if (at - i > 40) throw new Error("no body found for " + lines[i]);
  lines[at] += ` throw new Error(${JSON.stringify("cut: " + file)});`;
  stubbed++;
  files.add(file);
  i = at;
}
fs.writeFileSync(outPath, lines.join("\n"));
console.log(
  "functions stubbed",
  stubbed,
  "in",
  files.size,
  "of",
  targets.size,
  "files; kept because they run at load:",
  keptForLoad,
);
console.log("files without a top-level function:", [...targets].filter((f) => !files.has(f)).join(" "));
