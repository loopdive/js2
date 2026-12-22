// link.mjs: a program from the image and a consumer compiled without the library. The image's functions keep their
// numbers and bodies (except the RegExp literal slot); everything the consumer adds comes after.
import { load, match, flat, pos } from "./match.mjs";
import { emitBinary } from "./emit.mjs";
import fs from "fs";
const constOnly = (s) => s.replace(/"i32\.const","value":-?\d+/g, '"i32.const"');
const wraps = (m, f) => new Set([...JSON.stringify(f.body).matchAll(/"ref.test","typeIdx":(\d+)/g)].map((x) => +x[1]));
export function link(I, C, quiet) {
  const M = match(I, C),
    n0 = I.functions.length,
    say = [];
  // types: the image's of the same structure (same name first), else appended in order
  const FI = flat(I),
    FC = flat(C),
    byL = new Map();
  M.LI.forEach((l, i) => {
    if (!byL.has(l)) byL.set(l, []);
    byL.get(l).push(i);
  });
  const extraT = [];
  const T = FC.map((t, i) => {
    const c = byL.get(M.LC[i]);
    if (!c) {
      extraT.push(i);
      return FI.length + extraT.length - 1;
    }
    return c.find((j) => FI[j].name === t.name) ?? c[0];
  });
  // functions
  const F = [],
    addF = [];
  const FN = new Map(M.NI.map((n, i) => [n, i]));
  const D = new Map(M.diff.map((d) => [d.n, d]));
  const replaced = [];
  const LIset = new Set(M.LI);
  C.functions.forEach((f, i) => {
    const n = M.NC[i];
    if (M.same.has(i)) {
      F[i] = M.same.get(i);
      return;
    }
    const d = D.get(n);
    if (d) {
      const own = /^<module-init>/.test(n);
      if (!own && constOnly(d.a) === constOnly(d.b)) {
        F[i] = FN.get(n);
        say.push(n + ": constants only");
        return;
      }
      if (/^__call_fn_method_\d+$|^__builtin_apply_arguments$/.test(n)) {
        const L = wraps(I, I.functions[FN.get(n)]);
        const have = new Set([...L].map((t) => M.LI[t]));
        const miss = [...wraps(C, f)].filter((t) => !have.has(M.LC[t]));
        if (miss.length) throw Error(`${n}: image has no arm for ${miss.map((t) => FC[t].name)}`);
        F[i] = FN.get(n);
        say.push(n + ": image has every arm");
        return;
      }
      if (n === "__realm_builtin_caller") {
        F[i] = FN.get(n);
        say.push(n + ": image's");
        return;
      }
      if (n === "__regexp_create_matcher") {
        F[i] = FN.get(n);
        replaced.push(i);
        say.push(n + ": slot filled by the consumer");
        return;
      }
      if (!own) throw Error("unexpected difference in " + n);
    }
    F[i] = n0 + addF.length;
    addF.push(i);
  });
  // globals
  const GN = new Map(M.GI.map((g, i) => [g, i])),
    addG = [];
  const G = C.globals.map((g, i) => {
    const y = GN.get(M.GC[i]);
    if (y !== undefined) return y;
    addG.push(i);
    return I.globals.length + addG.length - 1;
  });
  const tags = C.tags.map((t) => {
    const j = I.tags.findIndex((x) => x.name === t.name);
    if (j < 0) throw Error("tag " + t.name);
    return j;
  });
  const memo = new Map();
  const R = (v) => {
    if (Array.isArray(v)) {
      if (memo.has(v)) return memo.get(v);
      const o = [];
      memo.set(v, o);
      for (const x of v) o.push(R(x));
      return o;
    }
    if (!v || typeof v !== "object") return v;
    const o = {};
    for (const k in v) {
      const x = v[k];
      o[k] =
        /^(typeIdx|dstTypeIdx|srcTypeIdx|superType|superTypeIdx)$/.test(k) && x !== null && x !== undefined
          ? x < 0
            ? x
            : T[x]
          : k === "funcIdx"
            ? F[pos(C, x)]
            : k === "tagIdx"
              ? tags[x]
              : k === "index" && (v.op === "global.get" || v.op === "global.set")
                ? G[x]
                : k === "sourceClosure"
                  ? undefined
                  : R(x);
    }
    return o;
  };
  const fn = (i) => {
    const f = C.functions[i];
    const o = { ...f, typeIdx: T[f.typeIdx], locals: R(f.locals), body: R(f.body) };
    return o;
  };
  const functions = [...I.functions, ...addF.map(fn)];
  for (const i of replaced) functions[F[i]] = { ...fn(i), name: M.NI[F[i]] };
  // the consumer's hoisted `var Temporal` is the image's binding: its first write of undefined goes away
  const start = F[C.functions.findIndex((f) => f.name === "<module-init>")];
  const s = functions[start];
  let dropped = 0;
  {
    const b = [...s.body];
    for (let k = 0; k < b.length; k++) {
      const op = b[k];
      if (op.op === "global.set" && op.index < I.globals.length && !op.kept) {
        b[k] = { op: "drop" };
        dropped++;
      } else if (!["call", "local.tee", "local.get", "global.set"].includes(op.op)) break;
    }
    functions[start] = { ...s, body: b, name: "<consumer-init>" };
  }
  const st = I.functions[pos(I, I.startFuncIdx)];
  functions.push({
    name: "<program-init>",
    typeIdx: st.typeIdx,
    locals: [],
    exported: false,
    body: [
      { op: "call", funcIdx: pos(I, I.startFuncIdx) },
      { op: "call", funcIdx: start },
    ],
  });
  const m = {
    ...I,
    types: [
      ...I.types,
      ...extraT.map((i) => {
        const r = R(FC[i]);
        return r;
      }),
    ],
    functions,
    globals: [...I.globals, ...addG.map((i) => R(C.globals[i]))],
    declaredFuncRefs: [
      ...new Set([...I.declaredFuncRefs.map((h) => pos(I, h)), ...C.declaredFuncRefs.map((h) => F[pos(C, h)])]),
    ],
    startFuncIdx: functions.length - 1,
  };
  return { m, say, stats: { types: extraT.length, functions: addF.length, globals: addG.length, dropped } };
}
if (process.argv[1]?.endsWith("link.mjs")) {
  const I = load(process.argv[2]);
  console.log(
    "image exports",
    JSON.stringify(I.exports),
    "elements",
    I.elements.length,
    "mem",
    I.memories.length,
    "tables",
    I.tables.length,
  );
  for (const k of process.argv.slice(3)) {
    const C = load(k);
    const t = process.cpuUsage();
    let r;
    try {
      r = link(I, C);
    } catch (e) {
      console.log(k, "NOT LINKED:", e.message);
      continue;
    }
    const u = process.cpuUsage(t);
    const b = emitBinary(r.m);
    const u2 = process.cpuUsage(t);
    fs.writeFileSync(`.tmp/f2/m/${k}.wasm`, b);
    let end = "ok",
      ms = 0;
    try {
      const M = new WebAssembly.Module(b);
      const t0 = performance.now();
      new WebAssembly.Instance(M, {});
      ms = performance.now() - t0;
    } catch (e) {
      end = String(e).slice(0, 300);
    }
    console.log(
      k,
      JSON.stringify(r.stats),
      b.length,
      "bytes; link",
      (u.user / 1000) | 0,
      "ms, link+encode",
      (u2.user / 1000) | 0,
      "ms; start",
      ms.toFixed(0),
      end,
    );
    if (process.env.V) console.log("  ", r.say.join("; "));
  }
}
