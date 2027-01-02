// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { REGEXP_TEST_PROBES } from "../../shared/contracts/regexp-test-probes.js";
import { moduleHelperOf } from "../../shared/contracts/dynamic-import-helper.js";
import { COLLECTION_FILL_ALGORITHMS } from "./dynamic-collections.js";
import { defaultPrototypeOfHelper } from "./default-prototype-family.js";
import { defaultPrototypeFunction } from "./dynamic-default-prototype.js";
import { constructFunction, dynamicConstruct, isConstructHelper } from "./dynamic-construct.js";
import { OBJECT_OPERATION_ALGORITHMS, proxiesOf } from "./proxy-operations.js";
import { typeofAnswer, typeofComparison } from "./dynamic-typeof.js";
import { withSense } from "./dynamic-value-types.js";
import { proxyTag } from "./dynamic-proxy-tag.js";
import { isLoopRead } from "./loop-read-pairs.js";
import { memberBuffers } from "./dynamic-member-runs.js";
import { dynamicKeyFunctionName, heldSpelledValues, unheldSymbolKeyOwners } from "./dynamic-symbol.js";

/**
 * (#7354 D1) Dynamic-value legalization for the Prepared standalone WasmGC source program.
 *
 * The Prepared backend binds runtime functions only through semantic intrinsics, so the dynamic IR operations from-ast
 * emits (`box` to dynamic, `unbox`, `tag.test`, `dyn.*`) are rewritten into the intrinsics that name the same meaning,
 * and every `dynamic` type becomes its carrier, an `externref` (`dynamic-carrier-types.ts`). The source producer runs
 * it on each lowered function, so every later stage (runtime projection, validator replay, physical plan) sees one
 * ordinary externref program. The pass is total: an operation it cannot express throws {@link DynamicValueGap} with a
 * name instead of reaching the backend.
 *
 * Soundness rests on the admitted value set: only numbers, booleans, native strings (#7354 Str), `undefined`, `null`,
 * (#7354 O2) ordinary objects, (Fa) function values, (#7732) the realm's BigInt carriers and (#7934) its Symbols can
 * enter a dynamic value here (every other box refuses,
 * `carrierKindOf`), and the runtime functions behind the intrinsics are exact for that set. The kinds and each
 * operation's answer per kind are `dynamic-value-kinds.ts`; the instruction builders are `dynamic-value-chains.ts`.
 * (#7354 T) `null` is the carrier's null reference, as on the ordinary standalone pipeline; `undefined` is the
 * non-null singleton, so the two stay apart under strict equality and the `undefined` probe.
 */
import { definitionsOf } from "../analysis/value-ranges.js";
import { irValueTypes, numberInBox } from "../analysis/value-types.js";
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import {
  dynamicAsyncIteration,
  dynamicAsyncIteratorAnswer,
  dynamicAsyncIteratorCall,
  dynamicAsyncIteratorOpen,
  dynamicAsyncIteratorOrArrayLike,
  dynamicIterationArrayLike,
  dynamicIteratorLacksMethod,
  dynamicSyncIteratorValue,
  dynamicSyncIteratorCall,
} from "./dynamic-async-iterator-record.js";
import {
  IR_DYN_ASYNC_ITERATION,
  IR_DYN_ASYNC_ITERATOR_ANSWER,
  IR_DYN_ASYNC_ITERATOR_CALL,
  IR_DYN_ASYNC_ITERATOR_OPEN,
  IR_DYN_ASYNC_ITERATOR_OR_ARRAY_LIKE,
  IR_DYN_ITERATION_ARRAY_LIKE,
  IR_DYN_ITERATOR_LACKS_METHOD,
  IR_DYN_SYNC_ITERATOR_VALUE,
  IR_DYN_SYNC_ITERATOR_CALL,
} from "../../shared/contracts/dynamic-async-iteration-helper.js";
import { INTRINSIC_SIGNATURE_VERSION, INTRINSIC_DEFINITIONS } from "../core/intrinsics.js";
import {
  collectTerminatorUses,
  directUses,
  forEachInstrDeep,
  mapNestedBuffers,
  type IrFunction,
  type IrGlobalRef,
  type IrInstr,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";
import type { TagId } from "../core/tag-domain.js";
import type { IrType } from "../core/types.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { irOrdinaryObjectCallableDeclaration } from "../runtime/ordinary-object-callables.js";
import { irRuntimeCallableDeclaration } from "../runtime/callable-declarations.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { typeofComparisons } from "./typeof-comparisons.js";
import { additionBuilder } from "./dynamic-addition.js";
import { comparisonBuilders } from "./dynamic-comparisons.js";
import { numericOperatorBuilders } from "./dynamic-numeric-operators.js";
import {
  IR_DYN_DELETE_SLOPPY_HELPER,
  IR_DYN_DELETE_STRICT_HELPER,
} from "../../shared/contracts/dynamic-delete-helper.js";
import {
  IR_DYNAMIC_IN,
  PREPARED_WITH_BINDING,
  PREPARED_FOR_IN_OBJECT,
  PREPARED_WITH_OBJECT,
} from "../../shared/contracts/in-operator-helper.js";
import { gap } from "./dynamic-value-gap.js";
import {
  dynamicMemberDelete,
  dynamicMemberRead,
  namedReadFunction,
  MEMBER_ACCESS_ALGORITHMS,
  type MemberAccessBuilders,
} from "./dynamic-member-access.js";
import { directConsoleCall } from "./dynamic-console.js";
import { propertyErrorOfHelper, propertyErrorValue } from "./dynamic-property-errors.js";
import { describeReceiver } from "./error-receiver.js";
import { propertyReadBaseDemand } from "./dynamic-property-read-base.js";
import { enumeration } from "./enumerable-counts.js";
import { atPlaceOf } from "./expansion-places.js";
import { argumentsCount, dynamicInstanceOf } from "./dynamic-function-operations.js";
import { IS_ARRAY_HELPER, isArray, REALM_ARRAY_HELPER, realmArray } from "./dynamic-array-species.js";
import { dynamicCurrentThis, sloppyThis } from "./dynamic-this-binding.js";
import {
  dynamicEvaluatedKey,
  dynamicHasProperty,
  dynamicIsObject,
  dynamicWithBinding,
  dynamicObjectStatic,
  dynamicPropertyKey,
  dynamicReferenceKey,
  objectStaticOfHelper,
  sharedCreateIndex,
  type ObjectStaticBuilders,
} from "./dynamic-object-statics.js";
import { dynamicForOfArray, dynamicLengthOfArrayLike } from "./dynamic-for-of.js";
import { sharedArrayToLocaleString, sharedArrayToString } from "./dynamic-array-join.js";
import { sharedRegExpToString } from "./regexp-to-string.js";
import { sharedJsonRevive } from "./dynamic-json-parse.js";
import { dynamicJsonStringify, sharedJsonSerialize } from "./dynamic-json-stringify.js";
import {
  ARRAY_TO_LOCALE_STRING_HELPER,
  APPEND_ITERATED_HELPER,
  ARRAY_TO_STRING_HELPER,
  BIND_THIS_HELPER,
  PRIMITIVE_GET_HELPER,
  JSON_FORMAT_HELPER,
  JSON_REVIVE_HELPER,
  JSON_SERIALIZE_HELPER,
  REGEXP_TO_STRING_HELPER,
  ARRAY_FROM_HELPER,
  CREATE_INDEX_HELPER,
  START_COROUTINE_HELPER,
  TYPED_ARRAY_FROM_HELPER,
  SUPER_BUILTIN_HELPER,
  CONSTRUCT_LIST_HELPER,
  ITERABLE_LIST_HELPER,
} from "./to-primitive-variants.js";
import {
  IR_DYN_FOR_OF_ARRAY,
  IR_DYN_ITERATOR_CLOSE,
  IR_DYN_ITERATOR_CLOSE_THROW,
  IR_DYN_ITERATOR_DELEGATE,
  IR_DYN_ITERATOR_OPEN,
  IR_DYN_ITERATOR_OPEN_SINGLE,
  IR_DYN_ITERATOR_STEP,
  IR_DYN_ITERATOR_VALUE,
  IR_DYN_LENGTH_OF_ARRAY_LIKE,
} from "../../shared/contracts/dynamic-for-of-helper.js";
import { AGENT_ENTRY_ALGORITHMS } from "./dynamic-agent-waiters.js";
import { exchangeAsyncContext } from "./dynamic-async-context.js";
import { emulateUndefined } from "./dynamic-undefined-emulation.js";
import { trackRejections, trackPromiseHooks } from "./dynamic-host-callbacks.js";
import { EMULATES_UNDEFINED_ENTRY } from "../../shared/contracts/undefined-emulation.js";
import {
  ASYNC_CONTEXT_ENTRY,
  PROMISE_HOOKS_ENTRY,
  TRACK_REJECTIONS_ENTRY,
} from "../../shared/contracts/promise-members.js";
import {
  IR_DYN_ASYNC_RESOURCE_ADD,
  IR_DYN_RESOURCES_DISPOSE,
  IR_DYN_RESOURCES_DISPOSE_THROW,
  IR_DYN_RESOURCE_ADD,
  IR_DYN_SUPPRESSED_ERROR,
} from "../../shared/contracts/dynamic-disposal-helper.js";
import {
  dynamicAsyncResourceAdd,
  dynamicResourceAdd,
  dynamicResourcesDispose,
  dynamicResourcesDisposeThrow,
  dynamicSuppressedError,
} from "./dynamic-dispose.js";
import {
  dynamicIteratorClose,
  dynamicIteratorCloseThrow,
  dynamicIteratorDelegate,
  dynamicIteratorOpen,
  dynamicIteratorOpenSingle,
  dynamicIteratorStep,
  dynamicIteratorValue,
} from "./dynamic-iterator-record.js";
import { singleValueLoops } from "./single-value-loop.js";
import { ITERATION_ALGORITHMS } from "./dynamic-shared-iteration-bodies.js";
import { IR_DYN_STRING_CALL } from "../../shared/contracts/dynamic-string-call-helper.js";
import { carrierKindFlow } from "./carrier-kind-flow.js";
import { directMethodCalls, literalFieldQuery } from "./direct-method-calls.js";
import { numberSlots } from "./number-slots.js";
import { dynamicPrototypeMethodCall, sharedMethodCall } from "./dynamic-prototype-methods.js";
import { sharedPrimitiveGet } from "./dynamic-member-reads.js";
import { dynamicMemberWrite, NAMED_WRITE_ALGORITHMS } from "./dynamic-member-writes.js";
import { namedAccessOfHelper } from "./dynamic-shared-named-access.js";
import { forwardedArguments } from "./forwarded-arguments.js";
import { dynamicStringCall } from "./dynamic-wrapper-constructors.js";
import { dynamicCopyDataProperties } from "./dynamic-copy-properties.js";
import { dynamicForInObject, dynamicWithObject } from "./dynamic-object-constructors.js";
import { sharedArrayFrom } from "./dynamic-array-from.js";
import { iterableListFunction } from "./dynamic-iterable-list.js";
import { sharedTypedArrayFrom } from "./dynamic-typed-array-from.js";
import {
  appendArrayElement,
  appendIterated,
  spreadArrayElements,
  dynamicArrayLiteral,
} from "./dynamic-array-constructors.js";
import { dynamicRealmConstruction } from "./dynamic-realm-construction.js";
import { typedArrayElementWrite } from "./dynamic-typed-array.js";
import { ELEMENT_OPERATION_ALGORITHMS } from "./dynamic-typed-array-define.js";
import { DETACH_ARRAY_BUFFER_ENTRY, hostDetachArrayBuffer } from "./dynamic-buffer.js";
import { CREATE_REALM_ENTRY, hostCreateRealm } from "./host-realm-entry.js";
import { INTERNAL_SLOT_ALGORITHMS } from "./dynamic-internal-slots.js";
import { bigintLiteral, numberRepresentation } from "./dynamic-bigint.js";
import { dynamicObjectTag } from "./dynamic-object-tag-call.js";
import { literalPrototypeAlgorithm } from "./dynamic-literal-prototype.js";
import {
  classHeritageAlgorithm,
  derivedResult,
  superBuiltinFunction,
  superConstruct,
  superConstructList,
} from "./dynamic-class-heritage.js";
import { argumentArrayCall } from "./dynamic-array-like.js";
import { constructListFunction } from "./dynamic-proxy-invocation.js";
import { constructSpread } from "./dynamic-reflect.js";
import {
  ARGUMENT_ARRAY_HELPER,
  BIGINT_LITERAL_HELPER,
  NUMBER_REPRESENTATION_HELPER,
  CLASS_HERITAGE_HELPER,
  CONSTRUCT_SPREAD_HELPER,
  LITERAL_PROTOTYPE_HELPER,
  DERIVED_RESULT_HELPER,
  IS_OBJECT_HELPER,
  KEY_FUNCTION_NAME_HELPER,
  PROPERTY_KEY_HELPER,
  REFERENCE_KEY_HELPER,
  COPY_DATA_PROPERTIES_HELPER,
  EVALUATED_KEY_HELPER,
  SUPER_CONSTRUCT_HELPER,
  SUPER_CONSTRUCT_LIST_HELPER,
  REALM_BUILTIN_CALL_HELPER,
  REALM_DRAIN_JOBS_HELPER,
  REALM_DRAIN_LAST_JOBS_HELPER,
  REALM_RESUME_HELPER,
  builtinOfHelper,
  ARRAY_APPEND_HELPER,
  ARRAY_SPREAD_HELPER,
  isArrayLiteralCall,
  realmCall,
  realmConstructorOf,
  sourceRealmSelector,
  globalObjectSelector,
} from "./dynamic-realm-calls.js";
import { requireCallable } from "./dynamic-builtin-methods.js";
import { dynamicBuiltinCall, dynamicBuiltinFunction, heldNonConstructors } from "./dynamic-builtin-call.js";
import type { FunctionMethodBuilders } from "./dynamic-function-methods.js";
import type { Call } from "./builtin-method-algorithms.js";
import { drainAgentJobs, drainLastJobs, resumeAgent } from "./dynamic-agent-waiters.js";
import { RUN_JOBS_ENTRY, runJobs } from "./dynamic-promise-jobs.js";
import {
  IR_DYN_ARRAY_FROM_CREATE,
  IR_DYN_ARRAY_FROM_DEFINE,
  IR_DYN_ARRAY_FROM_GET,
  IR_DYN_ARRAY_FROM_MAPS,
  IR_DYN_ARRAY_FROM_SET_LENGTH,
} from "../../shared/contracts/array-from-async-helper.js";
import {
  arrayFromCreate,
  arrayFromDefine,
  arrayFromGet,
  arrayFromMaps,
  arrayFromSetLength,
} from "./dynamic-array-from-async.js";
import {
  asyncFunction,
  asyncFunctionRejected,
  asyncFunctionStart,
  sharedStartCoroutine,
  asyncOutcome,
  settledPromise,
} from "./dynamic-async-functions.js";
import { PROMISE_STATE } from "../../shared/contracts/promise-members.js";
import { asyncGeneratorFunction, asyncGeneratorStart } from "./dynamic-async-generator-objects.js";
import {
  IR_DYN_ASYNC_GENERATOR_FUNCTION,
  IR_DYN_ASYNC_GENERATOR_START,
  IR_DYN_ASYNC_FUNCTION,
  IR_DYN_ASYNC_REJECTED,
  IR_DYN_ASYNC_OUTCOME,
  IR_DYN_PROMISE_FULFILL,
  IR_DYN_PROMISE_REJECT,
  IR_DYN_PROMISE_REJECT_HANDLED,
  IR_DYN_ASYNC_START,
} from "../../shared/contracts/async-function-helper.js";
import {
  CARRIER,
  chainBuilders,
  type ChainBuilders,
  conversionBuilders,
  knownKinds,
  type AbortSite,
} from "./dynamic-value-chains.js";
import {
  NO_OBJECTS,
  admittedKinds,
  carrierKindOf,
  holdsFamily,
  objectKinds,
  sharesConverting,
  type LegalizationProgram,
  type CarrierKind,
} from "./dynamic-value-kinds.js";
import { functionValueOperand, projectedClosure, sourceEntryCandidate } from "./function-value-projection.js";
import { IR_CLOSURE_ARGUMENT_LIST, closureMethodArity } from "../core/closure-invocation-callables.js";
import {
  functionNamesDynamic,
  inCarrierForm,
  inCarrierTypes,
  mentionsDynamicDialect,
} from "./dynamic-carrier-types.js";

export { DynamicValueGap } from "./dynamic-value-gap.js";

/** A value {@link carrierKindOf} has no kind for (through its coercions), as a refusal names it. */
function unadmittedValue(
  value: IrValueId,
  types: ReadonlyMap<IrValueId, IrType>,
  definitions: ReadonlyMap<IrValueId, IrInstr>,
): string {
  const definition = definitions.get(value);
  if (definition?.kind === "coerce.to_externref") return unadmittedValue(definition.value, types, definitions);
  const type = types.get(value);
  return `a value of type ${type?.kind === "val" ? type.val.kind : type?.kind}`;
}

/** Collect use counts, source bindings and candidate loop indices in one walk. */
function valueUses(
  fn: IrFunction,
  definitions: ReadonlyMap<IrValueId, IrInstr>,
  program: LegalizationProgram,
  boxedNumber: (value: IrValueId) => IrValueId | undefined,
) {
  const guardSourceEntries = program.objects.functions && program.observesNewTarget === false;
  let sourceEntries: Map<IrValueId, string | null> | undefined;
  const useCounts = new Map<IrValueId, number>();
  // A profitability hint only. Reads of the same slot can carry different
  // values after a callback, so the actual key is always tested at the read.
  const subjects = new Set<IrValueId>();
  const subjectSlots = new Set<number>();
  const unwrapped = (value: IrValueId) => {
    const source = definitions.get(value);
    return source?.kind === "coerce.to_externref" ? source.value : value;
  };
  const testedKey = (key: IrValueId) => {
    const value = unwrapped(key);
    const read = definitions.get(value);
    return subjects.has(value) || (read?.kind === "slot.read" && subjectSlots.has(read.slotIndex));
  };
  let readsLiteral = false;
  let keyUses: Map<IrValueId, number> | undefined;
  const updatedSlots = new Set<number>(),
    loopReads = new Set<IrValueId>();
  const countUse = (value: IrValueId) => useCounts.set(value, (useCounts.get(value) ?? 0) + 1);
  for (const block of fn.blocks) {
    for (const root of block.instrs)
      forEachInstrDeep(root, (instr) => {
        directUses(instr).forEach(countUse);
        if (
          instr.kind === "call" &&
          REGEXP_TEST_PROBES.has(irOrdinaryObjectCallableDeclaration(instr.target)?.feature ?? "")
        ) {
          const value = unwrapped(instr.args[1]!);
          subjects.add(value);
          const read = definitions.get(value);
          if (read?.kind === "slot.read") subjectSlots.add(read.slotIndex);
        }
        if (instr.kind === "dyn.member_get" || instr.kind === "dyn.member_set") {
          if (instr.kind === "dyn.member_get" && isArrayLiteralCall(definitions.get(instr.recv))) readsLiteral = true;
          keyUses ??= new Map();
          keyUses.set(instr.key, (keyUses.get(instr.key) ?? 0) + 1);
        }
        if (instr.kind === "for.loop") {
          for (const step of instr.update) if (step.kind === "slot.write") updatedSlots.add(step.slotIndex);
          for (const step of instr.body) if (step.result !== null && isLoopRead(step)) loopReads.add(step.result);
        }
        if (instr.kind !== "global.set" || !guardSourceEntries) return;
        const closure = projectedClosure(instr.value, definitions);
        if (closure === undefined) return;
        const id = sourceEntryCandidate(instr);
        if (!id) return;
        sourceEntries ??= new Map();
        sourceEntries.set(closure, sourceEntries.has(closure) ? null : id);
      });
    collectTerminatorUses(block).forEach(countUse);
  }
  // Only a profitability filter. Every probe checks the actual receiver,
  // index and descriptor again, including after callbacks and loop backedges.
  const holdsArrays = holdsFamily(program, "array");
  const isLoopIndex = (key: IrValueId): boolean => {
    const value = boxedNumber(key);
    const read = value === undefined ? undefined : definitions.get(value);
    return holdsArrays && read?.kind === "slot.read" && updatedSlots.has(read.slotIndex);
  };
  const repeatedKey = (id: IrValueId) => {
    const count = keyUses?.get(id);
    return count !== undefined && count > 1 && count === useCounts.get(id);
  };
  return { useCounts, sourceEntries, guardSourceEntries, isLoopIndex, repeatedKey, testedKey, readsLiteral, loopReads };
}

/**
 * The kinds a source probe asks by tag: a default's or a nullish test's, and (#8378) `Number.isInteger`'s. The Boolean
 * and the other tests come from a `typeof` comparison.
 */
const PROBED_KINDS: ReadonlyMap<TagId | undefined, CarrierKind> = new Map([
  [JS_TAG_IDS.Undefined, "undefined"],
  [JS_TAG_IDS.Null, "null"],
  [JS_TAG_IDS.NumberF64, "number"],
]);

/** The front end's helper calls whose algorithm one module writes with the legalization's builders, by symbol. */
const HELPER_ALGORITHMS: ReadonlyMap<string, (b: FunctionMethodBuilders, instr: Call) => IrInstr[]> = new Map([
  [PREPARED_WITH_OBJECT, dynamicWithObject],
  [PREPARED_FOR_IN_OBJECT, dynamicForInObject],
  [IR_DYNAMIC_IN, dynamicHasProperty],
  [PREPARED_WITH_BINDING, dynamicWithBinding],
  [ARRAY_APPEND_HELPER, appendArrayElement],
  [ARRAY_SPREAD_HELPER, spreadArrayElements],
  [APPEND_ITERATED_HELPER, appendIterated],
  [IR_DYN_FOR_OF_ARRAY, dynamicForOfArray],
  [IR_DYN_LENGTH_OF_ARRAY_LIKE, dynamicLengthOfArrayLike],
  [IR_DYN_ITERATOR_OPEN, dynamicIteratorOpen],
  [IR_DYN_ITERATOR_OPEN_SINGLE, dynamicIteratorOpenSingle],
  [IR_DYN_ITERATOR_STEP, dynamicIteratorStep],
  [IR_DYN_ITERATOR_VALUE, dynamicIteratorValue],
  [IR_DYN_ITERATOR_CLOSE, dynamicIteratorClose],
  [IR_DYN_ITERATOR_CLOSE_THROW, dynamicIteratorCloseThrow],
  [IR_DYN_ITERATOR_DELEGATE, dynamicIteratorDelegate],
  [IR_DYN_ASYNC_ITERATOR_OPEN, dynamicAsyncIteratorOpen],
  [IR_DYN_ASYNC_ITERATOR_OR_ARRAY_LIKE, dynamicAsyncIteratorOrArrayLike],
  [IR_DYN_ASYNC_ITERATION, dynamicAsyncIteration],
  [IR_DYN_ITERATION_ARRAY_LIKE, dynamicIterationArrayLike],
  [IR_DYN_ASYNC_ITERATOR_CALL, dynamicAsyncIteratorCall],
  [IR_DYN_ASYNC_ITERATOR_ANSWER, dynamicAsyncIteratorAnswer],
  [IR_DYN_SYNC_ITERATOR_CALL, dynamicSyncIteratorCall],
  [IR_DYN_ITERATOR_LACKS_METHOD, dynamicIteratorLacksMethod],
  [IR_DYN_SYNC_ITERATOR_VALUE, dynamicSyncIteratorValue],
  [IR_DYN_RESOURCE_ADD, dynamicResourceAdd],
  [IR_DYN_ASYNC_RESOURCE_ADD, dynamicAsyncResourceAdd],
  [IR_DYN_SUPPRESSED_ERROR, dynamicSuppressedError],
  [IR_DYN_RESOURCES_DISPOSE, dynamicResourcesDispose],
  [IR_DYN_RESOURCES_DISPOSE_THROW, dynamicResourcesDisposeThrow],
  [IR_DYN_STRING_CALL, dynamicStringCall],
  [REALM_BUILTIN_CALL_HELPER, dynamicBuiltinCall],
  [REALM_ARRAY_HELPER, realmArray],
  [IS_ARRAY_HELPER, (b, instr) => isArray(b, { instr, args: instr.args }, instr.result!)],
  [REALM_DRAIN_JOBS_HELPER, drainAgentJobs],
  [RUN_JOBS_ENTRY, runJobs],
  [TRACK_REJECTIONS_ENTRY, trackRejections],
  [PROMISE_HOOKS_ENTRY, trackPromiseHooks],
  [ASYNC_CONTEXT_ENTRY, exchangeAsyncContext],
  [EMULATES_UNDEFINED_ENTRY, emulateUndefined],
  [REALM_DRAIN_LAST_JOBS_HELPER, drainLastJobs],
  [REALM_RESUME_HELPER, resumeAgent],
  [IR_DYN_ASYNC_FUNCTION, asyncFunction],
  [IR_DYN_ASYNC_START, asyncFunctionStart],
  [IR_DYN_ARRAY_FROM_MAPS, arrayFromMaps],
  [IR_DYN_ARRAY_FROM_CREATE, arrayFromCreate],
  [IR_DYN_ARRAY_FROM_GET, arrayFromGet],
  [IR_DYN_ARRAY_FROM_DEFINE, arrayFromDefine],
  [IR_DYN_ARRAY_FROM_SET_LENGTH, arrayFromSetLength],
  [IR_DYN_ASYNC_REJECTED, asyncFunctionRejected],
  [IR_DYN_ASYNC_GENERATOR_START, asyncGeneratorStart],
  [IR_DYN_ASYNC_GENERATOR_FUNCTION, asyncGeneratorFunction],
  [IR_DYN_ASYNC_OUTCOME, asyncOutcome],
  [IR_DYN_PROMISE_FULFILL, settledPromise(PROMISE_STATE.fulfilled)],
  [IR_DYN_PROMISE_REJECT, settledPromise(PROMISE_STATE.rejected)],
  [IR_DYN_PROMISE_REJECT_HANDLED, settledPromise(PROMISE_STATE.rejected, true)],
  [PROPERTY_KEY_HELPER, dynamicPropertyKey],
  [REFERENCE_KEY_HELPER, dynamicReferenceKey],
  [COPY_DATA_PROPERTIES_HELPER, dynamicCopyDataProperties],
  [EVALUATED_KEY_HELPER, dynamicEvaluatedKey],
  [BIGINT_LITERAL_HELPER, bigintLiteral],
  [NUMBER_REPRESENTATION_HELPER, numberRepresentation],
  [KEY_FUNCTION_NAME_HELPER, dynamicKeyFunctionName],
  [LITERAL_PROTOTYPE_HELPER, literalPrototypeAlgorithm],
  [CLASS_HERITAGE_HELPER, classHeritageAlgorithm],
  [SUPER_CONSTRUCT_HELPER, superConstruct],
  [SUPER_CONSTRUCT_LIST_HELPER, superConstructList],
  [SUPER_BUILTIN_HELPER, superBuiltinFunction],
  [DERIVED_RESULT_HELPER, derivedResult],
  [IS_OBJECT_HELPER, dynamicIsObject],
  [CONSTRUCT_SPREAD_HELPER, constructSpread],
  [ARGUMENT_ARRAY_HELPER, argumentArrayCall],
  [ARRAY_TO_STRING_HELPER, sharedArrayToString],
  [REGEXP_TO_STRING_HELPER, sharedRegExpToString],
  [ARRAY_TO_LOCALE_STRING_HELPER, sharedArrayToLocaleString],
  [JSON_SERIALIZE_HELPER, sharedJsonSerialize],
  [JSON_FORMAT_HELPER, sharedJsonSerialize],
  [JSON_REVIVE_HELPER, sharedJsonRevive],
  [ARRAY_FROM_HELPER, sharedArrayFrom],
  [CREATE_INDEX_HELPER, sharedCreateIndex],
  [TYPED_ARRAY_FROM_HELPER, sharedTypedArrayFrom],
  [START_COROUTINE_HELPER, sharedStartCoroutine],
  [CONSTRUCT_LIST_HELPER, constructListFunction],
  [ITERABLE_LIST_HELPER, iterableListFunction],
  [BIND_THIS_HELPER, (b, call) => sloppyThis(b.functionOperations, call, call.args[0]!, call.result!)],
  [PRIMITIVE_GET_HELPER, sharedPrimitiveGet],
  [DETACH_ARRAY_BUFFER_ENTRY, hostDetachArrayBuffer],
  [CREATE_REALM_ENTRY, hostCreateRealm],
  ...INTERNAL_SLOT_ALGORITHMS,
  ...OBJECT_OPERATION_ALGORITHMS,
  ...ELEMENT_OPERATION_ALGORITHMS,
  ...MEMBER_ACCESS_ALGORITHMS,
  ...NAMED_WRITE_ALGORITHMS,
  ...COLLECTION_FILL_ALGORITHMS,
  ...ITERATION_ALGORITHMS,
  ...AGENT_ENTRY_ALGORITHMS,
]);

/**
 * The carrier value of `kind` an entry (a box to the dynamic value, (#7354 Fa) the function-value projection) builds
 * from its raw `value`; a value of no kind refuses.
 */
const carrierEntry =
  (
    { intrinsic }: Pick<ChainBuilders, "intrinsic">,
    types: ReadonlyMap<IrValueId, IrType>,
    definitions: ReadonlyMap<IrValueId, IrInstr>,
  ) =>
  (instr: IrInstr, value: IrValueId, kind: ReturnType<typeof carrierKindOf>): IrInstr[] => {
    switch (kind) {
      case "boolean":
        return [intrinsic(instr, "js.boolean.box", [value])];
      // The Null partition has one value, the carrier's null reference.
      case "null":
        return [{ kind: "const", value: { kind: "null", ty: CARRIER }, result: instr.result, resultType: CARRIER }];
      case "number":
        return [intrinsic(instr, "js.number.box", [value])];
      // (#7354 Str) A native string is its own carrier payload: the externref that wraps it; (#7354 O2) an ordinary
      // object and (Fa) a function value's packed closure are one already, and (L0a) so is a carrier the realm answered.
      case "string":
      case "object":
      case "function":
      case "dynamic":
        return [
          {
            kind: "coerce.to_externref",
            value,
            result: instr.result,
            resultType: CARRIER,
            ...(instr.site === undefined ? {} : { site: instr.site }),
          },
        ];
      default:
        return gap(
          instr.kind === "call"
            ? `${instr.target.name} of ${unadmittedValue(value, types, definitions)}, which is not a packed callable`
            : "box of a non-primitive value",
        );
    }
  };

/** (#8635, #9181) A function may drain the job queue without a dynamic value of its own, also inside a `try`. */
function callsHelper(fn: IrFunction): boolean {
  let calls = false;
  for (const { instrs } of fn.blocks)
    for (const root of instrs)
      forEachInstrDeep(root, (instr) => {
        const callee = instr.kind === "call" ? instr.target.binding : undefined;
        calls ||= callee?.kind === "runtime" && HELPER_ALGORITHMS.has(callee.symbol);
      });
  return calls;
}

function directStatic(builders: ObjectStaticBuilders, instr: Call, symbol: string) {
  const name = objectStaticOfHelper(symbol);
  return name === undefined ? directConsoleCall(builders, instr, symbol) : dynamicObjectStatic(builders, instr, name);
}

/**
 * Rewrite one function. A function without a dynamic value is returned unchanged. `allocations` is the source's
 * registry: (#7354 Str2) ToString's literal arms are string allocation sites. (#7486) `abortSite` mints the id of each
 * run-time abort site, where the build records them.
 */
export function legalizeDynamicValues(
  fn: IrFunction,
  allocations: AllocSiteRegistry,
  program: LegalizationProgram = { objects: NO_OBJECTS, catches: false },
  abortSite: AbortSite = () => undefined,
): IrFunction {
  if (!mentionsDynamicDialect(fn) && !callsHelper(fn)) return fn;
  const types = irValueTypes(fn);
  // `directMethodCalls` adds the values it defines.
  const definitions = new Map(definitionsOf(fn));
  const admitted = admittedKinds(program);
  const boxedNumber = (value: IrValueId) => numberInBox(value, types, definitions);
  const uses = valueUses(fn, definitions, program, boxedNumber);
  const { useCounts, sourceEntries, guardSourceEntries } = uses;
  const typeofs = typeofComparisons(fn, useCounts);
  const forwarded = forwardedArguments(fn, program, definitions, useCounts);
  const kinds = knownKinds(fn, types, definitions, program, typeofs.comparisons);
  const builders = chainBuilders(fn, allocations, kinds, admitted, abortSite);
  const { intrinsic, fresh, kindTest, anyKind, text, kindChain } = builders;
  const errors = holdsFamily(program, "error");
  // The conversions' built-in methods are written with the whole function's builders (`objectStatics`, below).
  const conversions = conversionBuilders(builders, program, (): ObjectStaticBuilders => objectStatics);
  const { stringOf, propertyKeyOf, toNumber, primitiveOf } = conversions;
  const addition = additionBuilder(builders, conversions, program);
  const comparisons = comparisonBuilders(builders, conversions, boxedNumber, program);
  const numerics = numericOperatorBuilders(builders, conversions, program);
  // (#7354 O4, O3, #7471) What a member read, write or delete is written with (`dynamic-member-access.ts`).
  const readBase = propertyReadBaseDemand(program.propertyReadBase);
  const memberAccess = {
    ...builders,
    carrier: CARRIER,
    definitions,
    kindsOf: kinds.kindsOf,
    propertyReadBase: readBase.target,
    // This closed-realm proof includes Object.prototype. A descriptor reader can obtain its legacy accessor.
    foldLiteralEdits: program.objects.deletes && !!program.arrayIterationIsRealms && !program.objects.readsDescriptors,
    sharesComputedAccess: sharesConverting(program),
    testedKey: uses.testedKey,
    sharedNames: program.sharedNames,
    guardsKeys: program.guardsKeys === true,
    freezesBuiltIns: program.freezesBuiltIns === true,
    sharedPropertyErrors: program.sharedToPrimitive === true,
    describeReceiver: (site: IrInstr, receiver: IrValueId) => describeReceiver(objectStatics, site, receiver),
    errors,
    objects: program.objects,
    stringOf,
    propertyKeyOf,
    root: holdsFamily(program, "object"),
    functionPrototype: holdsFamily(program, "function"),
    unheldSymbolKeys: unheldSymbolKeyOwners(program, admitted),
    spelledValues: heldSpelledValues(program, admitted),
    ...(holdsFamily(program, "typedArray") && {
      typedArrayWrite: (...args: Parameters<NonNullable<MemberAccessBuilders["typedArrayWrite"]>>) =>
        typedArrayElementWrite(objectStatics, ...args),
    }),
    ...proxiesOf(program, (): ObjectStaticBuilders => objectStatics, proxyTag),
  };
  // (#7354 C2) What `this`, `new`, `instanceof` and (#7562) the argument count are written with
  // (`dynamic-function-operations.ts`).
  const slots = [...(fn.slots ?? [])];
  const slot = (name: string, type: IrSlotDef["type"]) => {
    const index = slots.length;
    slots.push({ index, name, type });
    return index;
  };
  let nonConstructors: readonly string[] | undefined;
  const functionOperations = {
    slot,
    ...builders,
    program,
    objects: objectKinds(admitted),
    nonConstructors: () => (nonConstructors ??= heldNonConstructors(program)),
    proxies: memberAccess.proxies,
  };
  // (#7354 O1, P1, G1) What a recognised `Object` static (`dynamic-object-statics.ts`), a call of a prototype method the
  // realm holds (`dynamic-prototype-methods.ts`) or of a realm constructor (`dynamic-error-constructors.ts`, (#7350
  // B3a) `dynamic-wrapper-constructors.ts`) is written with.
  const objectStatics = {
    ...builders,
    stringOf,
    propertyKeyOf,
    primitivesOf: conversions.primitivesOf,
    toNumber,
    primitiveOf,
    ordinaryPrimitive: conversions.ordinaryPrimitive,
    numberOfNumeric: numerics.numberOfNumeric,
    program,
    definitions,
    slot,
    iterations: new Map(),
    functionOperations,
    memberAccess,
  };
  const isDynamic = (value: IrValueId): boolean => types.get(value)?.kind === "dynamic";
  const intoCarrier = carrierEntry(builders, types, definitions);
  const expand = (instr: IrInstr): readonly IrInstr[] => {
    switch (instr.kind) {
      case "closure.new": {
        const prototypeMethod = sourceEntries?.get(instr.result!);
        return [prototypeMethod ? { ...instr, prototypeMethod } : instr];
      }
      case "box":
        if (instr.toType.kind !== "dynamic") return [instr];
        return intoCarrier(instr, instr.value, carrierKindOf(instr.value, types, definitions, instr.toType.tag));
      case "unbox":
        if (!isDynamic(instr.value)) return [instr];
        if (instr.tagId === JS_TAG_IDS.NumberF64) return [intrinsic(instr, "js.number.unbox", [instr.value])];
        return gap(`unbox of tag ${instr.tagId}`);
      case "tag.test": {
        if (!isDynamic(instr.value)) return [instr];
        const kind = PROBED_KINDS.get(instr.tagId);
        return kind === undefined
          ? gap(`tag.test of tag ${instr.tagId}`)
          : kindTest(instr, kind, instr.value, instr.result!);
      }
      // (#7354 Ty) `typeof v <op> "literal"` is a tag test on `v`; the `typeof` string and the literal are
      // consumed by it. A literal no admitted kind answers is constant: `v` was already evaluated.
      case "string.eq": {
        const comparison = typeofs.comparisons.get(instr.result!);
        if (comparison === undefined) return [instr];
        return typeofComparison(objectStatics, instr, comparison);
      }
      // (#7354 Str2) A `typeof` read other than by a literal comparison is its answer string.
      case "dyn.typeof": {
        if (typeofs.consumed.has(instr.result!)) return [];
        return typeofAnswer(objectStatics, instr, instr.value);
      }
      // (#7354 M1, B-tag) `Object.prototype.toString.call(v)`, which from-ast intercepts (`dynamic-object-tag.ts`).
      case "dyn.object_tag":
        return dynamicObjectTag(objectStatics, program, instr);
      // (#8363) One-argument `JSON.stringify(v)`, which from-ast intercepts (`dynamic-json-stringify.ts`).
      case "dyn.json_stringify":
        return dynamicJsonStringify(objectStatics, instr);
      case "string.const":
        return typeofs.consumed.has(instr.result!) ? [] : [instr];
      case "dyn.undefined":
        kinds.learn(instr.result!, ["undefined"]);
        return [intrinsic(instr, "js.value.undefined", [])];
      case "dyn.to_string":
        return stringOf(instr, instr.value, instr.result!);
      case "dyn.string_carrier":
        return [intrinsic(instr, "js.value.as_string", [instr.value])];
      case "dyn.truthy":
        return [intrinsic(instr, "js.value.to_boolean", [instr.value])];
      case "dyn.to_number":
        return toNumber(instr, instr.value, instr.result!);
      case "dyn.member_get":
        return dynamicMemberRead(memberAccess, instr, instr.result!);
      case "dyn.member_set":
        return dynamicMemberWrite(memberAccess, instr);
      case "dyn.current_this":
        return dynamicCurrentThis(functionOperations, instr);
      // (#7609) The realm's global object (`this` at script level).
      case "dyn.global_object":
        return builders.selectorCall("js.object.intrinsic", [], globalObjectSelector(program.objects), instr.result!);
      case "dyn.arguments_length":
      case "dyn.publish_argc":
        return argumentsCount(functionOperations, instr);
      case "dyn.construct":
        return dynamicConstruct(
          objectStatics,
          instr,
          guardSourceEntries ? sourceEntryCandidate(definitions.get(instr.callee)) : undefined,
        );
      case "dyn.instanceof":
        return dynamicInstanceOf(objectStatics, instr);
      case "dyn.eq":
        return withSense(fresh, instr, instr.negate, (result) =>
          instr.loose
            ? comparisons.looseEquality(instr, [instr.lhs, instr.rhs], result)
            : comparisons.strictEquality(instr, [instr.lhs, instr.rhs], result),
        );
      // A front-end dynamic helper has no runtime declaration: (#7354 Str2-c) `__ir_dyn_add` is the dynamic `+` and
      // (L0a) `__ir_dyn_lt`, ... the relational operators and (#7471)
      // `__ir_dyn_delete_{strict,sloppy}` a member delete, expanded here.
      // (#7354 Fa) The function-value projection's packed callable is its own carrier payload.
      case "call": {
        if (forwarded.consumed.has(instr.result!)) return [];
        const symbol = instr.target.binding.kind === "runtime" ? instr.target.binding.symbol : undefined;
        const operator =
          symbol && (addition.expansionOf(symbol) ?? comparisons.expansionOf(symbol) ?? numerics.expansionOf(symbol));
        if (operator) return operator(instr);
        if (symbol === IR_DYN_DELETE_STRICT_HELPER || symbol === IR_DYN_DELETE_SLOPPY_HELPER)
          return dynamicMemberDelete(memberAccess, instr, symbol === IR_DYN_DELETE_STRICT_HELPER);
        const helper = symbol === undefined ? undefined : HELPER_ALGORITHMS.get(symbol);
        if (helper !== undefined) return helper(objectStatics, instr);
        const builtin = symbol === undefined ? undefined : builtinOfHelper(symbol);
        if (builtin !== undefined) return dynamicBuiltinFunction(objectStatics, instr, builtin);
        const sentence = symbol === undefined ? undefined : propertyErrorOfHelper(symbol);
        if (sentence !== undefined) {
          const [name, receiver] = instr.args;
          const describe = receiver === undefined ? undefined : describeReceiver(objectStatics, instr, receiver);
          return propertyErrorValue(memberAccess, instr, sentence, name!, instr.result!, describe);
        }
        const named = symbol === undefined ? undefined : namedAccessOfHelper(symbol);
        if (named?.access === "read") return namedReadFunction(memberAccess, instr, named.name);
        if (named !== undefined) return sharedMethodCall(objectStatics, instr, definitions, named);
        if (symbol !== undefined && isConstructHelper(symbol)) return constructFunction(objectStatics, instr, symbol);
        const defaultOf = symbol === undefined ? undefined : defaultPrototypeOfHelper(symbol);
        if (defaultOf !== undefined) return defaultPrototypeFunction(objectStatics, instr, defaultOf);
        // (#8894) Its function is made of the program's sources, not written here (`dynamic-import-helper.ts`).
        if (symbol !== undefined && moduleHelperOf(symbol)) return [instr];
        const direct = symbol && directStatic(objectStatics, instr, symbol);
        if (direct) return direct;
        const conversion = symbol === undefined ? undefined : conversions.sharedConversion(instr, symbol);
        if (conversion) return conversion;
        const selector = symbol === undefined ? undefined : sourceRealmSelector(symbol, program.objects);
        if (selector !== undefined) return builders.selectorCall("js.object.intrinsic", [], selector, instr.result!);
        if (isArrayLiteralCall(instr)) return dynamicArrayLiteral(instr, definitions);
        const dispatched = closureMethodArity(instr.target.name) !== undefined;
        const ctor = dispatched ? realmConstructorOf(instr.args[1]!, definitions) : undefined;
        if (ctor !== undefined) return dynamicRealmConstruction(objectStatics, instr, ctor, instr.args.slice(2));
        const method = dynamicPrototypeMethodCall(
          objectStatics,
          instr,
          definitions,
          guardSourceEntries,
          forwarded.creations,
        );
        if (method !== undefined) return method;
        // (#7354 F2) Without a source function no dispatcher exists: a call through a value is the TypeError, or (G1) a
        // built-in's run-time abort.
        if (dispatched && !program.objects.functions)
          return requireCallable(
            objectStatics,
            instr,
            instr.args[1]!,
            "Value is not callable",
            (result) =>
              builders.abort(instr, `${instr.target.name} in a program that creates no function value`, result),
            instr.result!,
          );
        // (#8720) A spread's list asks the realm's caller for each element. An abort, for a gap in a class member refuses
        // the program.
        if (instr.target.name === IR_CLOSURE_ARGUMENT_LIST && !program.sharedBuiltinCaller)
          return builders.abort(instr, "spread arguments in a program without top-level code", instr.result!);
        // A slice can retain its hash across accesses. Leave coercion and hashing to the actual operations.
        if (
          instr.target.binding.kind === "unit" &&
          instr.resultType?.kind === "dynamic" &&
          instr.result != null &&
          uses.repeatedKey(instr.result)
        ) {
          const raw = fresh();
          return [{ ...instr, result: raw }, realmCall("js.object.keep-key-hash", [raw], instr.result)];
        }
        const projected = functionValueOperand(instr);
        if (projected !== undefined) return intoCarrier(instr, projected, carrierKindOf(projected, types, definitions));
        return instr.target.binding.kind === "runtime" &&
          !irRuntimeCallableDeclaration(instr.target) &&
          [instr.resultType, ...instr.args.map((arg) => types.get(arg))].some((type) => type?.kind === "dynamic")
          ? gap(instr.target.name)
          : [instr];
      }
      // (#7354 X, O1) The carrier already is the native externref value: the exception payload a thrown dynamic
      // value carries and the value an ordinary object's property stores. A coercion to it keeps, and lowers to
      // nothing over the legalized operand, only for an operand of a kind the carrier holds. (A callable pack is
      // a coercion to the callable type, not to the carrier.)
      case "coerce.to_externref": {
        if (forwarded.consumed.has(instr.result!)) return [];
        const target = instr.resultType;
        const toCarrier = target?.kind === "dynamic" || (target?.kind === "val" && target.val.kind === "externref");
        // (#8348) A frame's view of a reference is no value of the language, so no kind admits it.
        return !toCarrier || instr.frameView || carrierKindOf(instr.value, types, definitions) !== undefined
          ? [instr]
          : gap(`coerce.to_externref of ${unadmittedValue(instr.value, types, definitions)}`);
      }
      default:
        return instr.kind.startsWith("dyn.") ? gap(instr.kind) : [instr];
    }
  };
  const methods = directMethodCalls(objectStatics, definitions, useCounts, expand);
  const numbers = numberSlots(
    objectStatics,
    carrierKindFlow(fn, definitions, objectStatics.kinds, objectStatics.admitted, methods.answerOf),
    methods.expand,
  );
  const single = singleValueLoops(fn, objectStatics, useCounts);
  const lower = (instr: IrInstr): IrInstr[] => {
    const loop = instr.kind === "try" ? single(instr, ordinary) : undefined;
    return atPlaceOf(instr, [...numbers.expand(loop ?? mapNestedBuffers(instr, ordinary))]).map(inCarrierForm);
  };
  const ordinary = memberBuffers(fn, memberAccess, lower, program.ownDataGroups, uses, methods.isCallee, slot);
  // Only the whole block may take a reduction. Nested buffers always use ordinary lowering.
  const reduction = program.objects.emulatesUndefined ? undefined : enumeration(fn, memberAccess, ordinary);
  const count = reduction?.count;
  const mapBuffer = reduction?.sum ?? ordinary;
  const legalized: IrFunction = {
    ...inCarrierTypes(fn, count ?? mapBuffer),
    ...literalFieldQuery(fn, program, !!count, methods),
    valueCount: builders.valueCount(),
    ...(slots.length > 0 ? { slots: numbers.slotTypes(slots) } : {}),
  };
  // Any `dynamic` left (inside a composite type, an async frame, a closure
  // signature) has no carrier on this projection.
  if (functionNamesDynamic(legalized)) gap("on a value of composite type");
  readBase.record(legalized);
  return legalized;
}
/**
 * (#7354 X, O1) A catch binding reads the thrown payload back as the dynamic value, so in a program that reads one,
 * every throw, in whichever function, must be a value of a {@link carrierKindOf}. Any other value refuses by name.
 */
export function refuseUnadmittedThrows(fn: IrFunction): void {
  const throws: IrValueId[] = [];
  for (const block of fn.blocks)
    for (const root of block.instrs)
      forEachInstrDeep(root, (i) => {
        if (i.kind === "throw") throws.push(i.value);
      });
  if (throws.length === 0) return;
  const types = irValueTypes(fn);
  const definitions = definitionsOf(fn);
  for (const value of throws)
    if (carrierKindOf(value, types, definitions) === undefined)
      gap(`throw of a value outside the dynamic carrier's kinds (${unadmittedValue(value, types, definitions)})`);
}

/** The storage of a source global. */
interface SourceGlobal {
  readonly binding: { readonly globalRef: IrGlobalRef; readonly type: IrType };
}

/**
 * (#7354 H) The globals arm, over functions already legalized. A dynamic global (a script `var` without a
 * proven typed home) is stored as the carrier. JavaScript hoists such a `var` with the value `undefined`, so
 * the unit `storedBy` names stores `undefined` before its first statement: the storage owner, the source's
 * module-init, or (#9042) an earlier one where code that runs before the owner may read the global. So the physical
 * global's own default (a null externref, outside the admitted set) is never read.
 */
export function legalizeDynamicGlobals<Global extends SourceGlobal>(
  functions: readonly IrFunction[],
  globals: readonly Global[],
  storedBy: (global: Global) => IrUnitId | undefined,
): { readonly functions: readonly IrFunction[]; readonly globals: readonly Global[] } {
  if (!globals.some((global) => global.binding.type.kind === "dynamic")) return { functions, globals };
  const byOwner = new Map<IrUnitId, Global[]>();
  const legalized = globals.map((global) => {
    if (global.binding.type.kind !== "dynamic") return global;
    const owner = storedBy(global);
    if (owner !== undefined) {
      const owned = byOwner.get(owner);
      if (owned) owned.push(global);
      else byOwner.set(owner, [global]);
    }
    return { ...global, binding: { ...global.binding, type: CARRIER } };
  });
  return {
    functions: functions.map((fn) => {
      const owned = byOwner.get(fn.unitId);
      return owned ? storeUndefinedFirst(fn, owned) : fn;
    }),
    globals: legalized,
  };
}

function storeUndefinedFirst(fn: IrFunction, globals: readonly SourceGlobal[]): IrFunction {
  const value = fn.valueCount as IrValueId;
  const prologue: IrInstr[] = [
    {
      kind: "intrinsic",
      id: "js.value.undefined",
      version: INTRINSIC_SIGNATURE_VERSION,
      args: [],
      result: value,
      resultType: INTRINSIC_DEFINITIONS["js.value.undefined"].signature.result,
    },
    ...globals.map(
      (global): IrInstr => ({
        kind: "global.set",
        target: global.binding.globalRef,
        value,
        result: null,
        resultType: null,
      }),
    ),
  ];
  const [entry, ...rest] = fn.blocks;
  return { ...fn, blocks: [{ ...entry!, instrs: [...prologue, ...entry!.instrs] }, ...rest], valueCount: value + 1 };
}
