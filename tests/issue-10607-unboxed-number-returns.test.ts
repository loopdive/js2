// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irVal } from "../src/ir/nodes.js";
import { sinkBoxedNumbers } from "../src/ir/passes/sink-boxed-numbers.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { compile } from "../src/index.js";
import { runWasiModule } from "./helpers/wasi-command.js";
import { watFunction } from "./helpers/wat-functions.js";

const source = `
function read(a, i) { return a[i | 0]; }
function check(x) {
  const values = [x, -0, NaN, 1.25, Infinity, -Infinity, , 7];
  const floats = new Float64Array([x, -0, NaN, 1.25, Infinity, -Infinity]);
  for (let i = -1; i <= values.length; i++) {
    if (!Object.is(read(values, i), values[i])) return -100 + i;
    if (!Object.is(read(floats, i), floats[i])) return -200 + i;
  }
  let gets = 0;
  Object.defineProperty(values, "6", { get() { gets++; return 4.5; } });
  if (read(values, 6) !== 4.5 || gets !== 1) return -300;
  return read(floats, 0);
}
console.log(check(+process.argv[2]));`;

it.each(["wasi", "linear"] as const)("returns the numeric hit and keeps the full miss on %s", async (target) => {
  const { wat, binary, errors } = await compile(source, {
    target,
    environment: "wasi",
    ir: true,
    fileName: "input.js",
    emitWat: target === "wasi",
  });
  expect(errors.filter((e) => e.severity === "error")).toEqual([]);
  expect(await runWasiModule(binary, { args: ["program", "-2.5"] })).toEqual({ out: "-2.5\n", err: "", status: 0 });
  if (target === "wasi") {
    const body = watFunction(wat, "read");
    expect(body).toMatch(/local\.get (\d+)\s+local\.get \1\s+f64\.eq\s+\(if\s+\(then\s+local\.get \1\s+return/);
  }
});

const ids = createTestIrFunctionIdentityFactory("numeric-hit");
const f64 = irVal({ kind: "f64" });
const boolean = irVal({ kind: "i32", boolean: true });
const carrier = irVal({ kind: "externref" });

function example(mode: string) {
  const b = new IrFunctionBuilder(ids.next("read"), [f64]);
  const x = b.addParam("x", f64);
  const y = b.addParam("y", f64);
  const fallback = b.addParam("fallback", mode === "string" ? { kind: "string" } : carrier);
  b.openBlock();
  const other = mode === "moved" ? b.emitIntrinsic("js.number.box", [y]) : fallback;
  const hit = () =>
    b.emitIfElseValue(
      b.emitBinary(mode === "NaN" ? "f64.ne" : "f64.eq", x, x, boolean),
      () => b.emitIntrinsic("js.number.box", [mode === "different box" ? y : x]),
      () => other,
      carrier,
    );
  const value =
    mode === "nested" ? b.emitIfElseValue(b.emitBinary("f64.lt", x, y, boolean), hit, () => other, carrier) : hit();
  if (mode === "intervening") b.emitConst({ kind: "f64", value: 1 }, f64);
  const result = b.emitIfElseValue(
    b.emitIntrinsic("js.extern.is_undefined", [value]),
    () => y,
    () => {
      const n = b.emitIntrinsic("js.number.unbox", [mode === "different read" ? other : value]);
      return mode === "positive zero"
        ? b.emitBinary("f64.add", n, b.emitConst({ kind: "f64", value: 0 }, f64), f64)
        : n;
    },
    f64,
  );
  b.terminate({ kind: "return", values: [result] });
  const fn = b.finish();
  expect(verifyIrFunction(fn)).toEqual([]);
  return fn;
}

it.each(["direct", "nested", "moved"])("returns through a %s numeric choice", (mode) => {
  const before = example(mode);
  const after = sinkBoxedNumbers(before);
  const guard = after.blocks[0]!.instrs.find((i) => i.kind === "if.stmt");
  if (mode !== "nested") expect(guard).toMatchObject({ then: [{ kind: "early.return", value: 0 }] });
  if (mode === "moved") expect(after.blocks[0]!.instrs[2]).toMatchObject({ id: "js.number.box", args: [1] });
  expect(after).not.toBe(before);
  expect(verifyIrFunction(after)).toEqual([]);
  expect(sinkBoxedNumbers(after)).toBe(after);
});

it.each(["string", "NaN", "different box", "different read", "intervening", "positive zero"])(
  "keeps the original choice for %s",
  (mode) => {
    const fn = example(mode);
    expect(sinkBoxedNumbers(fn)).toBe(fn);
  },
);
