// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The flat-string access every native string body shares: its string parameters flattened before the scan, into locals
 * of the flat type or in place. In place, the locals hold `$AnyString` and every read of a flat field needs a cast.
 */
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { ifEmpty, localGet, localSet, objectAs, objectIs } from "./emit-idioms.js";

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
 * The leading string parameters `names` of a body that reads them flat: the locals it reads them from, typed as flat
 * strings, the index of each slot `frame` names (`slots`), every local the body declares, and the preamble that
 * flattens the strings. The carrier ABI passes externrefs (of `carrierStringType`). The locals of the strings come
 * after `frame`'s own, so none of the frame can overlap them.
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
  const first = frame.params.length + frame.locals.length;
  const sources = names.map((_, index) => first + index);
  const carried = carrierStringType !== undefined;
  const preamble = sources.flatMap<NeutralInstr>((source, param) => {
    const given: NeutralInstr[] = [localGet(param), ...(carried ? [{ op: "value.to_object" } as const] : [])];
    return [
      ...given,
      objectIs(flatType),
      ifEmpty<NeutralInstr>(
        [...given, objectAs(flatType), localSet(source)],
        [
          ...given,
          ...(carried ? [objectAs(carrierStringType)] : []),
          { op: "call", funcIdx: flattenHandle },
          objectAs(flatType),
          localSet(source),
        ],
      ),
    ];
  });
  return {
    sources,
    slots,
    locals: [
      ...frame.locals,
      ...names.map((name): LocalDef => ({ name: `flat-${name}`, type: { kind: "ref", typeIdx: flatType } })),
    ],
    preamble,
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
          then: castFlatReads(instruction.then, flatType),
          ...(instruction.else ? { else: castFlatReads(instruction.else, flatType) } : {}),
        },
      ];
    if (instruction.op === "block" || instruction.op === "loop")
      return [{ ...instruction, body: castFlatReads(instruction.body, flatType) }];
    return [instruction];
  });
}
