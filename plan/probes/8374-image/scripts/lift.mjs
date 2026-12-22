// lift.mjs <mode> <file|small:name> [reps]: mode ord|ordlift|img|imglift ; CPU, bytes, run result, ranking (RANK=1)
import fs from "fs";
const C = await import(process.cwd() + "/.tmp/bundles/" + (process.env.B ?? "p3") + ".mjs");
import { lib, cons, opt, FL, FAM } from "./stab.mjs";
const [, , mode, what, reps = "1"] = process.argv;
const HH = (n) => fs.readFileSync("test262/harness/" + n, "utf8");
let src;
if (what.startsWith("small:")) src = cons[what.slice(6)] ?? what;
else {
  const s = fs.readFileSync(what, "utf8");
  const incl = (s.match(/includes:\s*\[([^\]]*)\]/)?.[1] ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  src = /test262\/test/.test(what) ? ["assert.js", "sta.js", ...incl].map(HH).join("\n") + "\n" + s : s;
}
if (mode.startsWith("img") || process.env.TV) src = "var Temporal;\n" + src;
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
if (mode.startsWith("img") || mode.startsWith("full")) {
  globalThis.__FULL_REALM = true;
  globalThis.__FULL_OBJECTS = {
    flags: FL,
    families: FAM,
    wrappers: ["String", "Number", "Boolean"],
    primitives: ["bigint", "symbol"],
    methods: (a) => a.filter((n) => N.includes(n)),
  };
}
if (mode.startsWith("img")) {
  globalThis.__IMAGE = true;
  globalThis.__LINK = (m) => ({
    ...m,
    functions: [],
    types: [],
    globals: [],
    exports: [],
    tags: [],
    declaredFuncRefs: [],
    startFuncIdx: undefined,
  });
}
if (mode.endsWith("lift")) globalThis.__LIFT = process.env.LIFT ? new Set(process.env.LIFT.split(",")) : "all";
if (process.env.LMIN) globalThis.__LIFT_MIN = +process.env.LMIN;
if (process.env.CANON) globalThis.__CANON = true;
const rank = new Map();
if (process.env.RANK)
  globalThis.__RANK = (c, n) => {
    const r = rank.get(c) ?? [0, 0];
    r[0] += n;
    r[1]++;
    rank.set(c, r);
  };
const keys = new Map();
globalThis.__OPKEYS = (s, c) => keys.set(s, c);
let marks = [],
  last;
const cpu = () => {
  const u = process.cpuUsage();
  return (u.user + u.system) / 1000;
};
globalThis.__MARK = (n) => {
  const now = cpu();
  marks.push(n + ":" + ((now - last) | 0));
  last = now;
  if (process.env.STOP === n) throw Error("STOP");
};
for (let k = 0; k < +reps; k++) {
  globalThis.__OPT?.clear();
  marks = [];
  last = cpu();
  const t0 = last;
  let r,
    e = "";
  try {
    r = await C.compile(src, opt);
    if (!r.success)
      e = "REFUSED " + (r.errors.find((e) => e.severity === "error") ?? r.errors[0]).message.slice(0, 300);
  } catch (x) {
    e = "THROW " + (process.env.V ? x.stack : x.message).slice(0, 900);
  }
  const t = cpu() - t0;
  let run = "";
  if (!e && !mode.startsWith("img")) {
    const w = performance.now();
    try {
      new WebAssembly.Instance(new WebAssembly.Module(r.binary), {});
      run = "runs ok";
    } catch (x) {
      run = "run: " + String(x).slice(0, 160);
    }
    run += " " + ((performance.now() - w) | 0) + "ms";
    if (process.env.OUT) fs.writeFileSync(process.env.OUT, r.binary);
  }
  console.log(
    mode,
    what.split("/").slice(-2).join("/"),
    (t | 0) + " ms CPU",
    r?.binary?.length,
    marks.join(" "),
    run,
    e,
    "ops",
    keys.size,
  );
}
if (process.env.RANK) {
  const tot = [...rank.values()].reduce((a, r) => a + r[0], 0);
  console.log("IR instructions", tot);
  for (const [c, [n, k]] of [...rank].sort((a, b) => b[1][0] - a[1][0]).slice(0, +process.env.RANK))
    console.log(
      "  ",
      String(n).padStart(8),
      ((100 * n) / tot).toFixed(1).padStart(5) + "%",
      String(k).padStart(5) + " x",
      c,
    );
}
