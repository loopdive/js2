// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8385, #8482) The ordinary object that holds what the realm keeps for an object by identity, in the optional fields
 * of `object-layouts.ts`: the object itself where it is an ordinary one, else one its carrier holds. No property
 * operation or Proxy trap runs.
 */
import type { Instr, TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import { CLOSURE_BAG_FIELD_IDX } from "./closure-layouts.js";
import { asOrdinaryObject } from "./ordinary-object-descriptor-common.js";
import { PROXY_FIELD } from "./proxy-realm-bodies.js";

export interface ObjectHolderOperands {
  readonly objectTypeIdx: number;
  /** The root type of every closure. */
  readonly closureRootTypeIdx: TypeHandle;
  /** Where the realm holds proxies: their carrier. */
  readonly proxyTypeIdx?: number;
}

/** The holder of the externref `value` pushes, null where that is no object; `at` is an anyref local. */
export function holderOfObject(d: ObjectHolderOperands, value: readonly Instr[], at: number): Instr[] {
  const object: ValType = { kind: "ref_null", typeIdx: d.objectTypeIdx };
  /** `then` of the value where it is a `typeIdx`, else `otherwise`. */
  const where = (typeIdx: TypeHandle, then: Instr[], otherwise: Instr[]): Instr[] => [
    { op: "local.get", index: at },
    { op: "ref.test", typeIdx },
    {
      op: "if",
      blockType: { kind: "val", type: object },
      then: [{ op: "local.get", index: at }, { op: "ref.cast", typeIdx }, ...then],
      else: otherwise,
    },
  ];
  const carried = (typeIdx: TypeHandle, fieldIdx: number, otherwise: Instr[]): Instr[] =>
    where(typeIdx, [{ op: "struct.get", typeIdx, fieldIdx }, ...asOrdinaryObject(d.objectTypeIdx)], otherwise);
  const none: Instr[] = [{ op: "ref.null", typeIdx: d.objectTypeIdx }];
  const ofProxy = d.proxyTypeIdx === undefined ? none : carried(d.proxyTypeIdx, PROXY_FIELD.holder, none);
  return [
    ...value,
    { op: "any.convert_extern" },
    { op: "local.set", index: at },
    ...where(d.objectTypeIdx, [], carried(d.closureRootTypeIdx, CLOSURE_BAG_FIELD_IDX, ofProxy)),
  ];
}
