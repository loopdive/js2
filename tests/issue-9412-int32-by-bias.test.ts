// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9412: ToInt32 of an int32 takes no truncation, and every other number gives what the JS engine gives. */
import { describe, expect, it } from "vitest";
import { emitWasmInt32Coercion, int32CoercionEnd } from "../src/backend/wasmgc/lowering/wasm-int32-coercion.js";
import { localGet as get } from "../src/runtime/wasmgc/values/emit-idioms.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { PackedCode } from "../src/wasm/physical/packed-code.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";
import { emitGc, neutralModule } from "./helpers/neutral-programs.js";

function conversion(): NeutralInstr[] {
  const body: NeutralInstr[] = [get(0)];
  emitWasmInt32Coercion(body, { input: 1, exponent: 2, sign: 3 });
  return body;
}

function compiled(): (number: number) => number {
  const mod = neutralModule();
  mod.types.push({ kind: "func", params: [{ kind: "f64" }], results: [{ kind: "i32" }] });
  const locals = [
    { name: "input", type: { kind: "f64" } as const },
    { name: "exponent", type: { kind: "i64" } as const },
    { name: "sign", type: { kind: "i64" } as const },
  ];
  mod.functions.push({ name: "toInt32", typeIdx: 0, exported: true, locals, body: conversion() });
  mod.exports.push({ name: "toInt32", desc: { kind: "func", index: 0 } });
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(emitGc(mod) as BufferSource), {});
  return exports.toInt32 as (number: number) => number;
}

describe("#9412 ToInt32", () => {
  const toInt32 = compiled();
  const same = (number: number): void => {
    const [answer, expected] = [toInt32(number), number | 0];
    if (answer !== expected) expect(answer, String(number)).toBe(expected);
  };

  it("keeps the input as a number instead of rebuilding it from arbitrary bits", () => {
    const casts: string[] = [];
    walkInstructions(conversion(), ({ op }) => {
      if (op === "f64.reinterpret_i64") casts.push(op);
    });
    expect(casts).toEqual([]);
  });

  it("truncates only where the number is no int32", () => {
    const body = conversion();
    const last = body.at(-1)!;
    if (last.op !== "if") throw new Error("the conversion ends in a branch");
    const truncations = (instrs: NeutralInstr[]): number => {
      let count = 0;
      walkInstructions(instrs, ({ op }) => void (count += /trunc/.test(op) ? 1 : 0));
      return count;
    };
    expect(truncations(body.slice(0, -1)) + truncations(last.then)).toBe(0);
    expect(truncations(last.else!)).toBe(2);
  });

  it("agrees with the engine around each power of two and between", () => {
    const word = new DataView(new ArrayBuffer(8));
    for (let exponent = 0; exponent < 2048; exponent++)
      for (const significand of [0n, 1n, 2n ** 51n, 2n ** 51n + 1n, 2n ** 52n - 1n, 2n ** 21n, 2n ** 20n - 1n])
        for (const sign of [0n, 1n]) {
          word.setBigUint64(0, (sign << 63n) | (BigInt(exponent) << 52n) | significand);
          same(word.getFloat64(0));
        }
    for (let power = 0; power < 70; power++)
      for (const step of [-2, -1, -0.5, 0, 0.5, 1, 2]) for (const sign of [1, -1]) same(sign * (2 ** power + step));
  });

  it("agrees with the engine for random numbers", () => {
    for (let i = 0; i < 300_000; i++) {
      const sign = Math.random() < 0.5 ? -1 : 1;
      same(sign * Math.random() * 2 ** (Math.random() * 90));
      same(sign * Math.floor(Math.random() * 2 ** (Math.random() * 60)));
    }
  });

  it("is found by its start and its end", () => {
    const code = new PackedCode(false, "neutral");
    const list = code.pack(conversion());
    const [start, end] = [code.start(list), code.end(list)];
    expect(int32CoercionEnd(code, start + 1, end)).toBe(end - 1);
    expect(int32CoercionEnd(code, start, end)).toBeUndefined();
    expect(int32CoercionEnd(code, start + 1, end - 1)).toBeUndefined();
  });

  it.each([
    ["biased word", 6, 2],
    ["original input", 9, 0],
  ] as const)("rejects an unrelated %s local", (_, row, local) => {
    const code = new PackedCode(false, "neutral");
    const nearMatch = conversion();
    expect(nearMatch[row]!.op).toBe("local.get");
    nearMatch[row] = get(local);
    const list = code.pack(nearMatch);
    expect(int32CoercionEnd(code, code.start(list) + 1, code.end(list))).toBeUndefined();
  });
});
