// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7486, #7561, #7574, #7557) The run-time aborts of an own-property query the realm could answer "absent" for a
 * property it lacks: of the root, of Function.prototype, and of a String object's virtual index properties; (#7710)
 * and the query itself, HasOwnProperty of a value of each kind, which `hasOwnProperty`, `propertyIsEnumerable` and
 * `Object.hasOwn` share.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import {
  FUNCTION_PROTOTYPE_ID,
  FUNCTION_PROTOTYPE_UNHELD_KEYS,
  OBJECT_PROTOTYPE_ID,
  OBJECT_PROTOTYPE_UNHELD_KEYS,
  isArrayIndexKey,
} from "./builtin-prototype-keys.js";
import { stringObjectHasIndices } from "./dynamic-realm-calls.js";
import { onLengthKey, stringIndexOfKey } from "./string-own-properties.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import { BOOLEAN, booleanConst, boxedBoolean, type Arm, type ChainBuilders } from "./dynamic-value-chains.js";
import { MEMBER_ACCESS_ARM, holdsFamily, type CarrierKind, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { CARRIER } from "./dynamic-value-types.js";

/** (#7486) The reasons of the run-time aborts below. */
const ROOT_OWN = "an own-property operation on Object.prototype with a key the realm's root may lack";
const FUNCTION_PROTOTYPE_OWN = "an own-property operation on Function.prototype with a key the realm's may lack";
const STRING_OBJECT_OWN = "an own-property operation on a String object with a key that may be an index";

/**
 * An own-property query: HasOwnProperty of `object`'s ToObject with the key carrier `key` (`known`: its constant, if
 * any), requiring the enumerable attribute too where `enumerable`.
 */
export interface OwnPropertyQuery {
  readonly object: IrValueId;
  readonly key: IrValueId;
  readonly known: string | undefined;
  readonly enumerable: boolean;
}

/**
 * The answer of `query` where its object holds `kind`, never `undefined` or `null` (the caller's ToObject threw), as a
 * boxed Boolean: an ordinary object's, a function's or (#7350 B3c) a String object's own properties are the kernel's
 * (behind {@link unlessUnheldOwnKey}); a number's, a Boolean's or (#7732) a BigInt's wrapper owns none; a string owns
 * its indices and its `length` ({@link stringOwnsKey}).
 */
export const ownPropertyOfKind =
  (b: ChainBuilders, instr: IrInstr, program: LegalizationProgram, query: OwnPropertyQuery) =>
  (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    const { object, key, known, enumerable } = query;
    switch (MEMBER_ACCESS_ARM[kind]) {
      case "object":
      case "function": {
        const own: Arm = (s) =>
          boxedBoolean(b, instr, (t) => b.selectorCall("js.object.has-own", [object, key], Number(enumerable), t), s);
        return unlessUnheldOwnKey(b, instr, program, object, known, own)(r);
      }
      default:
        return kind !== "string"
          ? boxedBoolean(b, instr, (t) => [booleanConst(false, t)], r)
          : stringOwnsKey(b, instr, query, r);
    }
  };

/**
 * §10.4.3.5 StringGetOwnProperty of the string `object`, as a boxed Boolean: an index below its length (enumerable),
 * or its `length` (not enumerable).
 */
function stringOwnsKey(b: ChainBuilders, instr: IrInstr, query: OwnPropertyQuery, r: IrValueId): IrInstr[] {
  const { object, key, enumerable } = query;
  const index: Arm = (s) =>
    boxedBoolean(
      b,
      instr,
      (t) => {
        const [unit, missing] = [b.fresh(), b.fresh()];
        return [
          stringIndexOfKey(object, key, unit),
          ...b.anyKind(instr, ["undefined"], unit, missing),
          { kind: "unary", op: "i32.eqz", rand: missing, result: t, resultType: BOOLEAN },
        ];
      },
      s,
    );
  if (enumerable) return index(r);
  const length: Arm = (s) => boxedBoolean(b, instr, (t) => [booleanConst(true, t)], s);
  return onLengthKey(b, instr, key, length, index, r, CARRIER);
}

/**
 * An own-property query of `object` with `key` (when it is a constant) that the realm could answer "absent" for a
 * property it lacks is the run-time abort; `then` otherwise: (#7574) where `object` is the root and `key` may be one
 * the root lacks (`OBJECT_PROTOTYPE_UNHELD_KEYS`), (#7557) where it is Function.prototype and `key` may be one that
 * lacks (`FUNCTION_PROTOTYPE_UNHELD_KEYS`).
 */
export function unlessUnheldOwnKey(
  b: ChainBuilders,
  instr: IrInstr,
  program: LegalizationProgram,
  object: IrValueId,
  key: string | undefined,
  then: Arm,
): Arm {
  const partial = (
    [
      ["object", OBJECT_PROTOTYPE_ID, OBJECT_PROTOTYPE_UNHELD_KEYS, ROOT_OWN],
      ["function", FUNCTION_PROTOTYPE_ID, FUNCTION_PROTOTYPE_UNHELD_KEYS, FUNCTION_PROTOTYPE_OWN],
    ] as const
  ).flatMap(([family, id, unheld, reason]) =>
    holdsFamily(program, family) && (key === undefined || unheld.has(key))
      ? [() => identityTest(b, instr, id, object, (r) => b.abort(instr, reason, r))]
      : [],
  );
  return builtinMethodChain(b, partial, then, CARRIER);
}

/**
 * (#7561) The run-time abort of an operation that reads stored own properties alone (a properties map, Object.keys,
 * (#7560) a read of its elements) where `object` is a String object with virtual indices and `key` may be one;
 * `then` otherwise, and wherever no String object can exist.
 */
export function unlessStringObject(
  b: ChainBuilders,
  instr: IrInstr,
  program: LegalizationProgram,
  object: IrValueId,
  key: string | undefined,
  then: Arm,
): Arm {
  if (!program.objects.mayHoldStringObjects || (key !== undefined && !isArrayIndexKey(key))) return then;
  // Only a non-empty string has index properties (String.prototype's is "").
  return (r) => {
    const indexed = b.fresh();
    return [
      ...stringObjectHasIndices(b, instr, object, indexed),
      b.branch(indexed, (s) => b.abort(instr, STRING_OBJECT_OWN, s), then, r, CARRIER),
    ];
  };
}
