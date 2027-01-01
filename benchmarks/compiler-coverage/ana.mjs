// Reads the per-program line coverage of the bundle and says, for each area and file of src/, how many code lines ran
// for no program, for one, for a few (2 to 4) and for many.
import fs from "node:fs";
const root = process.cwd() + "/";
const out = root + ".tmp/plan/b/out/";
const lines = fs.readFileSync(root + ".tmp/plan/b/compiler.mjs", "utf8").split("\n");
const fileOf = new Array(lines.length);
let file;
for (let i = 0; i < lines.length; i++) {
  const m = /^(?:  )?\/\/ ((?:src|packages|node_modules|scripts)\/\S+\.(?:ts|js|mjs|cjs|json))$/.exec(lines[i]);
  if (m) file = m[1];
  fileOf[i] = file;
}
const isCode = lines.map((l) => {
  const t = l.trim();
  return t !== "" && !t.startsWith("//") && !t.startsWith("/*") && !t.startsWith("*");
});
const load = new Uint8Array(lines.length);
for (const f of fs.readdirSync(out).filter((f) => f.startsWith("load."))) {
  const a = fs.readFileSync(out + f);
  for (let i = 0; i < a.length; i++) if (a[i]) load[i] = 1;
}
const programOf = (name) =>
  name.replace(/^guard-acorn-(wasmgc|linear|trained)$/, "acorn").replace(/^guard-/, "octane-");
const progs = new Map();
for (const f of fs
  .readdirSync(out)
  .filter((f) => f.startsWith("prog.") && (process.env.TRAINED || f !== "prog.guard-acorn-trained"))) {
  const name = programOf(f.slice(5));
  const a = fs.readFileSync(out + f);
  const have = progs.get(name);
  if (!have) progs.set(name, Uint8Array.from(a));
  else for (let i = 0; i < a.length; i++) if (a[i]) have[i] = 1;
}
const names = [...progs.keys()];
const area = (p) => {
  const s = p.slice(4);
  if (s.startsWith("ir/program/dynamic-")) return "src/ir/program/dynamic-*";
  if (/^(backend|runtime)\/wasmgc\//.test(s)) return "src/" + s.split("/").slice(0, 3).join("/");
  if (s.startsWith("ir/analysis/") && s.split("/").length > 3) return "src/" + s.split("/").slice(0, 3).join("/");
  if (s.startsWith("ir/") && s.split("/").length > 2) return "src/" + s.split("/").slice(0, 2).join("/");
  if (s.startsWith("ir/")) return "src/ir/*.ts";
  return "src/" + s.split("/")[0];
};
const K = ["n", "load", "never", "one", "few", "many"];
const zero = () => Object.fromEntries(K.map((k) => [k, 0]));
const byArea = new Map(),
  byFile = new Map(),
  oneOf = new Map();
for (let i = 0; i < lines.length; i++) {
  if (!isCode[i] || !fileOf[i]?.startsWith("src/")) continue;
  const f = fileOf[i];
  if (/python|typescript-syntax|generated/.test(f)) continue;
  const a = byArea.get(area(f)) ?? zero();
  byArea.set(area(f), a);
  const r = byFile.get(f) ?? zero();
  byFile.set(f, r);
  let k = 0,
    which;
  for (const name of names)
    if (progs.get(name)[i]) {
      k++;
      which = name;
    }
  const cls = k === 0 ? (load[i] ? "load" : "never") : k === 1 ? "one" : k <= 4 ? "few" : "many";
  a.n++;
  a[cls]++;
  r.n++;
  r[cls]++;
  if (k === 1) {
    const o = oneOf.get(f) ?? {};
    o[which] = (o[which] ?? 0) + 1;
    oneOf.set(f, o);
  }
}
const mode = process.argv[2] ?? "areas";
const total = zero();
for (const r of byArea.values()) for (const k of K) total[k] += r[k];
if (mode === "areas") {
  console.log(names.length, "programs:", names.join(" "));
  console.log("area".padEnd(36), ...K.map((k) => k.padStart(7)));
  for (const [a, r] of [...byArea].sort((x, y) => y[1].n - x[1].n))
    if (r.n >= 800) console.log(a.padEnd(36), ...K.map((k) => String(r[k]).padStart(7)));
  console.log("TOTAL".padEnd(36), ...K.map((k) => String(total[k]).padStart(7)));
} else {
  // files of one area whose lines run for at most one program
  const prefix = process.argv[3];
  const rows = [...byFile]
    .filter(([f]) => f.startsWith(prefix))
    .map(([f, r]) => ({
      f,
      ...r,
      cold: r.never + r.one,
      one: r.one,
      who: Object.entries(oneOf.get(f) ?? {})
        .sort((x, y) => y[1] - x[1])
        .map(([p, c]) => `${p}:${c}`)
        .slice(0, 2)
        .join(","),
    }));
  rows.sort((x, y) => y.cold - x.cold);
  const sum = zero();
  for (const r of rows) for (const k of K) sum[k] += r[k];
  console.log(prefix, "files", rows.length, JSON.stringify(sum));
  for (const r of rows.slice(0, Number(process.argv[4] ?? 40)))
    console.log(
      String(r.n).padStart(5),
      "never",
      String(r.never).padStart(5),
      "one",
      String(r.one).padStart(5),
      "few",
      String(r.few).padStart(5),
      "many",
      String(r.many).padStart(5),
      r.f.slice(prefix.length).padEnd(50),
      r.who,
    );
}
fs.writeFileSync(
  root + (process.env.TRAINED ? ".tmp/plan/b/by-file-trained.json" : ".tmp/plan/b/by-file.json"),
  JSON.stringify([...byFile].map(([f, r]) => ({ f, ...r, who: oneOf.get(f) ?? {} }))),
);
