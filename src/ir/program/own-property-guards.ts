// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7486, #7561, #7574, #7557) The run-time aborts of an own-property query the realm could answer "absent" for a
 * property it lacks: of the root, of Function.prototype, and of a String object's virtual index properties.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import {
  FUNCTION_PROTOTYPE_ID,
  FUNCTION_PROTOTYPE_UNHELD_KEYS,
  OBJECT_PROTOTYPE_ID,
  OBJECT_PROTOTYPE_UNHELD_KEYS,
  WRAPPER_DATA,
  isArrayIndexKey,
} from "./builtin-prototype-keys.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import type { ChainBuilders } from "./dynamic-value-chains.js";
import { holdsFamily, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER } from "./dynamic-value-types.js";

type Arm = (result: IrValueId) => IrInstr[];

/** (#7486) The reasons of the run-time aborts below. */
const ROOT_OWN = "an own-property operation on Object.prototype with a key the realm's root may lack";
const FUNCTION_PROTOTYPE_OWN = "an own-property operation on Function.prototype with a key the realm's may lack";
const STRING_OBJECT_OWN = "an own-property operation on a String object with a key that may be an index";

/**
 * An own-property query of `object` with `key` (when it is a constant) that the realm could answer "absent" for a
 * property it lacks is the run-time abort; `then` otherwise: (#7574) where `object` is the root and `key` may be one
 * the root lacks (`OBJECT_PROTOTYPE_UNHELD_KEYS`), (#7557) where it is Function.prototype and `key` may be one that
 * lacks (`FUNCTION_PROTOTYPE_UNHELD_KEYS`), and where `object` is a String object ({@link unlessStringObject}).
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
  return builtinMethodChain(b, partial, unlessStringObject(b, instr, program, object, key, then), CARRIER);
}

/**
 * (#7561) #7350 B3b-1's interim abort: a String object's index properties are virtual and the realm lacks them (B3c),
 * so an own-property query of `object` with a key that may be an array index, or (#7560) a read of its elements, is
 * the run-time abort where `object` is a String object; `then` otherwise, and wherever no String object can exist.
 */
export function unlessStringObject(
  b: ChainBuilders,
  instr: IrInstr,
  program: LegalizationProgram,
  object: IrValueId,
  key: string | undefined,
  then: Arm,
): Arm {
  if (!program.objects.wrappers.has("String") || (key !== undefined && !isArrayIndexKey(key))) return then;
  // Only a non-empty string has index properties (String.prototype's is "").
  return (r) => {
    const [absent, data, string, characters, indexed] = [b.fresh(), b.fresh(), b.fresh(), b.fresh(), b.fresh()];
    return [
      { kind: "const", value: { kind: "null", ty: CARRIER }, result: absent, resultType: CARRIER },
      ...b.selectorCall("js.object.wrapper-data", [object, absent], WRAPPER_DATA.slot, data),
      b.intrinsic(instr, "js.value.is_string", [data], string),
      b.intrinsic(instr, "js.value.to_boolean", [data], characters),
      { kind: "binary", op: "i32.and", lhs: string, rhs: characters, result: indexed, resultType: BOOLEAN },
      b.branch(indexed, (s) => b.abort(instr, STRING_OBJECT_OWN, s), then, r, CARRIER),
    ];
  };
}
