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
  OBJECT_PROTOTYPE_ID,
  UNHELD_ACCESS,
  functionPrototypeMayLack,
  isArrayIndexKey,
  rootMayLack,
} from "./builtin-prototype-keys.js";
import { realmCall, stringObjectHasIndices } from "./dynamic-realm-calls.js";
import { stringObjectOwnsIndex, stringOwnsKey } from "./string-own-properties.js";
import { builtinMethodChain, identityTest, type BuiltinMethodTest } from "./dynamic-builtin-methods.js";
import { unheldSymbolKeyOwners, wellKnownSymbol } from "./dynamic-symbol.js";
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

/** The built-ins every realm holds, but without some of their own keys: (#7574) the root, (#7557) Function.prototype. */
const PARTIAL_PROTOTYPES = [
  { id: OBJECT_PROTOTYPE_ID, family: "object", mayLack: rootMayLack, reason: ROOT_OWN },
  { id: FUNCTION_PROTOTYPE_ID, family: "function", mayLack: functionPrototypeMayLack, reason: FUNCTION_PROTOTYPE_OWN },
] as const;

/**
 * An own-property query of `object` that the realm could answer "absent" for a property it lacks is the run-time
 * abort; `then` otherwise: where `object` is one of {@link PARTIAL_PROTOTYPES} and lacks the property key `keyValue`
 * (`js.object.unheld`, the realm's own answer), or where the query lists every key. `key` is the key's constant, if
 * any: one the realm holds needs no test. A program that holds neither family obtains neither object: what reads a
 * prototype off a value holds the Object family (#8523).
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
  const obtainsPrototypes = holdsFamily(program, "object");
  const partial = PARTIAL_PROTOTYPES.filter(({ family, mayLack }) => {
    const held = holdsFamily(program, family);
    return (held || obtainsPrototypes) && (key === undefined || mayLack(key, held));
  }).map(({ id, reason }) => () => {
    const owner = identityTest(b, instr, id, object, (r) => b.abort(instr, reason, r));
    return keyValue === undefined ? owner : whereUnheld(b, owner, object, keyValue);
  });
  const symbols =
    key === undefined && keyValue !== undefined ? unheldSymbolKeyTests(b, instr, program, object, keyValue) : [];
  return builtinMethodChain(b, [...partial, ...symbols], then, CARRIER);
}

/** `owner`'s test of `object`, where the realm left out its property `key` too (asked only there). */
function whereUnheld(b: ChainBuilders, owner: BuiltinMethodTest, object: IrValueId, key: IrValueId): BuiltinMethodTest {
  const cond = b.fresh();
  const unheld: Arm = (r) => b.selectorCall("js.object.unheld", [object, key], UNHELD_ACCESS.delete, r);
  const asked = b.branch(owner.cond, unheld, (r) => [booleanConst(false, r)], cond, BOOLEAN);
  return { ...owner, instrs: [...owner.instrs, asked], cond };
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
  if (!b.kinds.kindsOf(key).includes("symbol")) return [];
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
 * (#7561) The run-time abort of an operation that reads stored own properties alone (a properties map, Object.keys,
 * (#7560) a read of its elements) where `object` is a String object with virtual indices and the key may be one: the
 * constant `key`, else the property key `keyValue`, read at run time, else any. `then` otherwise, and wherever no
 * String object can exist.
 */
export function unlessStringObject(
  b: ChainBuilders,
  instr: IrInstr,
  program: LegalizationProgram,
  object: IrValueId,
  key: string | undefined,
  then: Arm,
  keyValue?: IrValueId,
): Arm {
  if (!program.objects.mayHoldStringObjects || (key !== undefined && !isArrayIndexKey(key))) return then;
  // Only a non-empty string has index properties (String.prototype's is "").
  return (r) => {
    const indexed = b.fresh();
    return [
      ...(key === undefined && keyValue !== undefined
        ? stringObjectOwnsIndex(b, instr, object, keyValue, indexed)
        : stringObjectHasIndices(b, instr, object, indexed)),
      b.branch(indexed, (s) => b.abort(instr, STRING_OBJECT_OWN, s), then, r, CARRIER),
    ];
  };
}

/**
 * (#7574, #7710, #8005) The own-key list `contract` of `object`, behind the abort where the realm may not hold every
 * key it lists: an enumerable list's behind {@link unlessStringObject} (every key a partial intrinsic lacks is a
 * non-enumerable built-in), any other's behind {@link unlessUnheldOwnKey}.
 */
export function ownKeyList(
  b: ChainBuilders,
  instr: IrInstr,
  program: LegalizationProgram,
  object: IrValueId,
  contract: OwnKeyListContract,
): Arm {
  const list: Arm = (r) => [realmCall(contract, [object], r)];
  const guard = OWN_KEY_LISTS[contract].keys === "enumerable-strings" ? unlessStringObject : unlessUnheldOwnKey;
  return guard(b, instr, program, object, undefined, list);
}
