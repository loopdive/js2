// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { compileFixture } from "./helpers/prepared-ascii-scanner.js";

const subject = `
function compare(a, b) {
  return (a < b ? 1 : 0) + (a <= b ? 2 : 0) + (a > b ? 4 : 0) + (a >= b ? 8 : 0) + (a < b ? 16 : 0);
}
function conversions() {
  var log = 0;
  var left = { valueOf: function() { log = log * 10 + 1; return 2; } };
  var right = { valueOf: function() { log = log * 10 + 2; return 7; } };
  return compare(left, right) + 32 * log;
}
`;
const cases = [
  "compare(-1073741824, 1073741823)",
  "compare(1073741823, -1073741824)",
  "compare(-1073741824, -1073741824)",
  "compare(-12, -9)",
  "compare(-0, 0)",
  "compare(-1073741825, 1073741824)",
  "compare(2, 2.5)",
  "compare(0 / 0, 3)",
  "compare(4, 1 / 0)",
  'compare("10", "9")',
  'compare("10", 9)',
  "compare(null, false)",
  "conversions()",
];

it("compares signed i31 Numbers and leaves other operands to the ordered JS conversion", async () => {
  const names = cases.map((_, i) => "row" + i);
  const source = subject + names.map((name, i) => `export function ${name}() { return ${cases[i]}; }\n`).join("");
  const driver =
    `import { ${names.join(", ")} } from "./scanner.mjs";\n` +
    names.map((name, i) => `export function run${i}(): number { return +${name}(); }\n`).join("");
  const result = await compileFixture(source, driver);
  expect(result.errors).toEqual([]);
  expect(requiredPreparedEmission(result)?.target).toBe("standalone");
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  const functions = result.wat!.split(/^ +\(func /m).slice(1);
  const helper = functions.find((fn) => fn.startsWith("$__js_try_i31_difference "));
  expect(helper).toBeDefined();
  expect(helper!.match(/i31\.get_s/g)).toHaveLength(2);
  expect(helper).toContain("i32.sub");
  // Every operator tests the sign of the difference; the kinds of two unchanged values may be asked for only once.
  const compare = functions.find((fn) => fn.startsWith("$compare "))!;
  expect(compare).toMatch(new RegExp("\\bcall " + functions.indexOf(helper!) + "(?![0-9])"));
  const signs = [...compare.matchAll(/local\.get \d+\s+i32\.const 0\s+i32\.(\w+)_s\b/g)].map(([, sign]) => sign);
  expect(signs).toEqual(["lt", "le", "gt", "ge", "lt"]);
  const wasm = new WebAssembly.Module(result.binary as BufferSource);
  const { exports } = new WebAssembly.Instance(wasm);
  (exports.__module_init as (() => void) | undefined)?.();
  for (const [i, expression] of cases.entries())
    expect((exports["run" + i] as () => number)(), expression).toBe(runInNewContext(subject + "\n" + expression));
}, 60_000);
