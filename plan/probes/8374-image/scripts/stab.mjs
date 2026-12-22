// stab.mjs: which functions, globals and types of the image does a consumer change?
import fs from "fs";
const C = await import(process.cwd() + "/.tmp/bundles/" + (process.env.B ?? "p") + ".mjs");
const M = (globalThis.__MODEL = {});
export const FAM = [
  "wrapper",
  "array",
  "error",
  "console",
  "json",
  "object",
  "symbol",
  "reflect",
  "proxy",
  "regexp",
  "function",
  "math",
  "intl",
  "date",
  "bigint",
  "arrayIterator",
  "collection",
  "collectionIterator",
  "typedArray",
  "buffer",
];
export const FL = [
  "present",
  "functions",
  "globalObject",
  "namesSymbol",
  "readsDescriptors",
  "derivedClasses",
  "argumentsObjects",
  "deletes",
  "reflectLists",
  "mathOwnProperties",
  "createsFromPrototype",
  "iteratorKey",
  "mutableObjectStatics",
  "protoNames",
  "statics",
];
const N = [
  "Symbol",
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
export const lib = fs.readFileSync(".tmp/mini/temporal-mini.js", "utf8");
export const cons = JSON.parse(fs.readFileSync(".tmp/f2/consumers.json", "utf8"));
export const opt = {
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
export async function comp(src) {
  const D = globalThis.__DROP;
  globalThis.__FULL_REALM = D !== "realm";
  globalThis.__FULL_OBJECTS = {
    flags: FL.filter((x) => x !== D),
    families: FAM.filter((x) => x !== D),
    wrappers: D === "wrappers" ? [] : ["String", "Number", "Boolean"],
    primitives: D === "primitives" ? [] : ["bigint", "symbol"],
    methods: (a) => (D === "methods" ? [] : a.filter((n) => N.includes(n))),
  };
  let mod;
  globalThis.__LINK = process.env.IMAGE
    ? (m) => (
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
      )
    : (m) => (mod = m);
  if (process.env.ORD) {
    globalThis.__FULL_REALM = false;
    globalThis.__FULL_OBJECTS = globalThis.__LINK = undefined;
  }
  const c = process.cpuUsage();
  const r = await C.compile(src, opt);
  const d = process.cpuUsage(c);
  if (!r.success) throw Error((r.errors.find((e) => e.severity === "error") ?? r.errors[0]).message.slice(0, 300));
  return { mod, r, cpu: ((d.user + d.system) / 1000) | 0 };
}
const TY = ["typeIdx", "dstTypeIdx", "srcTypeIdx"];
export function flat(mod) {
  return mod.types.flatMap((t) => (t.kind === "rec" ? t.types : [t]));
}
export function keys(mod) {
  const T = flat(mod);
  const imp = mod.imports.length;
  const pos = (i) => (i >= 1e6 ? (mod.funcOrdinalToPosition?.[i - 1e6] ?? i) : i);
  return { T, imp, pos };
}
const STABLE = 1;
export function render(mod) {
  // text of every function with names for functions and globals, structural names for types
  const T = flat(mod);
  const tn = (i) =>
    i < 0
      ? String(i)
      : (T[i].name ?? T[i].type?.name ?? "") +
        "#" +
        (T[i].kind === "func"
          ? JSON.stringify([T[i].params, T[i].results], (k, v) =>
              k === "typeIdx" && v >= 0 ? (T[v].name ?? T[v].kind) : v,
            )
          : "");
  const fn = (i) => {
    const p = globalThis.__POS(mod, i);
    return mod.functions[p]?.name ?? "?" + i;
  };
  const gm = [];
  const gn = (i) =>
    (gm[i] ??= ((g) =>
      !g
        ? "?g" + i
        : /^__strlit_/.test(g.name)
          ? "lit:" +
            JSON.stringify(g.init, (k, v) =>
              TY.includes(k) ? 0 : typeof v === "bigint" ? v + "n" : v?.op === "global.get" ? gn(v.index) : v,
            ).slice(0, 4000)
          : g.name)(mod.globals[i]));
  const memo = new Map();
  const R = (k, v) =>
    TY.includes(k)
      ? tn(v)
      : k === "funcIdx" || k === "target"
        ? fn(v)
        : k === "tagIdx"
          ? mod.tags[v]?.name
          : typeof v === "bigint"
            ? v + "n"
            : v && v.op && (v.op === "global.get" || v.op === "global.set")
              ? { op: v.op, g: gn(v.index) }
              : v;
  return {
    T,
    tn,
    fns: mod.functions.map((f) => [f.name, tn(f.typeIdx), f]),
    R,
    gn,
    text: (f) => JSON.stringify([f.locals.map((l) => l.type), f.body], R),
  };
}
