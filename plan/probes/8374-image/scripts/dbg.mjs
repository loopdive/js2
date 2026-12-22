process.argv = [process.argv[0], "x", "none", "none"];
const { text } = await import("./proof.mjs");
import { opt } from "./stab.mjs";
const C = await import(process.cwd() + "/.tmp/bundles/pt3.mjs");
globalThis.__IMAGE = true;
let mod;
globalThis.__LINK = (m) => (
  (mod = m),
  { ...m, functions: [], types: [], globals: [], exports: [], tags: [], declaredFuncRefs: [], startFuncIdx: undefined }
);
const r = await C.compile("var Temporal;\n" + text("prelude:temporalHelpers.js"), opt);
if (!mod)
  console.log(
    r.errors
      .filter((e) => e.severity === "error")
      .map((e) => e.message.slice(0, 400))
      .join("\n"),
  );
for (const k in mod) {
  const v = mod[k];
  if (typeof v === "function") continue;
  const n = Array.isArray(v) ? v.length : v instanceof Map || v instanceof Set ? v.size : v;
  if (n && n !== 0) console.log(k, typeof n === "object" ? JSON.stringify(n).slice(0, 100) : n);
}
for (const k of ["elements", "tables", "dataSegments"])
  if (mod?.[k]?.length) console.log(k, JSON.stringify(mod[k]).slice(0, 500));
