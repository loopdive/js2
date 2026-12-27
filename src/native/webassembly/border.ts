// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What a host calls. An exception is a value in a global for LLVM's functions, so one that a host can call gets a
// function in front of it that really throws what is left there.

import { WasmEncoder } from "../../emit/encoder.js";
import { OP, SIMD, TYPE } from "../../emit/opcodes.js";
import type { ParsedObject } from "../../link/reader.js";
import { type NativeModule, NativeUnsupportedError, type NumericType, type ValueType } from "../decode-module.js";
import type { ModuleNames } from "../function-to-llvm.js";
import { cellSymbol } from "./wasm-machine.js";

const zeros = (count: number): number[] => Array.from({ length: count }, () => 0);
/** A type's byte, and the bytes of the instruction for its zero. */
const NUMBERS: { readonly [type in NumericType]: { readonly code: number; readonly zero: readonly number[] } } = {
  i32: { code: TYPE.i32, zero: [OP.i32_const, 0] },
  i64: { code: TYPE.i64, zero: [OP.i64_const, 0] },
  f32: { code: TYPE.f32, zero: [OP.f32_const, ...zeros(4)] },
  f64: { code: TYPE.f64, zero: [OP.f64_const, ...zeros(8)] },
  v128: { code: 0x7b, zero: [0xfd, SIMD.v128_const, ...zeros(16)] },
};

/** The bytes that `write` gives, followed by `end`. */
function expression(write: (code: WasmEncoder) => void): Uint8Array {
  const code = new WasmEncoder();
  write(code);
  code.byte(OP.end);
  return code.finish();
}

/** A cell as a global of the joined module. */
export interface NamedCell {
  readonly symbol: string;
  readonly type: NumericType;
}

/** `type`, if it is one of a number: LLVM has no value for a reference. */
export function numeric(type: ValueType): NumericType {
  if (type === "funcref" || type === "externref" || type === "exnref")
    throw new NativeUnsupportedError(`a value of the type ${type}`);
  return type;
}

/** The globals by which an exception travels through LLVM's functions: its tag from 1, and what it carries. */
export function exceptionCells({ tags, types }: NativeModule): readonly NamedCell[] {
  const carried = tags.flatMap((tag) =>
    types[tag]!.params.map(
      (type, payload): NamedCell => ({ symbol: cellSymbol({ payload }, type), type: numeric(type) }),
    ),
  );
  return [
    { symbol: cellSymbol("thrown tag", "i32"), type: "i32" },
    ...new Map(carried.map((cell) => [cell.symbol, cell])).values(),
  ];
}

export function globalsFor(cells: readonly NamedCell[]): ParsedObject["globals"] {
  return cells.map(({ type }) => {
    const { code: typeCode, zero } = NUMBERS[type];
    return { type: typeCode, mutable: true, init: expression((code) => code.bytes(Uint8Array.from(zero))) };
  });
}

export interface Border {
  readonly functions: ParsedObject["functions"];
  readonly code: ParsedObject["code"];
  /** What a host gets for the function `index` of the module. */
  readonly entry: (index: number) => number;
}

/**
 * `placeOf` says where a function of the module is now and `globalOf` where a cell is. The functions of the border
 * begin at `first`.
 */
export function makeBorder(
  { exports, functionTypes, start, tags, types }: NativeModule,
  names: ModuleNames,
  {
    placeOf,
    globalOf,
    first,
  }: {
    readonly placeOf: (index: number) => number;
    readonly globalOf: (symbol: string) => number;
    readonly first: number;
  },
): Border {
  const called = [
    ...exports.flatMap(({ kind, index }) => (kind === "func" ? [index] : [])),
    ...(start === undefined ? [] : [start]),
  ];
  const throwing = [...new Set(called)].filter((index) => names.mayThrow(index));
  const thrown = globalOf(cellSymbol("thrown tag", "i32"));
  const body = (index: number): Uint8Array =>
    expression((code) => {
      const at = (op: number, operand: number): void => {
        code.byte(op);
        code.u32(operand);
      };
      types[functionTypes[index]!]!.params.forEach((_, i) => at(OP.local_get, i));
      at(OP.call, placeOf(index));
      tags.forEach((type, tag) => {
        at(OP.global_get, thrown);
        code.byte(OP.i32_const);
        code.i32(tag + 1);
        code.byte(OP.i32_eq);
        code.byte(OP.if);
        code.byte(TYPE_EMPTY);
        code.byte(OP.i32_const);
        code.i32(0);
        at(OP.global_set, thrown);
        types[type]!.params.forEach((param, payload) => at(OP.global_get, globalOf(cellSymbol({ payload }, param))));
        at(OP.throw, tag);
        code.byte(OP.end);
      });
    });
  return {
    functions: throwing.map((index) => ({ typeIdx: functionTypes[index]! })),
    code: throwing.map((index) => ({ locals: [], body: body(index), offset: 0 })),
    entry: (index) => {
      const own = throwing.indexOf(index);
      return own < 0 ? placeOf(index) : first + own;
    },
  };
}

/** A block without a result. */
const TYPE_EMPTY = 0x40;
