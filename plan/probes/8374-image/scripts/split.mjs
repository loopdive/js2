// split.mjs: who causes the superset consumer's compile time? Differences between nested programs, CPU best of 3.
import fs from "fs";
const C = await import("../bundles/f2.mjs");
const lib = fs.readFileSync(".tmp/mini/temporal-mini.js", "utf8");
const W = fs.readFileSync(".tmp/f2/witness.js", "utf8");
const cons = `var t = new Temporal.PlainTime(1, 2, 3); var out = t.hour + t.minute; if (out !== 3) throw 1;`;
const consNoRead = `var t = { hour: 1, minute: 2 }; var out = t.hour + t.minute; if (out !== 3) throw 1;`;
const P = {
  empty: `var out = 3;`,
  "consumer without the read": consNoRead,
  W: W,
  "W + consumer without the read": W + "\n" + consNoRead,
  "lib + W": lib + "\n" + W,
  "lib + W + consumer": lib + "\n" + W + "\n" + cons,
  "lib + consumer (normal)": lib + "\n" + cons,
};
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
const best = {};
for (let rep = 0; rep < 3; rep++)
  for (const [k, src] of Object.entries(P)) {
    const c0 = process.cpuUsage();
    const t = performance.now();
    const r = await C.compile(src, o);
    const cpu = process.cpuUsage(c0);
    const wall = performance.now() - t;
    if (!r.success) {
      best[k] = { err: r.errors[0].message.slice(0, 90) };
      continue;
    }
    const t1 = performance.now();
    const c1 = process.cpuUsage();
    const m = await WebAssembly.compile(r.binary);
    let end = "returned";
    try {
      await WebAssembly.instantiate(m, {});
    } catch (e) {
      end = "TRAP/throw";
    }
    const ic = process.cpuUsage(c1);
    const iw = performance.now() - t1;
    const row = {
      cpu: (cpu.user + cpu.system) / 1000,
      wall,
      bytes: r.binary.length,
      inst: iw,
      instCpu: (ic.user + ic.system) / 1000,
      end,
    };
    if (!best[k] || row.cpu < best[k].cpu)
      best[k] = {
        ...row,
        inst: Math.min(iw, best[k]?.inst ?? 1e9),
        instCpu: Math.min(row.instCpu, best[k]?.instCpu ?? 1e9),
      };
    else {
      best[k].inst = Math.min(iw, best[k].inst);
      best[k].instCpu = Math.min(row.instCpu, best[k].instCpu);
    }
  }
for (const [k, r] of Object.entries(best))
  console.log(
    r.err
      ? `${k}: ${r.err}`
      : `${k.padEnd(32)} cpu ${String(Math.round(r.cpu)).padStart(6)} ms  wall ${String(Math.round(r.wall)).padStart(6)} ms  ${String(r.bytes).padStart(7)} bytes  wasm compile+start ${r.inst.toFixed(1)} ms wall / ${r.instCpu.toFixed(1)} ms cpu  ${r.end}`,
  );
