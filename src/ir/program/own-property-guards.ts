// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7486, #7561, #7574, #7557) The run-time aborts of an own-property query the realm could answer "absent" for a
 * property it lacks: a list of the root's keys, any query of Function.prototype or of a String object's virtual index
 * properties; (#7710) and the query itself, HasOwnProperty of a value of each kind, which `hasOwnProperty`, `propertyIsEnumerable` and
 * `Object.hasOwn` share.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import {
  FUNCTION_PROTOTYPE_ID,
  FUNCTION_PROTOTYPE_UNHELD_KEYS,
  OBJECT_PROTOTYPE_ID,
  UNHELD_ACCESS,
  isArrayIndexKey,
  type RealmFamily,
} from "./builtin-prototype-keys.js";
import { realmCall, stringObjectHasIndices } from "./dynamic-realm-calls.js";
import { stringObjectOwnsIndex, stringOwnsKey } from "./string-own-properties.js";
import { builtinMethodChain, identityTest, type BuiltinMethodTest } from "./dynamic-builtin-methods.js";
import { heldSpelledValues, readSpelledValues, unheldSymbolKeyOwners, wellKnownSymbol } from "./dynamic-symbol.js";
import { booleanConst, boxedBoolean, type Arm, type ChainBuilders } from "./dynamic-value-chains.js";
import {
  MEMBER_ACCESS_ARM,
  holdsFamily,
  isKernelObject,
  type CarrierKind,
  type LegalizationProgram,
} from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER } from "./dynamic-value-types.js";
import { OWN_KEY_LISTS, type OwnKeyListContract } from "../runtime/contracts/manifest.js";

/** (#7486) The reasons of the run-time aborts below. */
const ROOT_OWN = "an operation that lists the keys of Object.prototype, of which the realm's root may lack some";
const FUNCTION_PROTOTYPE_OWN = "an own-property operation on Function.prototype with a key the realm's may lack";
const STRING_OBJECT_OWN = "an own-property operation on a String object with a key that may be an index";

/** The one property key of an own-property operation: its carrier `key`, and `known`, its constant, if any. */
export interface OwnPropertyKey {
  readonly key: IrValueId;
  readonly known: string | undefined;
}

/** The keys of an operation on many: it lists `"every"` one or the `"names"` alone, or defines `"any"` of them. */
type ManyOwnKeys = "every" | "names" | "any";

/**
 * An own-property query: HasOwnProperty of `object`'s ToObject with its key, requiring the enumerable attribute too
 * where `enumerable`.
 */
export interface OwnPropertyQuery extends OwnPropertyKey {
  readonly object: IrValueId;
  readonly enumerable: boolean;
}

/**
 * `object` where the once-evaluated `value` holds an object the kernel serves, emitted once for objects and functions,
 * else `other` with its kind.
 */
export const byKernelObject =
  (b: ChainBuilders, instr: IrInstr) =>
  (value: IrValueId, object: Arm, other: (kind: CarrierKind, r: IrValueId) => IrInstr[], r: IrValueId): IrInstr[] =>
    b.splitKinds(
      instr,
      value,
      isKernelObject,
      object,
      (others) => (s) => b.kindChain(instr, value, s, other, others, CARRIER),
      r,
      CARRIER,
    );

/**
 * The answer of `query` where its object holds `kind`, never `undefined` or `null` (the caller's ToObject threw), as a
 * boxed Boolean: an ordinary object's, a function's or (#7350 B3c) a String object's own properties are the kernel's
 * (behind {@link unlessUnheldOwnKey}); a number's, a Boolean's or (#7732) a BigInt's wrapper owns none; a string owns
 * its indices and its `length` ({@link stringOwnsKey}).
 */
export const ownPropertyOfKind =
  (b: ChainBuilders, instr: IrInstr, program: LegalizationProgram, query: OwnPropertyQuery) =>
  (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    const { object, key, enumerable } = query;
    switch (MEMBER_ACCESS_ARM[kind]) {
      case "object":
      case "function": {
        const own: Arm = (s) =>
          boxedBoolean(b, instr, (t) => b.selectorCall("js.object.has-own", [object, key], Number(enumerable), t), s);
        return unlessUnheldOwnKey(b, instr, program, object, query, own)(r);
      }
      default:
        return kind !== "string"
          ? boxedBoolean(b, instr, (t) => [booleanConst(false, t)], r)
          : stringOwnsKey(b, instr, query, r);
    }
  };

/**
 * The built-ins a realm may hold without some of their own keys, `unheld` those it lacks even where the program asks for
 * one, `refuses` the operations on many keys that stop at it: (#7574) the root, short only in a list (#9574), and
 * (#7557) Function.prototype, (#9735) whose list of names the kernel itself refuses where its row is partial. A program
 * obtains one only where it holds one of `families`: (#8523) what reads a prototype off a value holds the Object family.
 */
const PARTIAL_PROTOTYPES: readonly {
  readonly id: string;
  readonly families: readonly RealmFamily[];
  readonly unheld: ReadonlySet<string>;
  readonly refuses: readonly ManyOwnKeys[];
  readonly reason: string;
}[] = [
  {
    id: OBJECT_PROTOTYPE_ID,
    families: ["object"],
    unheld: new Set(),
    refuses: ["every", "names"],
    reason: ROOT_OWN,
  },
  {
    id: FUNCTION_PROTOTYPE_ID,
    families: ["function", "object"],
    unheld: FUNCTION_PROTOTYPE_UNHELD_KEYS,
    refuses: ["every", "any"],
    reason: FUNCTION_PROTOTYPE_OWN,
  },
];

/**
 * An own-property operation on `object` that the realm could answer "absent" for a property it lacks is the run-time
 * abort; `then` otherwise: where `object` is one of {@link PARTIAL_PROTOTYPES} and lacks the property `property`
 * (`js.object.unheld`, the realm's own answer), or where it is on many of its keys.
 * A constant key the realm holds needs no test. (#8547) A program that lists own keys may hold a well-known symbol's
 * property too: there only one `object` does not store aborts. (#8589) A computed key that may be a Symbol names the
 * values the source's read of their key holds (`readSpelledValues`).
 */
export function unlessUnheldOwnKey(
  b: ChainBuilders,
  instr: IrInstr,
  program: LegalizationProgram,
  object: IrValueId,
  property: OwnPropertyKey | ManyOwnKeys,
  then: Arm,
): Arm {
  const one = typeof property === "string" ? undefined : property;
  const known = one?.known;
  const partial = PARTIAL_PROTOTYPES.filter(
    ({ families, unheld, refuses }) =>
      families.some((family) => holdsFamily(program, family)) &&
      (one === undefined
        ? refuses.some((keys) => keys === property)
        : known === undefined
          ? unheld.size > 0
          : unheld.has(known)),
  ).map(({ id, reason }) => () => {
    const owner = identityTest(b, instr, id, object, (r) => b.abort(instr, reason, r));
    return one === undefined ? owner : whereUnheld(b, owner, object, one.key);
  });
  const computed = known === undefined ? one?.key : undefined;
  const symbols = computed === undefined ? [] : unheldSymbolKeyTests(b, instr, program, object, computed);
  const supported =
    one === undefined || symbols.length === 0 || !program.objects.listsOwnKeys
      ? builtinMethodChain(b, symbols, then, CARRIER)
      : unlessStored(b, object, one.key, symbols, then);
  const guarded = builtinMethodChain(b, partial, supported, CARRIER);
  return computed !== undefined && b.kinds.kindsOf(computed).includes("symbol")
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
 * `owner`'s test of the prototype `object`, where the realm left out its property `key` too (asked only there). No
 * prototype owns one of V8's error keys.
 */
function whereUnheld(b: ChainBuilders, owner: BuiltinMethodTest, object: IrValueId, key: IrValueId): BuiltinMethodTest {
  const cond = b.fresh();
  const unheld: Arm = (r) => b.selectorCall("js.object.unheld", [object, key], UNHELD_ACCESS.own, r);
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
 * (#7561) The run-time abort of an operation that reads stored own properties alone (a map of definitions, (#7560) a
 * read of its elements as an array-like) where `object` is a String object that owns the virtual index `property`, or
 * any where the operation has no one key; `then` otherwise, and wherever no String object can exist. A constant key that
 * is no index needs no test. (#8399) `indexed`: the answer in the abort's place, where an index property settles it (a
 * properties map's) or (#9295) has steps of its own (a define's). An own-key list is no such operation.
 */
export function unlessStringObject(
  b: ChainBuilders,
  instr: IrInstr,
  program: LegalizationProgram,
  object: IrValueId,
  property: OwnPropertyKey | undefined,
  then: Arm,
  indexed: Arm = (r) => b.abort(instr, STRING_OBJECT_OWN, r),
): Arm {
  const known = property?.known;
  if (!program.objects.mayHoldStringObjects || (known !== undefined && !isArrayIndexKey(known))) return then;
  // Only a non-empty string has index properties (String.prototype's is "").
  return (r) => {
    const owns = b.fresh();
    return [
      ...(property === undefined
        ? stringObjectHasIndices(b, instr, object, owns)
        : stringObjectOwnsIndex(b, instr, object, property.key, owns)),
      b.branch(owns, indexed, then, r, CARRIER),
    ];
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
    : unlessUnheldOwnKey(b, instr, program, object, keys === "strings" ? "names" : "every", list);
}
