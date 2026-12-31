// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Arguments that a call hands over in variables. On Windows with an x64 processor LLVM cannot make a tail call that needs
// more room on the stack than the caller got, and it passes a vector as an address in the caller's part of the stack,
// which a tail call gives up. Apple ARM64 uses separate banks of eight integer and eight vector registers. For a
// tail call that changes the signature, keep any overflow outside the frame that the caller is about to discard.

import type { Signature, ValueType } from "./decode-module.js";
import { LLVM_TYPES, zero } from "./llvm-constants.js";
import type { LlvmVariable } from "./llvm-definitions.js";
import { typed } from "./signature-text.js";

/** As many arguments as Windows passes in registers. */
const REGISTERS = 4;
/** How many registers a value takes. A vector never comes in one, and an exception has more parts than there are. */
const registersFor = (type: ValueType): number =>
  type === "v128" ? Number.POSITIVE_INFINITY : type === "exnref" ? REGISTERS + 1 : type === "funcref" ? 2 : 1;

/** Which parameters of a function come in variables. */
export type Handed = (signature: Signature) => ReadonlySet<number>;

const appleArm = /^(?:arm64|aarch64)\b.*apple/;
const NONE: ReadonlySet<number> = new Set();

/**
 * For the system that clang names, as in `x86_64-pc-windows-msvc`. `changes` says whether a tail call may lead from a
 * function with this signature to one with another, or the other way round.
 */
export function handedFor(system: string, changes: (signature: Signature) => boolean): Handed {
  if (appleArm.test(system))
    return (signature) => {
      if (!changes(signature)) return NONE;
      let general = 8,
        vector = 8;
      return new Set(
        signature.params.flatMap((type, i) => {
          if (type === "exnref") return [i];
          if (type === "f32" || type === "f64" || type === "v128") return vector-- > 0 ? [] : [i];
          const count = type === "funcref" ? 2 : 1;
          if (count > general) return [i];
          general -= count;
          return [];
        }),
      );
    };

  if (!/^x86_64\b.*windows/.test(system)) return () => NONE;
  return (signature) => {
    let left = changes(signature) ? REGISTERS : Number.MAX_SAFE_INTEGER;
    return new Set(
      signature.params.flatMap((type, i) => {
        const needed = registersFor(type);
        if (needed > left) return [i];
        left -= needed;
        return [];
      }),
    );
  };
}

const variable = (parameter: number, type: ValueType): string => `@handed${parameter}_${type}`;

/** The variables for all signatures of a module. */
export function handedVariables(types: readonly Signature[], handed: Handed, system: string): LlvmVariable[] {
  const used = new Map(
    types.flatMap((signature) =>
      [...handed(signature)].map((parameter) => {
        const type = signature.params[parameter]!;
        return [variable(parameter, type), type] as const;
      }),
    ),
  );
  // Hand-off slots only live from the last store to callee entry. Concurrent threads need distinct slots.
  const kind = appleArm.test(system) ? "thread_local global" : "global";
  return [...used].map(([name, type]) => ({
    name,
    kind,
    type: LLVM_TYPES[type],
    value: zero(type),
  }));
}

/** The parameters of a function's definition, and the lines at its start that fetch the others. */
export function received(signature: Signature, handed: Handed): { readonly text: string; readonly lines: string[] } {
  const others = handed(signature);
  const { params } = signature;
  const own = params.flatMap((type, i) => (others.has(i) ? [] : [`${LLVM_TYPES[type]} %p${i}`]));
  const lines = [...others].map((i) => `  %p${i} = load ${LLVM_TYPES[params[i]!]}, ptr ${variable(i, params[i]!)}`);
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
  const lines = [...others].map(
    (i) => `store ${LLVM_TYPES[params[i]!]} ${operands[i]}, ptr ${variable(i, params[i]!)}`,
  );
  return { text: typed(params.filter(isOwn), operands.filter(isOwn)), lines };
}
