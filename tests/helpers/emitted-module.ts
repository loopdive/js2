// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { MockInstance } from "vitest";
import type { emitBinary } from "../../src/emit/binary.js";
import { unpacked } from "../../src/emit/finished-module.js";
import type { WasmFunction, WasmModule } from "../../src/ir/types.js";
import { gcProgram } from "../../src/wasm/physical/neutral-to-gc.js";

/** The module of the last call of a spied `emitBinary`, in GC instructions: the encoder itself takes object operations. */
export function lastEmitted(spy: MockInstance<typeof emitBinary>): WasmModule | undefined {
  const module = spy.mock.calls.at(-1)?.[0];
  return module && gcProgram(unpacked(module));
}

/** The code of the program's function `name`: (#9609) where direct calls run it, the body that they run. */
export function codeOf({ functions }: WasmModule, name: string): WasmFunction | undefined {
  const named = (searched: string) => functions.find((fn) => fn.name === searched);
  return named(`${name}__body_0`) ?? named(name);
}
