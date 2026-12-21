// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The flat-string access every native string body shares: its string parameters flattened in place before the scan, and
 * the scan's reads of a flat field cast to the flat type, the locals holding `$AnyString`.
 */
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

/** Each string local of `indices` flattened in place (an already flat string skips the call). */
export function flattenLocals(flatType: number, flattenHandle: number, indices: readonly number[]): NeutralInstr[] {
  return indices.flatMap<NeutralInstr>((index) => [
    { op: "local.get", index },
    { op: "object.is", type: flatType },
    { op: "i32.eqz" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index },
        { op: "call", funcIdx: flattenHandle },
        { op: "local.set", index },
      ],
    },
  ]);
}

/** A body's frame: its parameters' names, and the locals it declares itself. */
interface Frame<P extends string, L extends string> {
  readonly params: readonly P[];
  readonly locals: readonly (LocalDef & { readonly name: L })[];
}

/**
 * The leading string parameters `names` of a body that reads them flat: the locals it reads them from, the index of
 * each slot `frame` names (`slots`), every local the body declares, and the preamble that flattens the strings. The
 * carrier ABI passes externrefs (of `carrierStringType`), which are first cast into typed scratch locals after
 * `frame`'s own, so no local of the frame can overlap them.
 */
export function flatStringParams<const P extends string, const L extends string>(
  flatType: number,
  flattenHandle: number,
  names: readonly P[],
  frame: Frame<P, L>,
  carrierStringType?: number,
): {
  readonly sources: number[];
  readonly slots: Readonly<Record<P | L, number>>;
  readonly locals: LocalDef[];
  readonly preamble: NeutralInstr[];
} {
  const slots = Object.fromEntries(
    [...frame.params, ...frame.locals.map((local) => local.name)].map((name, index) => [name, index]),
  ) as Record<P | L, number>;
  if (carrierStringType === undefined) {
    const sources = names.map((_, index) => index);
    return { sources, slots, locals: [...frame.locals], preamble: flattenLocals(flatType, flattenHandle, sources) };
  }
  const scratch = frame.params.length + frame.locals.length;
  const sources = names.map((_, index) => scratch + index);
  const casts = sources.flatMap<NeutralInstr>((local, index) => [
    { op: "local.get", index },
    { op: "value.to_object" },
    { op: "object.as", type: carrierStringType },
    { op: "local.set", index: local },
  ]);
  return {
    sources,
    slots,
    locals: [
      ...frame.locals,
      ...names.map((name): LocalDef => ({ name, type: { kind: "ref", typeIdx: carrierStringType } })),
    ],
    preamble: [...casts, ...flattenLocals(flatType, flattenHandle, sources)],
  };
}

/** Every read of a flat string field cast to the flat type, the locals holding `$AnyString`. */
export function castFlatReads(body: readonly NeutralInstr[], flatType: number): NeutralInstr[] {
  return body.flatMap<NeutralInstr>((instruction) => {
    if (instruction.op === "record.get" && instruction.type === flatType)
      return [{ op: "object.as", type: flatType }, instruction];
    if (instruction.op === "if")
      return [
        {
          ...instruction,
          ...(instruction.then ? { then: castFlatReads(instruction.then, flatType) } : {}),
          ...(instruction.else ? { else: castFlatReads(instruction.else, flatType) } : {}),
        },
      ];
    if (instruction.op === "block" || instruction.op === "loop" || instruction.op === "try_table")
      return [{ ...instruction, body: castFlatReads(instruction.body, flatType) }];
    return [instruction];
  });
}
