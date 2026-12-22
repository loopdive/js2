// front.mjs <file>: ordinary compile of library + file, run, whole CPU
import fs from "fs";
import { opt } from "./stab.mjs";
const cpu = () => {
  const u = process.cpuUsage();
  return ((u.user + u.system) / 1000) | 0;
};
const C = await import(process.cwd() + "/.tmp/bundles/" + process.env.B + ".mjs");
const l0 = cpu();
const f = process.argv[2];
const s = fs.readFileSync(f, "utf8").replace(/\b([0-9][0-9_]*)n\b/g, (_, d) => `BigInt("${d.replaceAll("_", "")}")`);
const incl = (s.match(/includes:\s*\[([^\]]*)\]/)?.[1] ?? "")
  .split(",")
  .map((x) => x.trim())
  .filter(Boolean);
const H = /test262\/test/.test(f)
  ? ["assert.js", "sta.js", ...incl]
      .map((n) => fs.readFileSync((n === "temporalHelpers.js" ? ".tmp/harness/" : "test262/harness/") + n, "utf8"))
      .join("\n")
  : "";
const src = process.env.NOLIB
  ? H + "\n" + s
  : fs.readFileSync("" + (process.env.L ?? ".tmp/full/lib.js") + "", "utf8") + "\n" + H + "\n" + s;
const r = await C.compile(src, opt);
const t1 = cpu();
let v = "REFUSED " + (r.errors.find((e) => e.severity === "error") ?? r.errors[0])?.message.slice(0, 200);
let ms = 0;
if (r.success) {
  const p = performance.now();
  try {
    new WebAssembly.Instance(new WebAssembly.Module(r.binary), {});
    v = "ok";
  } catch (e) {
    v = e instanceof WebAssembly.Exception ? "throws" : String(e).slice(0, 200);
  }
  ms = (performance.now() - p) | 0;
}
console.log(
  "library in front",
  f.split("/").slice(-1)[0],
  v,
  "start",
  ms,
  "ms;",
  r.binary?.length,
  "bytes; load bundle",
  l0,
  "compile",
  t1 - l0,
  "whole process",
  cpu(),
  "ms CPU",
);
