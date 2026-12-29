// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";
import { finalIr } from "../scripts/annotate-ir.mts";
import { forEachBodyInstruction } from "../src/ir/core/node-questions.js";
import { type Backend, expectSameNumber } from "./helpers/number-programs.js";

const table = '[[], 12, false, [started], "x", {}, null, undefined]';
const scan = `const values = ${table};
  let n = 0;
  for (let i=0; i<10; i++) n = n * 2 + Array.isArray(values[(i + started) & 7]);
  return n;`;

const cases = {
  "mixed values": scan,
  "numeric keys and sign bit": `
    const a = [[],${"1,".repeat(30)}[]];
    let n=0;
    for (const i of [-1, -0, 0.1, 31, 32, 63, 4294967296, NaN, Infinity, -Infinity])
      n = n * 2 + Array.isArray(a[i]);
    return n;`,
  "receiver, initializer and index effects": `
    let n = 0;
    const test = Array.isArray([[n++], {x: n++}, 3][(n *= 2) & 1]);
    return 10 * n + test;`,
  "mutation through an alias": `
    const a = [0, []], b = a;
    b[0] = [];
    b[1] = null;
    return Array.isArray(a[0]) * 2 + Array.isArray(a[1]);`,
  "hole and inherited index": `
    Array.prototype[1] = [];
    const a = [0,,[]];
    return Array.isArray(a[1]);`,
  "revocation at the key": `
    const p = Proxy.revocable([], {});
    const a = [0, p.proxy];
    try { return Array.isArray(a[(p.revoke(), 1)]); } catch (e) {return e instanceof TypeError ? 9 : 8;}`,
  "getter returning the original method": `
    const original = Array.isArray;
    let n=0;
    Object.defineProperty(Array, "isArray", {get() {n++; return original;}});
    const a = [0, []];
    return +Array.isArray(a[started]) + n * 10;`,
  "distinct origins": `
    const a = [[], 1], b = [0, []];
    let n=0;
    for(let i=0;i<4;i++) n = 2*n + Array.isArray((i<2?a:b)[i&1]);
    return n;`,
  "shadowed undefined": `
    const undefined = [];
    const a = [1, undefined];
    return Array.isArray(a[started]);`,
  "extra argument effects": `
    let n=0;
    const a = [0, []];
    const v = Array.isArray(a[started], n++);
    return n * 10 + v;`,
  "replacement and extra argument": `
    const a = [1, []];
    Array.isArray = function (x) {return arguments.length+5;};
    return Array.isArray(a[started]) * 10 + Array.isArray(a[0], 1);`,
  "more than one word": `
    const a = [0,${"1,".repeat(31)}[]];
    return Array.isArray(a[0]) * 2 + Array.isArray(a[32]);`,
};

describe.each<Backend>(["wasmgc", "linear"])("#10450 fixed array tests (%s)", (backend) => {
  it.each(Object.entries(cases))("%s", async (_, body) => expectSameNumber(["", body], backend));
  it("uses a shift instead of an element load", () => {
    const { ir } = finalIr("input.js", `export function run(started) { ${scan} }`, backend);
    const ops: string[] = [];
    for (const fn of ir.functions.filter((f) => f.name.startsWith("run"))) {
      forEachBodyInstruction(fn, (i) => {
        ops.push(i.kind === "binary" ? i.op : i.kind);
      });
    }
    expect(ops).toContain("js.shr_u");
    expect(ops).not.toContain("vec.get");
  });
});

it("keeps an imported binding named undefined", async () => {
  await modulesPrintAsNode({
    "values.mjs": "export const list = [];",
    "entry.mjs": `import { list as undefined } from "./values.mjs";
      function run(i) { const a = [0, undefined]; return Array.isArray(a[i]); }
      console.log(run(1), run(0));`,
  });
});
