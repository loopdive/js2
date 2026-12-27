// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Arguments that a call hands over in variables. On Windows with an x64 processor LLVM cannot make a tail call that needs
// more room on the stack than the caller got, and it passes a vector as an address in the caller's part of the stack,
// which a tail call gives up.

import type { Signature } from "./decode-module.js";
import { LLVM_TYPES } from "./llvm-constants.js";
import type { LlvmVariable } from "./llvm-definitions.js";
import { typed } from "./signature-text.js";

/** As many arguments as Windows passes in registers. */
const REGISTERS = 4;

/** Which parameters of a function come in variables. */
export type Handed = (signature: Signature) => ReadonlySet<number>;

const NONE: ReadonlySet<number> = new Set();

/**
 * For the system that clang names, as in `x86_64-pc-windows-msvc`. `changes` says whether a tail call may lead from a
 * function with this signature to one with another, or the other way round.
 */
export function handedFor(system: string, changes: (signature: Signature) => boolean): Handed {
  if (!/^x86_64\b.*windows/.test(system)) return () => NONE;
  return (signature) => {
    let registers = changes(signature) ? REGISTERS : Number.POSITIVE_INFINITY;
    return new Set(signature.params.flatMap((type, i) => (type === "v128" || --registers < 0 ? [i] : [])));
  };
}

const variable = (parameter: number): string => `@handed${parameter}`;

/** The variables for all signatures of a module. */
export function handedVariables(types: readonly Signature[], handed: Handed): LlvmVariable[] {
  const used = new Set(types.flatMap((signature) => [...handed(signature)]));
  return [...used].map((parameter) => ({
    name: variable(parameter),
    kind: "global",
    type: "<16 x i8>",
    value: "zeroinitializer",
    align: 16,
  }));
}

/** The parameters of a function's definition, and the lines at its start that fetch the others. */
export function received(signature: Signature, handed: Handed): { readonly text: string; readonly lines: string[] } {
  const others = handed(signature);
  const { params } = signature;
  const own = params.flatMap((type, i) => (others.has(i) ? [] : [`${LLVM_TYPES[type]} %p${i}`]));
  const lines = [...others].map((i) => `  %p${i} = load ${LLVM_TYPES[params[i]!]}, ptr ${variable(i)}`);
  return { text: own.join(", "), lines };
}

/** The arguments of a call, and the lines in front of it that store the others. */
export function given(
  signature: Signature,
  operands: readonly string[],
  handed: Handed,
): { readonly text: string; readonly lines: string[] } {
  const others = handed(signature);
  const { params } = signature;
  const isOwn = (_: unknown, i: number): boolean => !others.has(i);
  const lines = [...others].map((i) => `store ${LLVM_TYPES[params[i]!]} ${operands[i]}, ptr ${variable(i)}`);
  return { text: typed(params.filter(isOwn), operands.filter(isOwn)), lines };
}
