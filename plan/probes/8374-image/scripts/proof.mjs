// proof.mjs build <lib.js> <out> <file...>: collects the operations of the files, builds the image with them, writes it
// proof.mjs run <image> <file...>: compiles each file as a consumer (nothing of the image built), links, runs, negative copy too
import fs from "fs";
import v8 from "v8";
import { opt, cons, FL, FAM } from "./stab.mjs";
import { index, link2 } from "./link2.mjs";
import { pos } from "./match.mjs";
import { emitBinary } from "./emit.mjs";
const C = await import(process.cwd() + "/.tmp/bundles/" + (process.env.B ?? "p4") + ".mjs");
const [, , mode, a, ...rest] = process.argv;
const HH = (n) =>
  fs.readFileSync((fs.existsSync(".tmp/harness/" + n) ? ".tmp/harness/" : "test262/harness/") + n, "utf8");
const cpu = () => {
  const u = process.cpuUsage();
  return (u.user + u.system) / 1000;
};
const N = [
  "Symbol",
  "next",
  "return",
  "throw",
  "map",
  "String",
  "error",
  "Object",
  "UTC",
  "hasOwnProperty",
  "valueOf",
  "toString",
  "values",
  "get",
  "construct",
  "test",
  "set",
  "isArray",
  "defineProperty",
  "getOwnPropertyDescriptor",
  "getOwnPropertyNames",
  "call",
  "join",
  "push",
  "propertyIsEnumerable",
  "with",
  "toLocaleString",
  "DateTimeFormat",
  "round",
  "BigInt",
  "abs",
  "keys",
  "apply",
  "bind",
];
globalThis.__FULL_REALM = true;
globalThis.__FULL_OBJECTS = {
  flags: FL,
  families: FAM,
  wrappers: ["String", "Number", "Boolean"],
  primitives: ["bigint", "symbol"],
  methods: (x) => x.filter((n) => N.includes(n)),
};
globalThis.__LIFT = "all";
globalThis.__CANON = true;
// HARNESS=a.js,b.js: these files are part of the image; a consumer declares their top-level names with `var`
const INIMG = (process.env.HARNESS ?? "").split(",").filter(Boolean);
const itext = INIMG.map(HH).join("\n");
import ts from "typescript";
const inames = ts
  .createSourceFile("h.js", itext, 99)
  .statements.flatMap((q) =>
    ts.isVariableStatement(q)
      ? q.declarationList.declarations.map((d) => d.name.text)
      : ts.isFunctionDeclaration(q)
        ? [q.name.text]
        : [],
  );
export const text = (f) => {
  if (cons[f]) return cons[f];
  if (f.startsWith("prelude:"))
    return ["assert.js", "sta.js", ...f.slice(8).split(",").filter(Boolean)].map(HH).join("\n");
  const s = fs.readFileSync(f, "utf8").replace(/\b([0-9][0-9_]*)n\b/g, (_, d) => `BigInt("${d.replaceAll("_", "")}")`);
  if (!/test262\/test/.test(f)) return s;
  const incl = (s.match(/includes:\s*\[([^\]]*)\]/)?.[1] ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  return (
    (inames.length ? "var " + inames.join(", ") + ";\n" : "") +
    ["assert.js", "sta.js", ...incl]
      .filter((n) => !INIMG.includes(n))
      .map(HH)
      .join("\n") +
    "\n" +
    s
  );
};
let marks = [],
  last;
globalThis.__MARK = (n) => {
  const now = cpu();
  marks.push(n + ":" + ((now - last) | 0));
  last = now;
};
const consumer = async (src) => {
  globalThis.__IMAGE = true;
  let mod;
  globalThis.__LINK = (m) => (
    (mod = m),
    {
      ...m,
      functions: [],
      types: [],
      globals: [],
      exports: [],
      tags: [],
      declaredFuncRefs: [],
      startFuncIdx: undefined,
    }
  );
  marks = [];
  last = cpu();
  const r = await C.compile("var Temporal;\n" + src, opt);
  if (!r.success)
    throw Error("REFUSED " + (r.errors.find((e) => e.severity === "error") ?? r.errors[0]).message.slice(0, 200));
  return mod;
};
if (mode === "build") {
  const [out, ...files] = rest;
  if (process.env.NEGS) files.push(...fs.readFileSync(process.env.NEGS, "utf8").trim().split("\n"));
  const sizes = [];
  for (const f of files) {
    try {
      await consumer(text(f));
    } catch (e) {
      console.log(f, e.message.slice(0, 160));
    }
    sizes.push(globalThis.__OPT.size);
  }
  console.log("operations after each file", sizes.join(" "));
  const by = {};
  for (const t of globalThis.__OPT.values()) {
    const k = t.name.replace(/_[a-z0-9]+$/, "");
    by[k] = (by[k] ?? 0) + 1;
  }
  console.log(
    Object.entries(by)
      .sort((x, y) => y[1] - x[1])
      .map((e) => e.join(" "))
      .join(", "),
  );
  globalThis.__IMAGE = false;
  globalThis.__OPWITNESS = [...globalThis.__OPT.keys()];
  for (const t of globalThis.__OPT.values()) t.tried = true;
  let mod;
  globalThis.__LINK = (m) => (mod = m);
  const t0 = cpu();
  let r;
  const src =
    fs.readFileSync(a, "utf8") +
    "\n" +
    fs.readFileSync(".tmp/f2/arity.js", "utf8") +
    "\n" +
    itext +
    "\n" +
    inames.map((n) => `let $x_${n} = ${n};`).join("\n") +
    `\nfunction $keep(v) { ${inames.map((n) => `$x_${n} = v;`).join(" ")} return [${inames.map((n) => "$x_" + n)}]; }\nif (Temporal === 1) __shape($keep);`;
  for (let k = 0; k < 12; k++) {
    let why;
    try {
      r = await C.compile(src, opt);
      why = r.success ? "" : (r.errors.find((e) => e.severity === "error") ?? r.errors[0]).message;
    } catch (e) {
      why = e.message;
    }
    if (!why) break;
    console.log("IMAGE REFUSED", why.slice(0, 400));
    const n = why.match(/__ir_\w+|dyn\.\w+/)?.[0];
    const keep = globalThis.__OPWITNESS.filter((x) => {
      const t = globalThis.__OPT.get(x);
      return !(n && (t.instr.kind === n || t.instr.target?.name === n));
    });
    if (keep.length === globalThis.__OPWITNESS.length) process.exit(1);
    console.log("dropped", globalThis.__OPWITNESS.length - keep.length, n);
    globalThis.__OPWITNESS = keep;
  }
  if (!mod || !r?.success) {
    console.log("NO IMAGE");
    process.exit(1);
  }
  console.log("aborts", C.requiredPreparedAbortBodies?.(r)?.length);
  const m = { ...mod };
  for (const x of Object.keys(m)) if (typeof m[x] === "function") delete m[x];
  fs.writeFileSync(out, v8.serialize(m));
  fs.writeFileSync(out + ".wasm", r.binary);
  const ops = m.functions.filter((f) => /^__op_/.test(f.name));
  console.log(
    "image",
    (cpu() - t0) | 0,
    "ms CPU",
    r.binary.length,
    "bytes; functions",
    m.functions.length,
    "operations",
    ops.length,
  );
  try {
    const p = performance.now();
    new WebAssembly.Instance(new WebAssembly.Module(r.binary), {});
    console.log("image alone starts", (performance.now() - p) | 0, "ms");
  } catch (e) {
    console.log("image alone:", String(e).slice(0, 200));
  }
}
if (mode === "run") {
  const t0 = cpu();
  const X = index(v8.deserialize(fs.readFileSync(a)));
  console.log("load and index image", (cpu() - t0) | 0, "ms CPU");
  const run = (b) => {
    const p = performance.now();
    try {
      new WebAssembly.Instance(new WebAssembly.Module(b), {});
      return ["ok", (performance.now() - p) | 0];
    } catch (e) {
      const at = /__js_value_unsupported_at[^\n]*\n\s*at ([^ ]+) [^\n]*:0x([0-9a-f]+)/.exec(String(e.stack)); // the site number stands before the call
      if (at)
        for (let q = parseInt(at[2], 16), k = 2; k < 6; k++)
          if (b[q - k] === 0x41 && !(b[q - 1] & 128)) {
            let v = 0;
            for (let j = k - 1, h = 0; j > 0; j--, h += 7) v |= (b[q - j] & 127) << h;
            console.log("  aborts in", at[1], "site", v);
            break;
          }
      let s = String(e.stack ?? e)
        .split("\n")
        .slice(0, process.env.V ? 14 : 1)
        .join(" | ");
      try {
        if (e instanceof WebAssembly.Exception) s = "throws";
      } catch {}
      return [s.slice(0, 2400), (performance.now() - p) | 0];
    }
  };
  for (const f of rest) {
    const t1 = cpu();
    try {
      // OWNOPS=1: an operation the image lacks is built by the consumer itself and appended
      globalThis.__OWNOPS = new Set();
      let mod = await consumer(text(f));
      let t2 = cpu(),
        l;
      for (;;) {
        try {
          l = link2(X, mod);
          break;
        } catch (e) {
          const n = process.env.OWNOPS && /NOT IN IMAGE: (__op_\w+)$/.exec(e.message)?.[1];
          if (!n || __OWNOPS.has(n)) throw e;
          __OWNOPS.add(n);
          mod = await consumer(text(f));
          t2 = cpu();
        }
      }
      if (__OWNOPS.size) console.log("  appended", f.split("/").at(-1), [...__OWNOPS].join(" "));
      const t3 = cpu();
      if (process.env.TRAPTHROW) {
        const Z = (v) =>
          Array.isArray(v)
            ? v.map(Z)
            : v && typeof v === "object"
              ? v.op === "throw"
                ? { op: "unreachable" }
                : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, Z(x)]))
              : v;
        l.m.functions = l.m.functions.map((f) => ({ ...f, body: Z(f.body) }));
      }
      const b = emitBinary(l.m);
      const t4 = cpu();
      const [v, ms] = run(b);
      if (process.env.OUT) {
        const out = process.env.OUT + "/" + f.split("/").slice(-1)[0].replace(/\.js$/, "");
        fs.writeFileSync(out + ".wasm", b);
        const I = X.I;
        const at = (h) => (h < 1 << 21 ? h : (I.funcOrdinalToPosition?.[h - (1 << 21)] ?? pos(I, h)));
        const callOf = (i) => I.functions[i].body.filter((o) => o.op === "call").map((o) => pos(I, o.funcIdx));
        const init = callOf(pos(I, I.startFuncIdx))[0];
        const chunks = callOf(init);
        const last = chunks.at(-1);
        const fns = [...l.m.functions];
        const ty = fns[fns.length - 1].typeIdx;
        const part = (name, calls) => {
          fns.push({
            name,
            typeIdx: ty,
            locals: [],
            exported: false,
            body: calls.map((funcIdx) => ({ op: "call", funcIdx })),
          });
          return { name, desc: { kind: "func", index: fns.length - 1 } };
        };
        const e = [part("start", [pos(I, I.startFuncIdx)]), part("consumer", [l.start])];
        fs.writeFileSync(
          out + ".parts.wasm",
          emitBinary({ ...l.m, functions: fns, exports: e, startFuncIdx: undefined }),
        );
      }
      const fs2 = [...l.m.functions];
      const i = fs2.findIndex((x) => x.name === "<consumer-init>");
      fs2[i] = {
        ...fs2[i],
        body:
          fs2[i].body.at(-1).op === "return"
            ? [...fs2[i].body.slice(0, -1), { op: "unreachable" }, { op: "return" }]
            : [...fs2[i].body, { op: "unreachable" }],
      };
      const end = run(emitBinary({ ...l.m, functions: fs2 }))[0];
      console.log(
        f.split("/").slice(-2).join("/"),
        v,
        `start ${ms} ms;`,
        b.length,
        "bytes; compile",
        (t2 - t1) | 0,
        "(" + marks.join(" ") + ") link",
        (t3 - t2) | 0,
        "encode",
        (t4 - t3) | 0,
        "ms CPU",
        JSON.stringify(l.stats),
        "| reached its end:",
        /unreachable/.test(end),
      );
    } catch (e) {
      console.log(f.split("/").slice(-2).join("/"), "FAILED", (process.env.V ? e.stack : e.message).slice(0, 1200));
    }
  }
}
