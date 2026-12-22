// link2.mjs: links a consumer that declares the image's functions without building them. The image's index is computed once.
import { flat, pos, ren } from "./match.mjs";
import crypto from "crypto";
const md = (s) => crypto.createHash("md5").update(s).digest("base64").slice(0, 12);
const ROUNDS = 14;
const vt = (v, L) =>
  v.kind === "ref" || v.kind === "ref_null" ? v.kind + (v.typeIdx < 0 ? v.typeIdx : "@" + L[v.typeIdx]) : v.kind;
function tkey(t, L) {
  let s = "";
  if (t.kind === "sub") {
    s = "sub" + t.final + (t.superType === null ? "-" : L[t.superType]);
    t = t.type;
  }
  return (
    s +
    t.kind +
    (t.kind === "func"
      ? t.params.map((p) => vt(p, L)) + ">" + t.results.map((p) => vt(p, L))
      : t.kind === "struct"
        ? (t.superTypeIdx !== undefined ? "^" + L[t.superTypeIdx] + (t.final ? "f" : "") : "") +
          t.fields.map((f) => (f.mutable ? "m" : "") + vt(f.type, L))
        : (t.mutable ? "m" : "") + vt(t.element, L))
  );
}
const labels = (m) => {
  const T = flat(m);
  let L = T.map(() => "0");
  // closure wrappers of different signatures have one structure: a wrapper's identity is its signature
  const sig = new Map(T.map((t) => [t.name, t]));
  const own = (t, L) => {
    const n = /^(__fn_wrap_\d+)_struct$/.exec(t.name ?? "")?.[1];
    const f = n && sig.get(n + "_type");
    return f ? "wrapper of " + f.params.slice(1).map((p) => vt(p, L)) + ">" + f.results.map((p) => vt(p, L)) : "";
  };
  for (let r = 0; r < ROUNDS; r++) L = T.map((t) => md(tkey(t, L) + own(t, L)));
  return L;
};
const SHARED = /^(__op_|__rung_|__realm_builtin_caller$|__to_primitive_|__array_to_|__to_number_slow$)/;
const LIT = /^__strlit_/;
const tests = (f, L) =>
  new Set([...JSON.stringify(f.body).matchAll(/"ref.test","typeIdx":(\d+)/g)].map((x) => L[+x[1]]));
const names = (m) => {
  const c = new Map();
  return m.functions.map((f) => {
    const n = c.get(f.name) ?? 0;
    c.set(f.name, n + 1);
    return n ? f.name + "~" + n : f.name;
  });
};
const gkeys = (m, L) => {
  const K = [];
  const seen = new Map();
  const R = ren(m, L, [], (i) => K[i]);
  m.globals.forEach((g, i) => {
    let k = g.__own ? "own:" + g.name : LIT.test(g.name) ? "lit:" + md(R(g.init)) : "g:" + g.name;
    const n = seen.get(k) ?? 0;
    seen.set(k, n + 1);
    K[i] = n ? k + "~" + n : k;
  });
  return K;
};
export function index(I) {
  const L = labels(I),
    F = new Map(),
    dup = new Map();
  {
    const c = new Map();
    I.functions.forEach((f, i) => {
      if (f.__own && !SHARED.test(f.name)) return;
      const q = f.name + "|" + L[f.typeIdx];
      const n = c.get(q) ?? 0;
      c.set(q, n + 1);
      if (n) dup.set(f.name, n + 1);
      F.set(n ? q + "~" + n : q, i);
    });
  }
  if (process.env.V) console.log("names held twice", [...dup].join(" "));
  const T = new Map();
  L.forEach((l, i) => {
    if (!T.has(l)) T.set(l, []);
    T.get(l).push(i);
  });
  const G = new Map(gkeys(I, L).map((k, i) => [k, i]));
  const arms = {};
  for (const [q, i] of F) {
    const n = q.split("|")[0];
    if (/^__call_fn_method_\d+$|^__builtin_apply_arguments$/.test(n)) arms[n] = tests(I.functions[i], L);
  }
  return { I, L, F, T, G, arms, FI: flat(I) };
}
export function link2(X, C) {
  const { I, F: FN, T: TL, G: GN, FI } = X,
    n0 = I.functions.length;
  {
    const root = (T, L) => L[T.findIndex((t) => t.name === "__fn_wrap_0_struct")];
    if (root(FI, X.L) !== root(flat(C), labels(C))) throw Error("ROOT WRAPPER DIFFERS");
  }
  const special = [];
  const LC = labels(C),
    FC = flat(C);
  const extraT = [];
  const T = FC.map((t, i) => {
    const c = TL.get(LC[i]);
    if (!c) {
      extraT.push(i);
      return FI.length + extraT.length - 1;
    }
    return c.find((j) => FI[j].name === t.name) ?? c[0];
  });
  const F = [],
    addF = [],
    missing = [],
    seenF = new Map();
  C.functions.forEach((f, i) => {
    if ((f.__own && !SHARED.test(f.name)) || globalThis.__OWNOPS?.has(f.name)) {
      F[i] = n0 + addF.length;
      addF.push(i);
      return;
    }
    const q = f.name + "|" + LC[f.typeIdx];
    const nth = seenF.get(q) ?? 0;
    seenF.set(q, nth + 1);
    const y = FN.get(nth ? q + "~" + nth : q);
    if (y === undefined) {
      missing.push(f.name);
      return;
    }
    const a = X.arms[f.name];
    if (a) {
      // a capturing closure is a subtype of the reserved shape of its signature: the image's arm for that shape serves it
      const byLabel = new Map(LC.map((l, k) => [l, k]));
      const served = (l) => {
        for (
          let t = byLabel.get(l);
          t !== undefined && t >= 0;
          t = FC[t].kind === "sub" ? FC[t].superType : FC[t].superTypeIdx
        )
          if (a.has(LC[t])) return true;
        return false;
      };
      const miss = [...tests(f, LC)].filter((l) => !served(l));
      if (miss.length)
        missing.push(
          f.name +
            " arms " +
            miss.map(
              (l) =>
                FC[byLabel.get(l)].name +
                (FC[byLabel.get(l)].params ? "(" + FC[byLabel.get(l)].params.map((q) => q.kind) + ")" : ""),
            ),
        );
    }
    F[i] = y;
  });
  const need = (h) => {
    const i = pos(C, h);
    if (F[i] === undefined) throw Error("NOT IN IMAGE: " + C.functions[i].name);
    return F[i];
  };
  if (missing.some((n) => / arms /.test(n))) throw Error("NOT IN IMAGE: " + missing.join(", "));
  if (process.env.V && missing.length)
    console.log(
      "declared by the consumer, not in the image, an error only if its code calls it:",
      missing.map((n) => n.replace(/.*builtins:/, "")).join(" "),
    );
  const addG = [],
    boundG = new Set([GN.get("own:Temporal")]);
  const G = gkeys(C, LC).map((k, i) => {
    const y = GN.get(k);
    const bound = k.startsWith("own:") ? GN.get("own:$x_" + k.slice(4)) : undefined;
    if (bound !== undefined) {
      if (vt(I.globals[bound].type, X.L) !== vt(C.globals[i].type, LC))
        throw Error("BOUND TYPE " + k + " " + vt(I.globals[bound].type, X.L) + " / " + vt(C.globals[i].type, LC));
      boundG.add(bound);
      return bound;
    }
    if (y !== undefined && (!C.globals[i].__own || k === "own:Temporal")) return y;
    if (!C.globals[i].__own && !k.startsWith("lit:")) {
      special.push(k);
      return -1;
    }
    addG.push(i);
    return I.globals.length + addG.length - 1;
  });
  const tags = C.tags.map((t) => I.tags.findIndex((x) => x.name === t.name));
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
            ? need(x)
            : k === "tagIdx"
              ? tags[x]
              : k === "index" && (v.op === "global.get" || v.op === "global.set")
                ? G[x] < 0
                  ? (() => {
                      throw Error("GLOBAL NOT IN IMAGE " + C.globals[x].name);
                    })()
                  : G[x]
                : k === "sourceClosure"
                  ? undefined
                  : R(x);
    }
    return o;
  };
  const fn = (i) => {
    const f = C.functions[i];
    return { ...f, typeIdx: T[f.typeIdx], locals: R(f.locals), body: R(f.body) };
  };
  const functions = [...I.functions, ...addF.map(fn)];
  // the consumer's hoisted `var Temporal` is the image's binding: its first write of undefined goes away
  const start = F[C.functions.findIndex((f) => f.name === "<module-init>")];
  const s = functions[start];
  let dropped = 0;
  {
    const b = [...s.body];
    for (let k = 0; k < b.length; k++) {
      const op = b[k];
      if (op.op === "global.set" && boundG.delete(op.index)) {
        b[k] = { op: "drop" };
        dropped++;
      }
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
  return {
    m: {
      ...I,
      types: [...I.types, ...extraT.map((i) => R(FC[i]))],
      functions,
      globals: [...I.globals, ...addG.map((i) => R(C.globals[i]))],
      declaredFuncRefs: [
        ...new Set([
          ...I.declaredFuncRefs.map((h) => pos(I, h)),
          ...C.declaredFuncRefs.filter((h) => F[pos(C, h)] !== undefined).map((h) => F[pos(C, h)]),
        ]),
      ],
      startFuncIdx: functions.length - 1,
    },
    stats: { types: extraT.length, functions: addF.length, globals: addG.length, dropped },
    start,
  };
}
