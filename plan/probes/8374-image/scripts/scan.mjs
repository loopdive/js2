// scan.mjs <every-nth> <out>: what each Temporal test (harness included) makes the realm hold, by the compiler's own source walk
import fs from "fs";
import path from "path";
const C = await import(process.cwd() + "/.tmp/bundles/p.mjs");
const H = await import(process.cwd() + "/tests/_tmp_h.mjs");
const walk = (d) =>
  fs
    .readdirSync(d, { withFileTypes: true })
    .flatMap((e) =>
      e.isDirectory()
        ? walk(d + "/" + e.name)
        : e.name.endsWith(".js") && !e.name.includes("_FIXTURE")
          ? [d + "/" + e.name]
          : [],
    );
const all = ["built-ins/Temporal", "intl402/Temporal"].flatMap((d) => walk("test262/test/" + d)).sort();
const n = +process.argv[2];
const files = all.filter((_, i) => i % n === 0);
const o = {
  fileName: "test.js",
  target: "standalone",
  wholeProgram: { kind: "prepared-program-required", version: 1 },
  allowJs: true,
  skipSemanticDiagnostics: true,
  scriptGoal: true,
  sourceMap: false,
  emitWat: false,
  hostBridge: "always",
  exceptionKindExport: true,
};
const out = fs.openSync(process.argv[3], "w");
let t = Date.now(),
  k = 0,
  cur;
globalThis.__FACTS_SINK = (x) => (cur = x);
for (const f of files) {
  cur = undefined;
  let err = "";
  const s = fs.readFileSync(f, "utf8");
  const a = H.assembleOriginalHarness(s, H.parseMeta(s));
  try {
    const r = await C.compile("var Temporal;\n" + (a.primary.source ?? a.primary.wrapped ?? a.primary), o);
    err = r.errors?.[0]?.message ?? "";
  } catch (e) {
    err = e.message;
  }
  fs.writeSync(out, JSON.stringify({ f: f.slice(13), ...(cur ?? { refused: err.slice(0, 200) }) }) + "\n");
  if (++k % 100 === 0) console.log(k, files.length, ((Date.now() - t) / k) | 0, "ms each");
}
console.log("DONE", k, all.length);
