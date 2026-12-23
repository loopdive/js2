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
import { realmCall, stringObjectHasIndices } from "./dynamic-realm-calls.js";
import { stringOwnsKey } from "./string-own-properties.js";
import { builtinMethodChain, identityTest, type BuiltinMethodTest } from "./dynamic-builtin-methods.js";
import { heldSpelledValues, readSpelledValues, unheldSymbolKeyOwners, wellKnownSymbol } from "./dynamic-symbol.js";
import { booleanConst, boxedBoolean, type Arm, type ChainBuilders } from "./dynamic-value-chains.js";
import { MEMBER_ACCESS_ARM, holdsFamily, type CarrierKind, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER } from "./dynamic-value-types.js";
import { OWN_KEY_LISTS, type OwnKeyListContract } from "../runtime/contracts/manifest.js";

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
        return unlessUnheldOwnKey(b, instr, program, object, known, own, key)(r);
      }
      default:
        return kind !== "string"
          ? boxedBoolean(b, instr, (t) => [booleanConst(false, t)], r)
          : stringOwnsKey(b, instr, query, r);
    }
  };

/**
 * An own-property query of `object` with `key` (when it is a constant) that the realm could answer "absent" for a
 * property it lacks is the run-time abort; `then` otherwise: (#7574) where `object` is the root and `key` may be one
 * the root lacks (`OBJECT_PROTOTYPE_UNHELD_KEYS`), (#7557) where it is Function.prototype and `key` may be one that
 * lacks (`FUNCTION_PROTOTYPE_UNHELD_KEYS`). (#8547) A program that lists own keys queries each key of its list, and the
 * realm may hold it: there only a key the realm does not store aborts.
 */
export function unlessUnheldOwnKey(
  b: ChainBuilders,
  instr: IrInstr,
  program: LegalizationProgram,
  object: IrValueId,
  key: string | undefined,
  then: Arm,
  keyValue?: IrValueId,
): Arm {
  const computed = key === undefined ? keyValue : undefined;
  const partial = (
    [
      ["object", OBJECT_PROTOTYPE_ID, OBJECT_PROTOTYPE_UNHELD_KEYS, ROOT_OWN],
      ["function", FUNCTION_PROTOTYPE_ID, FUNCTION_PROTOTYPE_UNHELD_KEYS, FUNCTION_PROTOTYPE_OWN],
    ] as const
  ).flatMap(([family, id, unheld, reason]) =>
    holdsFamily(program, family) && (key === undefined || unheld.has(key))
      ? stringKeyed(b, instr, computed, () => identityTest(b, instr, id, object, (r) => b.abort(instr, reason, r)))
      : [],
  );
  const symbolKey = key === undefined && keyValue !== undefined && b.kinds.kindsOf(keyValue).includes("symbol");
  const tests = [...partial, ...(symbolKey ? unheldSymbolKeyTests(b, instr, program, object, keyValue) : [])];
  const guarded =
    tests.length === 0 || keyValue === undefined || !program.objects.listsOwnKeys
      ? builtinMethodChain(b, tests, then, CARRIER)
      : unlessStored(b, object, keyValue, tests, then);
  return symbolKey
    ? (r) => [...readSpelledValues(b, heldSpelledValues(program, b.admitted), program.objects), ...guarded(r)]
    : guarded;
}

/** (#8547) The chain of `tests` before `then`, each holding only where `object` does not store `key`. */
function unlessStored(
  b: ChainBuilders,
  object: IrValueId,
  key: IrValueId,
  tests: readonly (() => BuiltinMethodTest)[],
  then: Arm,
): Arm {
  return (r) => {
    const [stored, missing] = [b.fresh(), b.fresh()];
    const whereMissing = tests.map((test) => (): BuiltinMethodTest => {
      const { instrs, cond, answer } = test();
      const both = b.fresh();
      instrs.push({ kind: "binary", op: "i32.and", lhs: cond, rhs: missing, result: both, resultType: BOOLEAN });
      return { instrs, cond: both, answer };
    });
    return [
      ...b.selectorCall("js.object.has-own", [object, key], 0, stored),
      { kind: "unary", op: "i32.eqz", rand: stored, result: missing, resultType: BOOLEAN },
      ...builtinMethodChain(b, whereMissing, then, CARRIER)(r),
    ];
  };
}

/**
 * (#8589) `test`, but false where the computed `key` (if any) is a Symbol at run time, and none where it always is: the
 * unheld keys are strings.
 */
function stringKeyed(
  b: ChainBuilders,
  instr: IrInstr,
  key: IrValueId | undefined,
  test: () => BuiltinMethodTest,
): (() => BuiltinMethodTest)[] {
  if (key === undefined) return [test];
  const kinds = b.kinds.kindsOf(key);
  if (!kinds.includes("symbol")) return [test];
  if (kinds.every((kind) => kind === "symbol")) return [];
  return [
    () => {
      const tested = test();
      const symbol = b.holds(instr, key, ["symbol"]);
      const [string, cond] = [b.fresh(), b.fresh()];
      return {
        ...tested,
        instrs: [
          ...tested.instrs,
          ...symbol.instrs,
          { kind: "unary", op: "i32.eqz", rand: symbol.cond, result: string, resultType: BOOLEAN },
          { kind: "binary", op: "i32.and", lhs: tested.cond, rhs: string, result: cond, resultType: BOOLEAN },
        ],
        cond,
      };
    },
  ];
}

/**
 * (#7934) Whether `object` is a built-in whose own property under a well-known symbol the realm leaves out
 * (`unheldSymbolKeyOwners`) and `key` is that symbol, each answering the run-time abort: the realm would answer
 * "absent".
 */
function unheldSymbolKeyTests(
  b: ChainBuilders,
  instr: IrInstr,
  program: LegalizationProgram,
  object: IrValueId,
  key: IrValueId,
): (() => BuiltinMethodTest)[] {
  return [...unheldSymbolKeyOwners(program, b.admitted)].flatMap(([name, owners]) =>
    owners.map((id) => () => {
      const owner = identityTest(b, instr, id, object, (r) =>
        b.abort(instr, `the realm does not hold ${id}[Symbol.${name}]`, r),
      );
      const [symbol, keyed, cond] = [b.fresh(), b.fresh(), b.fresh()];
      return {
        ...owner,
        instrs: [
          ...owner.instrs,
          ...wellKnownSymbol(b, name, symbol),
          b.intrinsic(instr, "js.value.strict_eq", [key, symbol], keyed),
          { kind: "binary", op: "i32.and", lhs: owner.cond, rhs: keyed, result: cond, resultType: BOOLEAN },
        ],
        cond,
      };
    }),
  );
}

/**
 * (#7561) The run-time abort of an operation that reads stored own properties alone (a define, (#7560) a
 * read of its elements as an array-like) where `object` is a String object with virtual indices and `key` may be one;
 * `then` otherwise, and wherever no String object can exist. (#8399) `indexed`: the answer in the abort's place, where
 * an index property settles it (a properties map's). An own-key list is no such operation.
 */
export function unlessStringObject(
  b: ChainBuilders,
  instr: IrInstr,
  program: LegalizationProgram,
  object: IrValueId,
  key: string | undefined,
  then: Arm,
  indexed: Arm = (r) => b.abort(instr, STRING_OBJECT_OWN, r),
): Arm {
  if (!program.objects.mayHoldStringObjects || (key !== undefined && !isArrayIndexKey(key))) return then;
  // Only a non-empty string has index properties (String.prototype's is "").
  return (r) => {
    const hasIndices = b.fresh();
    return [...stringObjectHasIndices(b, instr, object, hasIndices), b.branch(hasIndices, indexed, then, r, CARRIER)];
  };
}

/**
 * (#7574, #7710, #8005) The own-key list `contract` of `object`, behind {@link unlessUnheldOwnKey}, the abort where
 * the realm may not hold every key it lists; an enumerable list needs no guard (every key a partial intrinsic lacks is
 * a non-enumerable built-in). (#8399) None guards against a String object: the realm that lists keys formats its
 * virtual indices and reads their attribute. (#8547) In a program that spells `Reflect.ownKeys` the kernel's own refusal
 * guards that list (`partialOwnKeys`, the root and Function.prototype included).
 */
export function ownKeyList(
  b: ChainBuilders,
  instr: IrInstr,
  program: LegalizationProgram,
  object: IrValueId,
  contract: OwnKeyListContract,
): Arm {
  const list: Arm = (r) => [realmCall(contract, [object], r)];
  const { keys } = OWN_KEY_LISTS[contract];
  return keys === "enumerable-strings" || (keys === "all" && program.objects.listsOwnKeys)
    ? list
    : unlessUnheldOwnKey(b, instr, program, object, undefined, list);
}
