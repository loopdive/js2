// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7670) The `Object` statics that take one argument and ask about, or change, it as a whole: the three integrity
 * mutators and their three tests, the two own-key lists and `getPrototypeOf`. One row each ({@link
 * WHOLE_OBJECT_STATICS}): the realm contract that answers an object (`object-integrity-bodies.ts`) with its selector,
 * and what the static adds to it. One arm ({@link dynamicWholeObjectStatic}) writes them all.
 *
 * A non-object argument follows ES2015+ (what node and the current test262 files do, not ES5's TypeError): a mutator
 * returns it (§20.1.2.6, .19, .21), it is not extensible, and is sealed and frozen (§20.1.2.14-16); the key lists and
 * `getPrototypeOf` take ToObject of it (§20.1.2.10, .12, .18), a TypeError for `undefined` and `null`.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { NativeObjectStatic } from "../../runtime/contracts/native-realm-catalog.js";
import {
  INTEGRITY_LEVEL,
  OWN_KEYS,
  REALM_BRAND,
  functionOwnKeyGap,
  type RealmFamily,
} from "./builtin-prototype-keys.js";
import { unlessUnheldOwnKey } from "./own-property-guards.js";
import { realmCall, typeErrorThen } from "./dynamic-realm-calls.js";
import { booleanConst, type ChainBuilders } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, F64, carried } from "./dynamic-value-types.js";
import { MEMBER_ACCESS_ARM, holdsFamily, type CarrierKind, type LegalizationProgram } from "./dynamic-value-kinds.js";

type Arm = (result: IrValueId) => IrInstr[];
interface WholeObjectStatic {
  readonly contract:
    | "js.object.set-integrity"
    | "js.object.test-integrity"
    | "js.object.own-keys"
    | "js.object.prototype-of";
  /** The contract's last argument (`INTEGRITY_LEVEL`, `OWN_KEYS`), where it takes one. */
  readonly selector?: number;
  /** `isExtensible` answers the opposite of its level's test. */
  readonly negated?: true;
  /** What the realm lacks to answer a function object: the reason of its run-time abort. */
  readonly functionGap?: string;
  /** The realm family whose objects the static hands the program: the arrays it makes, the root it reaches. */
  readonly brings?: RealmFamily;
}

const WHOLE_OBJECT_STATICS = {
  preventExtensions: { contract: "js.object.set-integrity", selector: INTEGRITY_LEVEL.extensible },
  seal: { contract: "js.object.set-integrity", selector: INTEGRITY_LEVEL.sealed },
  freeze: { contract: "js.object.set-integrity", selector: INTEGRITY_LEVEL.frozen },
  isExtensible: { contract: "js.object.test-integrity", selector: INTEGRITY_LEVEL.extensible, negated: true },
  isSealed: { contract: "js.object.test-integrity", selector: INTEGRITY_LEVEL.sealed },
  isFrozen: { contract: "js.object.test-integrity", selector: INTEGRITY_LEVEL.frozen },
  keys: { contract: "js.object.own-keys", selector: OWN_KEYS.enumerable, brings: "array" },
  getOwnPropertyNames: {
    contract: "js.object.own-keys",
    selector: OWN_KEYS.all,
    functionGap: functionOwnKeyGap("arguments"),
    brings: "array",
  },
  getPrototypeOf: {
    contract: "js.object.prototype-of",
    functionGap: "Function.prototype as a value",
    brings: "object",
  },
} as const satisfies Readonly<Partial<Record<NativeObjectStatic, WholeObjectStatic>>>;
type WholeObjectStaticName = keyof typeof WHOLE_OBJECT_STATICS;

/** Whether `Object.<name>` is one of these statics. */
export const isWholeObjectStatic = (name: string): name is WholeObjectStaticName =>
  Object.hasOwn(WHOLE_OBJECT_STATICS, name);

/** The realm family a program that may call `Object.<name>` may hold a member of through it. */
export const objectStaticFamily = (name: string): RealmFamily | undefined =>
  isWholeObjectStatic(name) ? (WHOLE_OBJECT_STATICS[name] as WholeObjectStatic).brings : undefined;

/** Whether the contract's answer reads every own property of its object (a key list, a level beyond extensibility). */
const readsEveryOwnKey = ({ contract, selector }: WholeObjectStatic): boolean =>
  contract === "js.object.own-keys" ||
  (contract !== "js.object.prototype-of" && selector !== INTEGRITY_LEVEL.extensible);

/** Whether the answer depends on the own properties that are not enumerable: every name, a level's test. */
const countsHiddenKeys = ({ contract, selector }: WholeObjectStatic): boolean =>
  contract === "js.object.test-integrity"
    ? selector !== INTEGRITY_LEVEL.extensible
    : contract === "js.object.own-keys" && selector === OWN_KEYS.all;

/**
 * `then`, but the run-time abort where the object `value` is an error: V8 gives every error an own `stack` the
 * specification does not, so the realm's answer and node's differ (`V8_ERROR_KEYS` refuses its read alike).
 */
function unlessError(b: ChainBuilders, instr: IrInstr, name: string, value: IrValueId, then: Arm): Arm {
  return (r) => {
    const error = b.fresh();
    return [
      ...b.selectorCall("js.object.has-brand", [value], REALM_BRAND.error, error),
      b.branch(
        error,
        (s) => b.abort(instr, `Object.${name} of an error: V8's own stack property`, s),
        then,
        r,
        CARRIER,
      ),
    ];
  };
}

/**
 * `Object.<name>(value)` into `result`. An ordinary or function object is the realm's; where the answer reads every
 * own property, an object the realm holds in part (the root, a String object's indices) is the run-time abort
 * (`unlessUnheldOwnKey`).
 */
export function dynamicWholeObjectStatic(
  b: ChainBuilders,
  program: LegalizationProgram,
  instr: IrInstr,
  name: WholeObjectStaticName,
  value: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const row: WholeObjectStatic = WHOLE_OBJECT_STATICS[name];
  const { contract, selector, negated = false } = row;
  const call = (r: IrValueId | null): IrInstr[] =>
    selector === undefined ? [realmCall(contract, [value], r)] : b.selectorCall(contract, [value], selector, r);
  const boxed = (test: Arm, r: IrValueId): IrInstr[] => {
    const answer = b.fresh();
    return [...test(answer), b.intrinsic(instr, "js.boolean.box", [answer], r)];
  };
  const emptyArray: Arm = (r) => {
    const length = b.fresh();
    return [
      { kind: "const", value: { kind: "f64", value: 0 }, result: length, resultType: F64 },
      realmCall("js.object.create-array", [length], r),
    ];
  };
  /** ToObject of a value that is no object: the TypeError for `undefined` and `null`, else `wrapper`'s answer. */
  const toObject =
    (wrapper: (kind: CarrierKind) => Arm) =>
    (kind: CarrierKind): Arm =>
      MEMBER_ACCESS_ARM[kind] === "type-error"
        ? (r) =>
            typeErrorThen(
              { ...b, carrier: CARRIER },
              "Cannot convert undefined or null to object",
              b.intrinsic(instr, "js.value.undefined", [], r),
            )
        : wrapper(kind);
  // What each contract answers an object, and a value that is none (`kind`).
  const answers: Readonly<Record<WholeObjectStatic["contract"], readonly [Arm, (kind: CarrierKind) => Arm]>> = {
    "js.object.set-integrity": [(r) => [...call(null), carried(value, r)], () => (r) => [carried(value, r)]],
    "js.object.test-integrity": [
      (r) =>
        boxed((answer) => {
          const test = b.fresh();
          return negated
            ? [...call(test), { kind: "unary", op: "i32.eqz", rand: test, result: answer, resultType: BOOLEAN }]
            : call(answer);
        }, r),
      () => (r) => boxed((answer) => [booleanConst(!negated, answer)], r),
    ],
    "js.object.own-keys": [
      call,
      toObject((kind) =>
        kind === "string"
          ? (r) => b.abort(instr, `Object.${name} of a string: needs the String object's own properties`, r)
          : emptyArray,
      ),
    ],
    "js.object.prototype-of": [
      call,
      toObject(() => (r) => b.abort(instr, `Object.${name} of a primitive: needs its wrapper's prototype`, r)),
    ],
  };
  const [object, other] = answers[contract];
  const held = readsEveryOwnKey(row) ? unlessUnheldOwnKey(b, instr, program, value, undefined, object) : object;
  const ordinary =
    holdsFamily(program, "error") && countsHiddenKeys(row) ? unlessError(b, instr, name, value, held) : held;
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    switch (MEMBER_ACCESS_ARM[kind]) {
      case "object":
        return ordinary(r);
      case "function":
        return row.functionGap === undefined
          ? held(r)
          : b.abort(instr, `Object.${name} of a function: needs ${row.functionGap}`, r);
      default:
        return other(kind)(r);
    }
  };
  return b.kindChain(instr, value, result, arm, b.kinds.kindsOf(value), CARRIER);
}
