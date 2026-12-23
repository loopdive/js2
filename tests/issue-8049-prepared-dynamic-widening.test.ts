// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8049 — on the Prepared path an accumulator loop over a JavaScript array (`var sum = 0; for (…) sum += arr[i];
// return sum;`) used to abort its whole function: `sum` was typed f64 from its initializer and the store of the
// dispatcher's element refused (`assignment to "sum" (f64) got dynamic`). Now the local widens to the dynamic carrier
// (#7687's fixpoint, `source-dynamic-locals.ts`), its unannotated result is dynamic, an i32 consumer of a widened
// counter reads it through the dynamic path, and the entry's number signature converts with ToNumber.
import { afterEach, describe, expect, it, vi } from "vitest";
import { compile, compileMulti, type Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { abortBodies, agreesWithNode, preparedOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const script = (): Test262CompileOptions => ({ ...preparedOptions(), skipSemanticDiagnostics: true });

// `+=` concatenates once an element is a string, so the local holds the value itself, never its ToNumber.
const ACCUMULATORS = `var out = "";
function sum(arr) { var s = 0; for (var i = 0; i < arr.length; i++) s += arr[i]; return s; }
function local() { var arr = [1, 2, 3]; var s = 0; for (var i = 0; i < arr.length; i++) s = s + arr[i]; return s; }
function mixed() { var arr = [1, "2", 3]; var s = 0; for (var i = 0; i < arr.length; i++) s += arr[i]; return s; }
function each() { var arr = [4, 5]; var s = 0; arr.forEach(function (x) { s = s + x; }); return s; }
function chars() { var t = "abc".substring(1); var s = 0; s = s + t.charCodeAt(0); return s; }
function counter() { var src = [1]; var s = 0;
  for (let i = 0; i < 6; i = i + 1) { if (i === 2) i = src[0] + 2; s = s + (i & 1) + (i | 0); } return s; }
out += sum([1, 2, 3]) + "," + sum(["a", 1]) + "," + local() + "," + mixed() + "," + each() + ",";
out += chars() + "," + counter();`;

/** The slot types of the locals `names` in `source` (WAT), each named with its function: `f.x`. */
async function slots(source: string, names: readonly string[], options: Test262CompileOptions): Promise<string[]> {
  await yieldToRpc();
  const result = await compile(source, { ...options, emitWat: true } as Test262CompileOptions);
  return (result.wat ?? "").split("(func $").flatMap((fn) =>
    [...fn.matchAll(/\(local \$\$slot_(\w+) (\w+)\)/g)]
      .map(([, slot, type]) => [`${/^\w+/.exec(fn)}.${slot}`, type] as const)
      .filter(([name]) => names.includes(name))
      .map(([name, type]) => `${name}:${type}`),
  );
}

describe("#8049 a typed local, result or consumer that receives the dynamic value widens", () => {
  it("accumulates a dispatcher's element, a closure parameter and a method result: no abort, agrees with node", async () => {
    expect(await abortBodies(ACCUMULATORS, script())).toEqual([]);
    await agreesWithNode(ACCUMULATORS, true, script());
  }, 240_000);

  it("keeps a ToNumeric compound typed, and a typed receiver's member", async () => {
    const source = `function f(arr) { var diff = 0; diff -= arr[0]; var product = 1; product *= arr[1]; return diff + product; }
      function g() { var letters = 0; letters = "abc".length; return letters; }
      function h() { var o = { x: 1 }; var picked = 0; picked = o.x; return picked; }
      var r = f([1, 2]) + g() + h();`;
    // A compound's dynamic operand is read with ToNumber (#8369), so its local holds numbers only. A data-only object
    // literal's member is read typed (`preparedOrdinaryPropertyRead`), so `picked` stays f64. (#8668)
    expect(await abortBodies(source, script())).toEqual([]);
    const names = ["f.diff", "f.product", "g.letters", "h.picked"];
    expect(await slots(source, names, script())).toEqual(names.map((name) => `${name}:f64`));
  }, 120_000);

  it("answers a parameter of an object method that refers to super without throwing past its owner", async () => {
    const source = `function outer() { var o = { m(x) { var s = 0; s = x; return super.y === s; } }; return 1; }
      function other(arr) { var s = 0; s = arr[0]; return s; }
      var r = other([2]);`;
    expect(await abortBodies(source, script())).toEqual([expect.stringMatching(/^outer: .*super/)]);
  }, 120_000);

  it("converts the widened local returned through the entry's number signature with ToNumber", async () => {
    await yieldToRpc();
    const result = await compileMulti(
      {
        "bench.mjs": `export function run() { var arr = [1, 2, 3]; var s = 0;
          for (var i = 0; i < arr.length; i++) s += arr[i]; return s; }`,
        "entry.ts": `import { run as body } from "./bench.mjs";\nexport function run(): number { return body(); }`,
      },
      "entry.ts",
      { ...preparedOptions(), fileName: undefined },
    );
    expect(result.errors.map((error) => error.message)).toEqual([]);
    const run = instantiatePreparedArtifact(result).instance.exports.run as () => number;
    expect(run()).toBe(6);
  }, 120_000);
});
