// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The flat-string access every native string body shares: its string parameters flattened in place before the scan, and
 * the scan's reads of a flat field cast to the flat type, the locals holding `$AnyString`.
 */
import type { Instr, LocalDef } from "../../../wasm/model/instructions.js";

/** Each string local of `indices` flattened in place (an already flat string skips the call). */
export function flattenLocals(flatType: number, flattenHandle: number, indices: readonly number[]): Instr[] {
  return indices.flatMap<Instr>((index) => [
    { op: "local.get", index },
    { op: "ref.test", typeIdx: flatType },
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

/** A body's frame by name: its parameters, and the locals it declares itself. */
interface Frame<Name extends string> {
  readonly params: readonly Name[];
  readonly locals: readonly (LocalDef & { readonly name: Name })[];
}

/**
 * The leading string parameters `strings` of a body that reads them flat: the local index of each name of `frame` (a
 * string parameter's is the local the body reads it flat from), every local the body declares, and the preamble that
 * flattens them there. The carrier ABI passes externrefs (of `carrierStringType`), which are first cast into typed
 * scratch locals after `frame`'s own, so no local of the frame can overlap them.
 */
export function flatStringParams<Name extends string>(
  flatType: number,
  flattenHandle: number,
  strings: readonly Name[],
  frame: Frame<Name>,
  carrierStringType?: number,
): { readonly at: Readonly<Record<Name, number>>; readonly locals: LocalDef[]; readonly preamble: Instr[] } {
  const declared = [...frame.params, ...frame.locals.map((local) => local.name)];
  const scratch = carrierStringType === undefined ? 0 : declared.length;
  const sources = strings.map((_, index) => scratch + index);
  const at = Object.fromEntries(declared.map((name, index) => [name, index])) as Record<Name, number>;
  strings.forEach((name, index) => (at[name] = sources[index]!));
  const flatten = flattenLocals(flatType, flattenHandle, sources);
  if (carrierStringType === undefined) return { at, locals: [...frame.locals], preamble: flatten };
  const casts = sources.flatMap<Instr>((local, index) => [
    { op: "local.get", index },
    { op: "any.convert_extern" },
    { op: "ref.cast", typeIdx: carrierStringType },
    { op: "local.set", index: local },
  ]);
  return {
    at,
    locals: [
      ...frame.locals,
      ...strings.map((name): LocalDef => ({ name, type: { kind: "ref", typeIdx: carrierStringType } })),
    ],
    preamble: [...casts, ...flatten],
  };
}

/** Every read of a flat string field cast to the flat type, the locals holding `$AnyString`. */
export function castFlatReads(body: readonly Instr[], flatType: number): Instr[] {
  return body.flatMap<Instr>((instruction) => {
    if (instruction.op === "struct.get" && instruction.typeIdx === flatType)
      return [{ op: "ref.cast", typeIdx: flatType }, instruction];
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
