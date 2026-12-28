// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { isArrayIndexKey } from "./builtin-prototype-keys.js";
import type { MemberAccessBuilders } from "./dynamic-member-access.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, carried } from "./dynamic-value-types.js";

export type ReadProbe = Extract<Parameters<typeof realmCall>[0], `js.object.try-read-${string}`>;

/** Only a non-null hit finishes the read. A miss leaves both evaluated operands available to the full access. */
export function probeRead(
  b: MemberAccessBuilders,
  probe: ReadProbe | "js.object.dense-element",
  recv: IrValueId,
  key: IrValueId,
  fallback: Arm,
): Arm {
  return (r) => {
    const [value, miss] = [b.fresh(), b.fresh()];
    return [
      realmCall(probe, [recv, key], value),
      { kind: "unary", op: "ref.is_null", rand: value, result: miss, resultType: BOOLEAN },
      b.branch(miss, fallback, (t) => [carried(value, t)], r, b.carrier),
    ];
  };
}

/** (#10313) Keep the string character path first. A dense element can then answer before
 * dispatching on other kinds. A hole or a null element still takes the full Get. */
export function probeElement(
  b: MemberAccessBuilders,
  member: Extract<IrInstr, { kind: "dyn.member_get" }>,
  name: string,
  index: IrValueId,
  kinds: readonly CarrierKind[],
  dispatch: (held: readonly CarrierKind[]) => Arm,
  result: IrValueId,
): IrInstr[] {
  if (
    kinds.length < 3 ||
    !kinds.includes("object") ||
    !b.objects.realmFamilies.has("array") ||
    !isArrayIndexKey(name) ||
    forcesMiss()
  )
    return dispatch(kinds)(result);
  return b.answeringProxies.splitKinds(
    member,
    member.recv,
    (kind) => kind === "string",
    dispatch(["string"]),
    (rest) => {
      // Freezing an array moves its elements into the descriptor table.
      const exposed = probeRead(b, "js.object.try-read-own-data", member.recv, member.key, dispatch(rest));
      return probeRead(b, "js.object.dense-element", member.recv, index, exposed);
    },
    result,
    b.carrier,
    kinds,
  );
}
