// Runs one bundled script (its work happens at import) under V8's precise coverage and writes one byte per bundle line:
// 1 where the statement that starts the line ran.   node cov-script.mjs <bundle.mjs> <out file> [args for the script]
import fs from "node:fs";
import inspector from "node:inspector";
import { pathToFileURL } from "node:url";
const [bundlePath, outFile, ...rest] = process.argv.slice(2);
const session = new inspector.Session();
session.connect();
const post = (method, params) => {
  let result, error;
  session.post(method, params, (e, r) => {
    error = e;
    result = r;
  });
  if (error) throw new Error(JSON.stringify(error));
  return result;
};
post("Profiler.enable");
post("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
process.argv = [process.argv[0], bundlePath + ".entry", ...rest];
let status = "ok";
const started = Date.now();
try {
  await import(pathToFileURL(bundlePath).href);
} catch (error) {
  status = "THROW " + String(error?.stack ?? error).slice(0, 1500);
}
const text = fs.readFileSync(bundlePath, "utf8");
const lineStarts = [0];
for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) lineStarts.push(i + 1);
const functions =
  post("Profiler.takePreciseCoverage").result.find((s) => s.url === pathToFileURL(bundlePath).href)?.functions ?? [];
const ranges = [];
for (const f of functions) for (const r of f.ranges) ranges.push([r.startOffset, r.endOffset, r.count > 0 ? 2 : 1]);
ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
const chars = new Uint8Array(text.length);
for (const [from, to, value] of ranges) chars.fill(value, from, to);
const out = new Uint8Array(lineStarts.length);
for (let line = 0; line < lineStarts.length; line++) {
  const end = line + 1 < lineStarts.length ? lineStarts[line + 1] - 1 : text.length;
  let at = lineStarts[line];
  while (at < end && (text.charCodeAt(at) === 32 || text.charCodeAt(at) === 9)) at++;
  if (at < end && chars[at] === 2) out[line] = 1;
}
fs.writeFileSync(outFile, out);
console.log(
  status,
  ((Date.now() - started) / 1000).toFixed(1) + " s",
  "lines that ran",
  out.reduce((a, b) => a + b, 0),
);
process.exit(0);
