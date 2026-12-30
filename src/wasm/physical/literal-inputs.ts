// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Carry replaceable literals through a transformation of a private
// instruction graph. Looking at a value, including copying it by value,
// makes it a required input. Keep all other uses by reference.
import { keptList, rewriteChildren, withBody } from "../model/instruction-walk.js";
import type { NeutralFunction, NeutralInstr } from "../model/neutral-instructions.js";
import { trackPackedLiteral } from "./packed-code.js";

export { ImageInputs, observingImage, restoreSegments, type SavedSegments } from "./image-inputs.js";

export interface SavedLiterals {
  readonly words: ({ op: "i32.const"; value: number } | { op: "f64.const"; value: number })[];
  readonly required: number[];
}

// Only parameterize integer bounds of ordered comparisons. Key all other
// constants exactly. Retain the sharing of nested lists and bound references.
export function comparisonInputs<F extends NeutralFunction>(
  functions: readonly F[],
  words: SavedLiterals["words"],
  values: number[],
  ownTypes = false,
) {
  const bodies = new Map<NeutralInstr[], NeutralInstr[]>();
  const literals = new Map<NeutralInstr, NeutralInstr>();
  const rewrite = (body: NeutralInstr[], depth = 0): NeutralInstr[] => {
    const known = bodies.get(body);
    if (known) return known;
    if (depth >= 128) return body;
    const child = (inner: NeutralInstr[]) => rewrite(inner, depth + 1);
    const next = body.map((op, i) => {
      // Restored IR may no longer share scalar types with a signature
      // or a different body. Use the same private types for both the
      // pass key and the actual passes, retaining every brand.
      if (ownTypes && "blockType" in op && op.blockType.kind === "val") {
        const { type } = op.blockType;
        if (type.kind === "i32" || type.kind === "f64")
          op = { ...op, blockType: { ...op.blockType, type: { ...type } } };
      }
      if (op.op !== "f64.const") return rewriteChildren(op, child);
      const compare = body[i + 1]?.op;
      if (
        (compare !== "f64.lt" && compare !== "f64.gt" && compare !== "f64.le" && compare !== "f64.ge") ||
        !Number.isInteger(op.value) ||
        op.value <= 0 ||
        op.value > 0x7fff_ffff
      )
        return op;
      const previous = literals.get(op);
      if (previous) return previous;
      const word = { ...op, value: 0 };
      words.push(word);
      values.push(op.value);
      literals.set(op, word);
      return word;
    });
    const mapped = keptList(body, next);
    bodies.set(body, mapped);
    return mapped;
  };
  return functions.map((fn) => {
    const next = withBody(fn, rewrite(fn.body));
    if (!ownTypes || !fn.locals.length) return next;
    const locals = fn.locals.map((local) =>
      local.type.kind === "i32" || local.type.kind === "f64" ? { ...local, type: { ...local.type } } : local,
    );
    return { ...next, locals };
  });
}

export function rebindLiterals(saved: SavedLiterals, values: readonly number[]) {
  if (saved.words.length !== values.length || !saved.required.every((i) => Object.is(saved.words[i]!.value, values[i])))
    return false;
  // Serialization preserves sharing with the result, even if a pass moved a
  // reference elsewhere or emitted it more than once.
  for (let i = 0; i < values.length; i++) saved.words[i]!.value = values[i]!;
  return true;
}

export function observeLiterals<T>(words: SavedLiterals["words"], values: readonly number[], run: () => T) {
  const seen = new Set<number>();
  for (const [i, word] of words.entries()) {
    if (word.op === "f64.const") trackPackedLiteral(word, values[i]);
    Object.defineProperty(word, "value", {
      get() {
        seen.add(i);
        return values[i]!;
      },
    });
  }
  let result: T;
  try {
    result = run();
  } finally {
    for (const [i, word] of words.entries()) {
      if (word.op === "f64.const") trackPackedLiteral(word, undefined);
      Object.defineProperty(word, "value", { value: values[i]!, writable: true });
    }
  }
  return { result, required: [...seen] };
}
