// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8692) What %TypedArray.prototype%'s methods add for a resizable buffer: a conversion of an argument may resize it
 * after the method read its length, and a view may follow its length. Each is the method's plain step in a program that
 * makes no resizable buffer (`ProgramObjects.resizableBuffers`), (#8929) which a growable shared one counts as here.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { REALM_BRAND } from "./builtin-prototype-keys.js";
import { arrayLength, requireInBounds } from "./dynamic-array-like.js";
import { whereBranded } from "./dynamic-builtin-methods.js";
import { orThrow } from "./dynamic-define-property.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, F64, booleanConst, carried, statementIf } from "./dynamic-value-types.js";

/** The index `end` of an element range of the TypedArray `object`, or the length it has now where that is less. */
export function withinLength(b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId, end: IrValueId) {
  if (!b.program.objects.resizableBuffers) return { instrs: [], end };
  const [length, within] = [b.fresh(), b.fresh()];
  return { instrs: [arrayLength(object, length), b.intrinsic(instr, "math.min", [end, length], within)], end: within };
}

/**
 * copyWithin's move (§23.2.3.6 steps 12-14) of the elements from `from` up to `last` of `object` to `to` by `move`:
 * the TypeError where it is out of bounds, else the elements whose source and target both lie within its length now.
 */
export function moveWithin(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  { from, last, to }: { readonly from: IrValueId; readonly last: IrValueId; readonly to: IrValueId },
  move: (last: IrValueId) => IrInstr[],
): IrInstr[] {
  if (!b.program.objects.resizableBuffers) return [...requireInBounds(b, object), ...move(last)];
  const [length, room, targetEnd, end, some] = Array.from({ length: 5 }, b.fresh);
  const source = withinLength(b, instr, object, last);
  return [
    ...requireInBounds(b, object),
    ...source.instrs,
    arrayLength(object, length),
    { kind: "binary", op: "f64.sub", lhs: length, rhs: to, result: room, resultType: F64 },
    { kind: "binary", op: "f64.add", lhs: from, rhs: room, result: targetEnd, resultType: F64 },
    b.intrinsic(instr, "math.min", [source.end, targetEnd], end),
    { kind: "binary", op: "f64.lt", lhs: from, rhs: end, result: some, resultType: BOOLEAN },
    statementIf(some, move(end)),
  ];
}

/**
 * (#8692) `following` where the receiver follows its buffer's length and `end` is absent or `undefined`, tested once
 * the conversions have run; `counted` anywhere else, and in a program without resizable buffers.
 */
export function unlessFollowing(
  b: ObjectStaticBuilders,
  { instr, receiver }: BuiltinCall,
  end: IrValueId | undefined,
  { following, counted }: { readonly following: Arm; readonly counted: Arm },
): Arm {
  if (!b.program.objects.resizableBuffers) return counted;
  const tracking: Arm = (r) => {
    const tracks = b.fresh();
    return [
      realmCall("js.object.view-tracks-length", [receiver], tracks),
      b.branch(tracks, following, counted, r, CARRIER),
    ];
  };
  if (end === undefined) return tracking;
  if (!b.kinds.kindsOf(end).includes("undefined")) return counted;
  return (r) => {
    const absent = b.fresh();
    return [...b.anyKind(instr, ["undefined"], end, absent), b.branch(absent, tracking, counted, r, CARRIER)];
  };
}

/**
 * [[PreventExtensions]] of `object`, an ordinary object or a function: `true` (§10.1.4), but `false` for a TypedArray that is not of
 * a fixed length (§10.4.5.1), which stays extensible.
 */
export function preventExtensionsOf(b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId): Arm {
  const prevent: Arm = (r) => [realmCall("js.object.prevent-extensions", [object], r)];
  if (!b.program.objects.resizableBuffers) return prevent;
  const ofTypedArray: Arm = (r) => {
    const fixed = b.fresh();
    return [
      realmCall("js.object.view-fixed-length", [object], fixed),
      b.branch(fixed, prevent, (s) => [booleanConst(false, s)], r, BOOLEAN),
    ];
  };
  return whereBranded(b, instr, object, REALM_BRAND.typedArray, ofTypedArray, prevent, BOOLEAN);
}

/** {@link preventExtensionsOf} for `Object.<name>`, which answers `object` and throws the TypeError where it is `false`. */
export function preventExtensionsOrThrow(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  name: "preventExtensions" | "freeze" | "seal",
): Arm {
  const prevent = preventExtensionsOf(b, instr, object);
  if (!b.program.objects.resizableBuffers) return (r) => [...prevent(b.fresh()), carried(object, r)];
  const refusal = `Cannot ${name === "preventExtensions" ? "prevent extensions of" : name} a view on a resizable buffer`;
  return orThrow(b, instr, refusal, object, prevent);
}
