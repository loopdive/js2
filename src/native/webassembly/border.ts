// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What a host calls. An exception is a value in a global for LLVM's functions, so one that a host can call gets a
// function in front of it that really throws what is left there.

import { WasmEncoder } from "../../emit/encoder.js";
import { OP, TYPE } from "../../emit/opcodes.js";
import type { ParsedObject } from "../../link/reader.js";
import { type NativeModule, NativeUnsupportedError, type ValueType } from "../decode-module.js";
import type { ModuleNames } from "../function-to-llvm.js";
import { cellSymbol } from "./wasm-machine.js";

const TYPE_CODES = new Map<ValueType, number>([
  ["i32", TYPE.i32],
  ["i64", TYPE.i64],
  ["f32", TYPE.f32],
  ["f64", TYPE.f64],
  ["v128", 0x7b],
]);

/** The bytes that `write` gives, followed by `end`. */
function expression(write: (code: WasmEncoder) => void): Uint8Array {
  const code = new WasmEncoder();
  write(code);
  code.byte(OP.end);
  return code.finish();
}

/** The byte for a type of numbers. */
export function typeCode(type: ValueType): number {
  const code = TYPE_CODES.get(type);
  if (code === undefined) throw new NativeUnsupportedError(`a value of the type ${type}`);
  return code;
}

export interface Cell {
  readonly symbol: string;
  readonly type: ValueType;
}

/** The globals by which an exception travels through LLVM's functions: its tag from 1, and what it carries. */
export function exceptionCells({ tags, types }: NativeModule): readonly Cell[] {
  const carried = tags.flatMap((tag) =>
    types[tag]!.params.map((type, payload): Cell => ({ symbol: cellSymbol({ payload }, type), type })),
  );
  return [
    { symbol: cellSymbol("thrown tag", "i32"), type: "i32" },
    ...new Map(carried.map((cell) => [cell.symbol, cell])).values(),
  ];
}

export function globalsFor(cells: readonly Cell[]): ParsedObject["globals"] {
  return cells.map(({ type }) => ({
    type: typeCode(type),
    mutable: true,
    init: expression((code) => {
      const bytes = { i32: 1, i64: 1, f32: 4, f64: 8 }[type as "i32"];
      if (bytes === undefined) throw new NativeUnsupportedError(`an exception that carries ${type}`);
      code.byte(OP.i32_const + ["i32", "i64", "f32", "f64"].indexOf(type));
      code.bytes(new Uint8Array(bytes));
    }),
  }));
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
