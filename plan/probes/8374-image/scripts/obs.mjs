// obs.mjs: does forcing the superset change what a program observes?
import fs from "fs";
import vm from "vm";
const C = await import("../bundles/f2.mjs");
const W = fs.readFileSync(".tmp/f2/witness.js", "utf8");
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
const O = {
  "own names of Object.prototype": `var out = Object.getOwnPropertyNames(Object.prototype).sort().join(",");`,
  "own names of Map.prototype": `var out = Object.getOwnPropertyNames(Map.prototype).sort().join(",");`,
  "own names of Error": `var out = Object.getOwnPropertyNames(Error).sort().join(",");`,
  "own names of Array.prototype count": `var out = "" + Object.getOwnPropertyNames(Array.prototype).length;`,
  "in on realm objects": `var out = "" + ("getOrInsert" in Map.prototype) + ("isError" in Error) + ("at" in Array.prototype) + ("description" in Symbol.prototype) + ("Proxy" in globalThis) + ("BigInt" in globalThis);`,
  "typeof globals": `var out = [typeof Proxy, typeof BigInt, typeof WeakRef, typeof Map, typeof DataView, typeof Promise, typeof Symbol, typeof Uint8Array, typeof Temporal].join(",");`,
  "for-in over an object and its prototype": `function P(){ this.a = 1; } P.prototype.b = 2; var ks = []; for (var k in new P()) ks.push(k); var out = ks.join(",");`,
  "keys and descriptors of a plain object": `var x = { a: 1, get b(){ return 2; } }; var d = Object.getOwnPropertyDescriptor(x, "b"); var out = Object.keys(x).join(",") + typeof d.get + d.enumerable + JSON.stringify(x);`,
  "toString tags": `var out = [Object.prototype.toString.call([]), Object.prototype.toString.call(null), Object.prototype.toString.call(new Date(0)), Object.prototype.toString.call(function(){}), Object.prototype.toString.call(1)].join("");`,
  "an unavailable member still throws or answers the same": `var r; try { r = typeof [1,2,3].toSorted; } catch (e) { r = "threw"; } var out = r + typeof Object.groupBy + typeof Array.fromAsync;`,
};
const end = async (src) => {
  let r;
  try {
    r = await C.compile(src, o);
  } catch (e) {
    return "compile-throw";
  }
  if (!r.success) return "refused: " + r.errors[0].message.slice(0, 50);
  try {
    await WebAssembly.instantiate(r.binary, {});
    return "returned";
  } catch (e) {
    return e instanceof WebAssembly.RuntimeError ? "trap" : "threw";
  }
};
for (const [k, body] of Object.entries(O)) {
  const ctx = vm.createContext({});
  vm.runInContext(body, ctx);
  const expect = JSON.stringify(ctx.out);
  const row = [];
  for (const pre of ["", W + "\n"])
    for (const neg of [false, true])
      row.push(await end(`${pre}${body}\nif (out ${neg ? "===" : "!=="} ${expect}) throw 1;`));
  console.log(
    `${row[0] === row[2] && row[1] === row[3] ? "SAME" : "DIFF"}  ${k}: cut ${row[0]}/${row[1]}  superset ${row[2]}/${row[3]}`,
  );
}
