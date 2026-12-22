// sup.mjs: with the witness forced, does the library keep one text over different consumers? what does it cost?
import fs from "fs";
const C = await import("../bundles/f2.mjs");
const lib = fs.readFileSync(".tmp/mini/temporal-mini.js", "utf8");
const W = fs.readFileSync(process.env.W || ".tmp/f2/witness.js", "utf8");
const consumers = JSON.parse(fs.readFileSync(".tmp/f2/consumers.json", "utf8"));
const o = {
  fileName: "test.js",
  target: "standalone",
  wholeProgram: { kind: "prepared-program-required", version: 1 },
  allowJs: true,
  skipSemanticDiagnostics: true,
  scriptGoal: true,
  sourceMap: false,
  emitWat: true,
  hostBridge: "always",
  exceptionKindExport: true,
};
const split = (wat) => {
  const m = new Map();
  const re = /\n  \(func (\$\S+)/g;
  let a,
    prev = null,
    pi = 0;
  while ((a = re.exec(wat))) {
    if (prev) m.set(prev, wat.slice(pi, a.index));
    prev = a[1];
    pi = a.index;
  }
  if (prev) m.set(prev, wat.slice(pi));
  return m;
};
const strip = (b) => b.replace(/\$\$ir\d+/g, "L").replace(/-?\d+(\.\d+)?/g, "N");
const run = async (label, src) => {
  const c0 = process.cpuUsage();
  const t = performance.now();
  let r;
  try {
    r = await C.compile(src, o);
  } catch (e) {
    return { label, err: "THROW " + String(e.message).slice(0, 120) };
  }
  const cpu = process.cpuUsage(c0);
  const ms = Math.round(performance.now() - t);
  if (!r.success) return { label, err: r.errors[0].message.slice(0, 120) };
  let end = "returned";
  try {
    await WebAssembly.instantiate(r.binary, {});
  } catch (e) {
    end = String(e).slice(0, 40);
  }
  return {
    label,
    bytes: r.binary.length,
    ms,
    cpu: Math.round((cpu.user + cpu.system) / 1000),
    end,
    fns: split(r.wat),
    aborts: C.requiredPreparedAbortBodies(r).length,
  };
};
const out = [];
for (const [k, c] of Object.entries(consumers))
  for (const mode of ["cut", "superset"]) {
    const r = await run(`${k}/${mode}`, lib + "\n" + (mode === "superset" ? W + "\n" : "") + c);
    out.push(r);
    console.log(
      r.err
        ? `${r.label}: ${r.err}`
        : `${r.label}: ${r.bytes} bytes, ${r.fns.size} funcs, wall ${r.ms} ms, cpu ${r.cpu} ms, ${r.end}, aborts ${r.aborts}`,
    );
  }
for (const mode of ["cut", "superset"]) {
  const rs = out.filter((r) => !r.err && r.label.endsWith("/" + mode));
  const base = rs[0];
  for (const r of rs.slice(1)) {
    let same = 0,
      norm = 0,
      diff = 0,
      miss = 0;
    const d = [];
    for (const [n, b] of base.fns) {
      const x = r.fns.get(n);
      if (x === undefined) miss++;
      else if (x === b) same++;
      else if (strip(x) === strip(b)) norm++;
      else {
        diff++;
        d.push(n);
      }
    }
    console.log(
      `${mode}: ${base.label} vs ${r.label}: text same ${same}, same but numbers ${norm}, differ ${diff}, missing ${miss}, extra ${[...r.fns.keys()].filter((n) => !base.fns.has(n)).length}${diff ? " e.g. " + d.slice(0, 8).join(" ") : ""}`,
    );
  }
}
