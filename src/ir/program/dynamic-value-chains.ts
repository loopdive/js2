// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 D1, Str2, Str2-c, O2, O2b, M2) The instruction builders of the dynamic-value legalization
 * (`dynamic-value-legalization.ts`): the kinds a value is proven to hold, the per-kind chains over the carrier, the
 * conversions (ToString, ToNumber). The pass decides which operation to rewrite; these build its replacement.
 */
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { INTRINSIC_SIGNATURE_VERSION, INTRINSIC_DEFINITIONS, type IntrinsicId } from "../core/intrinsics.js";
import { calledIntrinsic } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrInstrCall, IrInstrIntrinsic, IrInstrUnary, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { BufferWriter } from "../packed/buffer-writer.js";
import { replaceInstruction } from "../packed/edits.js";
import type { PackedFunction } from "../packed/packed-function.js";
import { onPacked, readingOf } from "../packed/reading.js";
import {
  mapPreparedValues,
  preparedCarrier,
  preparedTagProbe,
  rewriteByPath,
  type KnownKinds,
  type PreparedPath,
  type PreparedValues,
} from "./prepared-value-flow.js";
import { PREPARED_NUMBER_TO_STRING } from "./number-to-string-target.js";
import { ordinaryToPrimitive, type ToPrimitiveBuilders } from "./ordinary-to-primitive.js";
import {
  NUMBER_FALLBACK_HELPER,
  STRING_FALLBACK_HELPER,
  askedHint,
  toPrimitiveHelper,
  toPrimitiveVariant,
  toPrimitiveVariantOfHelper,
  type ToPrimitiveHint,
  type ToPrimitiveVariant,
} from "./to-primitive-variants.js";
import { DISPOSABLE_STACK_FAMILIES } from "../../shared/contracts/disposable-stacks.js";
import { sharedCall } from "./shared-function-family.js";
import { objectRoot, plainError, realmCall, typeErrorThen, whereInherits } from "./dynamic-realm-calls.js";
import {
  BOOLEAN,
  CARRIER,
  F64,
  I32,
  STRING,
  booleanConst,
  booleanOf,
  carried,
  i32Const,
  numberConst,
  statementIf,
} from "./dynamic-value-types.js";
import type { OrdinaryObjectRuntimeFeature } from "../runtime/contracts/manifest.js";
import { DATE_PROTOTYPE_ID } from "../../runtime/contracts/native-realm-catalog.js";
import { realmIntrinsicSelector } from "./builtin-prototype-keys.js";
import { conversionMethodTests, functionMethodTest, tagAnswer } from "./dynamic-builtin-methods.js";
import { functionToString } from "./dynamic-function-methods.js";
import { functionSourceText } from "./dynamic-function-operations.js";
import { sharedObjectOperation } from "./dynamic-object-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { methodHolder } from "./sealed-method-holder.js";
import { BIGINT_TO_NUMBER, bigintText } from "./dynamic-bigint.js";
import { SYMBOL_CONVERSION, exoticToPrimitive } from "./dynamic-symbol.js";
import {
  ADD_ROLE,
  IS_OBJECT,
  KIND_TEST,
  TO_NUMBER_ARM,
  TO_STRING_ARM,
  TYPEOF_NAME,
  holdsFamily,
  holdsRealmObject,
  isOrdinaryObject,
  objectKinds,
  isSymbolKind,
  type CarrierKind,
  type LegalizationProgram,
} from "./dynamic-value-kinds.js";

export { knownKinds, type KnownKinds } from "./prepared-value-flow.js";
export { BOOLEAN, CARRIER, I32, booleanConst, carried, i32Const } from "./dynamic-value-types.js";
/** Whether any of `tests` (at least one) holds, into the Boolean `result`. */
export const anyOf = (b: Pick<ChainBuilders, "fresh">, tests: readonly Arm[]): Arm =>
  tests.reduce((any, next) => (r) => {
    const [before, last] = [b.fresh(), b.fresh()];
    return [...any(before), ...next(last), booleanOf("i32.or", before, last, r)];
  });

/** The realm Boolean `test` leaves, boxed into the carrier `result`. */
export function boxedBoolean(
  b: Pick<ChainBuilders, "fresh" | "intrinsic">,
  instr: IrInstr,
  test: (value: IrValueId) => IrInstr[],
  result: IrValueId,
): IrInstr[] {
  const value = b.fresh();
  return [...test(value), b.intrinsic(instr, "js.boolean.box", [value], result)];
}

export const TEST_RESULT: IrType = INTRINSIC_DEFINITIONS["js.value.is_string"].signature.result;

/** The instructions that test a value for an `i32` code, and the Boolean they answer. */
export type CodeTest = (code: number) => { readonly instrs: IrInstr[]; readonly is: IrValueId };

/** `arm` of the case whose code `test` holds, each case's arm guarded by its code; the last one unguarded. */
export function byCode<K>(
  cases: readonly (readonly [K, number])[],
  test: CodeTest,
  arm: (key: K) => IrInstr[],
): IrInstr[] {
  const [last, ...rest] = [...cases].reverse();
  return rest.reduce<IrInstr[]>((otherwise, [key, code]) => {
    const { instrs, is } = test(code);
    return [...instrs, statementIf(is, arm(key), otherwise)];
  }, arm(last![0]));
}

/** What changes a function after its tests are folded, as far as `values` of it before that say. */
type FinishFolding = (values: PreparedValues) => ((packed: PackedFunction) => boolean) | undefined;

/** Without a test there is no use for the whole program's kind graph. Include tests inside branches and loops. */
function hasKindTest(fn: IrFunction): boolean {
  const packed = readingOf(fn);
  return packed.someRow((row) => {
    const instr = packed.sources[row]!;
    if (instr.kind === "call") {
      const symbol = calledIntrinsic(instr);
      return symbol === "js.object.is-ordinary-carrier" || symbol === "js.object.try-read-own-data";
    }
    return (
      preparedTagProbe(instr) !== undefined ||
      (instr.kind === "intrinsic" && (instr.id === "js.value.strict_eq" || instr.id === "js.value.to_boolean"))
    );
  });
}

/** Compute return and SSA facts together on the whole legalized Prepared IR.
 * A nominal unit reference is an exact call; a prototype method name or a
 * dispatcher operand is a prediction and grants no return fact. */
export const specializePreparedKindTests = (
  functions: readonly IrFunction[],
  unboxBoolean: boolean,
  finish?: FinishFolding,
): readonly IrFunction[] => {
  if (!finish && !functions.some(hasKindTest)) return functions;
  return mapPreparedValues(functions, (values) => {
    const finishing = finish?.(values);
    return onPacked(values.fn, (packed) => {
      const folded = rewriteByPath(values, packed, (instr, scope, out) =>
        foldKindTest(values, packed, instr, scope, unboxBoolean, out),
      );
      return finishing?.(packed) || folded;
    });
  });
};

/** Replaces the kind test, the truth test or the realm's question at `instr` by its answer, where that is known. */
function foldKindTest(
  values: PreparedValues,
  packed: PackedFunction,
  instr: number,
  scope: PreparedPath,
  unboxBoolean: boolean,
  out: BufferWriter,
): boolean {
  const test = packed.sources[instr]!;
  if (test.kind === "call") return foldObjectQuestion(packed, instr, test, scope, out);
  if (test.kind !== "intrinsic" && test.kind !== "unary") return false;
  const answer = testAnswer(values, test, scope);
  if (answer === undefined || (answer === "payload" && !unboxBoolean)) return false;
  const { result, resultType } = test;
  if (answer !== "payload") {
    const value = { kind: "i32", value: Number(answer) } as const;
    replaceInstruction(packed, instr, { kind: "const", value, result, resultType });
    out.add(instr);
    return true;
  }
  const [payload, inverted] = [packed.newValue() as IrValueId, packed.newValue() as IrValueId];
  out.push({ ...test, id: "js.boolean.unbox", result: payload, resultType: BOOLEAN } as IrInstr);
  for (const [rand, into, type] of [
    [payload, inverted, I32],
    [inverted, result, resultType],
  ] as const)
    out.push({ kind: "unary", op: "i32.eqz", rand, result: into, resultType: type });
  return true;
}

/** The kinds that the tests of a value tell apart from all that the realm makes. */
const PLAIN_PRIMITIVES: ReadonlySet<CarrierKind> = new Set(["number", "boolean", "string", "undefined", "null"]);

/**
 * Replaces the realm's question at `instr`, which only an object answers otherwise, by its answer about a primitive.
 * The tests of what it answers are folded when the function is looked at again.
 */
function foldObjectQuestion(
  packed: PackedFunction,
  instr: number,
  call: IrInstrCall,
  scope: PreparedPath,
  out: BufferWriter,
): boolean {
  const asked = calledIntrinsic(call);
  const [value, key] = call.args as readonly [IrValueId, IrValueId?];
  const { result, resultType } = call;
  const isPrimitive = () => scope.kindsOf(value).every((kind) => PLAIN_PRIMITIVES.has(kind));
  if (asked === "js.object.is-ordinary-carrier") {
    if (!isPrimitive()) return false;
    replaceInstruction(packed, instr, booleanConst(false, result!));
  } else if (asked === "js.object.try-read-own-data") {
    if (!isPrimitive() && scope.kindsOf(key!).includes("string")) return false;
    replaceInstruction(packed, instr, { kind: "const", value: { kind: "null", ty: resultType! }, result, resultType });
  } else return false;
  out.add(instr);
  return true;
}

/** What `test` answers on the way of `scope`, or that it is the payload of the boolean it asks for. */
function testAnswer(
  { types, boundsOf }: PreparedValues,
  test: IrInstrIntrinsic | IrInstrUnary,
  scope: PreparedPath,
): boolean | "payload" | undefined {
  const probe = preparedTagProbe(test);
  if (probe && preparedCarrier(types.get(probe.value))) {
    const held = scope.kindsOf(probe.value);
    if (!held.includes(probe.tag)) return false;
    return held.length === 1 ? true : undefined;
  }
  if (test.kind !== "intrinsic" || test.provider) return undefined;
  if (test.id === "js.value.strict_eq" && test.args.length === 2)
    return scope.strictEqual(test.args[0]!, test.args[1]!);
  if (test.id !== "js.value.to_boolean" || test.args.length !== 1) return undefined;
  const value = test.args[0]!;
  if (!preparedCarrier(types.get(value))) return undefined;
  const truth = scope.truthOf(value);
  if (truth !== undefined) return truth;
  const held = scope.kindsOf(value);
  if (held.every((kind) => kind === "undefined" || kind === "null")) return false;
  if (held.length !== 1) return undefined;
  switch (held[0]) {
    case "function":
      return true;
    case "boolean":
      return "payload";
    case "string":
    case "number": {
      const bounds = boundsOf(value);
      if (bounds?.min === 0 && bounds.max === 0) return false;
      return bounds && (bounds.min > 0 || bounds.max < 0) ? true : undefined;
    }
  }
}

/** One arm of a chain or a branch: its instructions, answering into `result`. */
export type Arm = (result: IrValueId) => IrInstr[];

/** (#7486) What a run-time abort site does: trap with its program-wide id, or (#9021) throw an Error with this message. */
export type AbortAnswer = number | string;

/** The answer of the abort site with `reason`, where the build records its sites. */
export type AbortSite = (reason: string, shared?: boolean) => AbortAnswer | undefined;

/**
 * The instruction builders of one function's legalization: fresh values after the function's own, intrinsic calls,
 * kind tests, and the per-kind chains (`kindChain`) that ToString, `typeof`, `+` and (#7354 O4, O3) member access
 * share.
 */
export function chainBuilders(
  fn: IrFunction,
  allocations: AllocSiteRegistry,
  kinds: KnownKinds,
  admitted: readonly CarrierKind[],
  abortSite: AbortSite,
) {
  let valueCount = fn.valueCount;
  const intrinsic = (instr: IrInstr, id: IntrinsicId, args: readonly IrValueId[], result = instr.result): IrInstr => ({
    kind: "intrinsic",
    id,
    version: INTRINSIC_SIGNATURE_VERSION,
    args,
    result,
    resultType: INTRINSIC_DEFINITIONS[id].signature.result,
    ...(instr.site === undefined ? {} : { site: instr.site }),
  });
  const fresh = (): IrValueId => valueCount++ as IrValueId;
  /**
   * The tests or-ed left to right, each answering into its own value; the disjunction answers into `result`, or into
   * a fresh value when none is given (`cond`).
   */
  const disjunction = (
    tests: readonly Arm[],
    result?: IrValueId,
  ): { readonly instrs: IrInstr[]; readonly cond: IrValueId } => {
    if (tests.length === 1) {
      const cond = result ?? fresh();
      return { instrs: tests[0]!(cond), cond };
    }
    const answers = tests.map((test) => {
      const cond = fresh();
      return { cond, instrs: test(cond) };
    });
    const instrs = answers.flatMap((answer) => answer.instrs);
    let cond = answers[0]!.cond;
    answers.slice(1).forEach((answer, index) => {
      const either = index === answers.length - 2 && result !== undefined ? result : fresh();
      instrs.push({
        kind: "binary",
        op: "i32.or",
        lhs: cond,
        rhs: answer.cond,
        result: either,
        resultType: TEST_RESULT,
      });
      cond = either;
    });
    return { instrs, cond };
  };
  /** (#7354 O2) Whether `value` is one of `kinds`: their tests, or-ed into `result`. */
  const anyKind = (instr: IrInstr, of: readonly CarrierKind[], value: IrValueId, result: IrValueId): IrInstr[] =>
    disjunction(
      of.map((kind) => (r: IrValueId) => kindTest(instr, kind, value, r, TEST_RESULT)),
      result,
    ).instrs;
  /**
   * The kind's test into `result`; (#7354 O2) an object is none of the other admitted kinds. (#9722) An object with a
   * link that stays its own holder (`prototype-chain-links.ts`) is on the proxy's carrier: below its proxies
   * (`proxyBase`), where no proxy is left, it is an object.
   */
  const kindTest = (
    instr: IrInstr,
    kind: CarrierKind,
    value: IrValueId,
    result: IrValueId,
    resultType = instr.resultType,
  ): IrInstr[] => {
    const test = KIND_TEST[kind];
    if (test === "complement") {
      const other = fresh();
      const mayBeProxy = kinds.kindsOf(value).includes("proxy");
      const others = admitted.filter(
        (candidate) => KIND_TEST[candidate] !== "complement" && (candidate !== "proxy" || mayBeProxy),
      );
      return [
        ...anyKind(instr, others, value, other),
        { kind: "unary", op: "i32.eqz", rand: other, result, resultType },
      ];
    }
    if (typeof test === "object") return [realmCall(test.realm, [value], result)];
    return [
      test === "ref.is_null"
        ? { kind: "unary", op: "ref.is_null", rand: value, result, resultType }
        : intrinsic(instr, test, [value], result),
    ];
  };
  /**
   * (#7354 C2) Whether the once-evaluated `value` is one of `of`, into a fresh value: the kind tests of those `value`
   * may hold, or constant where it may hold all of them or none (`known`).
   */
  const holds = (instr: IrInstr, value: IrValueId, of: readonly CarrierKind[]) => {
    const held = kinds.kindsOf(value);
    const cond = fresh();
    const tested = held.filter((kind) => of.includes(kind));
    const known = tested.length === held.length ? true : tested.length === 0 ? false : undefined;
    const instrs = known === undefined ? anyKind(instr, tested, value, cond) : [booleanConst(known, cond)];
    return { instrs, cond, known };
  };
  /** (#8602) IsCallable(`value`): a function value, or a proxy whose innermost target is one. */
  const callable = (instr: IrInstr, value: IrValueId): ReturnType<typeof holds> => {
    if (!kinds.kindsOf(value).includes("proxy")) return holds(instr, value, ["function"]);
    const cond = fresh();
    return { instrs: [realmCall("js.object.proxy-callable", [value], cond)], cond, known: undefined };
  };
  const text = (value: string, result: IrValueId, message?: true): IrInstr => ({
    kind: "string.const",
    value,
    ...(message && { message }),
    result,
    resultType: STRING,
    alloc: allocations.fresh("string", STRING),
  });
  const branch = (cond: IrValueId, then: Arm, else_: Arm, result: IrValueId, resultType: IrType = STRING): IrInstr => {
    const thenValue = fresh();
    const elseValue = fresh();
    return {
      kind: "if",
      cond,
      then: then(thenValue),
      thenValue,
      else: else_(elseValue),
      elseValue,
      result,
      resultType,
    };
  };
  /** The concatenation of two native strings into `result`. */
  const concat = (lhs: IrValueId, rhs: IrValueId, result: IrValueId): IrInstr => ({
    kind: "string.concat",
    lhs,
    rhs,
    result,
    resultType: STRING,
    alloc: allocations.fresh("string", STRING),
    concatMode: "immutable",
  });
  /** The native string `before + value + after` (`value` a native string) into `result`: an error's message. */
  const framed = (before: string, value: IrValueId, after: string, result: IrValueId): IrInstr[] => {
    const [open, named, close] = [fresh(), fresh(), fresh()];
    return [text(before, open), concat(open, value, named), text(after, close), concat(named, close, result)];
  };
  /**
   * (#7354 C2) The run-time abort into `result`, a string. (#7486) Where the build records its sites, the abort names
   * its site's id (`js.value.unsupported_at`), so a trap there maps to `reason`; (#7732) `shared`: the program's one
   * site with `reason`. (#9021) Or the throw of an Error; the string then only completes the arm.
   */
  const abortText = (instr: IrInstr, reason: string, result: IrValueId, shared = false): IrInstr[] => {
    const site = abortSite(reason, shared);
    if (site === undefined) return [intrinsic(instr, "js.value.unsupported", [], result)];
    if (typeof site === "string") return [...plainError({ carrier: CARRIER, fresh, text }, site), text("", result)];
    const id = fresh();
    return [i32Const(site, id), intrinsic(instr, "js.value.unsupported_at", [id], result)];
  };
  /**
   * (#7354 C2) The run-time abort as a carrier answer into `result`: its text is the answer, as an intrinsic is pure and
   * an abort whose result nothing used would be dropped as dead code.
   */
  const abort = (instr: IrInstr, reason: string, result: IrValueId, shared = false): IrInstr[] => {
    const text = fresh();
    return [...abortText(instr, reason, text, shared), carried(text, result)];
  };
  /** The realm's `feature` on `args` and, last, the constant `selector`, into `result`. */
  const selectorCall = (
    feature: OrdinaryObjectRuntimeFeature,
    args: readonly IrValueId[],
    selector: number,
    result: IrValueId | null,
  ): IrInstr[] => {
    const value = fresh();
    return [i32Const(selector, value), realmCall(feature, [...args, value], result)];
  };
  /**
   * (#7354 P1, G1) The realm's value `id` (`NATIVE_VALUE_INTRINSICS`) into `result`: a built-in function object, or
   * (#7609) the global object.
   */
  const realmIntrinsic = (id: string, result: IrValueId): IrInstr[] =>
    selectorCall("js.object.intrinsic", [], realmIntrinsicSelector(id), result);
  /**
   * (#8039) An answer of `resultType` no code reads, into `result`: after a thrown error or a run-time abort. A
   * carrier's is `undefined`.
   */
  const unreadAnswer = (instr: IrInstr, result: IrValueId, resultType: IrType): IrInstr => {
    if (resultType === CARRIER) return intrinsic(instr, "js.value.undefined", [], result);
    if (resultType === BOOLEAN) return booleanConst(false, result);
    return resultType.kind === "val" && resultType.val.kind === "f64" ? numberConst(0, result) : i32Const(0, result);
  };
  /**
   * (#8039) {@link abort}, its unread answer of `resultType` into `result`. (#8415) A scalar one leaves the abort's own
   * answer unread, as a carrier: a generator's frame cannot hold the text.
   */
  const abortAs = (instr: IrInstr, reason: string, result: IrValueId, resultType: IrType): IrInstr[] => {
    if (resultType.kind === "string") return abortText(instr, reason, result);
    if (resultType.kind !== "val" || resultType.val.kind === "externref") return abort(instr, reason, result);
    return [...abort(instr, reason, fresh()), unreadAnswer(instr, result, resultType)];
  };
  /**
   * (#8039) The abort of an operation whose site does not answer a proxy: a site answers one only where it says so
   * (`answeringProxies`), so no IR site reads a proxy as the ordinary object it is not.
   */
  const proxyAbort = (instr: IrInstr, result: IrValueId, resultType: IrType): IrInstr[] =>
    abortAs(instr, `${instr.kind} of a Proxy`, result, resultType);
  /**
   * The per-kind chains: (#8039) a proxy's arm is the abort unless the site `answersProxies` (the builders'
   * `answeringProxies`).
   */
  const kindChains = (answersProxies: boolean) => {
    // A value per admitted kind of the once-evaluated `value`: a chain of tag tests in `KIND_ORDER`, the last kind
    // untested (the chain is total over the kinds), each arm answering into its own value.
    const kindChain = (
      instr: IrInstr,
      value: IrValueId,
      result: IrValueId,
      arm: (kind: CarrierKind, result: IrValueId) => IrInstr[],
      of: readonly CarrierKind[] = admitted,
      resultType: IrType = STRING,
    ): IrInstr[] => {
      const [kind, ...rest] = of;
      const armOf = (r: IrValueId) =>
        kind === "proxy" && !answersProxies ? proxyAbort(instr, r, resultType) : arm(kind!, r);
      if (rest.length === 0) return armOf(result);
      const cond = fresh();
      return [
        ...kindTest(instr, kind!, value, cond, TEST_RESULT),
        branch(cond, armOf, (r) => kindChain(instr, value, r, arm, rest, resultType), result, resultType),
      ];
    };
    /**
     * `inside` where the once-evaluated `value` (of `held`) is a kind `test` accepts, else `outside` over the kinds it
     * rejects: one test, or none where every kind falls on one side.
     */
    const splitKinds = (
      instr: IrInstr,
      value: IrValueId,
      test: (kind: CarrierKind) => boolean,
      inside: Arm,
      outside: (rejected: readonly CarrierKind[]) => Arm,
      result: IrValueId,
      resultType: IrType,
      held: readonly CarrierKind[] = kinds.kindsOf(value),
    ): IrInstr[] => {
      if (!answersProxies && held.includes("proxy")) {
        const [is, others] = [fresh(), held.filter((kind) => kind !== "proxy")];
        const split: Arm = (r) => splitKinds(instr, value, test, inside, outside, r, resultType, others);
        if (others.length === 0) return proxyAbort(instr, result, resultType);
        return [
          ...kindTest(instr, "proxy", value, is, TEST_RESULT),
          branch(is, (r) => proxyAbort(instr, r, resultType), split, result, resultType),
        ];
      }
      const accepted = held.filter(test);
      const rejected = held.filter((kind) => !test(kind));
      if (rejected.length === 0) return inside(result);
      if (accepted.length === 0) return outside(rejected)(result);
      const is = fresh();
      return [...anyKind(instr, accepted, value, is), branch(is, inside, outside(rejected), result, resultType)];
    };
    return { kindChain, splitKinds };
  };
  const { kindChain, splitKinds } = kindChains(false);
  const answeringProxies = kindChains(true);
  /** (#7354 Str2) `typeof value`'s answer string into `result`; the caller first follows proxies to their targets. */
  const typeofText = (instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] =>
    answeringProxies.kindChain(instr, value, result, (kind, r) => [text(TYPEOF_NAME[kind], r)], kinds.kindsOf(value));
  return {
    kinds,
    admitted,
    allocations,
    intrinsic,
    fresh,
    disjunction,
    anyKind,
    kindTest,
    holds,
    callable,
    splitKinds,
    text,
    branch,
    concat,
    framed,
    abortText,
    abortSite,
    abort,
    unreadAnswer,
    abortAs,
    selectorCall,
    realmIntrinsic,
    kindChain,
    answeringProxies,
    typeofText,
    valueCount: () => valueCount,
  };
}
export type ChainBuilders = ReturnType<typeof chainBuilders>;
/** Whether the once-evaluated `value` is an object (`holds`, of the admitted object kinds). */
export const holdsObject = (b: Pick<ChainBuilders, "holds" | "admitted">, instr: IrInstr, value: IrValueId) =>
  b.holds(instr, value, objectKinds(b.admitted));
/**
 * (#9718) The per-kind chain of an operation that answers a proxy and mostly gets an ordinary object, for which it asks
 * first.
 */
export function objectFirst(
  { answeringProxies: { kindChain }, fresh, branch }: ChainBuilders,
  instr: IrInstr,
  value: IrValueId,
  result: IrValueId,
  arm: (kind: CarrierKind, result: IrValueId) => IrInstr[],
  held: readonly CarrierKind[],
): IrInstr[] {
  const object = held.find(isOrdinaryObject);
  const others = held.filter((kind) => !isOrdinaryObject(kind));
  if (object === undefined || others.length < 2) return kindChain(instr, value, result, arm, held, CARRIER);
  const ordinary = fresh();
  return [
    realmCall("js.object.is-ordinary-carrier", [value], ordinary),
    branch(
      ordinary,
      (r) => arm(object, r),
      (r) => kindChain(instr, value, r, arm, others, CARRIER),
      result,
      CARRIER,
    ),
  ];
}
/** A conversion of the once-evaluated `value` into `result`, over the kinds it may hold (`held`). */
export type Conversion = (
  instr: IrInstr,
  value: IrValueId,
  result: IrValueId,
  held?: readonly CarrierKind[],
) => IrInstr[];

/** (#7486) The reasons of the conversions' run-time aborts. */
const BUILTIN_ONLY = "ToPrimitive of an object whose method is a built-in, in a program that creates no function value";
const SOURCE_TEXT = {
  string: "ToString of a function: its source text, which the closure does not carry",
  default: "+ of a function: its source text, which the closure does not carry",
  order: "ordering or ToBigInt of a function: its source text, which the closure does not carry",
} as const;
const FUNCTION_WITHOUT_TO_STRING =
  "ToPrimitive of a function whose chain lost Function.prototype's toString: Object.prototype's, which the realm lacks";
/** The families whose objects reach the root's `toString` with a tag of their prototype's. */
const TAGGED_FAMILIES = [
  "collection",
  "weakHolder",
  "buffer",
  "generator",
  "promise",
  ...DISPOSABLE_STACK_FAMILIES,
] as const;

/** Whether `object` is Date.prototype or inherits it: a Date does, unless its prototype was changed. */
const inheritsDatePrototype = (b: ChainBuilders, object: IrValueId, result: IrValueId): IrInstr[] => {
  const [prototype, isPrototype] = [b.fresh(), b.fresh()];
  return [
    ...b.realmIntrinsic(DATE_PROTOTYPE_ID, prototype),
    realmCall("js.object.same-value", [object, prototype], isPrototype),
    b.branch(
      isPrototype,
      (r) => [booleanConst(true, r)],
      (r) => [realmCall("js.object.inherits", [object, prototype], r)],
      result,
      BOOLEAN,
    ),
  ];
};

/**
 * The absent `toString` of an object where the realm's root holds none (`ToPrimitiveBuilders.rootToString`), in a
 * program whose objects may have another tag than "Object" or a chain that does not end at the root. (#7933, #7932,
 * #8040) A keyed collection's, a buffer's or a Promise's tag is its prototype's, (#8038) and a generator object's;
 * (#8848) an object of a program that holds Symbol may carry its own @@toStringTag.
 * (#8211) Where `Object.create` or `setPrototypeOf` may run, the object's links say at run time whether it has the
 * root's `toString`.
 */
function rootToString(
  builders: ChainBuilders,
  program: LegalizationProgram,
  errors: Parameters<typeof objectRoot>[0],
  instr: IrInstr,
): ToPrimitiveBuilders["rootToString"] {
  const { createsFromPrototype, setsPrototypeOf, deletes, argumentsObjects } = program.objects;
  const tag = (object: IrValueId) => tagAnswer(builders, program, instr, object, ["object"]);
  if (createsFromPrototype || setsPrototypeOf)
    return (object, absent) =>
      whereInherits(builders, object, (root) => objectRoot(errors, root), tag(object), absent, CARRIER);
  const tagged =
    deletes ||
    argumentsObjects ||
    builders.admitted.includes("symbol") ||
    holdsRealmObject(program) ||
    TAGGED_FAMILIES.some((family) => holdsFamily(program, family));
  return tagged ? tag : undefined;
}

/**
 * (#7354 Str2, O2b, F2) The conversions of the dynamic value: ToString (`stringOf`, one arm per kind the value may
 * hold, `TO_STRING_ARM`), ToNumber (`TO_NUMBER_ARM`) and `+`'s ToPrimitive (`primitiveOf`). The arm of an object and
 * of a function value is its OrdinaryToPrimitive (`ordinary-to-primitive.ts`), whose primitive each conversion
 * finishes in its own way. (#7777) A site calls the variant's helper symbol where the program shares the algorithm
 * (`LegalizationProgram.sharedToPrimitive`), whose function's body is `toPrimitiveBody`; else it writes that in place.
 */
export function conversionBuilders(
  builders: ChainBuilders,
  program: LegalizationProgram,
  statics: () => ObjectStaticBuilders,
) {
  const { kinds, admitted, intrinsic, fresh, anyKind, text, branch, answeringProxies } = builders;
  const { kindChain } = answeringProxies;
  const boxedNaN = (instr: IrInstr, result: IrValueId): IrInstr[] => {
    const nan = fresh();
    return [numberConst(NaN, nan), intrinsic(instr, "js.number.box", [nan], result)];
  };
  const rootHoldsMethods = holdsFamily(program, "object");
  const errors = { carrier: CARRIER, fresh, text };
  /** The kinds a conversion method's result answers with (§7.1.1.1 step 2.b.ii): every admitted one but objects. */
  const primitives = admitted.filter((kind) => !IS_OBJECT[kind]);
  /** The kinds an OrdinaryToPrimitive answers: without a callable kind no method runs, so only a built-in's text. */
  const answers: readonly CarrierKind[] = admitted.includes("function") ? primitives : ["string"];
  /** OrdinaryToPrimitive of `value` under `variant`, written out: the primitive, a carrier, into `result`. */
  const ordinaryPrimitive = (
    instr: IrInstr,
    value: IrValueId,
    variant: ToPrimitiveVariant,
    result: IrValueId,
    holder = value,
  ) => {
    const { hint } = variant;
    const unknownText: Arm = (r) => builders.abort(instr, SOURCE_TEXT[hint === "number" ? "default" : hint], r);
    // A function's own text is NaN to ToNumber; ToString and `+` need the text itself. A proxy's `this` may be no function.
    const sourceText: Arm = (r) => {
      if (variant.receiver === "proxy") return functionToString(statics(), { instr, receiver: value }, r);
      if (hint === "number") return boxedNaN(instr, r);
      return functionSourceText({ ...builders, program }, instr, value, unknownText)(r);
    };
    const b = {
      carrier: CARRIER,
      fresh,
      text,
      branch,
      isCallable: admitted.includes("function") ? (method: IrValueId) => builders.callable(instr, method) : undefined,
      isPrimitive: (v: IrValueId, r: IrValueId) => anyKind(instr, primitives, v, r),
      holder,
      get: (key: IrValueId, method: IrValueId) =>
        variant.receiver === "proxy"
          ? sharedObjectOperation("get", [value, key, value], method)
          : realmCall("js.object.get", [holder, key, value], method),
      // ToNumber reads the root's "[object Function]" as NaN too.
      functionWithoutToString: (r: IrValueId) =>
        hint === "number" ? boxedNaN(instr, r) : builders.abort(instr, FUNCTION_WITHOUT_TO_STRING, r),
      builtins: (name: string, method: IrValueId, object: IrValueId) => [
        // (#8338) Function.prototype.toString, which the realm holds wherever a conversion reads the key.
        ...(name === "toString" && variant.receiver !== "object"
          ? [() => functionMethodTest(statics(), instr, name, method, sourceText)]
          : []),
        ...conversionMethodTests(statics(), program, name, {
          instr,
          method,
          receiver: object,
          converting: variant.receiver,
        }),
      ],
      ...(program.objects.functions ? {} : { builtinOnly: (r: IrValueId) => builders.abort(instr, BUILTIN_ONLY, r) }),
      rootHoldsMethods,
      ...(rootHoldsMethods ? {} : { rootToString: rootToString(builders, program, errors, instr) }),
      // (#8903) Where a value may be a Symbol, the lookup of the method before this has answered (`toPrimitiveBody`).
      ...(holdsFamily(program, "date") && !admitted.includes("symbol")
        ? { inheritsDateHint: (object: IrValueId, r: IrValueId) => inheritsDatePrototype(builders, object, r) }
        : {}),
    };
    return ordinaryToPrimitive(b, value, variant, result);
  };
  /** ToPrimitive of `value` under `variant`, written out like {@link ordinaryPrimitive}. */
  const toPrimitiveBody = (instr: IrInstr, value: IrValueId, variant: ToPrimitiveVariant, result: IrValueId) => {
    const { instrs, holder } =
      variant.receiver === "object" ? methodHolder(builders, program, value) : { instrs: [], holder: value };
    const ordinary: Arm = (r) => ordinaryPrimitive(instr, value, variant, r, holder);
    // (#7934) §7.1.1 step 1.a: GetMethod(input, @@toPrimitive) first, where the program can name the key.
    const converted = admitted.includes("symbol")
      ? exoticToPrimitive(builders, program, instr, holder, askedHint(variant.hint), primitives, ordinary, result)
      : ordinary(result);
    return [...instrs, ...converted];
  };
  /** The primitive of `value` under `variant`, a carrier into `result`: the shared helper's call, or its body. */
  const toPrimitive = (instr: IrInstr, value: IrValueId, variant: ToPrimitiveVariant, result: IrValueId) => {
    if (!program.sharedToPrimitive) return toPrimitiveBody(instr, value, variant, result);
    return [sharedCall(instr, toPrimitiveHelper(variant), [value], result, CARRIER)];
  };
  const toStringArm = (instr: IrInstr, kind: CarrierKind, value: IrValueId, result: IrValueId): IrInstr[] => {
    switch (TO_STRING_ARM[kind]) {
      case "as-string":
        return [intrinsic(instr, "js.value.as_string", [value], result)];
      case "format": {
        const number = fresh();
        return [
          intrinsic(instr, "js.number.unbox", [value], number),
          { kind: "call", target: PREPARED_NUMBER_TO_STRING, args: [number], result, resultType: STRING },
        ];
      }
      case "boolean": {
        const flag = fresh();
        return [
          // ToBoolean of a Boolean is its payload; it needs no unbox policy.
          intrinsic(instr, "js.value.to_boolean", [value], flag),
          branch(
            flag,
            (r) => [text("true", r)],
            (r) => [text("false", r)],
            result,
          ),
        ];
      }
      case "name":
        return [text(kind, result)];
      case "bigint-format":
        return bigintText(builders, instr, value, result);
      case "type-error":
        return typeErrorThen(errors, SYMBOL_CONVERSION.string, text("", result));
      case "to-primitive": {
        const primitive = fresh();
        const variant = toPrimitiveVariant(kind, "string");
        return [...toPrimitive(instr, value, variant, primitive), ...stringOf(instr, primitive, result, answers)];
      }
    }
  };
  // A shared function per conversion holds the arms of every kind but the usual one. Where a value may be any object, a
  // site tests for the usual kind and calls that function for the rest.
  const sharesArms = (held: readonly CarrierKind[]): boolean =>
    program.sharedToPrimitive === true && admitted.includes("function") && held.includes("object");
  const without = (kind: CarrierKind, held: readonly CarrierKind[]) => held.filter((other) => other !== kind);
  /** `value` of `held` into `result`: `arm` for the kind `usual`, tested first, and `others` for the rest. */
  const usualFirst = (
    instr: IrInstr,
    value: IrValueId,
    result: IrValueId,
    held: readonly CarrierKind[],
    usual: { readonly kind: CarrierKind; readonly arm: Arm; readonly others: Arm; readonly type: IrType },
  ): IrInstr[] => {
    if (!held.includes(usual.kind)) return usual.others(result);
    const cond = fresh();
    return [...anyKind(instr, [usual.kind], value, cond), branch(cond, usual.arm, usual.others, result, usual.type)];
  };
  const stringArms: Conversion = (instr, value, result, held = kinds.kindsOf(value)) =>
    kindChain(instr, value, result, (kind, r) => toStringArm(instr, kind, value, r), held);
  // ToString of the once-evaluated `value`: only the arms of the kinds it may hold (`held`).
  const stringOf: Conversion = (instr, value, result, held = kinds.kindsOf(value)) =>
    sharesArms(held)
      ? usualFirst(instr, value, result, held, {
          kind: "string",
          arm: (r) => toStringArm(instr, "string", value, r),
          others: (r) => [sharedCall(instr, STRING_FALLBACK_HELPER, [value], r, STRING)],
          type: STRING,
        })
      : stringArms(instr, value, result, held);
  const unboxNumber = (instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] => [
    intrinsic(instr, "js.number.unbox", [value], result),
  ];
  // ToNumber of the once-evaluated `value`, which is no Number: the primitive unboxer, or an object's or a function's
  // ToPrimitive (any text a built-in method answers is read as a number).
  const numberArms = (instr: IrInstr, value: IrValueId, result: IrValueId, held: readonly CarrierKind[]): IrInstr[] => {
    const converted = held.filter((kind) => TO_NUMBER_ARM[kind] !== "unbox");
    const unbox: Arm = (r) => unboxNumber(instr, value, r);
    if (converted.length === 0) return unbox(result);
    const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
      const primitive = fresh();
      if (TO_NUMBER_ARM[kind] === "type-error")
        return typeErrorThen(
          errors,
          kind === "bigint" ? BIGINT_TO_NUMBER : SYMBOL_CONVERSION.number,
          numberConst(NaN, r),
        );
      return [
        ...toPrimitive(instr, value, toPrimitiveVariant(kind, "number"), primitive),
        ...toNumber(instr, primitive, r, answers),
      ];
    };
    const convert: Arm = (r) => kindChain(instr, value, r, arm, converted, F64);
    if (converted.length === held.length) return convert(result);
    const cond = fresh();
    // The test for an object is that for none of the others, so those are tested where an object is among the converted.
    if (converted.includes("object")) {
      const unboxed = held.filter((kind) => TO_NUMBER_ARM[kind] === "unbox");
      return [...anyKind(instr, unboxed, value, cond), branch(cond, unbox, convert, result, F64)];
    }
    return [...anyKind(instr, converted, value, cond), branch(cond, convert, unbox, result, F64)];
  };
  // ToNumber of the once-evaluated `value`. A Number is by far the most frequent operand.
  const toNumber = (
    instr: IrInstr,
    value: IrValueId,
    result: IrValueId,
    held: readonly CarrierKind[] = kinds.kindsOf(value),
  ): IrInstr[] => {
    if (held.every((kind) => TO_NUMBER_ARM[kind] === "unbox")) return unboxNumber(instr, value, result);
    return usualFirst(instr, value, result, held, {
      kind: "number",
      arm: (r) => unboxNumber(instr, value, r),
      others: (r) =>
        sharesArms(held)
          ? [sharedCall(instr, NUMBER_FALLBACK_HELPER, [value], r, F64)]
          : numberArms(instr, value, r, without("number", held)),
      type: F64,
    });
  };
  /** (#7934) A Symbol's `@@toPrimitive` and (#8297) a Date tell the default hint from the numeric one. */
  const hintsDefault = admitted.includes("symbol") || holdsFamily(program, "date");
  /**
   * (#7354 F2) The ToPrimitive with `hint` of the once-evaluated `value` of `held`: a carrier of a primitive
   * kind, which `learn` records for the addition's roles. A value that may hold no object is its own primitive.
   */
  const primitiveOf = (
    instr: IrInstr,
    value: IrValueId,
    hint: ToPrimitiveHint,
    held: readonly CarrierKind[] = kinds.kindsOf(value),
  ): { readonly instrs: IrInstr[]; readonly value: IrValueId } => {
    if (!held.some((kind) => ADD_ROLE[kind] === "to-primitive")) return { instrs: [], value };
    const result = fresh();
    const instrs = kindChain(
      instr,
      value,
      result,
      (kind, r) =>
        ADD_ROLE[kind] === "to-primitive"
          ? toPrimitive(instr, value, toPrimitiveVariant(kind, hint, hintsDefault), r)
          : [carried(value, r)],
      held,
      CARRIER,
    );
    kinds.learn(
      result,
      admitted.filter((kind) => answers.includes(kind) || (held.includes(kind) && ADD_ROLE[kind] !== "to-primitive")),
    );
    return { instrs, value: result };
  };
  /**
   * ToPropertyKey (§7.1.19) of `value`, a carrier: (#7934) a Symbol is its own key, (#9136) and so is the Symbol an
   * object's ToPrimitive answers; any other primitive's ToString is.
   */
  const propertyKeyOf: Conversion = (instr, value, result, held = kinds.kindsOf(value)) => {
    const primitive = primitiveOf(instr, value, "string", held);
    const primitiveKinds = primitive.value === value ? held : kinds.kindsOf(primitive.value);
    kinds.learn(result, ["string", ...primitiveKinds.filter(isSymbolKind)]);
    const keyed = builders.splitKinds(
      instr,
      primitive.value,
      isSymbolKind,
      (r) => [carried(primitive.value, r)],
      (strings) => (r) => {
        const string = fresh();
        return [...stringOf(instr, primitive.value, string, strings), carried(string, r)];
      },
      result,
      CARRIER,
      primitiveKinds,
    );
    return [...primitive.instrs, ...keyed];
  };
  /**
   * (#7354 L0a) The ToPrimitive of each once-evaluated operand in source order (`+`, the relational operators and
   * loose equality convert the left operand first): the instructions, then the primitives they answer. `hint` is
   * "number" for the numeric operators (§7.1.3) and "order" for the relational ones (§7.2.13).
   */
  const primitivesOf = (instr: IrInstr, values: readonly IrValueId[], hint: ToPrimitiveHint = "default") => {
    const converted = values.map((value) => primitiveOf(instr, value, hint));
    return {
      instrs: converted.flatMap((operand) => operand.instrs),
      values: converted.map((operand) => operand.value),
    };
  };
  const sharedConversion = (instr: Extract<IrInstr, { kind: "call" }>, symbol: string): IrInstr[] | undefined => {
    // Neither body asks for the kind its sites convert, so none calls itself.
    if (symbol === NUMBER_FALLBACK_HELPER)
      return numberArms(instr, instr.args[0]!, instr.result!, without("number", admitted));
    if (symbol === STRING_FALLBACK_HELPER)
      return stringArms(instr, instr.args[0]!, instr.result!, without("string", admitted));
    const variant = toPrimitiveVariantOfHelper(symbol);
    if (variant !== undefined) return toPrimitiveBody(instr, instr.args[0]!, variant, instr.result!);
  };
  return { stringOf, propertyKeyOf, toNumber, primitiveOf, primitivesOf, ordinaryPrimitive, sharedConversion };
}
