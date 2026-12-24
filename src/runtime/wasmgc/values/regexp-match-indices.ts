// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8847) MakeMatchIndicesIndexPairArray (§22.2.7.8): the `indices` of a match under the `d` flag. Element i is capture
 * i's `[start, end]`, `undefined` where the group did not participate; `groups` holds the same pairs by name. Linked only
 * where a RegExp of the program can have the flag.
 */
import type { ValType } from "../../../wasm/model/instructions.js";
import { appendToFreshArray } from "./dense-array-bodies.js";
import { counterLoopInstrs, i32Const as int, localGet as get, localSet as set } from "./emit-idioms.js";
import { createArrayDataProperty } from "./realm-array-bodies.js";
import type { RegExpResultOperands } from "./realm-regexp-result.js";
import type { regExpCaptureNames } from "./regexp-named-captures.js";

type Body = ReturnType<typeof createArrayDataProperty>;

/** What the indices share with the match's Array. */
interface MatchParts {
  /** The local of the capture the loops are at. */
  readonly group: number;
  /** The capture's start (0) or end (1). */
  readonly slot: (offset: 0 | 1) => Body;
  readonly groupCount: () => Body;
  readonly names: ReturnType<typeof regExpCaptureNames>;
  readonly local: (name: string, type: ValType) => number;
}

/** Leaves the indices Array on the stack. */
export function regExpMatchIndices(
  d: RegExpResultOperands,
  { group, slot, groupCount, names, local }: MatchParts,
): Body {
  const EXTERNREF = { kind: "externref" } as const;
  const [indices, named, pair] = ["indices", "named-indices", "index-pair"].map((name) => local(name, EXTERNREF));
  const append = (array: number, value: Body): Body => appendToFreshArray(d.arrays, [get(array)], value);
  const position = (offset: 0 | 1): Body => [
    ...slot(offset),
    { op: "f64.convert_i32_s" },
    { op: "call", funcIdx: d.boxNumber },
  ];
  const createArray = (length: Body): Body => [
    ...length,
    { op: "f64.convert_i32_u" },
    { op: "call", funcIdx: d.createArray },
  ];
  const redefine = names.redefinition(local);
  return [
    ...createArray(groupCount()),
    set(indices!),
    // Every name first, in the order of the pattern; a group that participated then gives its name the pair.
    ...names.object([...structuredClone(d.undefinedValue)]),
    set(named!),
    ...redefine.start,
    int(0),
    set(group),
    ...counterLoopInstrs({
      i: group,
      bound: groupCount(),
      body: [
        ...slot(0),
        int(0),
        { op: "i32.lt_s" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: append(indices!, [...structuredClone(d.undefinedValue)]),
          else: [
            ...createArray([int(2)]),
            set(pair!),
            ...append(pair!, position(0)),
            ...append(pair!, position(1)),
            ...append(indices!, [get(pair!)]),
            ...redefine.define([get(pair!)]),
          ],
        },
      ],
    }),
    ...createArrayDataProperty(d.defineArray, [get(indices!)], [...structuredClone(d.key("groups"))], [get(named!)]),
    get(indices!),
  ];
}
