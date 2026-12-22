// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 D1, Str2, Str2-c, O2, O2b, M2) The instruction builders of the dynamic-value legalization
 * (`dynamic-value-legalization.ts`): the kinds a value is proven to hold, the per-kind chains over the carrier, the
 * conversions (ToString, ToNumber) and the dynamic `+`. The pass decides which operation to rewrite; these build its
 * replacement.
 */
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { INTRINSIC_SIGNATURE_VERSION, INTRINSIC_DEFINITIONS, type IntrinsicId } from "../core/intrinsics.js";
import { mapNestedBuffers, type IrFunction, type IrInstr, type IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { analyzePreparedValues, preparedCarrier, preparedTagProbe, type KnownKinds } from "./prepared-value-flow.js";
import { PREPARED_NUMBER_TO_STRING } from "./number-to-string-target.js";
import { gap } from "./dynamic-value-gap.js";
import { ordinaryToPrimitive } from "./ordinary-to-primitive.js";
import {
  NUMBER_FALLBACK_HELPER,
  sharedConversionCall,
  toPrimitiveHelper,
  toPrimitiveVariant,
  toPrimitiveVariantOfHelper,
  type ToPrimitiveVariant,
} from "./to-primitive-variants.js";
import { realmCall, typeErrorAnswer, typeErrorThen } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, F64, STRING, booleanConst, carried, numberConst } from "./dynamic-value-types.js";
import type { OrdinaryObjectRuntimeFeature } from "../runtime/contracts/manifest.js";
import { FUNCTION_PROTOTYPE_ID, REALM_BRAND, realmIntrinsicSelector } from "./builtin-prototype-keys.js";
import { conversionMethodTests, tagAnswer } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { BIGINT_ABORT, bigintText } from "./dynamic-bigint.js";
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
  namesUnheldSymbol,
  objectKinds,
  isSymbolKind,
  type CarrierKind,
  type LegalizationProgram,
} from "./dynamic-value-kinds.js";

export { knownKinds, valueDefinitions, type KnownKinds } from "./prepared-value-flow.js";
export { BOOLEAN, CARRIER, booleanConst, carried } from "./dynamic-value-types.js";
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

const TEST_RESULT: IrType = INTRINSIC_DEFINITIONS["js.value.is_string"].signature.result;
export const I32: IrType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "i32" }) });
/** The constant i32 `value` into `result`: a selector, or a flag a realm contract takes as one. */
export const i32Const = (value: number, result: IrValueId): IrInstr => ({
  kind: "const",
  value: { kind: "i32", value },
  result,
  resultType: I32,
});

/** Compute return and SSA facts together on the whole legalized Prepared IR.
 * A nominal unit reference is an exact call; a prototype method name or a
 * dispatcher operand is a prediction and grants no return fact. */
export function specializePreparedKindTests(
  functions: readonly IrFunction[],
  unboxBoolean: boolean,
): readonly IrFunction[] {
  return analyzePreparedValues(functions).map(({ fn, types, path, boundsOf }) => {
    let next = fn.valueCount;
    let changed = false;
    function rewrite(buffer: readonly IrInstr[], scope: ReturnType<typeof path>): IrInstr[] {
      return buffer.flatMap((i): IrInstr[] => {
        if (i.kind === "if" || i.kind === "if.stmt") {
          return [
            {
              ...i,
              then: i.then.length ? rewrite(i.then, scope.branch(i.cond, true)) : i.then,
              else: i.else.length ? rewrite(i.else, scope.branch(i.cond, false)) : i.else,
            },
          ];
        }
        if (i.kind !== "intrinsic" && i.kind !== "unary")
          return [mapNestedBuffers(i, (nested) => rewrite(nested, scope))];
        const probe = preparedTagProbe(i);
        let constant: boolean | undefined;
        if (probe && preparedCarrier(types.get(probe.value))) {
          const held = scope.kindsOf(probe.value);
          if (!held.includes(probe.tag)) constant = false;
          else if (held.length === 1) constant = true;
        } else if (i.kind === "intrinsic" && !i.provider && i.id === "js.value.strict_eq" && i.args.length === 2) {
          constant = scope.strictEqual(i.args[0]!, i.args[1]!);
        } else if (
          i.kind === "intrinsic" &&
          !i.provider &&
          i.id === "js.value.to_boolean" &&
          i.args.length === 1 &&
          preparedCarrier(types.get(i.args[0]!))
        ) {
          const held = scope.kindsOf(i.args[0]!);
          const knownTruth = scope.truthOf(i.args[0]!);
          if (knownTruth !== undefined) constant = knownTruth;
          else if (held.every((kind) => kind === "undefined" || kind === "null")) constant = false;
          else if (held.length === 1 && held[0] === "function") constant = true;
          else if (held.length === 1 && (held[0] === "string" || held[0] === "number")) {
            const bounds = boundsOf(i.args[0]!);
            if (bounds?.min === 0 && bounds.max === 0) constant = false;
            else if (bounds && (bounds.min > 0 || bounds.max < 0)) constant = true;
          } else if (unboxBoolean && held.length === 1 && held[0] === "boolean") {
            const value = next++ as IrValueId;
            changed = true;
            return [
              { ...i, id: "js.boolean.unbox", result: value, resultType: BOOLEAN },
              { kind: "unary", op: "i32.eqz", rand: value, result: next++ as IrValueId, resultType: I32 },
              {
                kind: "unary",
                op: "i32.eqz",
                rand: (next - 1) as IrValueId,
                result: i.result,
                resultType: i.resultType,
              },
            ];
          }
        }
        if (constant === undefined) return [i];
        changed = true;
        return [
          {
            kind: "const",
            value: { kind: "i32", value: Number(constant) },
            result: i.result,
            resultType: i.resultType,
          },
        ];
      });
    }
    const blocks = fn.blocks.map((block) => ({ ...block, instrs: rewrite(block.instrs, path(block.id)) }));
    return changed ? { ...fn, blocks, valueCount: next } : fn;
  });
}

/** One arm of a chain or a branch: its instructions, answering into `result`. */
export type Arm = (result: IrValueId) => IrInstr[];

/** (#7486) The program-wide id of a run-time abort site with `reason`, where the build records its sites. */
export type AbortSite = (reason: string, shared?: boolean) => number | undefined;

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
  /** The kind's test into `result`; (#7354 O2) an object is none of the other admitted kinds. */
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
      const others = admitted.filter((candidate) => KIND_TEST[candidate] !== "complement");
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
  const text = (value: string, result: IrValueId): IrInstr => ({
    kind: "string.const",
    value,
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
   * site with `reason`.
   */
  const abortText = (instr: IrInstr, reason: string, result: IrValueId, shared = false): IrInstr[] => {
    const site = abortSite(reason, shared);
    if (site === undefined) return [intrinsic(instr, "js.value.unsupported", [], result)];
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
  /** (#8039) {@link abort}, its unread answer of `resultType` into `result`. */
  const abortAs = (instr: IrInstr, reason: string, result: IrValueId, resultType: IrType): IrInstr[] => {
    if (resultType.kind === "string") return abortText(instr, reason, result);
    if (resultType.kind !== "val" || resultType.val.kind === "externref") return abort(instr, reason, result);
    return [...abortText(instr, reason, fresh()), unreadAnswer(instr, result, resultType)];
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
} as const;
const SYMBOL_KEY_PRIMITIVE = "ToPropertyKey of an object whose primitive is a Symbol";
const DATE_TO_PRIMITIVE = "ToPrimitive of a Date: Date.prototype's conversions, which the realm lacks";
const ROOTLESS_CHAIN =
  "ToPrimitive of an object without a toString, in a program whose Object.create may leave a chain without the root";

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
  const { kinds, admitted, intrinsic, fresh, anyKind, text, branch, kindChain } = builders;
  const boxedNaN = (instr: IrInstr, result: IrValueId): IrInstr[] => {
    const nan = fresh();
    return [numberConst(NaN, nan), intrinsic(instr, "js.number.box", [nan], result)];
  };
  const errors = { carrier: CARRIER, fresh, text };
  /** The kinds a conversion method's result answers with (§7.1.1.1 step 2.b.ii): every admitted one but objects. */
  const primitives = admitted.filter((kind) => !IS_OBJECT[kind]);
  /** The kinds an OrdinaryToPrimitive answers: without a callable kind no method runs, so only a built-in's text. */
  const answers: readonly CarrierKind[] = admitted.includes("function") ? primitives : ["string"];
  /** OrdinaryToPrimitive of `value` under `variant`, written out: the primitive, a carrier, into `result`. */
  const toPrimitiveBody = (instr: IrInstr, value: IrValueId, variant: ToPrimitiveVariant, result: IrValueId) => {
    const { hint } = variant;
    const b = {
      carrier: CARRIER,
      fresh,
      text,
      branch,
      isCallable: admitted.includes("function")
        ? (method: IrValueId, r: IrValueId) => intrinsic(instr, "js.value.is_function", [method], r)
        : undefined,
      isPrimitive: (v: IrValueId, r: IrValueId) => anyKind(instr, primitives, v, r),
      // ToNumber reads any source text as NaN; ToString and `+` need the text itself.
      sourceText: (r: IrValueId) =>
        hint === "number" ? boxedNaN(instr, r) : builders.abort(instr, SOURCE_TEXT[hint], r),
      unsupported: (r: IrValueId) => builders.abort(instr, DATE_TO_PRIMITIVE, r),
      builtins: (name: string, method: IrValueId, object: IrValueId) =>
        conversionMethodTests(statics(), program, name, {
          instr,
          method,
          receiver: object,
          converting: variant.receiver,
        }),
      ...(program.objects.functions ? {} : { builtinOnly: (r: IrValueId) => builders.abort(instr, BUILTIN_ONLY, r) }),
      ...(holdsFamily(program, "object")
        ? {
            hasOwn: (object: IrValueId, key: IrValueId, r: IrValueId) =>
              builders.selectorCall("js.object.has-own", [object, key], 0, r),
          }
        : program.objects.createsFromPrototype
          ? { rootToString: (_: IrValueId, r: IrValueId) => builders.abort(instr, ROOTLESS_CHAIN, r) }
          : program.objects.deletes ||
              program.objects.argumentsObjects ||
              holdsRealmObject(program) ||
              holdsFamily(program, "collection") ||
              holdsFamily(program, "buffer") ||
              holdsFamily(program, "generator") ||
              holdsFamily(program, "promise")
            ? // Only an object's chain reaches the root (`ordinaryToPrimitive`'s absent `toString`); (#7933, #7932,
              // #8040) a keyed collection's, a buffer's or a Promise's tag is its prototype's, (#8038) and a generator
              // object's.
              {
                rootToString: (object: IrValueId, r: IrValueId) =>
                  tagAnswer(builders, program, instr, object, ["object"])(r),
              }
            : {}),
      ...(holdsFamily(program, "function")
        ? { functionPrototype: (r: IrValueId) => builders.realmIntrinsic(FUNCTION_PROTOTYPE_ID, r) }
        : {}),
      ...(holdsFamily(program, "date")
        ? {
            isDate: (object: IrValueId, r: IrValueId) =>
              builders.selectorCall("js.object.has-brand", [object], REALM_BRAND.date, r),
          }
        : {}),
    };
    const ordinary: Arm = (r) => ordinaryToPrimitive(b, value, variant, r);
    // (#7934) §7.1.1 step 1.a: GetMethod(input, @@toPrimitive) first, where the program can name the key.
    return admitted.includes("symbol")
      ? exoticToPrimitive(builders, program, instr, value, hint, primitives, ordinary, result)
      : ordinary(result);
  };
  /**
   * The primitive of `value` under `variant`, a carrier into `result`: the shared helper's call, or its body. Where
   * the realm holds no `Symbol` the body leaves `@@toPrimitive` unread, so a program that names `Symbol` otherwise (a
   * binding of its own) refuses here, in the converting function.
   */
  const toPrimitive = (instr: IrInstr, value: IrValueId, variant: ToPrimitiveVariant, result: IrValueId) => {
    if (namesUnheldSymbol(program.objects)) gap("ToPrimitive of an object in a program that names 'Symbol'");
    if (!program.sharedToPrimitive) return toPrimitiveBody(instr, value, variant, result);
    return [sharedConversionCall(instr, toPrimitiveHelper(variant), [value], result, CARRIER)];
  };
  const toStringArm = (
    instr: IrInstr,
    kind: CarrierKind,
    value: IrValueId,
    result: IrValueId,
    primitiveText: Conversion = stringOf,
  ): IrInstr[] => {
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
        return [...toPrimitive(instr, value, variant, primitive), ...primitiveText(instr, primitive, result, answers)];
      }
    }
  };
  // ToString of the once-evaluated `value`: only the arms of the kinds it may hold (`held`).
  const stringOf = (
    instr: IrInstr,
    value: IrValueId,
    result: IrValueId,
    held: readonly CarrierKind[] = kinds.kindsOf(value),
  ): IrInstr[] => kindChain(instr, value, result, (kind, r) => toStringArm(instr, kind, value, r), held);
  /**
   * (#7934) The ToString half of ToPropertyKey (§7.1.19) of `value`, which holds no Symbol: {@link stringOf}, but an
   * object whose primitive is a Symbol is keyed by that Symbol, which a text cannot carry: the run-time abort, where
   * ToString's own answer would be the TypeError.
   */
  const keyTextOf: Conversion = (instr, value, result, held = kinds.kindsOf(value)) =>
    kindChain(
      instr,
      value,
      result,
      (kind, r) =>
        toStringArm(instr, kind, value, r, (site, primitive, text, answered) =>
          builders.splitKinds(
            site,
            primitive,
            isSymbolKind,
            (s) => builders.abortText(site, SYMBOL_KEY_PRIMITIVE, s),
            (strings) => (s) => stringOf(site, primitive, s, strings),
            text,
            STRING,
            answered,
          ),
        ),
      held,
    );
  // The lifted continuation is shared only by sites with exactly these possible slow kinds.
  // Leave Symbol protocol checks and shadowed-Symbol refusals in the converting function.
  const slowNumberKinds = admitted.filter((kind) => TO_NUMBER_ARM[kind] !== "unbox");
  const shareNumber =
    program.sharedToPrimitive &&
    !program.objects.namesSymbol &&
    !admitted.includes("symbol") &&
    slowNumberKinds.includes("function") &&
    slowNumberKinds.includes("object");
  // ToNumber of the once-evaluated `value`: the primitive unboxer, or an object's or a function's ToPrimitive (any text
  // a built-in method answers is read as a number).
  const toNumber = (
    instr: IrInstr,
    value: IrValueId,
    result: IrValueId,
    held: readonly CarrierKind[] = kinds.kindsOf(value),
  ): IrInstr[] => {
    const unbox = (v: IrValueId, r: IrValueId): IrInstr[] => [intrinsic(instr, "js.number.unbox", [v], r)];
    const converted = held.filter((kind) => TO_NUMBER_ARM[kind] !== "unbox");
    if (converted.length === 0) return unbox(value, result);
    const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
      const primitive = fresh();
      if (TO_NUMBER_ARM[kind] === "abort")
        return [...builders.abort(instr, BIGINT_ABORT.toNumber, primitive, true), ...unbox(primitive, r)];
      if (TO_NUMBER_ARM[kind] === "type-error")
        return typeErrorThen(errors, SYMBOL_CONVERSION.number, numberConst(NaN, r));
      return [
        ...toPrimitive(instr, value, toPrimitiveVariant(kind, "number"), primitive),
        ...toNumber(instr, primitive, r, answers),
      ];
    };
    const convert = (r: IrValueId) => kindChain(instr, value, r, arm, converted, F64);
    if (converted.length === held.length) return convert(result);
    const cond = fresh();
    if (converted.includes("object")) {
      // A Number, Boolean, String, null or undefined goes directly to the primitive unboxer.
      // Test that arm once. Testing for Object would first test the complement of all named
      // kinds, including Function and BigInt, only to test those exceptional kinds again.
      const primitives = held.filter((kind) => TO_NUMBER_ARM[kind] === "unbox");
      const fallback: Arm = (r) => {
        if (
          !shareNumber ||
          converted.length !== slowNumberKinds.length ||
          !converted.every((kind, i) => kind === slowNumberKinds[i])
        )
          return convert(r);
        // Keep the program-wide abort id and diagnostic owner at the first conversion site.
        if (converted.includes("bigint")) builders.abortSite(BIGINT_ABORT.toNumber, true);
        return [sharedConversionCall(instr, NUMBER_FALLBACK_HELPER, [value], r, F64)];
      };
      return [...anyKind(instr, primitives, value, cond), branch(cond, (r) => unbox(value, r), fallback, result, F64)];
    }
    return [...anyKind(instr, converted, value, cond), branch(cond, convert, (r) => unbox(value, r), result, F64)];
  };
  /**
   * (#7354 F2) `+`'s ToPrimitive (hint default) of the once-evaluated `value`: a carrier of a primitive
   * kind, which `learn` records for the addition's roles. A value that may hold no object is its own primitive.
   */
  const primitiveOf = (instr: IrInstr, value: IrValueId): { readonly instrs: IrInstr[]; readonly value: IrValueId } => {
    const held = kinds.kindsOf(value);
    if (!held.some((kind) => ADD_ROLE[kind] === "to-primitive")) return { instrs: [], value };
    const result = fresh();
    const instrs = kindChain(
      instr,
      value,
      result,
      (kind, r) =>
        ADD_ROLE[kind] === "to-primitive"
          ? toPrimitive(instr, value, toPrimitiveVariant(kind, "default", admitted.includes("symbol")), r)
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
   * (#7354 L0a) The ToPrimitive of each once-evaluated operand in source order (`+`, the relational operators and
   * loose equality convert the left operand first): the instructions, then the primitives they answer.
   */
  const primitivesOf = (instr: IrInstr, values: readonly IrValueId[]) => {
    const converted = values.map((value) => primitiveOf(instr, value));
    return {
      instrs: converted.flatMap((operand) => operand.instrs),
      values: converted.map((operand) => operand.value),
    };
  };
  const sharedConversion = (instr: Extract<IrInstr, { kind: "call" }>, symbol: string): IrInstr[] | undefined => {
    // All remaining kinds require conversion, so this body skips the unbox split and cannot lift itself.
    if (symbol === NUMBER_FALLBACK_HELPER) return toNumber(instr, instr.args[0]!, instr.result!, slowNumberKinds);
    const variant = toPrimitiveVariantOfHelper(symbol);
    if (variant !== undefined) return toPrimitiveBody(instr, instr.args[0]!, variant, instr.result!);
  };
  return { stringOf, keyTextOf, toNumber, primitivesOf, sharedConversion };
}

/**
 * (#7354 Str2-c, F2) The dynamic `+` of two once-evaluated operands (`ADD_ROLE`): each operand's ToPrimitive first
 * (`primitiveOf`, left then right), then a string on either side concatenates their ToStrings, otherwise the ToNumbers
 * are summed; either answer is boxed back into the carrier. An operand of a known kind takes only its own arms: a
 * known string makes the whole addition a concatenation without a test, and only a side that may hold a string is
 * tested.
 */
export function additionBuilder(builders: ChainBuilders, conversions: ReturnType<typeof conversionBuilders>) {
  const { kinds, intrinsic, fresh, kindTest, branch, disjunction } = builders;
  /** The tests of the kinds of `operands` whose `+` role is `role`, each answering into its own value. */
  const roleTests = (instr: IrInstr, operands: readonly IrValueId[], role: (typeof ADD_ROLE)[CarrierKind]) =>
    operands.flatMap((value) =>
      kinds
        .kindsOf(value)
        .filter((kind) => ADD_ROLE[kind] === role)
        .map((kind) => (r: IrValueId) => kindTest(instr, kind, value, r, TEST_RESULT)),
    );
  const { stringOf, primitivesOf } = conversions;
  const concat = (instr: IrInstr, operands: readonly IrValueId[], r: IrValueId): IrInstr[] => {
    const [left, right, text] = [fresh(), fresh(), fresh()];
    return [
      ...stringOf(instr, operands[0]!, left),
      ...stringOf(instr, operands[1]!, right),
      builders.concat(left, right, text),
      carried(text, r),
    ];
  };
  const numberSum = (instr: IrInstr, operands: readonly IrValueId[], r: IrValueId): IrInstr[] => {
    const [left, right, total] = [fresh(), fresh(), fresh()];
    return [
      intrinsic(instr, "js.number.unbox", [operands[0]!], left),
      intrinsic(instr, "js.number.unbox", [operands[1]!], right),
      { kind: "binary", op: "f64.add", lhs: left, rhs: right, result: total, resultType: F64 },
      intrinsic(instr, "js.number.box", [total], r),
    ];
  };
  /** `otherwise`, unless an operand's `+` role is `role`: then `answer`. */
  const unlessRole = (
    instr: IrInstr,
    operands: readonly IrValueId[],
    role: (typeof ADD_ROLE)[CarrierKind],
    answer: Arm,
    otherwise: Arm,
  ): Arm => {
    const tests = roleTests(instr, operands, role);
    if (tests.length === 0) return otherwise;
    return (r) => {
      const { instrs, cond } = disjunction(tests);
      return [...instrs, branch(cond, answer, otherwise, r, CARRIER)];
    };
  };
  // (#7934) A Symbol operand's numeric `+` is ToNumber's TypeError, (#7732) a BigInt's the run-time abort.
  const sum = (instr: IrInstr, operands: readonly IrValueId[], r: IrValueId): IrInstr[] =>
    unlessRole(
      instr,
      operands,
      "type-error",
      (s) => typeErrorAnswer(builders, instr, SYMBOL_CONVERSION.number, s),
      unlessRole(
        instr,
        operands,
        "abort",
        (s) => builders.abort(instr, BIGINT_ABORT.sum, s, true),
        (s) => numberSum(instr, operands, s),
      ),
    )(r);
  return (instr: IrInstr, values: readonly IrValueId[], result: IrValueId): IrInstr[] => {
    const { instrs: prelude, values: operands } = primitivesOf(instr, values);
    const roles = operands.map((value) => kinds.kindsOf(value).map((kind) => ADD_ROLE[kind]));
    if (roles.some((role) => role.every((r) => r === "concat"))) {
      // A concatenation is a known string to the next `+` of a chain (`"a" + v + "b"`). Legalization meets a value's
      // definition before its uses, so the next site reads this.
      kinds.learn(result, ["string"]);
      return [...prelude, ...concat(instr, operands, result)];
    }
    // Only a side that may hold a string is tested. (#7354 L0b) Since the Prepared lane boxes a known primitive (a
    // `null`, a Boolean) into the `+`, neither side may: then the addition is the sum.
    const tests = roleTests(instr, operands, "concat");
    if (tests.length === 0) return [...prelude, ...sum(instr, operands, result)];
    const { instrs, cond } = disjunction(tests);
    return [
      ...prelude,
      ...instrs,
      branch(
        cond,
        (r) => concat(instr, operands, r),
        (r) => sum(instr, operands, r),
        result,
        CARRIER,
      ),
    ];
  };
}
