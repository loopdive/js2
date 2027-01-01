// Compiles programs with one bundled compiler under V8's precise coverage and writes, for each program, one byte for
// each line of the bundle: 1 where the statement that starts the line ran during that compile.
//   node cov.mjs <shard> <shards> [names]
import fs from "node:fs";
import inspector from "node:inspector";
import { pathToFileURL } from "node:url";

const [shard, shards, only] = process.argv.slice(2);
const root = process.cwd() + "/";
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
const bundlePath = root + ".tmp/plan/b/compiler.mjs";
const M = await import(pathToFileURL(bundlePath).href);
const text = fs.readFileSync(bundlePath, "utf8");
const lineStarts = [0];
for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) lineStarts.push(i + 1);
const firstChar = lineStarts.map((start, line) => {
  const end = line + 1 < lineStarts.length ? lineStarts[line + 1] - 1 : text.length;
  for (let at = start; at < end; at++) {
    const c = text.charCodeAt(at);
    if (c !== 32 && c !== 9) return at;
  }
  return -1;
});
const take = () =>
  post("Profiler.takePreciseCoverage").result.find((s) => s.url.endsWith("/compiler.mjs"))?.functions ?? [];
function ranLines(functions) {
  const ranges = [];
  for (const f of functions) for (const r of f.ranges) ranges.push([r.startOffset, r.endOffset, r.count > 0 ? 2 : 1]);
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const chars = new Uint8Array(text.length);
  for (const [from, to, value] of ranges) chars.fill(value, from, to);
  const out = new Uint8Array(lineStarts.length);
  for (let line = 0; line < lineStarts.length; line++)
    if (firstChar[line] >= 0 && chars[firstChar[line]] === 2) out[line] = 1;
  return out;
}
const outDir = root + ".tmp/plan/b/out/";
fs.writeFileSync(`${outDir}load.${shard}`, ranLines(take()));

const { buildDriver, COMMON_OPTIONS, PREPARED_OPTIONS } = await import(root + "benchmarks/octane/driver.mjs");
const { programNamed } = await import(root + "benchmarks/speed-guard/programs.mjs");
const AWFY = process.env.AWFY_BUNDLES ?? "";
const octane = (bench) => ({
  name: "octane-" + bench,
  compile: () =>
    M.compile(buildDriver(bench, { typed: true }), { fileName: "octane.ts", ...COMMON_OPTIONS, ...PREPARED_OPTIONS }),
});
const awfy = (file) => ({
  name: file.replace(".js", ""),
  compile: () =>
    M.compile(fs.readFileSync(AWFY + file, "utf8"), { fileName: "a.js", ...COMMON_OPTIONS, ...PREPARED_OPTIONS }),
});
const guard = (name) => ({ name: "guard-" + name, compile: () => programNamed(name).compile(M) });
const all = [
  guard("acorn-wasmgc"),
  guard("acorn-linear"),
  ...["crypto", "richards", "deltablue", "raytrace", "navier-stokes", "splay"].map(guard),
  ...["earley-boyer", "box2d", "regexp", "zlib", "code-load"].map(octane),
  ...(AWFY ? fs.readdirSync(AWFY) : []).filter((f) => f.endsWith(".js")).map(awfy),
];
const names = only ? new Set(only.split(",")) : undefined;
const jobs = all.filter((job, index) => (names ? names.has(job.name) : index % Number(shards) === Number(shard)));
for (const job of jobs) {
  const started = Date.now();
  let status;
  try {
    const result = await job.compile();
    status = result.success
      ? `ok ${result.binary.length}`
      : `FAIL ${String(result.errors?.[0]?.message).slice(0, 200)}`;
  } catch (error) {
    status = `THROW ${String(error?.message ?? error).slice(0, 200)}`;
  }
  fs.writeFileSync(outDir + "prog." + job.name, ranLines(take()));
  console.log(job.name, status, ((Date.now() - started) / 1000).toFixed(1) + " s");
}
process.exit(0);
