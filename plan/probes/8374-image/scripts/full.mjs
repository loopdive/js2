// full.mjs: #8374 kill test. What does a program weigh, and how long does it start, when everything is held?
import fs from "fs";
const C = await import(process.cwd() + "/.tmp/bundles/full.mjs");
const lib = fs.readFileSync(".tmp/mini/temporal-mini.js", "utf8"),
  W = fs.readFileSync(".tmp/f2/witness.js", "utf8");
const cons = `var t = new Temporal.PlainTime(1, 2, 3); var out = t.hour + t.minute; if (out !== 3) throw 1;`;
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
const ALL = {
  families:
    "error wrapper array date regexp object function bigint collection buffer typedArray symbol proxy promise math console json reflect intl generator arrayIterator collectionIterator stringIterator".split(
      " ",
    ),
  wrappers: ["String", "Number", "Boolean"],
  primitives: ["bigint", "symbol"],
};
const P = {
  small: "var o = { a: 1 }; if (o.a !== 1) throw 1;",
  W,
  "lib+cons": lib + "\n" + cons,
  "lib+W+cons": lib + "\n" + W + "\n" + cons,
};
const modes = (process.argv[2] || "none,realm,objects,both").split(",");
const only = process.argv[3]?.split("|");
for (const m of modes)
  for (const [k, s] of Object.entries(P)) {
    if (only && !only.includes(k)) continue;
    globalThis.__FULL_REALM = m === "realm" || m === "both";
    globalThis.__FULL_OBJECTS = m === "objects" || m === "both" ? ALL : undefined;
    const c = process.cpuUsage();
    let r;
    try {
      r = await C.compile(s, o);
    } catch (e) {
      console.log(m, k, "THROW", String(e.message).slice(0, 300));
      continue;
    }
    const d = process.cpuUsage(c);
    if (!r.success) {
      console.log(m, k, "REFUSED", r.errors[0].message.slice(0, 300));
      continue;
    }
    fs.writeFileSync(`.tmp/f2/full-${m}-${k.replace(/\W/g, "_")}.wasm`, r.binary);
    let comp = 1e9,
      st = 1e9,
      end = "ok";
    for (let i = 0; i < 5; i++) {
      let t = performance.now();
      const M = await WebAssembly.compile(r.binary);
      comp = Math.min(comp, performance.now() - t);
      t = performance.now();
      try {
        new WebAssembly.Instance(M, {});
      } catch (e) {
        end = String(e).slice(0, 60);
      }
      st = Math.min(st, performance.now() - t);
    }
    console.log(
      m.padEnd(8),
      k.padEnd(11),
      `cpu ${Math.round((d.user + d.system) / 1000)} ms, ${r.binary.length} bytes, V8 compile ${comp.toFixed(0)} ms, start ${st.toFixed(1)} ms, ${end}, aborts ${C.requiredPreparedAbortBodies(r)?.length}`,
    );
  }
