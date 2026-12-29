// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8863) The functions a program's member accesses with a computed key share: the read, the write whose failure strict
 * code throws or sloppy code ignores, and (#9170) `super[key]`'s, whose receiver is not the object looked up and whose
 * write answers whether it succeeded. Which property a computed key names, and what its receiver answers for it, is
 * decided over every kind both may hold, which is too long to write at every site. A site calls the access's helper
 * symbol, and the program holds one function per access its sites make, whose body `dynamic-member-access.ts` writes.
 */
import type { IrInstr, IrInstrCall, IrValueId } from "../core/nodes.js";
import type { MemberAccessBuilders, MemberSite } from "./dynamic-member-access.js";
import { objectKinds, propertyKeyKinds } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER } from "./dynamic-value-types.js";
import { sharedCall, sharedFunctionFamily } from "./shared-function-family.js";

const WRITE = ["receiver", "key", "value"];
const PARAMETERS = {
  get: ["receiver", "key"],
  set_throw: WRITE,
  set_ignore: WRITE,
  get_from: ["object", "key", "receiver"],
  set_from: ["object", "key", "value", "receiver"],
} as const;

export type SharedMemberAccess = keyof typeof PARAMETERS;
export type OrdinaryMemberAccess = Exclude<SharedMemberAccess, "get_from" | "set_from">;

export const SHARED_MEMBER_ACCESS = sharedFunctionFamily("member", PARAMETERS, (access) =>
  access === "set_from" ? BOOLEAN : CARRIER,
);

/** An ordinary computed access, including the slow arm of a checked loop read. */
export function sharedMemberCall(
  instr: IrInstr,
  access: OrdinaryMemberAccess,
  operands: readonly IrValueId[],
  result: IrValueId,
) {
  return sharedCall(instr, SHARED_MEMBER_ACCESS.helperOf(access), operands, result, CARRIER);
}

const MODES: Readonly<Record<SharedMemberAccess, (...operands: IrValueId[]) => MemberSite["mode"]>> = {
  get: () => ({ kind: "read" }),
  set_throw: (value) => ({ kind: "write", value, failure: "throw" }),
  set_ignore: (value) => ({ kind: "write", value, failure: "ignore" }),
  get_from: (receiver) => ({ kind: "read", receiver }),
  set_from: (value, receiver) => ({ kind: "write", value, failure: "answer", receiver }),
};

/** A separate receiver means the lookup base is an object and the key has already been converted. */
export function sharedMemberSite(b: MemberAccessBuilders, shared: SharedMemberAccess, instr: IrInstrCall): MemberSite {
  const [recv, key, ...operands] = instr.args as [IrValueId, IrValueId, ...IrValueId[]];
  const mode = MODES[shared](...operands);
  if (mode.kind !== "delete" && mode.receiver !== undefined) {
    b.kinds.learn(recv, objectKinds(b.admitted));
    b.kinds.learn(key, propertyKeyKinds(b.admitted));
  }
  return { instr, recv, key, guarded: b.guardsKeys, mode };
}

/** (#9768) The writes to a constant key off a receiver that is no ordinary object (`dynamic-member-writes.ts`). */
export const SHARED_NAMED_WRITE = sharedFunctionFamily("named_write", { throw: WRITE, ignore: WRITE });
