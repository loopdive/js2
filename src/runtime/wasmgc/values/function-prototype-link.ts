// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8685) The [[Prototype]] link of an ordinary object to a function. An `$Object`'s link holds only an ordinary object,
 * so such an object links to a `$FunctionPrototypeLink`: an ordinary object without properties that names the function
 * in its private slot and never leaves the kernel. Its identity-only mark turns away every reader that takes a parent
 * for an ordinary object (`hinted-data-get`, `ordinary-set-absent-chain`, the cached receiver layouts); the kernel's
 * walks read a link through {@link prototypeOfLink}.
 */
import type { Instr } from "../../../wasm/model/instructions.js";
import { BUILTIN_IDENTITY_ONLY_FLAG } from "./builtin-function-layouts.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import { ordinaryObjectStorageFields } from "./ordinary-object-storage-bodies.js";

export interface FunctionPrototypeLinkOperands {
  readonly objectTypeIdx: number;
  readonly mapTypeIdx: number;
  /** The index of the first private slot of the ordinary object's subtypes. */
  readonly firstSlot: number;
  /** Where an object of the realm or the program may link to a function: the type of its link. */
  readonly functionPrototypeLink?: number;
}

/** No property is ever stored on a link; a hash probe needs one slot to find it empty. */
const LINK_CAPACITY = 1;

/** The link (a `$Object`) to the function whose externref `target` leaves. */
export function functionPrototypeLinkTo(
  d: Pick<FunctionPrototypeLinkOperands, "objectTypeIdx" | "mapTypeIdx">,
  linkTypeIdx: number,
  target: readonly Instr[],
): Instr[] {
  return [
    { op: "ref.null", typeIdx: d.objectTypeIdx },
    ...ordinaryObjectStorageFields(d.mapTypeIdx, LINK_CAPACITY, BUILTIN_IDENTITY_ONLY_FLAG),
    ...target,
    { op: "struct.new", typeIdx: linkTypeIdx },
  ];
}

/** The [[Prototype]] (an externref) of the `$Object` that `object` leaves: the function its link names, or its link. */
export function prototypeOfLink(d: FunctionPrototypeLinkOperands, object: readonly Instr[]): Instr[] {
  const link: Instr[] = [...object, { op: "struct.get", typeIdx: d.objectTypeIdx, fieldIdx: OBJECT_FIELD.proto }];
  const ordinary: Instr[] = [...link, { op: "extern.convert_any" }];
  if (d.functionPrototypeLink === undefined) return ordinary;
  return [
    ...link,
    { op: "ref.test", typeIdx: d.functionPrototypeLink },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "externref" } },
      then: [
        ...link,
        { op: "ref.cast", typeIdx: d.functionPrototypeLink },
        { op: "struct.get", typeIdx: d.functionPrototypeLink, fieldIdx: d.firstSlot },
      ],
      else: ordinary,
    },
  ];
}
