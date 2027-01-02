// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { isArrayIndexKey } from "./builtin-prototype-keys.js";
import { denseElement } from "./dynamic-index-operations.js";
import type { MemberAccessBuilders as Builders, MemberSite } from "./dynamic-member-access.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, carried } from "./dynamic-value-types.js";

export type ReadProbe = Extract<Parameters<typeof realmCall>[0], `js.object.try-read-${string}`>;

type Probe = ReadProbe | "js.object.try-element-field-read";

/** A read of its own that finishes the whole read unless it `miss`es, which a repeated Get can ask again. */
const probe = (b: Builders, value: IrValueId, miss: IrValueId, check: IrInstr[]) => ({
  check,
  value,
  miss,
  answer: (fallback: Arm, result: IrValueId) => b.branch(miss, fallback, (t) => [carried(value, t)], result, b.carrier),
});

/** A property or a cached value uses null for a miss. */
export function nullableProbe(b: Builders, read: Arm) {
  const [value, miss] = [b.fresh(), b.fresh()];
  return probe(b, value, miss, [
    ...read(value),
    { kind: "unary", op: "ref.is_null", rand: value, result: miss, resultType: BOOLEAN },
  ]);
}

export const readProbe = (b: Builders, id: Probe, recv: IrValueId, key: IrValueId) =>
  nullableProbe(b, (r) => [realmCall(id, [recv, key], r)]);

/** The element of a dense array at the Number `index`: undefined is a miss. */
export function denseProbe(b: Builders, instr: IrInstr, recv: IrValueId, index: IrValueId) {
  const [element, missed] = [b.fresh(), b.fresh()];
  return probe(b, element, missed, denseElement(b, instr, recv, index, { element, missed }));
}

/** The read that `read` makes, and `fallback` where it misses. */
export const probed =
  (read: () => ReturnType<typeof probe>, fallback: Arm): Arm =>
  (r) => {
    const { check, answer } = read();
    return [...check, answer(fallback, r)];
  };

export const probeRead = (b: Builders, id: Probe, recv: IrValueId, key: IrValueId, fallback: Arm): Arm =>
  probed(() => readProbe(b, id, recv, key), fallback);

/** Probe a likely string lookup before receiver dispatch. A known string
 * keeps its narrower fallback and the caller's own diagnostic sites. */
export function probeStringKey(b: Builders, site: MemberSite, keys: readonly CarrierKind[]): boolean {
  const { instr, mode, guarded, recv, key } = site;
  if (guarded || mode.kind !== "read" || mode.receiver !== undefined || !keys.includes("string")) return false;
  if (keys.length === 1) return instr.kind === "dyn.member_get" && b.kindsOf(recv).includes("object") && !forcesMiss();
  return b.testedKey?.(key) || keys.every((kind) => kind === "string" || kind === "undefined");
}

/** (#10313) Keep the string character path first. A dense element can then answer before
 * dispatching on other kinds. A hole or an undefined element still takes the full Get. */
export function probeElement(
  b: Builders,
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
      return probed(() => denseProbe(b, member, member.recv, index), exposed);
    },
    result,
    b.carrier,
    kinds,
  );
}
