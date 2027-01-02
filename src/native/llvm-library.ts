// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Small LLVM functions behind the instructions that LLVM has no single instruction for, and the declarations of
// LLVM's own ones. A module gets those that its functions name; LLVM inlines all of them.

const LIBRARY = new Map<string, string>();

/** The type of a value in LLVM's text; `<16 x i8>` stands for all 128 bit values. */
export const VECTOR = "<16 x i8>";

/** Defines `name`; its parameters are `%a`, `%b`, `%c`. */
export function define(name: string, result: string, params: readonly string[], body: readonly string[]): string {
  const declared = params.map((type, i) => `${type} %${"abc"[i]}`).join(", ");
  const lines = body.map((line) => (line.endsWith(":") ? line : `  ${line}`));
  LIBRARY.set(
    name,
    [`define internal ${result} @${name}(${declared}) alwaysinline nounwind {`, ...lines, "}"].join("\n"),
  );
  return name;
}

/** The text of a call of LLVM's function `name`, declared where it is used. */
export function intrinsic(name: string, result: string, ...operands: readonly string[]): string {
  const types = operands.map((operand) => /^(<[^>]*>|\S+)/.exec(operand)![0]).join(", ");
  LIBRARY.set(name, `declare ${result} @${name}(${types})`);
  return `call ${result} @${name}(${operands.join(", ")})`;
}

/** Some intrinsics register only when an instruction is translated. Carry them across CLI invocations. */
export function snapshotLibrary(previous?: ReadonlyMap<string, string>): ReadonlyMap<string, string> {
  const snapshot = new Map(previous);
  for (const [name, definition] of LIBRARY) snapshot.set(name, definition);
  return snapshot;
}

/** Everything of the library that the pieces of a text need, directly or through another function of it. */
export function libraryFor(text: readonly string[], previous?: ReadonlyMap<string, string>): string[] {
  const found = new Set<string>();
  const search = (within: string): void => {
    for (const [, name] of within.matchAll(/@([\w.]+)\(/g)) {
      const definition = LIBRARY.get(name!) ?? previous?.get(name!);
      if (!definition || found.has(definition)) continue;
      found.add(definition);
      search(definition);
    }
  };
  text.forEach(search);
  return [...found];
}

/** Why a program stops; `runtime-c.ts` has the texts, in this order. */
export const TRAPS = [
  "unreachable",
  "integer divide by zero",
  "integer overflow",
  "invalid conversion to integer",
  "memory access out of bounds",
  "table access out of bounds",
  "data segment access out of bounds",
  "call of a null function or of one with another signature",
  "null reference",
  "uncaught exception",
  "atomic access to an address that is no multiple of its size",
  "atomic wait on unshared memory",
] as const;
export type Trap = (typeof TRAPS)[number];

export function trap(reason: Trap): string[] {
  return [`call void @js2_trap(i32 ${TRAPS.indexOf(reason)})`, "unreachable"];
}
/** Weights for a branch whose first target is the rare one. */
export const RARELY = "!prof !0";
/** Weights for a branch whose first target is the usual one. */
export const USUALLY = "!prof !3";
/** Both directions describe the same odds, with the first target listed first. */
export const branchWeights = (usual: number): string[] => [
  `!0 = !{!"branch_weights", i32 1, i32 ${usual}}`,
  `!3 = !{!"branch_weights", i32 ${usual}, i32 1}`,
];
