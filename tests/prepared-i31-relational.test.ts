// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { outlineRelationalMissArms } from "../src/backend/wasmgc/program/cold-branches.js";
import type { ValType } from "../src/ir/types.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { compileFixture } from "./helpers/prepared-ascii-scanner.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { declines, neutralModule, onColumns } from "./helpers/neutral-programs.js";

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

it("shares only identical misses with private scratch and ordinary control flow", () => {
  const carrier: ValType = { kind: "anyref" };
  const i32: ValType = { kind: "i32" };
  const blockType = { kind: "val" as const, type: i32 };
  const mod = neutralModule();
  mod.types.push({ kind: "func", params: [carrier, carrier], results: [i32] });
  const read = (index: number): PlainInstr => ({ op: "local.get", index });
  const set = (index: number): PlainInstr => ({ op: "local.set", index });
  const constant = (value: number): PlainInstr => ({ op: "i32.const", value });
  const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
  const drop: NeutralInstr = { op: "drop" };
  const nop: NeutralInstr = { op: "nop" };
  const cold = () => [...Array<NeutralInstr>(80).fill(nop), read(0), set(3), read(3), drop, read(1), drop, constant(1)];
  const site = (miss = cold()): NeutralInstr[] => [
    read(0),
    read(1),
    call(0),
    set(2),
    read(2),
    constant(-0x80000000),
    { op: "i32.ne" },
    { op: "if", blockType, then: [read(2), constant(0), { op: "i32.lt_s" }], else: miss },
  ];
  const caller = (body: NeutralInstr[]) => ({
    name: "method",
    typeIdx: 0,
    exported: false,
    locals: [
      { name: "delta", type: i32 },
      { name: "scratch", type: carrier },
    ],
    body,
  });
  const outside = [...site(), read(3), drop];
  const escaping = site([constant(0), { op: "br", depth: 0 }, ...cold()]);
  const reordered = site([read(3), drop, ...cold()]);
  const handler: NeutralInstr[] = [{ op: "try_table", blockType, body: site(), catches: [] }];
  const different = site([...cold().slice(0, -1), constant(2)]);
  const sharedMiss = cold();
  const shared = [...site(sharedMiss), drop, ...site(sharedMiss)];
  mod.functions.push(
    { name: "probe", typeIdx: 0, exported: false, locals: [], body: [constant(0)] },
    ...[site(), site(), outside, escaping, reordered, handler, different, shared].map(caller),
  );
  const split = onColumns((packed) => outlineRelationalMissArms(packed, 0), mod);
  expect(split.functions).toHaveLength(mod.functions.length + 1);
  expect(split.functions.at(-1)!.name).toBe("__module_cold_chunk_relational_1");
  expect(split.types[split.functions.at(-1)!.typeIdx]).toEqual(mod.types[0]);
  const sharedCall = [read(0), read(1), call(mod.functions.length)];
  for (const index of [1, 2]) {
    const branch = split.functions[index]!.body.at(-1)!;
    expect(branch.op === "if" && branch.else).toEqual(sharedCall);
  }
  expect(split.functions.slice(3, -1)).toEqual(mod.functions.slice(3));
  expect(declines((packed) => outlineRelationalMissArms(packed, undefined), mod)).toBe(true);
});
