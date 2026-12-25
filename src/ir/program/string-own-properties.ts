// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7693) The reads of a string primitive's own properties (§10.4.3.5 StringGetOwnProperty) for the member access of
 * `dynamic-member-access.ts`: its `length`, and at each index below it the string of the one code unit there (the
 * substring `charAt` also answers). A key that names no own property reads on (`absent`, the member access's own read
 * of a primitive), as the string's other keys do. (#7350 B3c) A string key's index is the realm's canonical index read
 * (`js.object.string-primitive-index`), which the own-property queries of a string share.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { isArrayIndexKey } from "./builtin-prototype-keys.js";
import type { MemberAccessBuilders } from "./dynamic-member-access.js";
import { BOOLEAN, CARRIER, booleanConst, boxedBoolean, type Arm, type ChainBuilders } from "./dynamic-value-chains.js";
import type { OwnPropertyQuery } from "./own-property-guards.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import { isStringObject, namedKey, realmCall } from "./dynamic-realm-calls.js";
import { carried } from "./dynamic-value-types.js";
import { PAST_THE_END, positions, stringLength, type Positions } from "./string-positions.js";

/**
 * Whether a receiver of `kind` may own the key `name` as a string does: its `length` or an index, which shadow
 * String.prototype's.
 */
export const isStringOwnKey = (kind: CarrierKind, name: string): boolean =>
  kind === "string" && (name === "length" || isArrayIndexKey(name));

/** The read of the constant key `name` off the string `recv`; `absent` reads a key it does not own. */
export function stringConstantRead(
  b: MemberAccessBuilders,
  instr: IrInstr,
  recv: IrValueId,
  name: string,
  absent: Arm,
  result: IrValueId,
): IrInstr[] {
  if (name === "length") {
    const [text, length] = [b.fresh(), b.fresh()];
    return [
      b.intrinsic(instr, "js.value.as_string", [recv], text),
      stringLength(text, length),
      b.intrinsic(instr, "js.number.box", [length], result),
    ];
  }
  if (!isArrayIndexKey(name)) return absent(result);
  const index = (p: Positions, length: IrValueId) => {
    const at = p.constant(Math.min(Number(name), PAST_THE_END));
    return { at, isIndex: p.below(at, length) };
  };
  return indexRead(b, instr, recv, index, absent, result);
}

/**
 * The read of `key`, a Number, off the string `recv`: where it is an index of it, its code unit; else its ToString, a
 * canonical numeric key that names no built-in member, read on (`absent`).
 */
export function stringNumberRead(
  b: MemberAccessBuilders,
  instr: IrInstr,
  recv: IrValueId,
  key: IrValueId,
  absent: (name: IrValueId, result: IrValueId) => IrInstr[],
  result: IrValueId,
): IrInstr[] {
  const number = b.fresh();
  const index = (p: Positions, length: IrValueId) => {
    const at = p.integer(number);
    return { at, isIndex: p.isIndex(number, at, length) };
  };
  const canonical = (r: IrValueId): IrInstr[] => {
    const [text, name] = [b.fresh(), b.fresh()];
    return [...b.stringOf(instr, key, text), carried(text, name), ...absent(name, r)];
  };
  return [b.intrinsic(instr, "js.number.unbox", [key], number), ...indexRead(b, instr, recv, index, canonical, result)];
}

/** The code unit of the string `recv` at the position `index` makes, where that is an index of it; else `absent`. */
function indexRead(
  b: MemberAccessBuilders,
  instr: IrInstr,
  recv: IrValueId,
  index: (p: Positions, length: IrValueId) => { readonly at: IrValueId; readonly isIndex: IrValueId },
  absent: Arm,
  result: IrValueId,
): IrInstr[] {
  const [text, ref] = [b.fresh(), b.fresh()];
  const body: IrInstr[] = [b.intrinsic(instr, "js.value.as_string", [recv], text), carried(text, ref)];
  const p = positions(b.fresh, body);
  const length = p.length(text);
  const { at, isIndex } = index(p, length);
  const end = p.unitEnd(at, length);
  const unit = (r: IrValueId) => [realmCall("js.object.string-substring", [ref, at, end], r)];
  return [...body, b.branch(isIndex, unit, absent, result, b.carrier)];
}

/**
 * The code unit of the string `recv` at the canonical index the string `key` names (the realm's canonical index read),
 * and whether it names none.
 */
function indexOfKey(b: Pick<ChainBuilders, "fresh" | "anyKind">, instr: IrInstr, recv: IrValueId, key: IrValueId) {
  const [unit, missing] = [b.fresh(), b.fresh()];
  const instrs: IrInstr[] = [
    realmCall("js.object.string-primitive-index", [recv, key], unit),
    ...b.anyKind(instr, ["undefined"], unit, missing),
  ];
  return { unit, missing, instrs };
}

/** The write under the constant index key `key` to the string `recv`: `readOnly` where it owns the index, else `absent`. */
export function stringIndexWrite(
  b: MemberAccessBuilders,
  instr: IrInstr,
  recv: IrValueId,
  key: IrValueId,
  readOnly: Arm,
  absent: Arm,
  result: IrValueId,
): IrInstr[] {
  const { missing, instrs } = indexOfKey(b, instr, recv, key);
  return [...instrs, b.branch(missing, absent, readOnly, result, b.carrier)];
}

/** (#9215) `owned` where the string `recv` owns the constant key `name`, else `absent`: Booleans, as a delete answers. */
export function stringConstantDelete(
  b: MemberAccessBuilders,
  instr: IrInstr,
  recv: IrValueId,
  name: string,
  owned: Arm,
  absent: Arm,
  result: IrValueId,
): IrInstr[] {
  if (name === "length") return owned(result);
  if (!isArrayIndexKey(name)) return absent(result);
  const { key, instrs } = namedKey(b, name);
  const { missing, instrs: read } = indexOfKey(b, instr, recv, key);
  return [...instrs, ...read, b.branch(missing, absent, owned, result, BOOLEAN)];
}

/** Whether `object` is a String object that owns the index the property key `key` names, into the Boolean `result`. */
export function stringObjectOwnsIndex(
  b: ChainBuilders,
  instr: IrInstr,
  object: IrValueId,
  key: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const { data, string, instrs } = isStringObject(b, instr, object);
  const owns: Arm = (r) => {
    const { missing, instrs: read } = indexOfKey(b, instr, data, key);
    return [...read, { kind: "unary", op: "i32.eqz", rand: missing, result: r, resultType: BOOLEAN }];
  };
  return [...instrs, b.branch(string, owns, (r) => [booleanConst(false, r)], result, BOOLEAN)];
}

/** `then` where the string `key` is `name`, else `other`. */
export function onStringKey(
  b: Pick<ChainBuilders, "fresh" | "text" | "intrinsic" | "branch">,
  instr: IrInstr,
  key: IrValueId,
  name: string,
  then: Arm,
  other: Arm,
  result: IrValueId,
  resultType: IrType,
): IrInstr[] {
  const [text, named, same] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    b.text(name, text),
    carried(text, named),
    b.intrinsic(instr, "js.value.strict_eq", [key, named], same),
    b.branch(same, then, other, result, resultType),
  ];
}

/** The read of `key`, a string, off the string `recv`: its `length`, its code unit at an index `key` names, else `absent`. */
export function stringKeyRead(
  b: MemberAccessBuilders,
  instr: IrInstr,
  recv: IrValueId,
  key: IrValueId,
  absent: Arm,
  result: IrValueId,
): IrInstr[] {
  const index: Arm = (r) => {
    const { unit, missing, instrs } = indexOfKey(b, instr, recv, key);
    return [...instrs, b.branch(missing, absent, (s) => [carried(unit, s)], r, b.carrier)];
  };
  const length = (r: IrValueId) => stringConstantRead(b, instr, recv, "length", absent, r);
  return onStringKey(b, instr, key, "length", length, index, result, b.carrier);
}

/** The write under the string `key` to the string `recv`: `readOnly` where it owns the key, else `absent`. */
export function stringKeyWrite(
  b: MemberAccessBuilders,
  instr: IrInstr,
  recv: IrValueId,
  key: IrValueId,
  readOnly: Arm,
  absent: Arm,
  result: IrValueId,
): IrInstr[] {
  const index: Arm = (r) => stringIndexWrite(b, instr, recv, key, readOnly, absent, r);
  return onStringKey(b, instr, key, "length", readOnly, index, result, b.carrier);
}

/**
 * (#7350 B3c) HasOwnProperty of the string `object` with the string `key` (§10.4.3.5 StringGetOwnProperty), as a
 * boxed Boolean: an index below its length (enumerable), or its `length` (not enumerable).
 */
export function stringOwnsKey(b: ChainBuilders, instr: IrInstr, query: OwnPropertyQuery, r: IrValueId): IrInstr[] {
  const { object, key, enumerable } = query;
  const index: Arm = (s) =>
    boxedBoolean(
      b,
      instr,
      (t) => {
        const { missing, instrs } = indexOfKey(b, instr, object, key);
        return [...instrs, { kind: "unary", op: "i32.eqz", rand: missing, result: t, resultType: BOOLEAN }];
      },
      s,
    );
  if (enumerable) return index(r);
  const length: Arm = (s) => boxedBoolean(b, instr, (t) => [booleanConst(true, t)], s);
  return onStringKey(b, instr, key, "length", length, index, r, CARRIER);
}
