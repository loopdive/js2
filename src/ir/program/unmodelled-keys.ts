// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a walk for a key may meet that the realm did not model: identity-only objects and members it left out. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { UNHELD_ACCESS } from "./builtin-prototype-keys.js";
import type { MemberAccessBuilders } from "./dynamic-member-access.js";
import type { Arm } from "./dynamic-value-chains.js";

/** (#7839) The builders the key-path walks ask for. */
type KeyPathBuilders = Pick<MemberAccessBuilders, "fresh" | "intrinsic" | "selectorCall" | "realmIntrinsic">;

/**
 * (#7839) Whether the walk from `recv` for `key` meets an identity-only object (whose keys are unknown) before it
 * resolves `key`, into `unmodelled`; `write` asks for a write receiver's fixed mark too.
 */
export function unmodelledKeyPath(
  b: KeyPathBuilders,
  instr: IrInstr,
  recv: IrValueId,
  key: IrValueId,
  write: boolean,
): { readonly unmodelled: IrValueId; readonly instrs: IrInstr[] } {
  const [absent, unmodelled] = [b.fresh(), b.fresh()];
  return {
    unmodelled,
    instrs: [
      b.intrinsic(instr, "js.value.undefined", [], absent),
      ...b.selectorCall("js.object.key-path-unresolved", [recv, absent, key], Number(write), unmodelled),
    ],
  };
}

/**
 * (#7839) Whether the walk from `recv` reaches the realm's `id` (into `prototype`) without an own `key` on the way or
 * on `id` itself, into `precedes`: the key then resolves to `id`'s projected property, which the realm may not hold.
 */
export function keyPathReaches(
  b: KeyPathBuilders,
  recv: IrValueId,
  id: string,
  key: IrValueId,
): { readonly prototype: IrValueId; readonly precedes: IrValueId; readonly instrs: IrInstr[] } {
  const [prototype, precedes] = [b.fresh(), b.fresh()];
  return {
    prototype,
    precedes,
    instrs: [
      ...b.realmIntrinsic(id, prototype),
      ...b.selectorCall("js.object.key-path-unresolved", [recv, prototype, key], 0, precedes),
    ],
  };
}

/**
 * (#7692) `then`, but `unpinned` where a member the realm left out would answer the string `key` on `object`'s chain
 * before any property the chain holds (`js.object.unheld`, by the access).
 */
export function unlessUnpinned(
  b: MemberAccessBuilders,
  object: IrValueId,
  key: IrValueId,
  mode: keyof typeof UNHELD_ACCESS,
  then: Arm,
  unpinned: Arm,
  result: IrValueId,
  resultType: IrType,
): IrInstr[] {
  const unheld = b.fresh();
  return [
    ...b.selectorCall("js.object.unheld", [object, key], UNHELD_ACCESS[mode], unheld),
    b.branch(unheld, unpinned, then, result, resultType),
  ];
}

/** The (#7486) reason of a computed key's run-time abort where it names a member the realm left out (#7692). */
export const UNPINNED_KEY =
  "a computed string key the receiver's chain lacks: it may name a built-in member the realm did not hold";
