// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// How a library function addresses module state: tables and working arrays that the f64-only dialect cannot hold. Each
// algorithm declares its own globals; a module holds those its functions name.
import type { MathGlobal, MathStorage } from "../../wasm/physical/math-storage.js";
import type { MathLibraryFunction, MathStorageFunction } from "./index.js";

/** An accessor whose builder takes the indices of the globals in `uses`, then the array type. */
export function storageAccessor(
  name: string,
  arity: MathStorageFunction["arity"],
  uses: readonly MathGlobal[],
  build: (...indices: number[]) => ReturnType<MathStorageFunction["buildOver"]>,
): MathLibraryFunction {
  const buildOver = ({ arrayType, globals }: MathStorage) =>
    build(...uses.map((global) => globals.get(global)!), arrayType);
  return { name, arity, callees: [], uses, buildOver };
}
