// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9190) What `CompileOptions.guardKeys` changes in an access that the source writes with a computed key: it reads
 * only what the program stored, and `__proto__` is a key like any other. `dynamic-member-access.ts` asks here for the
 * string keys of a site it calls `guarded`; an index, a Symbol and a built-in's own access (Reflect.get) stay as they
 * are.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { MemberAccessBuilders } from "./dynamic-member-access.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { onStringKey } from "./string-own-properties.js";

/** `read` of the string `key` on `object`, or `absent` where it would find what the language put there. */
export function readsOwnProgram(
  b: MemberAccessBuilders,
  [object, key]: readonly [IrValueId, IrValueId],
  read: Arm,
  absent: Arm,
): Arm {
  return (r) => {
    const builtIn = b.fresh();
    return [
      realmCall("js.object.finds-built-in", [object, key], builtIn),
      b.branch(builtIn, absent, read, r, b.carrier),
    ];
  };
}

/**
 * `write` of the string `key`, but for `__proto__` the `define` on an empty object: a [[Set]] that no setter of a
 * prototype sees creates the property on its receiver (§10.1.9.2).
 */
export function writesProtoAsOwn(
  b: MemberAccessBuilders,
  instr: IrInstr,
  key: IrValueId,
  define: (empty: IrValueId) => Arm,
  write: Arm,
  resultType: IrType,
): Arm {
  const own: Arm = (r) => {
    const empty = b.fresh();
    return [realmCall("js.object.create-null", [], empty), ...define(empty)(r)];
  };
  return (r) => onStringKey(b, instr, key, "__proto__", own, write, r, resultType);
}
