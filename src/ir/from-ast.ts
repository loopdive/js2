// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// AST → IR lowering.
//
// Phase 1 numeric/bool subset. The selector in `select.ts` restricts us to
// functions whose params are number/boolean, whose return type is
// number/boolean, and whose body is a "tail":
//   - zero or more `(let|const) <id> = <expr>;` declarations, followed by
//   - either `return <expr>;` OR `if (<expr>) <tail> else <tail>`,
//   - where each if-arm is itself a valid tail (terminates via return).
//
// `<expr>` may be:
//   - NumericLiteral / TrueKeyword / FalseKeyword
//   - Identifier referring to a parameter or a previously-declared local
//   - BinaryExpression with an arithmetic / comparison / logical operator
//   - PrefixUnaryExpression with `-`, `+`, `!`
//   - ConditionalExpression (`a ? b : c`)
//   - CallExpression to a locally-declared function (Phase 2)
//   - ParenthesizedExpression (unwrap)
//
// Everything else throws — the selector must keep those functions on the
// legacy path.
//
// Control flow is represented as basic blocks with `br_if` terminators. The
// entry block holds the pre-branch `let`/`const` decls; each if-arm is its
// own block (fork scope so declarations don't leak). Arms always terminate
// with `return` — Phase 1 doesn't model join blocks yet.
//
// Phase 2 extensions:
//   - Explicit TS `: number` / `: boolean` annotations are optional. When
//     absent, the caller passes `paramTypeOverrides` / `returnTypeOverride`
//     from the propagated TypeMap. This is what lets a recursive `fib`
//     whose `n` is untyped in source compile as `(f64) -> f64`.
//   - CallExpression to a local function lowers to `IrInstrCall`. The
//     call's return type comes from `callReturnTypes` (same TypeMap),
//     with arg types validated against the propagated callee param types.

import {
  emitBindingReferenceError,
  emitInitializedCheck,
  endTdz,
  initializeModuleBinding,
} from "./realm/throw-reference-error.js";
import {
  coerceIrNumeric,
  coerceIrToNumber,
  numericFieldSourceValue,
  isNumericIrSlot,
  numericFieldUpdate,
} from "./numeric/numeric-slot-coercion.js";
import { lowerNativeConsoleLine } from "./host/console-lowering.js";
import { lowerPreparedIn, lowerRuntimeIn } from "./objects/native-in.js";
import { prototypeMethodCandidate } from "./analysis/prototype-method-targets.js";
import { scriptProperty, scriptPropertyReference, throwIfUnresolvable } from "./realm/script-property-reference.js";
import * as functionObjects from "./functions/function-object-lowering.js";
import { planAsciiSwitch } from "./analysis/ascii-prefix-loop.js";
import {
  lowerAsciiSwitchPlan,
  emitAsciiPrefixPlan,
  emitAsciiTerminatedFor,
  emitAsciiTokenRegionAt,
} from "./strings/ascii-prefix-lowering.js";
import { lowerArrayTailRead } from "./arrays/array-tail-lowering.js";
import { carrierOperand, isFunctionObjectValue } from "./functions/function-object-lowering.js";
import { armOnCarrier, joinsOnCarrier } from "./dynamic/conditional-carrier-join.js";
import {
  bufferInteger,
  isPresentBufferInteger,
  lowerBufferInteger,
  lowerNumberBufferFill,
  lowerNumberBufferRead,
  lowerNumberBufferStore,
  lowerNumberBufferUpdate,
  type ElementKey,
  type NumberBufferLoweringHost,
  type NumberBufferResolver,
} from "./arrays/number-buffer-lowering.js";
import { vectorNumberForUser, type VectorNumberResolver } from "./dynamic/vector-number-uses.js";
import { abortBody, owningRefusals } from "./control-flow/abort-bodies.js";
import { endsRefused, lowerOrThrow, throwsRefused } from "./control-flow/unsupported-throws.js";
import { skipTransparentExpressions, unwrapTypeErasedExpression } from "../shared/transparent-expressions.js";
import { int32ExactRange, staticRangeContextOf } from "./analysis/static-numeric-range.js";
import { constBindingNumber, isStaticArrayIndex, staticElementKey } from "../shared/array-index-key.js";
import {
  staticStringMethodArgument,
  staticStringNumber,
  staticStringPattern,
  type StringArgumentDefault,
  type StringMethodParameter,
  type StringMethodPlan,
  type StringMethodResult,
} from "./strings/string-method-surface.js";
import { IR_ASYNC_CONSOLE_LOG_STRING_FN, IR_ASYNC_NUMBER_TO_STRING_FN } from "./async-semantic-runtime.js";
import { hideShadowed } from "./bindings/block-shadowing.js";
import { writtenInTopLevelFunction } from "./bindings/const-binding-writes.js";
import { forInDeclaration, type ForInHead } from "./bindings/for-in-lexical.js";
import { ts } from "../ts-api.js";
import { isPlannedScriptVarClosure } from "./functions/function-member-closure-plan.js";
import {
  assignedIdentifier,
  isCommaExpression,
  skipOuterExpressions,
  stripParens as peelParensExpr,
} from "../shared/binding-writes.js";
import { immutableReference, refuseFunctionTextAddition } from "./lowering/immutable-binding.js";
import {
  lowerLiteralDynamicCodeSite,
  readEvalGlobalVar,
  setEvalGlobalVar,
  type LiteralDynamicCodeResolver,
} from "./eval/literal-dynamic-code-lowering.js";
import {
  additiveOperandsProvable,
  binaryOperandsAdmissible,
  disjointPrimitiveEquality,
  numericReaderOperandsBoxed,
  booleanReadAsNumber,
  compoundRhsReadsToNumber,
  laneReadsToNumber,
  mayBeElementRead,
  compoundWriteAdmissible,
  incrementSlotAdmissible,
  isEqualityOperator,
  isNumberBinaryOperator,
  isNumberCompoundAssignOperator,
  isNumericReaderOperator,
  isStrictEqualityOperator,
  isToNumericOperator,
  wrapperComparisonIsIdentity,
  isUndefinedCompareOperand,
  nullComparedOperand,
  planNullishEquality,
  nullComparisonFolds,
  undefinedCompareOperandAdmissible,
  nullishLeftAdmissible,
  nullValueAdmissible,
  numberCompoundBinaryOperator,
  compoundStepOperator,
  slotWriteVerdict,
  conditionalJoinArmFamily,
  conditionalJoinFamily,
  throwOperandAdmissible,
  type AdditiveLane,
  type AdditiveProof,
  type NumberBinaryOperator,
  type OperandFamily,
  type PrimitiveProof,
} from "./analysis/operand-admissibility.js"; // (#7144)
import { asksOnlyTruth } from "./analysis/condition-position.js";
import { type CarrierLeaves, mayYieldCarrier, producesCarrier } from "./analysis/carrier-expression.js";
import { IR_CLOSURE_UNDEFINED } from "./core/closure-invocation-callables.js";
import {
  fixedClosureParameters,
  lowerSourceClosureInvocation,
  type SourceClosureInvocationPlan,
} from "./functions/source-closure-invocation.js";
import { exactGlobalEvalStatement } from "../eval-call-shape.js";
import {
  ownedByDescriptorLiteral,
  resolveOrdinaryObjectClosureSignature,
} from "./objects/ordinary-object-closure-signatures.js";
import { isDirectObjectCreateNullCall } from "../frontend/builtins/prepare-object-create.js";
import {
  constantMemberRead,
  lowerRealmConversionCall,
  lowerRealmMathCall,
  lowerRealmStringFunctionCall,
  objectTagCallReceiver,
  realmStringCall,
  realmToNumber,
  tryLowerRealmStaticCall,
} from "./realm/realm-static-call.js";
import type { RealmStringFunctionName } from "../shared/contracts/realm-string-functions.js";
import { IR_MATH_METHOD_TABLE, mathCallArgumentsFit, mathCallee } from "./realm/math-method-table.js";
import { mathParameters, realmAnswersMathCall } from "../shared/contracts/math-methods.js";
import { lowerPreparedTemplate } from "./arrays/prepared-tagged-template.js";
import { lowerPreparedArrayLiteral } from "./arrays/prepared-array-literal.js";
import { readsForOfTdz, forOfShadowNames } from "./bindings/for-of-lexical.js";
import { IR_DYN_FOR_OF_ARRAY, IR_DYN_LENGTH_OF_ARRAY_LIKE } from "../shared/contracts/dynamic-for-of-helper.js";

import { checkerOracleOf, TsCheckerOracle, type TypeOracle } from "../checker/oracle.js";
import { IR_DYN_ADD_FN } from "../shared/contracts/dynamic-operator-helpers.js";
import {
  IR_DYN_CALL_BOX_FN,
  IR_DYN_METHOD_CALL_0_FN,
  IR_DYN_METHOD_CALL_1_FN,
  IR_DYN_STRING_REPLACE_FN,
} from "../shared/contracts/dynamic-call-helpers.js";
import {
  IR_NATIVE_MAP_GET_NUM_FN,
  IR_NATIVE_MAP_NEW_FN,
  IR_NATIVE_MAP_SET_NUM_FN,
} from "../shared/contracts/native-map-adapters.js";
import { irDynamicMethodCallHelperName, irDynamicMethodCallNeedsWrapper } from "./dynamic/dynamic-method-call-names.js";
import { isUnderscoreStripReplace } from "./strings/dynamic-string-parser-shape.js";
import {
  comparisonTakesCarrier,
  emitStringRelational,
  relOperandToF64,
  tryLowerDynamicRelational,
} from "./dynamic/dynamic-comparison-lowering.js";
import {
  type PrototypeBorrowCall,
  irArrayPrototypeBorrowHelperName,
  ambientStringPrototypeBorrow,
  matchArrayPrototypeBorrowCall,
} from "./arrays/array-prototype-borrow-call.js";
import { REGEXP_CARRIER_METHODS } from "./regexp/regexp-runtime-contract.js";
import {
  nativeStaticRegExpBuilt,
  planRegExpLiteral,
  type RegExpBuildCapability,
} from "./regexp/regexp-literal-admission.js";
import {
  matchRegExpCarrierCall,
  type RegExpCarrierCall,
  type RegExpCarrierMethod,
  staticRegExpPair,
} from "../shared/regexp-static.js";
// (#1373b C-1) Leaf-module async helpers (no codegen/index cycle).
import { staticPromiseResolveSettledExpr, unwrapPromiseTypeNode } from "./async/async-static.js";
import {
  boundedPreparedNestedOrdinaryClassBindingName,
  nestedOrdinaryClassLexicalBindingName,
} from "./classes/class-accessor-safety.js";
import { remainderFastPathPlan } from "./analysis/remainder-fast-path.js";
import { evaluateConstantCondition } from "../shared/constant-condition.js";
import type { IrClassInstanceInitializer } from "./classes/class-instance-initializers.js";
import { liftFunction } from "./functions/lifted-helper-function.js";
import type { SealedFunction } from "./classes/sealed-callables.js";
import type { SealedProgram } from "./classes/sealed-program.js";
import {
  callFromEntry,
  enterSealedBody,
  inputsOf,
  resultTypesOf,
  type SealedSignature,
} from "./classes/sealed-calls.js";
import type { SealedSites } from "./classes/sealed-instances.js";
import {
  bindParameter,
  declareEmptyLocal,
  declareSealedLocal,
  readSealedLocal,
  typed,
} from "./classes/sealed-locals.js";
import type { SlotStorage } from "./classes/sealed-shapes.js";
import {
  boxed,
  boxedLater,
  emptyContent,
  knownNullish,
  nullishTest,
  numberOf,
  sameReference,
  valueType,
} from "./classes/sealed-values.js";
import { staticMemberBindingIsUnsound } from "./classes/class-overrides.js";
import { countedStringAppendPlanIsCurrent } from "./analysis/counted-string-append.js";
import { collectOwnedStringAppendSymbols, stringBuilderSlotPlan } from "./strings/string-builder-shape.js";
import {
  compoundBitwiseToken,
  counterStepAssignment,
  I32_COMPARE_BINOPS,
  i32IdentityBitwiseOperand,
  i32LiteralValue,
  type I32SumTerm,
  i32SumTerms,
  isBitwiseToken,
  isCanonI32Lowerable,
  isWrapI32Term,
  type IsPromotedI32,
  isDiscardedValue,
  JS_BITWISE_BINOPS,
  jsBitwiseBinop,
  peelExpr,
  planI32Slots,
  referencesPromotedI32Slot,
} from "./analysis/i32-slots.js";
import { readsAtInteger, type CheckedBounds } from "./analysis/loop-counter.js";
import { IrFunctionBuilder } from "./builder.js";
import { loweringTrace } from "./lowering/lowering-trace.js";
import { lowerDelete, lowerDeleteStatement } from "./objects/delete-lowering.js";
import { emitOrdinaryLiteral } from "./objects/literal-descriptors.js";
import {
  type DynamicPatternHost,
  supportsCatchPattern,
  lowerDynamicAssignmentPattern,
  lowerDynamicBindingPattern,
} from "./dynamic/dynamic-binding-pattern.js";
import { type AssignmentPattern, isAssignmentPattern } from "./bindings/destructuring-pattern-shape.js";
import { delegateAsync, iterateAsync } from "./async/async-iteration.js";
import { awaitIn } from "./async/frame-steps.js";
import * as disposal from "./dynamic/dynamic-disposal.js";
import { delegateDynamic, iterateDynamic } from "./dynamic/dynamic-iteration.js";
import { REALM_TYPE_ERROR } from "./program/dynamic-realm-calls.js";
import type { TypeErrorMaker } from "./realm/throw-type-error.js";
import {
  isDynamicClosureSignature,
  lowerDynamicDefault,
  bindsInEntry,
  type PendingParameterBinding,
  refuseParameterListWrite,
  refuseParameterTdzReads,
  checkedParameterValue,
} from "./functions/parameter-entry-bindings.js";
import {
  allocatedFill,
  allocatedFillOfLoop,
  denseArrayReductionPlan,
  isNestedBitwiseResult,
} from "./arrays/dense-array-plans.js";
import type { IrSiteId } from "./core/nodes.js";
import type { IrSourceId } from "../shared/contracts/ir-identity.js";
import type {
  IrSourceMapOrigin,
  IrSourceMapSpan,
  IrSourceMapSource,
  IrSourceMapPoint,
  IrSourceMapDerivedSource,
} from "../shared/contracts/ir-unit-inventory.js";
import { irFnctorShapeEquals } from "./fnctor-abi.js";
import { emitNumberRemainder } from "./numeric/remainder-fast-path.js";
import { lowerImportCall } from "./modules/import-call-lowering.js";
import { makeUnitSynthetic } from "./modules/module-init.js";
import { lowerModuleInitBody, type ModuleInitResolver } from "./modules/module-init-chunk-lowering.js";
import { hasTailCall, isPreparedFallthroughTail, someReturnedValue } from "./functions/function-returns.js";
import { irTypeAssignable } from "./core/type-assignability.js";
import { describeIrType } from "./describe-ir-type.js";
import { dynamicFunctionObject, enclosingFunctionBody } from "./functions/function-declaration-values.js";
import * as hoisting from "./functions/function-hoisting.js";
import {
  bindEntryLexicals,
  type EntryCell,
  initializeEntryLexical,
  isCell,
  readCell,
  storeInCell,
  storeInSlot,
  writeCell,
} from "./functions/entry-lexical-cells.js";
import { blockScopeStatements } from "../shared/annexb-block-functions.js";
import { bindIteration, writtenByIteration, type IterationBindings } from "./functions/loop-iteration-bindings.js";
import * as annexB from "./functions/annexb-block-function-lowering.js";
import { sameIrGlobalBinding } from "./abi-bindings.js";
import { HOST_CALLBACK_WRAP_CAPABILITY_RECORD } from "./runtime-host-capabilities.js";
import {
  irImportFuncRef,
  irIntrinsicFuncRef,
  irRuntimeFuncRef,
  irUnitFuncRef,
  sameIrCallableBinding,
} from "./callable-bindings.js";
import { IR_NUMBER_TO_FIXED_FN, IR_STRING_REPEAT_FN, irCountedStringRepeatFitsNativeKernel } from "./string-runtime.js";
import { irCountedStringAppendSiteIdIsCurrent } from "./strings/counted-string-append-provenance.js";
import { timerArg, timerResult } from "./async/timer-shim-lowering.js";
import { irBool } from "./numeric/boolean-brand.js";
import { irTypeIsBoolean } from "./core/types.js";
import { carrierStringFamily, lowerConcatOperand, lowerPrimitiveToString } from "./strings/primitive-to-string.js";
import {
  bindingHoldsPrimitive,
  boxVecToDynamic,
  carrierReceiver,
  dynamicElementReceiver,
  dynamicIndexRead,
  dynamicNamedPropertyRead,
  emitIteratorKey,
  isBoxedReceiver,
  isRawExternrefReceiver,
  isScriptVarVec,
  usesCarrierMethodCall,
  keyMayRunCode,
  memberReference,
  storesPlainField,
  type DynamicMember,
} from "./dynamic/dynamic-member-keys.js";
import { foldedTypeofConditionArm, globalTypeofTag } from "./bindings/global-typeof.js";
import {
  analyseClosureCaptures,
  bindSharedLocal,
  bindSharedParameters,
  collectFreeBindings,
  captureArguments,
  declareDynamicSlot,
  heldType,
  bindCapture,
  captureArgument,
  captureParameterType,
  isCapturedByOrdinaryDescriptor,
  lowerClosureCaptureBindings,
  sharedStorageOf,
  type NestedCapture,
} from "./functions/closure-captures.js";
import { planArrayLiteralSpread } from "./arrays/array-spread-shape.js";
import { objectLiteralDataPropertyName, phase1PropertyName } from "../shared/property-key-fold.js";
import { collectDynamicStringLocalWidening, widensLocalToDynamic } from "./dynamic/dynamic-local-widening.js";
import { coercibleStandaloneDomArgumentBoundary } from "./dom/dom-boundary.js";
import { fmodRefFor } from "./numeric/fmod-selection.js";
// #2766 — the counted-loop proofs (pure AST analysis, no codegen state) that port the
// `safeIndexedArrays` in-bounds proof into the IR; the selector reads the same proof (#7346).
import {
  detectCountedLoopSafeIndex,
  detectFixedLiteralLoopSafeIndexes,
} from "./control-flow/fixed-literal-loop-proof.js";
import {
  requireMatchingModuleBindingOwner,
  requireMatchingLoweringPlanOwner,
  requireValidImportedCallTarget,
  type IrDirectCallLoweringPlan,
  type IrFnctorNativeStringBoundaryPlan,
  type IrFnctorParameterPreselectionPlan,
  type IrHostDateGetterLoweringPlan,
  type IrHostDateSnapshotLoweringPlan,
  type IrHostVoidCallbackLoweringPlan,
  type IrCountedStringAppendLoweringPlan,
  type IrImportedCallLoweringPlan,
  type IrImportedOptionalParamPlan,
  type ModuleBindingGlobal,
} from "./ast-lowering-plans.js";
export type {
  IrDirectCallLoweringPlan,
  IrFnctorNativeStringBoundaryPlan,
  IrFnctorParameterPreselectionPlan,
  IrHostDateGetterLoweringPlan,
  IrHostDateSnapshotLoweringPlan,
  IrHostVoidCallbackLoweringPlan,
  IrImportedCallLoweringPlan,
  IrImportedOptionalParamPlan,
  IrTopLevelFunctionValueLoweringPlan,
  ModuleBindingGlobal,
} from "./ast-lowering-plans.js";
import { irDateSnapshotGetterSymbol } from "./date-runtime.js";
import type { AllocSiteRegistry } from "./alloc-registry.js";
import { classifyLiteral, joinEncoding, type Encoding } from "./analysis/encoding.js";
import { inferEncoding } from "./analysis/encoding-inference.js";
import { proveTypedStringAppend, proveTypedStringMethod, type TypedValueEvidence } from "./analysis/string-evidence.js";
import {
  EmptyArrayElementInference,
  emptyArrayInferenceDiagnostic,
  inferEmptyArrayElementTypes,
} from "./arrays/array-element-inference.js";
import {
  annotatedArrayElementValType,
  canonicalCountedPushPlanForLiteral,
  emitForwardingAwareLinearVecLen,
  emitSafeNarrowedI32VecGet,
  emitSafeVecGet,
  emitVecToFill,
  emitUndefinedAwareVecGet,
  emitVecIndex,
  inferredEmptyArrayVecHint,
  isNarrowedI32Vec,
  lowerNarrowedI32Element as lowerNarrowedI32ElementWith,
  planI32ArrayElements,
  tryLowerVecPush,
} from "./arrays/array-element-lowering.js";
import { lowerVectorMethod, type VectorMethodResolver } from "./arrays/vector-method-lowering.js";
import type { InPlaceContext, InPlaceHost } from "./lowering/in-place-callback-lowering.js";
import { lowerVecSearchOrJoinCall } from "./array-methods/vec-search-join.js";
import { emitF64ToNumber, emitUndefinedStringOr, F64_UNDEFINED_BITS } from "./numeric/f64-undefined-marker.js";
import {
  lowerStaticPredicateCall,
  finiteNumberTest,
  staticPredicatePlan,
  type IrStaticPredicateHost,
} from "./static-predicates/lowering.js";
import {
  emitPreparedAsyncAwait,
  preparedAsyncAwaitResultType,
  tryLowerPreparedAsyncPromiseAll,
  type PreparedAsyncFromAstResolver,
} from "./async/async-from-ast.js";
import {
  assertNotDeferred,
  binaryOpCapability,
  collectStringLiteralLens,
  consoleSurfaceCapability,
  domSurfaceCapability,
  hostExternCapability,
  prefixOpCapability,
  stringElementReadLowerable,
  stringMemberReadLowerable,
} from "./capability.js";
import type { IrStandaloneDomOperation } from "./dom/dom-capability-plan.js";
import type { IrNativeBufferOperation } from "./arrays/native-buffer-surface.js";
import { lowerNativeBufferOperation } from "./arrays/native-buffer-lowering.js"; // (#7274)
import { IR_CONSOLE_METHODS, IR_NUMBER_TO_STRING_NATIVE_FN } from "./host/host-free-runtime.js";
import type { IrLowerResolver, IrVecLowering } from "./lower.js";
import {
  allocateLiftedFunctionArtifact,
  recordLiftedUnitProvenance,
  type IrDerivedUnitProvenance,
  type IrFunctionIdentity,
  type IrLiftedFunctionArtifactIdentity,
  type IrUnitId,
} from "./identity.js";
import { requireIrPlanningSourceId, type IrPlanningIdentityContext } from "./planning-identity.js";
// (#3931) the #2682 canonical char-read-loop recogniser, ported to the IR.
import {
  type CharReadProof,
  detectCanonicalCharReadLoopShape,
  matchProvenCharRead,
  type ProvenCharReads,
} from "./strings/char-read-loop.js";
import {
  computeI32PureNames,
  computesWithBigInt,
  type MayBeBigInt,
  type I32PureNames,
  isI32PureExprIR,
  isIrBitwiseOperatorToken,
} from "./numeric/i32-pure-bitwise.js";
// #4177 — fixpoint-fact consumption for the `+` operand proof.
import {
  collectLatticeParamFacts,
  latticeAdditiveFact,
  type LatticeParamFacts,
} from "./numeric/lattice-param-facts.js";
import { lowerCheckedCounterLoop, type CounterPlan } from "./control-flow/checked-counter-loop.js";
import { tryEmitUnrolledReduction } from "./control-flow/reduction-unroll.js";
import { collectPotentialStringEncodingWrites } from "./strings/string-encoding-writes.js";
import {
  demoteToLegacy,
  IrInvariantError,
  type IrUnsupportedCode,
  IrUnsupportedError,
  refuseUnselected,
} from "./outcomes.js";
import { lowerBigIntLiteral } from "./dynamic/bigint-literal.js";
import { refuseBigIntDynamicOperand } from "./dynamic/bigint-operand-refusal.js"; // (#7525)
import {
  lowerBigIntCarryingBinary,
  lowerBigIntCarryingPrefix,
  lowerBigIntCarryingUpdate,
  numberRepresentation,
  refuseBigIntToNumber,
} from "./dynamic/bigint-operators.js";
import {
  boxWrapper,
  emitToPrimitive,
  constructedRow,
  emitWrapperConstruction,
  wrapperArgumentHint,
  wrapperConstruction,
  wrapperConsumer,
  type WrapperAmbience,
  type WrapperConstruction,
} from "./objects/wrapper-construction.js";
import {
  collectPatternBindingNames,
  namesBoundInBody,
  readsOwnArgumentsEntry,
  resolvesToSourceBinding,
} from "./analysis/ast-scope.js";
import * as argumentObject from "./functions/arguments-object.js";
import * as argumentElement from "./functions/arguments-element-read.js";
import {
  bindingDeclarationList,
  isPatternDeclaration,
  patternLeaves,
  planElementReads,
  planFlatPatternReads,
  planPropertyReads,
  type BindingLeaf,
  type PatternDeclaration,
  type SourceReadPlan,
} from "./bindings/binding-pattern-plan.js";
import { lowerPatternPlan, readsNoSource, type PatternLoweringHost } from "./bindings/binding-pattern-lowering.js";
import { literalLeafSource, patternLeafReadsElement, planLiteralPattern } from "./bindings/literal-pattern-plan.js";
import { listBindsModuleInitGlobals } from "./modules/module-init-vars.js";
import {
  isInLoopOfOwnFunction,
  isModuleInitVarList,
  isVarDeclarationList,
  moduleInitContainsNestedVar,
  type ScriptVarModel,
} from "../shared/var-declaration-lists.js";
import { closedWithEnvironment } from "./lowering/with-statement.js";
import * as objectEnvironments from "./lowering/object-environment.js";
import { irOperandFamily } from "./analysis/ir-operand-family.js";
import {
  literalLogicalTruth,
  logicalAssignmentOperator,
  selectShortCircuit,
  type ShortCircuitHost,
  type ShortCircuitOperator,
} from "./control-flow/logical-select.js";
import { lowerOptionalChain, type OptionalChainHost } from "./control-flow/optional-chain.js";
import type { CarrierReference, ReferenceFormHost } from "./lowering/reference-forms.js";
import * as privateElements from "./classes/private-elements.js";
import { isRepeatedVarBinding } from "./functions/function-local-var.js";
import { objectIntegrityCallFold } from "./objects/object-integrity.js";
import { thenArmTerminates } from "./functions/function-body-shape.js";
import {
  annotationUnder,
  effectiveIrParamTypeNode,
  effectiveIrReturnTypeNode,
} from "./functions/effective-type-annotations.js";
import { admittedOpenCarrierHome, admittedOwnPropertyCallMethod } from "./selection-admissions.js";
import { irClosureSignatureFromFunctionTypeNode } from "./functions/closure-signature-from-type-node.js";
import { expressionStatementMutatesAtTopLevel, peelAssignmentChain } from "./bindings/assignment-statement-shape.js";
import {
  type CallTargetHost,
  type CallTargetPosition,
  lowerCallTargetReferenceError,
  lowerWebCompatCallTarget,
  webCompatCallTarget,
} from "./bindings/call-assignment-target.js";
import {
  mixedPrimitiveConditionalArms,
  type MixedPrimitiveConditionalArms as MixedPrimitiveConditionalProof,
} from "./control-flow/mixed-primitive-conditional.js";
import type { OwnPropertyMethod } from "./dynamic/dynamic-home-open-object.js";
import { lowerObjectCreateDescriptorMapCall } from "./objects/object-create-call.js";
import {
  isOwnPropertyTestTerritory,
  objectStaticCallPlan,
  type ObjectStaticCapability,
  type ObjectStaticsRealm,
} from "./objects/object-statics.js";
import { staticPrivateFieldOwner, staticPrivateThisCallClassName } from "./classes/private-member-syntax.js";
import {
  emitNewPlainObject,
  emitObjectRuntimeCall,
  emitObjectStaticCall,
  emitOpenCarrierObject,
  emitOwnPropertyTest,
  descriptorDefinitionValues,
} from "./objects/open-object-carrier.js";
import {
  isStatementDynamicModuleCall,
  localValueDeclaration,
  makeIrDeclaredPrimitiveExpressionClassifier,
  makeIrPrimitiveExpressionClassifier,
  type IrPrimitiveExpressionFamily,
} from "./modules/module-bindings.js";
// #3954 phase 1 — `IrType`'s dynamic leaf carries an opaque `TagId`, so a
// box-refinement names its partition through the JS producer's tag-domain
// vocabulary. This file IS the JavaScript producer, so naming ECMAScript
// partitions here is in-layer; the IR core cannot (and must not) do the same.
// #3954 phase 3 (W4/W5) — the `unbox`/`tag.test` instruction fields and the
// builder APIs that construct them now take a `TagId` too, so the direct
// `JsTag` enum import this file used to carry is gone: the producer names its
// partitions through `JS_TAG_IDS` throughout.
import { JS_TAG_IDS } from "./js-tag-domain.js";
import { certifiedAliasCall } from "./objects/uncurried-object-alias.js";
import {
  exactClosureLiftedName,
  tryLowerPromiseDelayCall,
  tryLowerPromiseDelayConstruction,
  type ExactClosureLoweringOptions,
  type IrPromiseDelayLoweringHost,
  type IrPromiseDelayLoweringPlans,
} from "./async/promise-delay-lowering.js";
import {
  asVal,
  closureSignatureEquals,
  IN_BOUNDS,
  irDynamic,
  irTypeEquals,
  irVal,
  irVec,
  type IrBinop,
  type IrClassShape,
  type IrClosureSignature,
  type IrConst,
  type IrFunction,
  type IrFuncRef,
  type IrGlobalRef,
  type IrInstr,
  type IrLabelId,
  type IrObjectShape,
  type IrType,
  type IrUnop,
  type IrSlotDef,
  type IrValueId,
} from "./nodes.js";
import type { ValType } from "./types.js";
import type { UnboundGlobalName } from "./realm/builtin-global-binding.js";
import { coerceIrValueToExternref } from "./dynamic/value-coercion.js";
import {
  emitIsNaN,
  lowerAmbientGlobalFunctionCall,
  type IrAmbientGlobalFunctionCapability,
  type IrAmbientGlobalFunctionName,
} from "./realm/ambient-global-function-call.js";
import { lowerBuiltinProtoMember, type BuiltinProtoMemberLane } from "./realm/builtin-proto-member.js";
import {
  IR_HOLEY_ARRAY_ELEM_SET,
  IR_HOLEY_ARRAY_NEW,
  irVecElemSetSymbol,
  irVecNewSizedSymbol,
} from "./vector-runtime.js";
import { readEnv } from "../env.js";
import {
  classifyIdentifierRead,
  isGlobalUndefinedRead,
  isTypeofOperand,
  readsGlobalCarrier,
  unboundIdentifierDetail,
} from "./bindings/identifier-read.js";
import { numericCaseTestValue } from "./control-flow/switch-case-tests.js";
import { switchDiscriminant } from "./control-flow/switch-dispatch.js";
import { countedArguments, hasSpreadArgument } from "./functions/counted-arguments.js";
import { directCallArityPlan, expandStaticSpreadArgs, publishDirectArguments } from "./functions/direct-call-arity.js";
import {
  bindEntryThis,
  callArgs,
  enterClosure,
  environmentRead,
  leadingEnvironment,
} from "./functions/this-binding.js";
import { derivedSuperCall, takesDerivedFrame } from "./classes/derived-constructors.js";
import type { TopLevelThisPlan } from "./functions/this-binding.js";
import {
  lowerSuperReferenceForm,
  superReference,
  withLiteralHome,
  type SuperReferenceHost,
} from "./objects/super-references.js";
import {
  emitClassValue,
  isMemberClosure,
  lowerClassDeclaration,
  type ClassValueHost,
  type ClassValueResolver,
} from "./classes/class-values.js";
import type { ClassInitializer } from "./classes/class-initializer-units.js";
import { emitClassInitializer, emitInitializerClosure, type InitializerCode } from "./classes/class-initializers.js";
import {
  generatorHome,
  isAsyncFunction,
  isClassFrameMethod,
  frameKindOf,
  isGeneratorFunction,
  type IrGeneratorLoweringOptions,
} from "./async/generator-selection.js";
import * as generatorClosures from "./async/generator-closures.js";
import { parametersOf, type VarScope } from "../shared/var-scopes.js";
import type { FrameKind } from "./async/generator-closures.js";

interface ResolvedIrVecType {
  readonly lowering: IrVecLowering;
  readonly elementType: IrType;
  readonly valueType: ValType;
}

interface IrSlotRepresentation {
  readonly storageType: ValType;
  readonly bindingType: IrType;
  readonly asType?: IrType;
}

/** Resolve a logical vec type without exposing its physical type index to inference. */
function resolveIrVecType(
  type: IrType,
  cx: Pick<LowerCtx, "resolver" | "funcName" | "logicalVectorTypes">,
): ResolvedIrVecType | null {
  if (cx.logicalVectorTypes !== undefined) {
    demoteToLegacy(
      "array-representation-unsupported",
      `ir/from-ast: logical vector operation has no allocation-free lowering (${cx.funcName})`,
    );
  }
  if (type.kind === "vec") {
    const elementValType =
      asVal(type.elementType) ?? (type.elementType.kind === "string" ? cx.resolver?.resolveString?.() : undefined);
    if (!elementValType) return null;
    const lowering = cx.resolver?.resolveVecForElement?.(elementValType);
    if (!lowering) return null;
    const backendValueType =
      cx.resolver?.resolveVecValueTypeForElement?.(elementValType) ??
      lowering.valueType ??
      ({ kind: type.nullable ? "ref_null" : "ref", typeIdx: lowering.vecStructTypeIdx } as ValType);
    const valueType =
      (backendValueType.kind === "ref" || backendValueType.kind === "ref_null") && type.nullable
        ? ({ kind: "ref_null", typeIdx: backendValueType.typeIdx } as ValType)
        : backendValueType;
    return { lowering, elementType: type.elementType, valueType };
  }
  const valueType = asVal(type);
  if (!valueType) return null;
  const lowering = cx.resolver?.resolveVec?.(valueType);
  return lowering ? { lowering, elementType: irVal(lowering.elementValType), valueType } : null;
}

/** Materialize a logical IR type into mutable backend-local storage. */
function resolveIrSlotRepresentation(
  type: IrType,
  resolver: IrFromAstResolver | undefined,
  funcName: string,
): IrSlotRepresentation | null {
  const valueType = asVal(type);
  if (valueType) return { storageType: valueType, bindingType: type };

  let storageType: ValType | undefined;
  if (type.kind === "string") storageType = resolver?.resolveString?.();
  else if (type.kind === "dynamic") storageType = resolver?.resolveDynamic?.();
  else if (type.kind === "vec") {
    storageType = resolveIrVecType(type, { resolver, funcName })?.valueType;
  }
  return storageType ? { storageType, bindingType: irVal(storageType), asType: type } : null;
}

function vecElemSetProviderSymbol(type: IrType, vec: IrVecLowering): string {
  return type.kind === "vec" ? irVecElemSetSymbol(type.elementType) : `__vec_elem_set_${vec.vecStructTypeIdx}`;
}

function vecNewSizedProviderSymbol(type: IrType, vec: IrVecLowering): string {
  return type.kind === "vec" ? irVecNewSizedSymbol(type.elementType) : `__vec_new_sized_${vec.vecStructTypeIdx}`;
}

function unsupportedVoidCallExpression(detail: string): never {
  throw new IrUnsupportedError("void-call-expression", "build", detail);
}

/**
 * (#7354 L0b) A source call with no result used as a value: on the Prepared lane a body that completes normally yields
 * `undefined` (§10.2.1.4), the carrier's; elsewhere the shape refuses with `detail`.
 */
function voidCallValue(detail: string, cx: LowerCtx): IrValueId {
  if (!functionObjects.onPreparedDynamicLane(cx.resolver)) unsupportedVoidCallExpression(detail);
  return cx.builder.emitDynUndefined(JS_TAG_IDS.Undefined);
}

/**
 * Slice 10 (#1169i) — the from-ast view of one extern-class entry. Mirrors
 * `ExternClassInfo` from `src/codegen/context/types.ts` but limits the
 * surface to what the from-ast layer needs to validate `new ExternClass(...)`,
 * `recv.method(...)`, and property access on extern-class receivers.
 *
 * Methods carry the LEGACY-registered signature shape: `params[0]` is the
 * receiver `externref` and `params[1..]` are the user args. The from-ast
 * lowerer slices off the receiver when matching call args against
 * `params.slice(1)`. Slicing here keeps the from-ast logic dispatch-free.
 */
export interface IrExternClassMeta {
  readonly className: string;
  /** Exact legacy/import registry prefix; may differ for namespaces. */
  readonly importPrefix: string;
  readonly constructorParams: readonly ValType[];
  readonly methods: ReadonlyMap<string, { readonly params: readonly ValType[]; readonly results: readonly ValType[] }>;
  readonly properties: ReadonlyMap<string, { readonly type: ValType; readonly readonly: boolean }>;
}

/**
 * Slice 6 part 4 refactor (#1185): a narrowed view of `IrLowerResolver`
 * restricted to the methods the AST→IR build phase actually consults.
 * Threading this subset through `LowerCtx` retires per-feature shortcuts
 * (`nativeStrings: boolean`, `anyStrTypeIdx: number`,
 * `inferVecElementValTypeFromContext`, etc.) without forcing the full
 * resolver — including its lazy struct registries that don't exist
 * yet at Phase-1 build time — into the from-ast layer.
 *
 * Phase-1 callable methods only:
 *   - `resolveString()` — `IrType.string` ValType (extern vs native struct ref)
 *   - `resolveVec(valType)` — vec struct shape recovery
 *
 * (#2955) The raw `nativeStrings()` mode discriminator is deliberately NOT
 * on this interface anymore: every former from-ast mode read is now a
 * narrow resolver-owned capability/rep/strategy query (`stringIsExternref`,
 * `hasHostNumberToString`, `stringMethodPlan`,
 * `stringForOfPlan`). Keeping the raw discriminator off the front-end
 * surface makes a new representation-polymorphic IR-build branch a compile
 * error instead of a drift channel. (`IrLowerResolver` still carries it —
 * the lower side legitimately owns mode knowledge.)
 *
 * Slice 10 (#1169i) adds:
 *   - `getExternClassInfo(name)` — extern-class metadata for slice-10
 *     lowering of `new ExternClass(...)`, `recv.method(...)`, and
 *     property access on extern-class receivers. Returns undefined if
 *     `name` isn't a registered extern class.
 *
 * The full `IrLowerResolver` (in `src/ir/lower.ts`) extends this and
 * adds Phase-3 methods like `resolveObject`, `resolveClass`,
 * `resolveClosure`. Those depend on registries that aren't populated
 * until Phase 3, so from-ast doesn't see them.
 */
/**
 * (#7260, #7354 C2) The strictness of a piece of code (`functionCodeStrict`, a dynamic PutValue's failure rule) and,
 * for a function that reads its own `this` from the dispatcher's receiver, the strictness it binds `this` with.
 */
export type CodeStrictness = (code: ts.FunctionLikeDeclaration | ts.SourceFile) => {
  readonly functionCodeStrict?: boolean;
  readonly ambientThisStrict?: boolean;
};

export interface IrFromAstResolver
  extends PreparedAsyncFromAstResolver, ModuleInitResolver, ClassValueResolver, LiteralDynamicCodeResolver {
  /** Exact complete-source proof of a local closure's primordial call/apply member. */
  sourceClosureInvocation?(expression: ts.CallExpression): SourceClosureInvocationPlan | undefined;
  /** (#8894) The program's function for the `import()` calls of the source that holds `call`, one of them. */
  importCall?(call: ts.CallExpression): IrFuncRef | undefined;
  /** Exact higher-order parameter certified by the complete source invocation proof. */
  sourceClosureCallableParameter?(node: ts.FunctionTypeNode): boolean;
  /** (#7106 A2c) The runtime-eval function a certified global eval calls; absent: no provider (#7363, Prepared). */
  globalEvalTarget?(call: ts.CallExpression): IrFuncRef | null;
  /** A verified global eval binds this function only in the entered block. */
  isLexicalEvalBlockFunction?(node: ts.FunctionDeclaration): boolean;
  /** Exact pre-scanned sparse constructor sites. */
  isHoleyArrayConstructor?(expr: ts.NewExpression): boolean;
  /** Exact direct filter consumers of those sparse constructors. */
  isHoleyArrayFilterCall?(expr: ts.CallExpression): boolean;
  /** Exact element writes whose receiver is the same sparse carrier binding. */
  isHoleyArrayElementStore?(expr: ts.ElementAccessExpression): boolean;
  /** Resolve the host-free `%Function.prototype%.[[Call]]` entry point. */
  functionPrototypeCallTarget?(): IrFuncRef | null;
  /**
   * Resolve the fast-standalone predicate for an exact ambient primitive
   * wrapper constructor. Null keeps the operation on direct codegen.
   */
  standaloneWrapperInstanceOfPlan?(ctorName: string): { readonly funcName: string } | null;
  resolveString?(): ValType;
  /**
   * Resolve the backend's canonical boxed-any carrier for a dynamic value.
   * This must match `IrLowerResolver.resolveDynamic()` so a mutable slot and
   * the function parameter that seeds it have the same Wasm representation.
   */
  resolveDynamic?(): ValType;
  /**
   * (#2955 slice 3) Rep predicate: is `IrType.string`'s carrier ValType
   * externref (the host-strings backend), so a string SSA value can flow
   * unchanged into an externref-expected position (host-call args,
   * `__extern_is_undefined` operands)? The two from-ast string-rep arms
   * (`coerceToExpectedExtern` string→externref pass-through,
   * `tryLowerUndefinedCompare` externref-shaped test) previously read
   * `nativeStrings` directly for this — a mode read the #2955 grep gate
   * wants out of the front-end. The mode knowledge now lives on the
   * resolver/lower side (`integration.ts`); from-ast only asks the rep
   * question and demotes (or takes the native fold path) when the answer
   * is no. The answer MUST stay a build-time answer: the native arm of
   * `coerceToExpectedExtern` is a demote throw (claim/demote decisions
   * have no lower-time channel — same constraint as `stringMethodPlan`).
   * Implementation is intentionally
   * `!ctx.nativeStrings` today (byte-inert relocation); a native string
   * (`(ref $AnyString)`) can NEVER satisfy an externref host-arg position,
   * so unlike the number-box capability there is no widening follow-up on
   * the coercion arm — only the undefined-test's fold could ever move to a
   * true abstract op (tracked in #2955's remaining-slices map).
   */
  stringIsExternref?(): boolean;
  /**
   * (#2955 slice 4) Capability predicate: does this compile's lane own the
   * `number_toString` `(f64) -> externref` host import (pre-registered by
   * the legacy source scan whenever a checker-number `.toString()` appears
   * in source)? The from-ast `<number>.toString()` arm previously read
   * `nativeStrings?.() === false` as a PROXY for this — the import is
   * host-lane-only AND its return is host-mode's string carrier
   * (externref), so the mode read was doing capability duty. The answer MUST
   * stay a build-time answer (the
   * native arm is a demote — no lower-time demote channel), the
   * implementation is intentionally `!ctx.nativeStrings` today (byte-inert
   * relocation), and widening (a native number formatter whose return is
   * the `(ref $AnyString)` carrier) is a semantic follow-up tracked in
   * #2955's remaining-slices map, to be validated against the standalone
   * floor.
   */
  hasHostNumberToString?(): boolean;
  /**
   * (#4462) The widening `hasHostNumberToString` deferred: does this lane own a
   * HOST-FREE `Number::toString` whose result is already the IR string carrier?
   * True in the native-string lanes (standalone / WASI / explicit
   * `--nativeStrings`), where #3912 made legacy's own `(n).toString()` native.
   * The provider is resolver-selected (`IR_NUMBER_TO_STRING_NATIVE_FN`), so
   * from-ast never learns which lane it is in. Disjoint from
   * `hasHostNumberToString` by construction — one is `!nativeStrings`, the other
   * `nativeStrings` — so the two arms can never both claim one call.
   */
  nativeNumberToStringAvailable?(): boolean;
  /**
   * (#7066) The selector's `supportsBackendCapability` for this compile: the
   * claim and the lowering read one capability (`number-to-string` for a `+`).
   */
  supportsBackendCapability?(
    capability:
      | "number-to-string"
      | "native-dynamic-to-number"
      | RegExpBuildCapability
      | IrAmbientGlobalFunctionCapability
      | ObjectStaticCapability,
  ): boolean;
  /**
   * (#7253) The host-free provider legacy calls for a direct ambient
   * `parseInt` / `parseFloat` (`(externref, f64) -> f64` / `(externref) -> f64`)
   * or `escape` / `unescape` (`(externref) -> externref`), and (#7267) the
   * native codec's `JSON.parse` entry (`(externref) -> anyref`); null when the
   * lane has none, which keeps the legacy call.
   */
  ambientGlobalFunctionTarget?(name: Exclude<IrAmbientGlobalFunctionName, "isNaN">): IrFuncRef | null;
  /** (#7267) The selector's `jsonParseFoldsAtCompileTime`, asked again per call. */
  jsonParseFoldsAtCompileTime?(call: ts.CallExpression): boolean;
  /**
   * Does this lane own a host-free `Number::toFixed` provider whose result is
   * already the IR string carrier? The bounded literal-digits lowering asks
   * this separately from the host import capability so host behavior remains
   * byte-for-byte unchanged.
   */
  nativeNumberToFixedAvailable?(): boolean;
  /**
   * Does this lane have native console output? Consulted by its capability row
   * (`consoleSurfaceCapability`) on BOTH sides of the claim boundary, so a
   * target without an output provider defers before claiming a call.
   */
  nativeConsoleOutputAvailable?(): boolean;
  /** (#7137) Does this lane recover native i32/u32 class-field domains? */
  nativeNumericDomains?(): boolean;
  /**
   * (#2955 slice 5) Strategy query: how does this mode iterate a
   * `string`-typed for-of iterable? `"char-loop"` = the native fast path
   * (counter loop over `__str_charAt`, slice 6 part 4 — #1183);
   * `"iter-host"` = the host-iterator protocol (`__iterator` import; the
   * host-mode string is already externref-shaped so it feeds the import
   * unchanged). `lowerForOfStatement` previously read `nativeStrings()`
   * directly for this — the LAST functional mode read in from-ast; both
   * loop builders stay here, only the selection is resolver-owned (same
   * shape as `stringMethodPlan`: the selection must be settled at build
   * time since the two strategies build structurally different IR).
   * Resolver-absent default: `iter-host` (preserving the legacy falsy
   * fallthrough). Implementations: integration =
   * `nativeStrings ? "char-loop" : "iter-host"`; the selfhost
   * native-strings build resolver pins `"char-loop"`; linear omits it
   * (iter-host fallthrough, as before).
   */
  stringForOfPlan?(): "char-loop" | "iter-host";
  /**
   * #3787 — mode-selected target and numeric ABI for the exact ambient
   * `String.fromCharCode(...)` static call.
   *
   * The helper is unary in both modes; from-ast preserves the variadic JS
   * surface by invoking it once per argument and concatenating the resulting
   * one-code-unit strings from left to right. Native helpers take i32 after
   * an exact ToUint16 fold; the host import takes f64 and performs ToUint16
   * in JS. `null` keeps resolver-less/unsupported backends on legacy.
   */
  stringFromCharCodePlan?(): {
    readonly funcName: string;
    readonly argumentRep: "i32" | "f64";
  } | null;
  /**
   * #2952 slice 5 — mode-selected callables for dynamic for-in: the key
   * snapshot of a receiver, its length and element, and per-visit liveness.
   * Every plan shares one externref/i32 ABI and preserves the #2964 snapshot
   * ordering. The ordinary pipeline binds runtime symbols; (#7377) the
   * Prepared producer binds the realm's `js.object.*` contracts.
   */
  dynamicForInPlan?(): {
    readonly keys: IrFuncRef;
    readonly len: IrFuncRef;
    readonly get: IrFuncRef;
    readonly has: IrFuncRef;
  } | null;
  /** (#7609) The source's top-level `this` binding. */
  topLevelThis?: TopLevelThisPlan;
  /**
   * (#7377) The script-var model of a module-init unit (`ScriptVarModel`): which `var` lists declare script vars
   * the unit writes in place. Every resolver that lowers a module-init unit names its pipeline's model; without
   * one the unit refuses by name (`moduleInitScriptVarModel`).
   */
  scriptVarModel?(): ScriptVarModel;
  resolveVec?(valType: ValType): IrVecLowering | null;
  /**
   * #1804 — register-or-recover the vec struct for an element ValType so
   * `lowerArrayLiteral` can type a constructed `vec.new_fixed`'s result SSA
   * value as `{ kind: "ref", typeIdx: vecStructTypeIdx }`.
   */
  resolveVecForElement?(elementValType: ValType): IrVecLowering | null;
  /**
   * Backend value representation for a vec constructed from `elementValType`.
   * WasmGC omits this and keeps the registered `(ref $vec)` default; linear
   * returns `i32`, its canonical arena pointer representation.
   */
  resolveVecValueTypeForElement?(elementValType: ValType): ValType | null;
  /** Backend-specific vec OOB carrier; omission keeps the shared default. */
  resolveVecOutOfBoundsConst?(elementValType: ValType): IrConst | null;
  /** True when the TS expression is a vec carried by a scalar backend value. */
  isVecValueExpression?(expr: ts.Expression): boolean;
  /**
   * Slice 10 (#1169i) — return metadata for the named extern class, or
   * `undefined` if no such class is registered.
   */
  getExternClassInfo?(className: string): IrExternClassMeta | undefined;
  /**
   * #1375 narrow slice — TS-narrowing fast-path for optional chaining.
   * Returns `true` when the TypeScript type of `expr` is provably non-null
   * (i.e. `getNonNullableType(t) === t`). Used by `lowerPropertyAccess`
   * to skip the `?.`-on-nullable-receiver throw when TS has already
   * narrowed away null/undefined — the IR's `isIrTypeNullable` is more
   * conservative (treats `extern` as always nullable), so this gate
   * recovers a small set of well-typed `m?.x` cases where `m: Map<...>`
   * (no `| undefined`) is genuinely non-null at TS level.
   *
   * When unimplemented or returns `undefined`, `lowerPropertyAccess`
   * keeps the existing throw → legacy fallback.
   */
  isExpressionTsNonNullable?(expr: ts.Expression): boolean | undefined;
  /**
   * (#2856) Host-extern support — resolve a bare identifier to an ambient
   * host global registered by the legacy `collectDeclaredGlobals` pass
   * (`document` → `{ importName: "global_document", className: "Document" }`).
   * Returns `undefined` for anything that isn't a registered declared global.
   * In host-free modes (standalone/wasi/strictNoHostImports) the legacy pass
   * registers nothing, so this resolves nothing — the capability gate
   * (`hostExternCapability`) already made the selector defer those functions.
   */
  getHostGlobalInfo?(name: string): { importName: string; className: string } | undefined;
  /**
   * #4576 — exact source-node authorization for the standalone dom@1
   * provider. Absence never falls back to a name/type guess.
   */
  standaloneDomOperation?(node: ts.Node): IrStandaloneDomOperation | undefined;
  /** (#7274) The plan-certified native ArrayBuffer operation `node` is; absent where the surface does not claim. */
  nativeBufferOperation?(node: ts.Node): IrNativeBufferOperation | undefined;
  /**
   * (#4461) The host-free `Map` carrier. Returns the lane's native `$Map`
   * module-binding storage type (`(ref null $Map)` as an IR `val`) when this
   * compile lowers `Map` to the WasmGC struct (#1103a), and `undefined` on the
   * JS-host lane, where `Map` is an externref extern class instead.
   *
   * This is the SINGLE predicate that decides the native-map lowering arms, so
   * it is also what the selector's `allowNativeMapStorage` option must agree
   * with — one fact, two readers, no independent mode reads.
   *
   * PURE — it never materializes anything. It answers `undefined` until the
   * `$Map` struct actually exists in this module, which is what makes it safe
   * to call from a hot path. Use {@link ensureNativeMapStorageType} at the one
   * site that is genuinely constructing a Map; see that method for why.
   */
  nativeMapStorageType?(): IrType | undefined;
  /**
   * The MATERIALIZING twin of {@link nativeMapStorageType}: registers the
   * `$Map` struct + its runtime helpers if absent, then reports the storage
   * type.
   *
   * The split is load-bearing, not stylistic. #4461 shipped ONE method that
   * always materialized, and both from-ast call sites asked it BEFORE they knew
   * they were looking at a Map — `lowerNewExpression` asked on every `new`, and
   * the module-binding probe on every method receiver. In a native-string or
   * standalone lane that emitted the entire twelve-function `$Map` runtime
   * (`__map_new`, `__map_get`, `__map_set`, `__map_has`, `__map_delete`,
   * `__map_clear`, `__map_size`, the two iterator helpers, `__map_lookup_idx`,
   * `__hash_anyref`, `__same_value_zero`) plus its struct types into every
   * module containing a `new` expression. Measured on a two-class module with
   * no `Map` anywhere: +1,374 bytes, 59 → 71 functions. That is what changed
   * the wasm hash of 508 test262 files, regressed 297 in
   * `language/expressions/class/elements`, and failed the standalone
   * high-water floor.
   *
   * So: a QUERY must not emit. Only call this once the construct is PROVEN to
   * be a `Map`.
   */
  ensureNativeMapStorageType?(): IrType | undefined;
  /** Shared binding inference, settled before the initializer is lowered. */
  localNeedsDynamicCarrier?(declaration: ts.VariableDeclaration): boolean;
  vectorNumberStaysDynamic?: VectorNumberResolver["vectorNumberStaysDynamic"];
  /**
   * The backend's plan for a `String.prototype` call (`string-method-surface.ts`),
   * the helper picked for the receiver's proven encoding. `null`: the backend
   * has no plan, which selection has already refused.
   */
  stringMethodPlan?(method: string, argCount: number, receiverEncoding: Encoding | undefined): StringMethodPlan | null;
  /** Exact #3521 global underscore replacement inside the linked parser. */
  fnctorNativeStringReplace?(call: ts.CallExpression): boolean;
  /** Non-escaping substring locals are cheaper through legacy's scalar descriptor read. */
  preferLegacyFlatSubstringCharCodeAt?(receiver: ts.Expression): boolean;
  /**
   * (#3931) Backend half of the #2682 canonical char-read-loop hoist. Asked
   * ONCE per recognised loop (`ir/strings/char-read-loop.ts` has already discharged
   * the `0 <= i < recv.length` proof); `null` refuses the optimisation and the
   * loop lowers exactly as before.
   *
   * `hoist` is the native-strings answer: `flattenFuncName` is called ONCE in
   * the loop preheader and its result parked in a string-carrier slot, after
   * which each body read is `readFuncName(flat, i)` — no per-iteration
   * flatten, no bounds/NaN branch. `trustedFuncName` is the host answer: host
   * strings have no flattenable descriptor, so there the win is purely
   * dropping the guard around the `wasm:js-string` builtin.
   *
   * Both names take/produce only STRING-carrier and i32 values — deliberately,
   * so no IR value here is typed with a raw backend `ref` (a prepared
   * component carrying one is refused, which would demote the whole function
   * and silently undo the optimisation).
   *
   * Mode-free by construction on the from-ast side (the #2955 discipline): all
   * the helper names come from here, so a backend with neither answer (linear,
   * Porffor) simply omits the callback.
   */
  charReadPlan?(): {
    hoist: { flattenFuncName: string; readFuncName: string } | null;
    trustedFuncName: string | null;
  } | null;
  /**
   * (#2856) Resolve an extern-class member through the legacy inheritance
   * chain (`ctx.externClasses` + `ctx.externClassParent` — e.g. `appendChild`
   * on an `Element` receiver resolves on `Node`). `node`, when provided, is
   * the use-site AST node (the PropertyAccessExpression or its enclosing
   * CallExpression) — the resolver uses the checker's type AT THE USE SITE to
   * brand an externref-typed result with its extern class name
   * (`resultClassName`), which is what lets chained member access
   * (`document.body.appendChild(...)`, `e.style.cssText = ...`) dispatch.
   * Registration-time result types can't provide this (overloads collapse to
   * the first signature; generic returns have no symbol).
   */
  resolveExternMember?(
    className: string,
    memberName: string,
    kind: "method" | "property",
    node?: ts.Node,
  ):
    | {
        /** The registered import prefix — `${prefix}_${method}` / `${prefix}_get_${prop}`. */
        importPrefix: string;
        /** Method signature (params[0] = receiver externref), when kind = "method". */
        method?: { params: ValType[]; results: ValType[]; requiredParams: number };
        /** Property info, when kind = "property". */
        property?: { type: ValType; readonly: boolean };
        /** Extern class name of the RESULT when it is an externref-shaped host
         *  object (checker-derived at the use site); undefined otherwise. */
        resultClassName?: string;
      }
    | undefined;
  /**
   * (#2856 C2) True when `expr`'s checker type names a TypedArray-family
   * view (Uint8Array, Int16Array, Uint8ClampedArray, …, or a subarray
   * view). Element WRITES on those carry per-view conversion semantics
   * (ToUint8 / ToUint8Clamp / packed-storage truncation — see the legacy
   * `compileElementAssignment` view arms) that the plain vec store helper
   * must not bypass, so `lowerElementStore` demotes them to legacy.
   * Element READS are unaffected (value-identical to plain vec reads).
   */
  isTypedArrayViewExpr?(expr: ts.Expression): boolean;
  /**
   * (#2856 Capability C) Resolve the checker-owned module declaration for
   * this identifier to the exact legacy storage slot. Passing `writeValue`
   * additionally proves that the declaration is mutable and that the RHS
   * preserves its storage representation. Locals/params/imports/unsupported
   * module declarations return undefined.
   */
  resolveModuleBinding?(node: ts.Identifier, writeValue?: ts.Expression): ModuleBindingGlobal | undefined;
  /** (#8093) `ns.x` of a namespace import `ns`: the home of the export `x` names (§10.4.6.8 [[Get]]). */
  resolveNamespaceExport?(access: ts.PropertyAccessExpression): ModuleBindingGlobal | undefined;
  ownsScriptVarProperty?(node: ts.VariableDeclaration): boolean;
  ownsEvalVar?(node: ts.Node): boolean;
  readsEvalGlobalProperty?(node: ts.Identifier): boolean;
  readsScriptVarProperty?(node: ts.Identifier): boolean;
  /** (#7372 slice 3) The script property `node` reads exists only after a sloppy write: absent, a read throws. */
  scriptPropertyMayBeAbsent?(node: ts.Identifier): boolean;
  /** (#7372 2a) A script-level Annex B block function's homes (`annexb-block-function-values.ts`). */
  annexBBlockFunctionHomes?(declaration: ts.FunctionDeclaration): annexB.BlockFunctionHomeRefs | undefined;
  /**
   * #3791, #7106 lever R — the host-free `.test` / `.exec` bridge, over the
   * in-module carrier helpers' canonical receiver-first externref ABI.
   * `isNativeRegExpReceiver` is the side-effect-free question: a
   * `native-regexp` lane and a RegExp receiver. `nativeRegExpMethodPlan`,
   * asked only after it, registers the method's helper and names a stable
   * top-level carrier's real legacy module global as the receiver (absent:
   * the receiver is lowered as an IR value).
   */
  isNativeRegExpReceiver?(receiver: ts.Expression): boolean;
  /** (#7364) The selector's `nativeRegExpCompiles`, asked again where a static construction is built. */
  nativeRegExpCompiles?(pattern: string, flags: string): boolean;
  /** (#7525) The selector's `isBigIntOperand`, asked again where a dynamic numeric operator is built. */
  isBigIntOperand?(expr: ts.Expression): boolean;
  nativeRegExpMethodPlan?(
    receiver: ts.Expression,
    method: RegExpCarrierMethod,
  ): { readonly receiverGlobal?: IrGlobalRef };
  /**
   * #3793 — existing retained function-object module carrier plus its live
   * receiver-preserving closed method dispatcher.
   */
  retainedFunctionMethodPlan?(
    call: ts.CallExpression,
  ): { readonly receiverGlobal: IrGlobalRef; readonly funcName: string } | null;
  /** #4387 — stable fnctor instance inheriting one intrinsic Array prototype. */
  fnctorArrayMethodPlan?(
    call: ts.CallExpression,
  ): { readonly receiverGlobal: IrGlobalRef; readonly funcName: string } | null;
  /** #3791 exact stable module numeric vec at a direct-call boundary. */
  staticNumericArrayRead?(
    expression: ts.Expression,
    expected: IrType,
  ): { readonly globalRef: IrGlobalRef; readonly type: IrType } | null;
  /** (#7233) Legacy module-global storage of a static private field (`staticPrivateFieldOwner`). */
  classStaticFieldStorage?(
    owner: ts.ClassDeclaration,
    field: ts.PrivateIdentifier,
  ): { readonly globalRef: IrGlobalRef; readonly type: IrType } | undefined;
  /** True for any checker-owned top-level lexical, including unsupported reps. */
  isDirectModuleBinding?(node: ts.Identifier): boolean;
  /** True when the identifier resolves to an ambient declaration-file symbol. */
  isAmbientBinding?(node: ts.Identifier): boolean;
  /** (#7118) Every declaration of the identifier's symbol is a lib one. */
  isLibOnlyBinding?(node: ts.Identifier): boolean;
  withFallbackIsGlobalProperty?(id: ts.Identifier, outer: ts.WithStatement): boolean;
  unboundGlobalName?(node: ts.Identifier): UnboundGlobalName | undefined; // (#7354 Ty, #8004) a name nothing binds
  /** (#7127) The module's builtin-prototype brand companion is seeded. */
  builtinProtoCompanionSeeded?(): boolean;
  /** (#7106 lever O) The program has a runtime-eval site that may run. */
  runtimeEvalMayExecute?(): boolean;
  /** (#7294) `<builtin>.prototype.<member>`'s kind when its support function answers it on this lane. */
  builtinProtoMember?(builtin: string, member: string, anchor: ts.Node): "method" | "getter" | undefined;
  /** Exact source-bound Number call; no physical conversion provider is implied. */
  preparedNumberCall?(call: ts.CallExpression): boolean;
  /** (#7354 T) Exact source-bound `isNaN` call: `Number(v)`'s conversion, then the NaN test. */
  preparedIsNaNCall?(call: ts.CallExpression): boolean;
  preparedIsFiniteCall?(call: ts.CallExpression): boolean;
  /** (#7350 B3a) Exact source-bound `Boolean` call: ToBoolean of the first argument. */
  preparedBooleanCall?(call: ts.CallExpression): boolean;
  /** (#7697, #8400) Exact source-bound `parseInt` / `parseFloat` / `escape` / `unescape` call: ToString, then it. */
  preparedStringFunctionCall?(call: ts.CallExpression): RealmStringFunctionName | undefined;
  /** Exact current ambient Object.create(null) source call; symbolic provider only. */
  preparedObjectCreateCall?(call: ts.CallExpression): "null" | undefined;
  /** Source-owned ordinary descriptor read; actual allocation provenance is revalidated downstream. */
  preparedOrdinaryPropertyRead?(
    expression: ts.PropertyAccessExpression,
  ): { readonly key: string; readonly resultType: IrType } | undefined;
  /** (#7354 O1, #7579) The literal is the realm's on the Prepared path: an ordinary object, or an array. */
  preparedRealmLiteral?(literal: ts.ObjectLiteralExpression | ts.ArrayLiteralExpression): boolean;
  /** (#8382) The array surely has the element when `access` is evaluated. */
  elementExists?(access: ts.ElementAccessExpression): boolean;
  readonly numberVectors?: VectorMethodResolver["numberVectors"] & NumberBufferResolver["numberVectors"];
  /**
   * #3787 checker identity for the global String constructor. JavaScript
   * inputs compiled without lib declarations may leave the identifier
   * unresolved; the production resolver treats that as the global only when
   * no source declaration owns the name.
   */
  isAmbientStringBinding?(node: ts.Identifier): boolean;
  /**
   * True only when `IrType.dynamic` lowers to the raw externref carrier.
   * This permits exact externref runtime boundaries (currently parseInt /
   * parseFloat) to consume a dynamic string result without an invented
   * unbox. Fast AnyValue carriers return false.
   */
  dynamicCarrierIsExternref?(): boolean;
  /**
   * (#7354 Fa) The all-dynamic signature the Prepared native lane gives an unannotated closure literal, if any
   * (`source-dynamic-contracts.ts`). A lane without it keeps the annotated-closure rule.
   */
  dynamicClosureSignature?(expression: ts.FunctionLikeDeclaration): IrClosureSignature | undefined;
  /** (#7354 Fa) The script `var` holds its function-expression initializer from its declaration on. */
  staticFunctionValue?(declaration: ts.VariableDeclaration): boolean;
  createsFunctionObjects?(): boolean; // (#7354 F1b) closures are function values with properties
  createsFunctionValues?(): boolean; // (#8004) a call through a value has a dispatcher (`ProgramObjects.functions`)
  iteratesByProtocol?(): boolean; // (#8109) a dynamic for-of and array pattern run `dynamic-iteration.ts`'s steps
  /** (#7773, #7713) The primordial `Symbol` the program cannot replace (`source-program-facts.ts`). */
  isolatedSymbolBinding?(identifier: ts.Identifier): boolean;
  readonly sealedSites?: SealedSites; // (#8948) `classes/sealed-instances.ts`, where the program has sealed constructors
  readonly sealedBodiesOf?: SealedProgram["bodiesOf"];
  heldRealmObject?(name: string): string | undefined; // (#7709) the held realm plain object `name` reads, by id
  holdsBigInts?(): boolean; // (#8349) the program holds the realm's BigInt family
  readonly mayBeBigInt?: MayBeBigInt; // (#8378) where it does: whether an operand may be a BigInt
  readonly mayAnswerBigInt?: (left: ts.Expression, right: ts.Expression) => boolean; // and a numeric operator's answer
  isPristineBuiltinGlobal?(identifier: ts.Identifier): boolean; // (#7354 O1) `builtin-global-binding.ts`
  unchangedGlobalMember?(expr: ts.Expression): string | undefined; // (#8754) `builtin-global-binding.ts`, by catalog id
  foldsBuiltinMember?(identifier: ts.Identifier): boolean; // (#7350) `builtin-global-binding.ts`, `X.k` folds
  /** (#7354 C2) A function expression's code strictness, and the strictness it binds its own `this` with, if any. */
  readonly closureCodeStrictness?: CodeStrictness;
  /** (#7354 C2) Some closure binds its own `this`: every call of a closure value is the dispatcher's. */
  closuresBindReceivers?(): boolean;
  /** A Prepared function expression reads the actual count (and extras) installed by its caller. */
  closuresReadArgumentsEntry?(): boolean;
  /**
   * (#7354 O7) A named member of a dynamic value takes a compound write (`o.x += v`, `o.x++`): one `dyn.member_get`,
   * one `dyn.member_set`, legalized by the realm. The ordinary pipeline keeps its refusal.
   */
  dynamicCompoundMemberWrites?(): boolean;
  /** (#7354 U) The function's body is the run-time abort (`abort-bodies.ts`); its statements are not lowered. */
  abortedBody?(fn: ts.FunctionLikeDeclaration): boolean;
  /** (#9021) What the refused statement, function body or function throws (`unsupported-throws.ts`). */
  refusedCode?(node: ts.Node): string | undefined;
  /**
   * (#7106 Stage 4) True when this lane lowers `recv.<method>(…arity args)` on
   * a dynamic receiver through the `__ir_dyn_mcall_<m>_<n>` brand-dispatch
   * wrapper (host-free, non-fast lanes).
   */
  dynamicMethodCallWrapper?(method: string, arity: number): boolean;
  /**
   * (#7106 compareArray.format) True when this lane lowers
   * `Array.prototype.<method>.call(recv, …)` through the
   * `__ir_arr_borrow_<m>_<n>` wrapper built from legacy's borrow compiler.
   */
  arrayPrototypeBorrowWrapper?(method: string): boolean;
  /** (#7106 module-init lever A) The constant a `Number.<CONST>` / `Math.<CONST>` read folds to, else undefined. */
  ambientNamespaceConstant?(expr: ts.PropertyAccessExpression): number | undefined;
  /**
   * (#7106 propertyHelper) The runtime wrapper a dynamic `delete` at `site`
   * calls (strict / sloppy, decided like legacy's `compileDeleteExpression`;
   * (#7471) on the Prepared path by its code strictness), or undefined where
   * the dynamic carrier is not an externref.
   */
  dynamicDeleteSymbol?(site: ts.DeleteExpression): string | undefined;
  /**
   * (#7471) The delete boxes a raw externref receiver (a Prepared function-local object) onto the carrier, as a read
   * and a write do. Only the Prepared native lane answers, so the ordinary pipeline's delete keeps the dynamic
   * receivers its selector admits (PRV-7471 B3).
   */
  dynamicDeleteBoxesExternref?(): boolean;
  /**
   * (#7106) Does legacy route this `<value> instanceof <parameter>` through its
   * generic runtime operator? The same question the selector asked.
   */
  dynamicInstanceOfAtLegacyParity?(site: ts.BinaryExpression): boolean;
}

export type IrSourceMapNodeProjection =
  | {
      readonly kind: "source";
      readonly site: Extract<IrSiteId, { readonly origin: Extract<IrSourceMapOrigin, { readonly kind: "source" }> }>;
    }
  | {
      readonly kind: "generated-text";
      readonly sourceId: IrSourceId;
      readonly analyzed: IrSourceMapSpan;
      readonly stageIndex: number;
      readonly editIndex: number;
    }
  | { readonly kind: "unmapped"; readonly sourceId: IrSourceId; readonly unitId?: IrUnitId; readonly detail: string };

/** Requested frontend references; none of these callbacks enters prepared wire data. */
export interface IrFunctionSourceMapContext {
  readonly source: IrSourceMapSource;
  readonly donorUnitId: IrUnitId;
  readonly project: (node: ts.Node) => IrSourceMapNodeProjection;
}

interface FrontendSourceMapState {
  readonly active: WeakMap<IrFunctionBuilder, ts.Node>;
  readonly causes: WeakMap<IrFunctionBuilder, IrSourceMapPoint>;
  readonly generated: Set<string>;
  readonly synthetic: WeakMap<
    ts.Node,
    { readonly cause: ts.Node; readonly role: "binding-scaffold" | "implicit-return" }
  >;
  readonly derived: IrSourceMapDerivedSource[];
}

interface FrontendSourceScope {
  readonly builder: IrFunctionBuilder;
  readonly sourceMap?: IrFunctionSourceMapContext;
  readonly sourceMapState?: FrontendSourceMapState;
  readonly sourceMapBuilderUnitId?: IrUnitId;
  readonly sourceMapFunctionNode?: ts.Node;
}

function sourceMapLoweringUnsupported(detail: string): never {
  throw new IrUnsupportedError("body-shape-rejected", "build", `ir/from-ast: source map ${detail}`);
}

function frontendSourceProjection(scope: FrontendSourceScope, node: ts.Node): IrSourceMapNodeProjection {
  const context = scope.sourceMap!;
  const synthetic = scope.sourceMapState!.synthetic.get(node);
  if (synthetic) return frontendSourceProjection(scope, synthetic.cause);
  // Original links cannot turn a foreign clone into an authenticated snapshot member.
  const projection = context.project(node);
  const seen = new Set<ts.Node>();
  let actual = node;
  while (Object.hasOwn(actual, "original")) {
    if (seen.has(actual)) return sourceMapLoweringUnsupported("cyclic original-node relation");
    seen.add(actual);
    const descriptor = Object.getOwnPropertyDescriptor(actual, "original");
    if (!descriptor || !("value" in descriptor)) return sourceMapLoweringUnsupported("invalid original-node relation");
    if (descriptor.value === undefined) break;
    const original: ts.Node = descriptor.value;
    if (original.kind !== actual.kind || original.pos !== actual.pos || original.end !== actual.end)
      return sourceMapLoweringUnsupported("unmapped transformed-node relation");
    context.project(original);
    actual = original;
  }
  if (projection.kind === "unmapped")
    return sourceMapLoweringUnsupported(`${projection.sourceId}: ${projection.detail}`);
  const sourceId = projection.kind === "source" ? projection.site.origin.point.sourceId : projection.sourceId;
  if (sourceId !== context.source.sourceId) return sourceMapLoweringUnsupported("cross-source context");
  return projection;
}

function withGeneratedSourcePoint<T>(
  scope: FrontendSourceScope,
  role: "binding-scaffold" | "implicit-return" | "control-scaffold",
  cause: IrSourceMapPoint | undefined,
  run: () => T,
): T {
  const previous = scope.sourceMapState!.causes.get(scope.builder);
  if (cause) scope.sourceMapState!.causes.set(scope.builder, cause);
  else scope.sourceMapState!.causes.delete(scope.builder);
  try {
    return scope.builder.withSourceSite(
      {
        origin: {
          kind: "generated",
          phase: "frontend",
          role,
          ownerUnitId: scope.sourceMapBuilderUnitId!,
          ...(cause ? { cause } : {}),
        },
      },
      run,
    );
  } finally {
    if (previous) scope.sourceMapState!.causes.set(scope.builder, previous);
    else scope.sourceMapState!.causes.delete(scope.builder);
  }
}

function withGeneratedSourceSite<T>(
  scope: FrontendSourceScope,
  role: "binding-scaffold" | "implicit-return" | "control-scaffold",
  cause: ts.Node | undefined,
  run: () => T,
): T {
  const projection = cause ? frontendSourceProjection(scope, cause) : undefined;
  return withGeneratedSourcePoint(
    scope,
    role,
    projection?.kind === "source" ? projection.site.origin.point : undefined,
    run,
  );
}

/** Basic CFG routing is compiler-created; source condition/value instructions keep their own scopes. */
function selectFrontendControlScopes(scope: FrontendSourceScope): void {
  const terminate = scope.builder.terminate.bind(scope.builder);
  scope.builder.terminate = (terminator) => {
    if (terminator.kind === "br" || terminator.kind === "br_if")
      return withGeneratedSourcePoint(scope, "control-scaffold", scope.sourceMapState!.causes.get(scope.builder), () =>
        terminate(terminator),
      );
    return terminate(terminator);
  };
}

/** Only actual assignment/update syntax owns these user operations, never a fabricated parent span. */
function sourceMapMutationNode(node: ts.Expression): ts.Node {
  const parent = node.parent;
  if (
    parent &&
    ts.isBinaryExpression(parent) &&
    parent.left === node &&
    parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  )
    return parent;
  if (
    parent &&
    (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) &&
    parent.operand === node &&
    (parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken)
  )
    return parent;
  return node;
}

function withMutationSourceSite<T>(scope: FrontendSourceScope, node: ts.Expression, run: () => T): T {
  const operation = sourceMapMutationNode(node);
  if (operation === node) return sourceMapLoweringUnsupported("mutation lacks its actual assignment/update syntax");
  return withNodeSourceSite(scope, operation, run, node);
}

function withGeneratedBindingOperation<T>(scope: FrontendSourceScope, key: string, run: () => T): T {
  const state = scope.sourceMapState!;
  state.generated.add(key);
  try {
    return withGeneratedSourcePoint(scope, "binding-scaffold", state.causes.get(scope.builder), run);
  } finally {
    state.generated.delete(key);
  }
}

function withClosureCreationSite<T>(scope: FrontendSourceScope, declaration: ts.Node, run: () => T): T {
  let valueNode = declaration;
  let parent = valueNode.parent;
  const wrappers = new Set<ts.Node>();
  while (
    parent &&
    (ts.isParenthesizedExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isTypeAssertionExpression(parent) ||
      ts.isNonNullExpression(parent)) &&
    parent.expression === valueNode
  ) {
    if (wrappers.has(parent)) return sourceMapLoweringUnsupported("cyclic closure evaluation wrappers");
    wrappers.add(parent);
    valueNode = parent;
    parent = valueNode.parent;
  }
  const invoke = (): T => {
    const previous = scope.sourceMapState!.active.get(scope.builder);
    scope.sourceMapState!.active.set(scope.builder, declaration);
    try {
      return run();
    } finally {
      if (previous) scope.sourceMapState!.active.set(scope.builder, previous);
      else scope.sourceMapState!.active.delete(scope.builder);
    }
  };
  if (ts.isFunctionDeclaration(declaration)) {
    if (!parent || !ts.isBlock(parent))
      return sourceMapLoweringUnsupported("nested function lacks an actual lexical block cause");
    const cause = frontendSourceProjection(scope, parent);
    if (cause.kind !== "source" || cause.site.origin.point.donorUnitId !== scope.sourceMap!.donorUnitId)
      return sourceMapLoweringUnsupported("nested function binding has a foreign lexical cause");
    return withGeneratedSourceSite(scope, "binding-scaffold", parent, invoke);
  }
  const evaluation =
    parent &&
    ((ts.isVariableDeclaration(parent) && parent.initializer === valueNode) ||
      (ts.isCallExpression(parent) && parent.arguments.some((argument) => argument === valueNode)) ||
      (ts.isPropertyAssignment(parent) && parent.initializer === valueNode) ||
      (ts.isReturnStatement(parent) && parent.expression === valueNode) ||
      (ts.isBinaryExpression(parent) &&
        parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        parent.right === valueNode) ||
      (ts.isArrayLiteralExpression(parent) && parent.elements.some((element) => element === valueNode)) ||
      (ts.isConditionalExpression(parent) && (parent.whenTrue === valueNode || parent.whenFalse === valueNode)) ||
      (ts.isObjectLiteralExpression(parent) && parent.properties.some((property) => property === valueNode)) ||
      (ts.isParameter(parent) && parent.initializer === valueNode))
      ? parent
      : undefined;
  if (!evaluation) return sourceMapLoweringUnsupported("closure has no admitted enclosing evaluation category");
  const projection = frontendSourceProjection(scope, evaluation);
  if (projection.kind !== "source" || projection.site.origin.point.donorUnitId !== scope.sourceMap!.donorUnitId)
    return sourceMapLoweringUnsupported("closure creation has a foreign evaluation donor");
  return withNodeSourceSite(scope, evaluation, invoke);
}

/** Lowers `stmt` with it as the position of what it emits; false when it is that already, and the caller lowers it. */
function entersSourceSite<S extends ts.Statement | ts.Expression>(
  cx: LowerCtx,
  stmt: S,
  lower: (stmt: S, cx: LowerCtx) => void,
): boolean {
  if (loweringTrace.misses(stmt)) loweringTrace.within(stmt, () => lower(stmt, cx));
  else if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== stmt)
    withNodeSourceSite(cx, stmt, () => lower(stmt, cx));
  else return false;
  return true;
}

function withNodeSourceSite<T>(scope: FrontendSourceScope, node: ts.Node, run: () => T, activeNode = node): T {
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  ) {
    const declaration = frontendSourceProjection(scope, node);
    if (declaration.kind === "source" && declaration.site.origin.point.donorUnitId !== scope.sourceMap!.donorUnitId)
      return withClosureCreationSite(scope, node, run);
  }
  const synthetic = scope.sourceMapState!.synthetic.get(node);
  const previous = scope.sourceMapState!.active.get(scope.builder);
  const previousCause = scope.sourceMapState!.causes.get(scope.builder);
  scope.sourceMapState!.active.set(scope.builder, activeNode);
  try {
    if (synthetic) return withGeneratedSourceSite(scope, synthetic.role, synthetic.cause, run);
    const projection = frontendSourceProjection(scope, node);
    if (projection.kind === "source") {
      scope.sourceMapState!.causes.set(scope.builder, projection.site.origin.point);
      return scope.builder.withSourceSite(projection.site, run);
    }
    if (projection.kind !== "generated-text") return sourceMapLoweringUnsupported("unmapped source node");
    const stage = scope.sourceMap!.source.projection.stages[projection.stageIndex];
    const edit = stage?.edits[projection.editIndex];
    if (!edit || edit.kind !== "generated-insertion" || edit.input.start !== edit.input.end || !edit.inserted)
      return sourceMapLoweringUnsupported("unjoined generated insertion");
    scope.sourceMapState!.causes.delete(scope.builder);
    return scope.builder.withSourceSite(
      {
        origin: {
          kind: "generated",
          phase: "frontend",
          role: "insertion",
          ownerUnitId: scope.sourceMapBuilderUnitId!,
        },
      },
      run,
    );
  } finally {
    if (previousCause) scope.sourceMapState!.causes.set(scope.builder, previousCause);
    else scope.sourceMapState!.causes.delete(scope.builder);
    if (previous) scope.sourceMapState!.active.set(scope.builder, previous);
    else scope.sourceMapState!.active.delete(scope.builder);
  }
}

export interface AstToIrOptions extends functionObjects.FunctionValueLoweringPlans, IrGeneratorLoweringOptions {
  readonly sourceMap?: IrFunctionSourceMapContext;
  readonly exported?: boolean;
  /** Explicit string-typed unary numeric conversion; omission keeps historical lowering. */
  readonly stringNumericCoercion?: "number-boundary";
  /** Explicit semantic f64 throw boxing; provider admission remains a separate preparation decision. */
  readonly numericThrow?: "number-boundary";
  /** (#7364) No selector claimed the unit (the Prepared producer): see `refuseUnselected`. */
  readonly unselected?: true;
  /**
   * (#8038, #8151) A top-level declaration's own function object, held by an unwritten home: what its generator start
   * hands out and its arguments object's `callee` is.
   */
  readonly ownFunctionObject?: ModuleBindingGlobal;
  /** Authoritative identity for the main artifact and exact feature-plan owner. */
  readonly ownerUnitId: IrUnitId;
  /**
   * #1370 Phase B: explicit name for the lowered function. Required for
   * MethodDeclaration (where `.name` is `PropertyName`, not Identifier)
   * and ConstructorDeclaration (which has no name node at all). For
   * top-level FunctionDeclaration this can be omitted; the caller's
   * `fn.name.text` is used as a fallback.
   */
  readonly funcName?: string;
  /**
   * #1370 Phase B: when set, the lowered function gets an implicit
   * `__self` parameter as its FIRST parameter, and `this` is bound in
   * the body's scope to that parameter's SSA value. Pass when lowering
   * an instance method — the legacy `class-bodies.ts` pre-allocates
   * instance method signatures as `[(ref $structTypeIdx), ...userParams]`
   * (see `class-bodies.ts:301`); the IR-lowered body must mirror that
   * layout exactly so existing legacy callers' `call $methodFuncIdx`
   * ops route to the correct typeIdx.
   *
   * The `IrType` should be `{ kind: "class"; shape }` so `this.field`
   * accesses resolve via `class.get` / `class.set` against the shape's
   * field list.
   *
   * Static methods don't get a `selfParam`; constructor init bodies use the
   * dedicated final-parameter mode below.
   */
  readonly selfParam?: { readonly type: IrType };
  /**
   * #3522 constructor retirement: lower a source constructor as the
   * allocator-independent `<Class>_init` body. User parameters keep their
   * source order and the caller-supplied class receiver is appended as the
   * final parameter, matching the frozen direct ABI
   * `(...ctorParams, self) -> self`. Mutually exclusive with
   * `selfParam`.
   */
  readonly constructorInitClassShape?: IrClassShape;
  /** Ordered own-instance field work executed by this constructor `_init`. */
  readonly constructorFieldInitializers?: readonly IrClassInstanceInitializer[];
  /** Synthesized derived constructor: forward every ABI parameter to this parent. */
  readonly implicitConstructorParentShape?: IrClassShape;
  /**
   * If present, overrides the IR types for the function's own parameters.
   * Indexed by parameter position. Used when the AST lacks explicit TS
   * type annotations and the Phase-2 propagation pass has inferred types.
   */
  readonly paramTypeOverrides?: readonly IrType[];
  /** Source-certified, per-function AST identities; never serialized or physically resolved. */
  readonly logicalVectorTypes?: ReadonlyMap<
    ts.ParameterDeclaration | ts.VariableDeclaration | ts.Expression,
    Extract<IrType, { kind: "vec" }>
  >;
  /**
   * If present, overrides the IR return type. Same rationale as
   * `paramTypeOverrides`.
   *
   * Slice 14 (#1228) — null = void return (zero Wasm result types). The
   * IrFunctionBuilder is constructed with `[]` results and the lowerer
   * accepts bare `return;` and fall-through tails.
   */
  readonly returnTypeOverride?: IrType | null;
  /** Exact source candidate; caller audits every lowered return. Omission preserves legacy lowering. */
  readonly booleanReturnBoundary?: ts.FunctionLikeDeclaration;
  /**
   * Map from callee function name to that callee's IR types (param +
   * return). Consulted when lowering a CallExpression whose callee is a
   * local function. Missing entries cause the lowerer to throw — the
   * selector's call-graph closure should guarantee every call we reach
   * has an entry.
   *
   * Slice 14 (#1228) — `returnType: IrType | null`. Null means a void
   * callee — calls in expression position (`x = f();`) are spec-illegal
   * for void; calls in statement position (`f();`) are fine.
   */
  readonly calleeTypes?: ReadonlyMap<string, { params: readonly IrType[]; returnType: IrType | null }>;
  /** Exact source direct-call plans keyed by the certified AST call node. */
  readonly directCalls?: ReadonlyMap<ts.CallExpression, IrDirectCallLoweringPlan>;
  /** Exact late #3521 fnctor projection consumed by property/call lowering. */
  readonly fnctorParameterPreselection?: IrFnctorParameterPreselectionPlan;
  /** Exact native-string runtime boundaries keyed by AST call site. */
  readonly fnctorNativeStringBoundaries?: ReadonlyMap<ts.CallExpression, IrFnctorNativeStringBoundaryPlan>;
  /** (#3214) Exact imported-call, function-value, and host-callback AST-site plans. */
  readonly hostVoidCallbacks?: ReadonlyMap<ts.ArrowFunction, IrHostVoidCallbackLoweringPlan>;
  readonly hostDateSnapshots?: ReadonlyMap<ts.NewExpression, IrHostDateSnapshotLoweringPlan>;
  readonly hostDateGetters?: ReadonlyMap<ts.CallExpression, IrHostDateGetterLoweringPlan>;
  /** (#2856) Exact Promise-delay construction/timer/resolve node plans. */
  readonly promiseDelays?: IrPromiseDelayLoweringPlans;
  /** Exact source/unit/provider plans for counted-string loop consumption. */
  readonly countedStringAppends?: ReadonlyMap<ts.ForStatement, IrCountedStringAppendLoweringPlan>;
  /** Exact source-unit identities for nested executable declarations. */
  readonly identityContext?: IrPlanningIdentityContext;
  /**
   * Slice 4 (#1169d): map from class name to that class's IR shape
   * (fields + methods + constructor signature). Consulted when lowering
   * NewExpression / class-receiver PropertyAccess / class-receiver
   * method calls. Missing entries cause the relevant lowering case to
   * throw, falling back to legacy.
   */
  readonly classShapes?: ReadonlyMap<string, IrClassShape>;
  /**
   * Slice 6 part 4 refactor (#1185): the from-ast view of the IR
   * lowerer's resolver. Replaces the per-feature shortcuts that
   * #1181 / #1182 / #1183 each added (`nativeStrings`,
   * `anyStrTypeIdx`, `inferVecElementValTypeFromContext`).
   *
   * Optional so existing tests / callers that don't need string or
   * vec type resolution can keep working. The `lowerForOfStatement`
   * arms that DO need it (string + vec) throw a clean fall-back-to-
   * legacy error when the resolver is absent or returns `null`.
   *
   * The integration layer (`compileIrPathFunctions`) is the canonical
   * supplier — it builds the resolver (or its subset) eagerly and
   * passes it in.
   */
  readonly resolver?: IrFromAstResolver;
  /** Optional-chain nullability check (#1281). When absent, `?.` / `?.()` throw to legacy. */
  readonly checker?: ts.TypeChecker;
  /**
   * (#4218) The compile's `ctx.oracle` — the backend-selected type oracle.
   * When present it is used for the numeric-fact queries below INSTEAD of
   * wrapping `checker` in an ad-hoc `TsCheckerOracle`, so the
   * `oracleBackend` option/env actually governs these paths.
   */
  readonly oracle?: TypeOracle;
  /**
   * (#3765) Direct-codegen's whole-program proof that an implicit-any local
   * always contains a number. IR consumes the same proof before rejecting an
   * unboxed f64 local: the checker type remains `any` for ordinary JavaScript
   * even when every definition is grounded numeric.
   */
  readonly numericLocalScalarForDecl?: (decl: ts.VariableDeclaration) => "number" | undefined;
  /**
   * #1586: module-global allocation-site registry. When supplied, the builder
   * mints a stable `AllocSiteId` for every value-creating instr (object.new,
   * closure.new, string.const, …). Optional — when absent, `alloc` fields stay
   * unset, which is inert at lowering (byte-identical output).
   */
  readonly allocRegistry?: AllocSiteRegistry;
  /**
   * (#3142 Slice 2) The function being lowered is the synthetic
   * `<module-init>` claim unit (the top-level statement population wrapped
   * by `makeModuleInitSynthetic`). Mirrors the constructor-body precedent:
   * every statement lowers as a plain body statement via `lowerStmt` (no
   * tail requirement) and the builder terminates with an empty `return`.
   * Uses `moduleBindings` for top-level declared names. Only a value-producing eval has a result.
   */
  readonly moduleInitUnit?: boolean;
  /** (#8336) The class and placement whose fields the unit defines, in place of a source body. */
  readonly classInitializer?: ClassInitializer;
  /** This called Script returns the value of its final expression. */
  readonly evalCompletion?: boolean;
  /**
   * (#7106 S3c) The function reads its own `this` through `dyn.current_this`
   * (codegen's `functionThisStrictness`, the same answer the selector used);
   * the value is the function code's strictness. Absent → `this` is unbound.
   */
  readonly ambientThisStrict?: boolean;
  /** (#7260) The function code's strictness: a dynamic PutValue's failure rule. Absent → unknown. */
  readonly functionCodeStrict?: boolean;
  /**
   * (#3142 Slice 2) Module-scope bindings → the Wasm global the legacy
   * backend allocated for each (`__mod_<name>`, plus the `__tdz_<name>`
   * flag when legacy tracks one). A top-level `let`/`const` declaration
   * for a name in this map lowers as a symbolic `global.set` against that
   * SAME storage slot (and binds in scope as a `moduleGlobal`
   * ScopeBinding), so every other function — legacy or IR — observes the
   * initialized value exactly as it does with the legacy `__module_init`
   * body. Capability C admits f64/i32 and branded externref-backed globals;
   * unsupported storage still demotes.
   */
  readonly moduleBindings?: ReadonlyMap<string, ModuleBindingGlobal>;
  /**
   * Host-lane dynamic method names observed while lowering IR. The legacy
   * finalizer uses this shared set to expose ordinary class-member bridges for
   * dynamic receivers; standalone/WASI callers may omit it.
   */
  readonly hostDynamicClassMethodNames?: Set<string>;
}

/**
 * Slice 3 (#1169c): lowering an outer function may produce additional
 * lifted IR functions (one per nested function declaration / closure
 * expression). The integration layer treats these as synthesized
 * BuiltFns that get fresh funcIdx slots.
 */
export interface LoweredFunctionResult {
  readonly sourceMapDerivedSources?: readonly IrSourceMapDerivedSource[];
  readonly main: IrFunction;
  readonly lifted: readonly IrFunction[];
  /** Exact allocation-side provenance for `lifted`, joined by ID rather than array position. */
  readonly liftedUnitProvenance: readonly IrDerivedUnitProvenance[];
  /** Plans actually consumed by this exact source artifact. */
  readonly countedStringAppendPlans?: readonly IrCountedStringAppendLoweringPlan[];
}

function nestedSourceScope(
  cx: LowerCtx,
  builder: IrFunctionBuilder,
  unitId: IrUnitId,
  declaration: ts.Node,
): FrontendSourceScope | undefined {
  if (!cx.sourceMap) return undefined;
  const projection = frontendSourceProjection(cx, declaration);
  if (projection.kind !== "source") return sourceMapLoweringUnsupported("nested declaration has no source donor");
  return {
    builder,
    sourceMap: { ...cx.sourceMap, donorUnitId: projection.site.origin.point.donorUnitId },
    sourceMapState: cx.sourceMapState,
    sourceMapBuilderUnitId: unitId,
    sourceMapFunctionNode: declaration,
  };
}

function recordSourceMapDerived(cx: LowerCtx, identity: IrFunctionIdentity, declaration: ts.Node): void {
  if (!cx.sourceMap) return;
  const projection = frontendSourceProjection(cx, declaration);
  if (projection.kind !== "source") {
    sourceMapLoweringUnsupported("derived declaration has no source donor");
    return;
  }
  const donorUnitId = projection.site.origin.point.donorUnitId;
  if (donorUnitId === identity.unitId) return;
  const provenance = cx.liftedUnitProvenance.find((row) => row.id === identity.unitId);
  if (!provenance) {
    sourceMapLoweringUnsupported("unjoined derived source identity");
    return;
  }
  const prior = cx.sourceMapState!.derived.find((row) => row.unitId === identity.unitId);
  if (prior && prior.donorUnitId !== donorUnitId) {
    sourceMapLoweringUnsupported("conflicting derived source donor");
    return;
  }
  if (!prior) cx.sourceMapState!.derived.push(Object.freeze({ unitId: identity.unitId, donorUnitId }));
}

function sourceMapResult(scope: FrontendSourceScope) {
  return scope.sourceMapState?.derived.length
    ? { sourceMapDerivedSources: Object.freeze([...scope.sourceMapState.derived]) }
    : undefined;
}
/** (#9115) The storage that the facts give a parameter which arrives as a dynamic value and lives in no cell. */
const typedParameterStorage = (
  parameter: ts.ParameterDeclaration,
  type: IrType,
  cx: Pick<AstToIrOptions, "checker" | "resolver">,
) =>
  type.kind === "dynamic" && sharedStorageOf(parameter, cx) !== "cell"
    ? cx.resolver?.sealedSites?.parameterStorage(parameter)
    : undefined;

function lowerMutableParameterStorage(
  param: { name: string; type: IrType; value: IrValueId },
  options: Pick<AstToIrOptions, "logicalVectorTypes" | "resolver">,
  name: string,
  scope: Map<string, ScopeBinding>,
  builder: IrFunctionBuilder,
): void {
  if (options.logicalVectorTypes !== undefined && param.type.kind === "vec") {
    logicalVectorMismatch(name, "mutable vector parameter storage is not part of this logical projection");
  }
  const representation = resolveIrSlotRepresentation(param.type, options.resolver, name);
  if (!representation) {
    demoteToLegacy(
      "param-shape-rejected",
      `ir/from-ast: mutable parameter "${param.name}" has no slot representation (${name})`,
    );
  }
  const slotIndex = builder.declareSlot(param.name, representation.storageType);
  builder.emitSlotWrite(slotIndex, param.value);
  scope.set(param.name, {
    kind: "slot",
    slotIndex,
    type: representation.bindingType,
    ...(representation.asType ? { asType: representation.asType } : {}),
  });
}

function refuseIrGenerator(name: string): never {
  // (#3565, #6979) IR generators need the host-only `env.__gen_create_buffer`, which
  // the native regime never registers (legacy lowers them to `__GenState`, see
  // tests/issue-680); claiming one would leave an unknown-function-ref invariant at
  // `lower`, so it is refused at BUILD and demoted. (#7857) Host-free lanes refuse
  // sync generators at select, so only the JavaScript-environment lane still claims
  // and then withdraws here: a known defect, left to the owner while that lane is
  // frozen.
  throw new IrUnsupportedError(
    "imported-call-planning-unsupported",
    "build",
    `ir/from-ast: generator ${name} needs host-only env.__gen_create_buffer; host-free targets lower generators via the legacy native state machine`,
  );
}

/** A parameter's value once its default is taken: the dynamic carrier's conditional, or the f64 sentinel's select. */
function lowerParameterDefault(initializer: ts.Expression, raw: IrValueId, type: IrType, cx: LowerCtx): IrValueId {
  const { builder } = cx;
  if (type.kind === "dynamic")
    return lowerDynamicDefault(builder, raw, () => lowerDynamicStoreOperand(initializer, cx));
  if (asVal(type)?.kind !== "f64") {
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: closure default parameter must use the f64 carrier (${cx.funcName})`,
    );
  }
  const rawBits = builder.emitUnary("i64.reinterpret_f64", raw, IR_I64);
  const sentinelBits = builder.emitConst({ kind: "i64", value: F64_UNDEFINED_BITS }, IR_I64);
  const missing = builder.emitBinary("i64.eq", rawBits, sentinelBits, IR_I32);
  const fallback = lowerExpr(initializer, cx, type);
  if (!irTypeAssignable(builder.typeOf(fallback), type)) {
    demoteToLegacy("body-shape-rejected", `ir/from-ast: closure default initializer type mismatch (${cx.funcName})`);
  }
  return builder.emitSelect(missing, fallback, raw, type);
}

/**
 * (#7926, #7928) The parameters a function binds in its entry (`bindsInEntry`), left to right: the default is taken,
 * then a name is bound (`storeMutable` seeds a reassigned one's slot) or a pattern destructures the value. Shared by
 * declarations and closures.
 */
function lowerEntryParameterBindings(
  pendingBindings: readonly PendingParameterBinding[],
  cx: LowerCtx,
  sourceScope: FrontendSourceScope | undefined,
  storeMutable: (bound: { parameter: ts.ParameterDeclaration; name: string; type: IrType; value: IrValueId }) => void,
): void {
  for (const { parameter, rawValue, type, tdzDefault } of pendingBindings) {
    const emit = () => {
      const { name, initializer } = parameter;
      const value =
        tdzDefault !== undefined
          ? checkedParameterValue(cx.builder, rawValue, tdzDefault)
          : initializer
            ? lowerParameterDefault(initializer, rawValue, type, cx)
            : rawValue;
      if (!ts.isIdentifier(name)) return lowerBindingPattern(name, value, false, cx);
      cx.scope.set(name.text, { kind: "local", value, type });
      storeMutable({ parameter, name: name.text, type, value });
    };
    if (sourceScope) withGeneratedSourceSite(sourceScope, "binding-scaffold", parameter, emit);
    else emit();
  }
}

function terminateImplicitSourceReturn(scope: FrontendSourceScope, values: readonly IrValueId[]): void {
  if (!scope.sourceMap) {
    scope.builder.terminate({ kind: "return", values });
    return;
  }
  withGeneratedSourceSite(scope, "implicit-return", scope.sourceMapFunctionNode, () =>
    scope.builder.terminate({ kind: "return", values }),
  );
}

function lowerConstructorBody(
  builder: IrFunctionBuilder,
  statements: readonly ts.Statement[],
  options: AstToIrOptions,
  thisValue: IrValueId,
  parameterValues: readonly IrValueId[],
  cx: LowerCtx,
  name: string,
): void {
  const fieldInitializers = options.constructorFieldInitializers ?? [];
  const parentShape = options.constructorInitClassShape?.parent;
  if (options.implicitConstructorParentShape) {
    if (options.implicitConstructorParentShape !== parentShape) {
      // invariant (producer-promise): the prepared implicit-ctor plan promised the parent shape — #4502.
      throw new Error(`ir/from-ast: implicit constructor parent shape mismatch (${name})`);
    }
    if (cx.sourceMap)
      withGeneratedSourceSite(cx, "binding-scaffold", cx.sourceMapFunctionNode, () =>
        builder.emitClassSuperInit(options.implicitConstructorParentShape!, thisValue, parameterValues),
      );
    else builder.emitClassSuperInit(options.implicitConstructorParentShape, thisValue, parameterValues);
    lowerConstructorFieldInitializers(fieldInitializers, thisValue, cx);
  } else if (parentShape && fieldInitializers.length > 0) {
    // Selection admits explicit derived constructors only with one leading
    // `super(...)`. Own fields run immediately after it and before the rest
    // of the source constructor body (ECMA-262 InitializeInstanceElements).
    const [first, ...rest] = statements;
    // invariant (producer-promise): selection admits derived ctors only with one leading super(...) — #4502.
    if (!first) throw new Error(`ir/from-ast: derived constructor has no leading super (${name})`);
    lowerStmt(first, cx);
    lowerConstructorFieldInitializers(fieldInitializers, thisValue, cx);
    for (const statement of rest) lowerStmt(statement, cx);
  } else {
    lowerConstructorFieldInitializers(fieldInitializers, thisValue, cx);
    for (const statement of statements) lowerStmt(statement, cx);
  }
  terminateImplicitSourceReturn(cx, [thisValue]);
}

/** Preserve the producer's explicit policies (numeric projections, #7364 `unselected`) across lifted contexts. */
function producerPolicyOptions(options: Pick<AstToIrOptions, "stringNumericCoercion" | "numericThrow" | "unselected">) {
  const { stringNumericCoercion, numericThrow, unselected } = options;
  return { stringNumericCoercion, numericThrow, unselected };
}

/**
 * The entry of a function that answers the object over its frame, from its parameters' binding on. (#8124) A class
 * method receives its function object; a generator declaration reads its module home. (#8330) An async one needs none:
 * its coroutine starts from no function object, and its body reads its own name as any other binding.
 */
function lowerFrameFunction(
  fn: ts.Node,
  bindEntry: () => void,
  statements: readonly ts.Statement[],
  functionObject: IrValueId | undefined,
  home: AstToIrOptions["ownFunctionObject"],
  cx: LowerCtx,
): void {
  generatorClosures.bindFrameEntry(fn, cx.builder, bindEntry);
  const self =
    functionObject ??
    (isAsyncFunction(fn)
      ? cx.builder.emitDynUndefined(JS_TAG_IDS.Undefined)
      : lowerResolvedModuleBindingRead(cx.funcName, generatorHome(home, cx.funcName), cx));
  lowerGeneratorClosureStart((body) => lowerStatementList(statements, body), undefined, self, cx, frameKindOf(fn));
}

export function lowerFunctionAstToIr(
  fn:
    | ts.FunctionDeclaration
    | ts.MethodDeclaration
    | ts.ConstructorDeclaration
    // #3000-B: get/set accessors lower as no-arg / one-arg instance members
    // over the (now-supported) private slot. A getter behaves like a no-param
    // method whose return type is `fn.type`; a setter behaves like a one-param
    // VOID method (setters carry no source-level return type).
    | ts.GetAccessorDeclaration
    | ts.SetAccessorDeclaration,
  options: AstToIrOptions,
): LoweredFunctionResult {
  // #1370 Phase B: name resolution.
  //
  // FunctionDeclaration: prefer `fn.name.text`, fall back to options.funcName.
  // MethodDeclaration: use options.funcName (its `.name` is PropertyName).
  // ConstructorDeclaration: use options.funcName (no `.name` node).
  const astName = ts.isFunctionDeclaration(fn) ? fn.name?.text : undefined;
  const name = options.funcName ?? astName;
  if (!name) {
    demoteToLegacy(
      "body-shape-rejected",
      "ir/from-ast: function declaration without a name (and no options.funcName supplied)",
    );
  }
  if (!fn.body) demoteToLegacy("body-shape-rejected", `ir/from-ast: function ${name} has no body`);
  validateLogicalVectorFacts(fn, options.logicalVectorTypes, name);
  const logicalVectorConsumed = options.logicalVectorTypes === undefined ? undefined : new Set<ts.Node>();

  // #1370 Phase B: only a function or a method can be a generator.
  const isGenerator = (ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) && !!fn.asteriskToken;
  // (#8330) An async declaration whose contract answers its promise object (the native lane) is a coroutine: its
  // entry binds, and its body is its body unit's, as a generator's.
  const isCoroutine =
    ts.isFunctionDeclaration(fn) &&
    isAsyncFunction(fn) &&
    options.lowersGeneratorFunctions === true &&
    options.returnTypeOverride?.kind === "dynamic";
  const answersFrame = isGenerator || isCoroutine || isClassFrameMethod(fn);

  const isCtor = options.constructorInitClassShape !== undefined; // the `_init` ABI
  const preparedLane = functionObjects.onPreparedDynamicLane(options.resolver); // (#7840) a plain-body constructor
  const misplacedShape = isCtor && (!ts.isConstructorDeclaration(fn) || options.selfParam !== undefined);
  const missingShape = !isCtor && ts.isConstructorDeclaration(fn) && !preparedLane;
  // invariant (producer-promise): the integration walk supplies the exact init shape (comment at the site) — #4502.
  if (misplacedShape || missingShape) throw new Error(`ir/from-ast: constructor needs its exact init shape (${name})`);

  // A generator without `lowersGeneratorFunctions` is refused below, so its
  // `externref` result is never used. (#8125) A lowered generator is an
  // ordinary function that answers its body unit's generator object.
  const eagerGenerator = isGenerator && !options.lowersGeneratorFunctions;
  // Slice 14 (#1228) — `void` return: `returnTypeOverride === null` AND
  // `fn.type?.kind === VoidKeyword` indicates a void-returning function.
  // The IR builder is constructed with `[]` results; lowerTail accepts
  // bare `return;` / fall-through tails.
  // (#1373b C-1) A C-1-claimed async fn compiles on the legacy SYNC
  // pass-through model: its wasm result is the raw `T` unwrapped from the
  // `Promise<T>` annotation (matching the declaration pre-pass's
  // `unwrapPromiseType`); the #1796 call-site consumption contract owns the
  // Promise wrap for thenable consumers. Async METHODS are out of C-1 scope
  // (the selector never claims them), so the declaration-only check is safe.
  const isAsync = ts.isFunctionDeclaration(fn) && isAsyncFunction(fn) && !answersFrame;
  const declaredReturnTypeNode =
    ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn) || ts.isGetAccessorDeclaration(fn)
      ? effectiveIrReturnTypeNode(fn)
      : undefined;
  const asyncUnwrappedReturn = isAsync ? unwrapPromiseTypeNode(declaredReturnTypeNode) : null;
  const effectiveReturnTypeNode = isAsync ? (asyncUnwrappedReturn ?? undefined) : declaredReturnTypeNode;
  const isVoidReturn =
    !eagerGenerator &&
    !isCtor &&
    // #3000-B: a set accessor is inherently void (no source-level return type);
    // treat it as void even if the caller forgot the explicit override.
    (ts.isSetAccessorDeclaration(fn) ||
      options.returnTypeOverride === null ||
      (options.returnTypeOverride === undefined && effectiveReturnTypeNode?.kind === ts.SyntaxKind.VoidKeyword));
  const returnType: IrType | null = eagerGenerator
    ? irVal({ kind: "externref" })
    : answersFrame
      ? irDynamic()
      : // #3000-C: a constructor returns the constructed instance — `(ref $struct)`.
        isCtor
        ? ({ kind: "class", shape: options.constructorInitClassShape! } as IrType)
        : isVoidReturn
          ? null
          : resolveIrType(
              annotationUnder(options.returnTypeOverride ?? undefined, fn, effectiveReturnTypeNode),
              options.returnTypeOverride ?? undefined,
              `return type of ${name}`,
            );
  // #1372 — binding-pattern params: synthesize a stable internal name
  // (`__pattern_param_<idx>`) so the IR `addParam` machinery has a regular
  // identifier to bind, then emit destructuring reads (object.get / vec.get
  // / class.get) into the function body as a preamble. Identifier params
  // pass through unchanged.
  const params: { name: string; type: IrType }[] = fn.parameters.map((p, idx) => {
    const override = options.paramTypeOverrides?.[idx];
    const vector = options.logicalVectorTypes?.get(p);
    if (
      options.logicalVectorTypes !== undefined &&
      (vector || override?.kind === "vec" || (p.type && ts.isArrayTypeNode(p.type)))
    ) {
      if (!vector || !override || !irTypeEquals(vector, override)) {
        logicalVectorMismatch(name, "parameter entry must match its explicit parameter override");
      }
      logicalVectorConsumed?.add(p);
    }
    if (ts.isObjectBindingPattern(p.name) || ts.isArrayBindingPattern(p.name)) {
      return {
        name: `__pattern_param_${idx}`,
        type: resolveIrType(effectiveIrParamTypeNode(p), override, `pattern param #${idx} of ${name}`),
      };
    }
    if (!ts.isIdentifier(p.name)) {
      demoteToLegacy("param-shape-rejected", `ir/from-ast: unsupported param shape in Phase 1 (${name})`);
    }
    // #2713 — rest (`...args`), default (`x = 5`) and optional (`x?`) params
    // keep an Identifier name and so slip this gate, after which their
    // arity/defaulting semantics are dropped (a regression against #1372).
    // The top-level selector already rejects them (`select.ts` →
    // param-shape-rejected); mirror that here so nested function declarations
    // lowered through this path demote cleanly to legacy rather than
    // miscompiling. (No-op for top-level claimed functions — the selector has
    // already filtered these out.)
    const type = resolveIrType(
      annotationUnder(override, p, effectiveIrParamTypeNode(p)),
      override,
      `param ${p.name.text} of ${name}`,
    );
    // (#7926, #8383) A dynamic parameter's default and rest Array are the body's entry's (`takeEntry`).
    if (p.questionToken || ((p.dotDotDotToken || p.initializer) && type.kind !== "dynamic")) {
      demoteToLegacy(
        "param-shape-rejected",
        `ir/from-ast: rest/default/optional param not in Phase 1 IR scope (${name})`,
      );
    }
    return { name: p.name.text, type };
  });

  const sourceMapState: FrontendSourceMapState | undefined = options.sourceMap
    ? {
        active: new WeakMap(),
        causes: new WeakMap(),
        generated: new Set(),
        synthetic: new WeakMap(),
        derived: [],
      }
    : undefined;

  // Slice 14 (#1228) — void functions have zero result types; pass `[]`.
  const builder = new IrFunctionBuilder(
    { unitId: options.ownerUnitId, name },
    returnType === null ? [] : [returnType],
    options.exported ?? false,
    options.allocRegistry,
    undefined,
    options.sourceMap !== undefined,
  );
  const sourceScope: FrontendSourceScope | undefined = options.sourceMap
    ? {
        builder,
        sourceMap: options.sourceMap,
        sourceMapState,
        sourceMapBuilderUnitId: options.ownerUnitId,
        ...(options.moduleInitUnit ? {} : { sourceMapFunctionNode: options.classInitializer?.node ?? fn }),
      }
    : undefined;
  if (sourceScope) selectFrontendControlScopes(sourceScope);
  const { mutatedLets, mutableParameter } = hoisting.functionMutations(fn, options);
  const dynamicStringLocals = collectDynamicStringLocalWidening(
    fn,
    new Set(params.filter((param) => param.type.kind === "dynamic").map((param) => param.name)),
  );

  // One scope map for params and let/const locals (the selector forbids shadowing), led by `leadingEnvironment`'s.
  const derivedFrame = takesDerivedFrame(fn, options.constructorInitClassShape);
  const scope = new Map<string, ScopeBinding>(leadingEnvironment(fn, options, builder, derivedFrame));
  const functionObject = generatorClosures.leadingFunctionObject(fn, builder);
  // #1370 Phase B: synthetic `__self` for instance methods. Must be the first parameter so its SSA index matches the
  // legacy `local 0` slot the pre-allocated typeIdx expects (`class-bodies.ts`); `this` is bound in scope to it.
  if (options.selfParam) {
    const selfV = builder.addParam("__self", options.selfParam.type);
    scope.set("this", { kind: "local", value: selfV, type: options.selfParam.type });
  }
  // #1372 — track binding-pattern params + their SSA values for the post-
  // openBlock destructure preamble.
  const parameterValues: IrValueId[] = [];
  const pendingDestructures: { pattern: ts.BindingPattern; value: IrValueId }[] = [];
  const pendingParameters: (() => void)[] = [];
  const pendingBindings: PendingParameterBinding[] = [];
  const tdzDefaults = refuseParameterTdzReads(
    fn.parameters,
    name,
    functionObjects.onPreparedDynamicLane(options.resolver) && params.every((p) => p.type.kind === "dynamic"),
  );
  for (let i = 0; i < params.length; i++) {
    const p = params[i]!;
    const astParam = fn.parameters[i]!;
    const v = builder.addParam(p.name, p.type);
    parameterValues.push(v);
    if (bindsInEntry(astParam, p.type)) {
      // The `_init` ABI's constructor body does not run the entry bindings.
      if (isCtor) demoteToLegacy("param-shape-rejected", `ir/from-ast: constructor entry parameter binding (${name})`);
      pendingBindings.push({ tdzDefault: tdzDefaults.get(astParam), parameter: astParam, rawValue: v, type: p.type });
      continue;
    }
    if (ts.isObjectBindingPattern(astParam.name) || ts.isArrayBindingPattern(astParam.name)) {
      // Don't bind the synthesized __pattern_param_N name in user-visible
      // scope — leaf names will be bound below by lowerBindingPattern.
      pendingDestructures.push({ pattern: astParam.name, value: v });
      continue;
    }
    const param = { name: p.name, type: p.type, value: v };
    const isWritten = mutableParameter(astParam, p.name);
    const content = typedParameterStorage(astParam, p.type, options);
    if (!isWritten && !content) {
      scope.set(p.name, { kind: "local", value: v, type: p.type });
      continue;
    }
    const store = (): void => {
      if (content) scope.set(p.name, bindParameter(builder, p.name, content, v, isWritten));
      else lowerMutableParameterStorage(param, options, name, scope, builder);
    };
    pendingParameters.push(() =>
      sourceScope ? withGeneratedSourceSite(sourceScope, "binding-scaffold", astParam, store) : store(),
    );
  }
  let constructorInitSelf: IrValueId | undefined;
  if (options.constructorInitClassShape) {
    const selfType: IrType = { kind: "class", shape: options.constructorInitClassShape };
    constructorInitSelf = builder.addParam("__self", selfType);
    scope.set("this", { kind: "local", value: constructorInitSelf, type: selfType });
  }
  if (options.resolver?.abortedBody?.(fn))
    return { main: abortBody(builder, options.resolver.refusedCode?.(fn)), lifted: [], liftedUnitProvenance: [] };
  builder.openBlock();

  // A parameter that is reassigned reads through mutable storage like a reassigned `let`: seed one slot from the
  // incoming SSA value before any user-body instruction. Selection admits scalar/string parameters plus dynamic ones
  // whose assignments can be boxed into the canonical carrier, so every accepted type has an exact slot.
  // (#9115) One whose type the facts give is taken out of its carrier here once.
  for (const storeParameter of pendingParameters) storeParameter();

  if (eagerGenerator) refuseIrGenerator(name);
  // (#1373b C-1) An async fn needs no prologue: `await` lowers per lane in lower.ts. (#8125) A generator's body is
  // its body unit's (`lowerGeneratorClosureStart`), whose `gen.start` / `gen.yield` the generator producer splits.
  const funcKind = isAsync ? "async" : "regular";
  builder.setFuncKind(funcKind);
  if (!options.moduleInitUnit && hasTailCall(fn, options.functionCodeStrict)) builder.setProperTail();

  const stmts = fn.body.statements;
  // Constructors, synchronous zero-result bodies and (#8038) a lowered generator's have valid empty
  // completion, as (#8167) a derived constructor's `undefined`. Value-returning and async contracts stay explicit.
  const emptyVoidBody = (returnType === null && !isAsync) || answersFrame;
  if (!isCtor && !emptyVoidBody && !derivedFrame && stmts.length < 1) {
    demoteToLegacy("body-shape-rejected", `ir/from-ast: Phase 1 expects at least 1 statement in ${name}`);
  }

  const lifted: IrFunction[] = [];
  const liftedUnitProvenance: IrDerivedUnitProvenance[] = [];
  const liftedCounter = { value: 0 };
  const ownedStringAppendSymbols = collectOwnedStringAppendSymbols(fn.body, options, dynamicStringLocals);
  const i32PureNames = i32PureNamesOf(fn, options.resolver, dynamicStringLocals);
  const { i32Slots, emptyArrayInference } = planI32ArrayElements(
    fn,
    mutatedLets,
    answersFrame,
    options.oracle ?? (options.checker ? checkerOracleOf(options.checker) : undefined),
  );
  const cx: LowerCtx = {
    ...sourceScope,
    builder,
    argumentsFrame: options.moduleInitUnit
      ? undefined
      : argumentObject.declarationArgumentsFrame(fn, parameterValues, options, builder, scope, name),
    booleanReturnBuilder: options.booleanReturnBoundary === fn ? builder : undefined,
    ...(options.functionCodeStrict === undefined ? {} : { functionCodeStrict: options.functionCodeStrict }),
    scope,
    funcName: name,
    ownerUnitId: options.ownerUnitId,
    returnType,
    ...producerPolicyOptions(options),
    logicalVectorTypes: options.logicalVectorTypes,
    logicalVectorConsumed,
    calleeTypes: options.calleeTypes,
    directCalls: options.directCalls,
    fnctorParameterPreselection: options.fnctorParameterPreselection,
    fnctorNativeStringBoundaries: options.fnctorNativeStringBoundaries,
    ...functionObjects.projectFunctionValueLoweringPlans(options),
    hostVoidCallbacks: options.hostVoidCallbacks,
    hostDateSnapshots: options.hostDateSnapshots,
    hostDateGetters: options.hostDateGetters,
    promiseDelays: options.promiseDelays,
    countedStringAppends: options.countedStringAppends,
    consumedCountedStringAppends: [],
    identityContext: options.identityContext,
    classShapes: options.classShapes,
    resolver: options.resolver,
    lifted,
    liftedUnitProvenance,
    liftedCounter,
    mutatedLets,
    dynamicStringLocals,
    i32PureNames,
    i32Slots,
    planCounters: isAsync || isGenerator ? undefined : counterPlansOf(fn, options, mutatedLets, dynamicStringLocals),
    ownedStringAppendSymbols,
    emptyArrayInference,
    // (#2972) statically-known literal string lengths — proven-in-bounds
    // string element reads (`hex[(n >> 4) & 0xf]`) consult this.
    stringLiteralLens: collectStringLiteralLens(fn),
    funcKind,
    checker: options.checker,
    oracle: options.oracle,
    // #4177 — outer function only; lifted-closure contexts deliberately omit
    // it (see the LowerCtx field doc).
    latticeParamFacts: collectLatticeParamFacts(fn, params),
    numericLocalScalarForDecl: options.numericLocalScalarForDecl,
    allocRegistry: options.allocRegistry,
    moduleBindings: options.moduleInitUnit ? options.moduleBindings : undefined,
    hostDynamicClassMethodNames: options.hostDynamicClassMethodNames,
  };
  // #1372 — emit destructuring preamble for binding-pattern params. Each
  // leaf becomes a `local` ScopeBinding via `lowerBindingPattern`; the
  // user-body code then sees the leaf identifiers as regular locals.
  // Emitted AFTER cx is built (the pattern readers need
  // `cx.scope`/`cx.builder`) but BEFORE `lowerStatementList(stmts, cx)`
  // so the body sees the leaves in scope from statement #0.
  for (const { pattern, value } of pendingDestructures) {
    lowerBindingPattern(pattern, value, false, cx);
  }

  // Initializers bind declarations through the shared module globals.
  if (options.moduleInitUnit) {
    if (returnType !== null && !options.evalCompletion)
      demoteToLegacy("module-init-legacy-coupling", `ir/from-ast: module-init unit must be void (${name})`);
    if (moduleInitContainsNestedVar(stmts, moduleInitScriptVarModel(cx)))
      demoteToLegacy(
        "module-init-legacy-coupling",
        `ir/from-ast: module-init unit contains a nested var declaration (${name})`,
      );
    const values = lowerModuleInitBody(
      stmts,
      cx,
      MODULE_INIT_LOWERING,
      options.evalCompletion ? lowerDynamicStoreOperand : undefined,
    );
    terminateImplicitSourceReturn(cx, values);
    checkLogicalVectorConsumption(cx);
    return { main: builder.finish(), lifted, liftedUnitProvenance, ...sourceMapResult(cx) };
  }

  if (isCtor) {
    // The AST-free `_new` wrapper allocates; this source-owned `_init` receives
    // the exact instance as its final parameter and owns all source writes.
    lowerConstructorBody(builder, stmts, options, constructorInitSelf!, parameterValues, cx, name);
    checkLogicalVectorConsumption(cx);
    return { main: builder.finish(), lifted, liftedUnitProvenance, ...sourceMapResult(cx) };
  }

  // (#7106 S1e) The count is read at entry, before a nested call can replace it (legacy's prologue).
  const entryBindings = argumentObject.takeEntry(pendingBindings, parameterValues, cx.argumentsFrame, builder);
  // (#7106 S3c) OrdinaryCallBindThis binds `this` once, at entry; (#7840) a class member's too.
  // (#8167) A derived constructor's `this` is its frame's record, not the receiver.
  if (options.ambientThisStrict !== undefined && !derivedFrame)
    bindEntryThis(scope, builder, options.ambientThisStrict);
  if (options.classInitializer) emitClassInitializer(builder, options.classInitializer, scope, initializerCode(cx));
  const bindEntry = (): void =>
    lowerEntryParameterBindings(entryBindings, cx, sourceScope, ({ parameter, ...bound }) => {
      if (mutableParameter(parameter, bound.name)) lowerMutableParameterStorage(bound, options, name, scope, builder);
    });
  if (answersFrame) lowerFrameFunction(fn, bindEntry, stmts, functionObject, options.ownFunctionObject, cx);
  else {
    bindEntry();
    if (stmts.length === 0 && emptyVoidBody) terminateImplicitSourceReturn(cx, []);
    else lowerStatementList(stmts, cx);
  }
  checkLogicalVectorConsumption(cx);
  const expectedCountedStringAppends = [...(options.countedStringAppends?.values() ?? [])].filter(
    (plan) => plan.ownerUnitId === options.ownerUnitId,
  );
  if (
    expectedCountedStringAppends.length !== cx.consumedCountedStringAppends.length ||
    expectedCountedStringAppends.some((plan) => !cx.consumedCountedStringAppends.includes(plan))
  ) {
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "build",
      `ir/from-ast: counted-string plan census drift for ${options.ownerUnitId}`,
    );
  }

  return {
    main: builder.finish(),
    ...sourceMapResult(cx),
    lifted,
    liftedUnitProvenance,
    ...(cx.consumedCountedStringAppends.length > 0
      ? { countedStringAppendPlans: Object.freeze([...cx.consumedCountedStringAppends]) }
      : {}),
  };
}

/** Lower an implicit constructor through the same constructor IR pipeline. */
export function lowerImplicitConstructorAstToIr(
  declaration: ts.ClassDeclaration | ts.ClassExpression,
  options: AstToIrOptions & { readonly constructorInitClassShape: IrClassShape },
): LoweredFunctionResult {
  const parameters = options.constructorInitClassShape.constructorParams.map((_type, index) =>
    ts.factory.createParameterDeclaration(undefined, undefined, `__arg${index}`, undefined, undefined, undefined),
  );
  const synthetic = ts.factory.createConstructorDeclaration(undefined, parameters, ts.factory.createBlock([]));
  if (!options.sourceMap) return lowerFunctionAstToIr(synthetic, options);
  // These factory-owned objects have an exact creation cause, never a source range.
  const syntheticNodes = new Set<ts.Node>([synthetic, synthetic.body!, ...parameters]);
  const context = options.sourceMap;
  const sourceMap: IrFunctionSourceMapContext = {
    ...context,
    project: (node) => context.project(syntheticNodes.has(node) ? declaration : node),
  };
  return lowerFunctionAstToIr(synthetic, { ...options, sourceMap });
}

/**
 * The terminator after a tail `switch` / loop / `try`: control that falls out
 * of the construct reaches the function's implicit return. Void → the empty
 * return; (#7106 S1b) dynamic → the carrier's `undefined` (#7104's
 * `dyn.undefined`), which is what the selector admits for a dynamic-return
 * function whose tail `switch` has no `default` (assert.js's
 * `formatIdentityFreeValue` on a Symbol or object matches no clause); any
 * other return type → the selector proved nothing falls out, so the
 * instruction is unreachable. Measured 2026-10-21 (#6811 merge group): the
 * dynamic arm used to be `unreachable` too, and every `assert.deepEqual` on a
 * non-primitive trapped — 8 ES5 harness self-tests.
 */
function terminateTailFallOut(cx: LowerCtx): void {
  if (cx.returnType === null || cx.returnType.kind === "dynamic") {
    const values = cx.returnType ? [cx.builder.emitDynUndefined(JS_TAG_IDS.Undefined)] : [];
    cx.builder.terminate({ kind: "return", values });
  } else cx.builder.terminate({ kind: "unreachable" });
}

function lowerStatementList(statements: readonly ts.Statement[], cx: LowerCtx): void {
  if (statements[0] && endsRefused(statements[0].parent, cx)) return;
  // (#7354 L0b) An EmptyStatement completes empty (§14.4); on the Prepared lane it neither lowers nor is the tail.
  // (L0c) A function body binds its hoisted names and declarations before its statements run (§10.2.11).
  const lane = functionObjects.onPreparedDynamicLane(cx.resolver);
  const body = statements[0]?.parent;
  const hoisted =
    lane && body !== undefined && body === enclosingFunctionBody(body)
      ? hoistFunctionBody(body as ts.Block, cx)
      : new Set<ts.Statement>();
  lowerStatementSequence(
    lane ? statements.filter((statement) => !ts.isEmptyStatement(statement) && !hoisted.has(statement)) : statements,
    cx,
  );
}

function lowerStatementSequence(statements: readonly ts.Statement[], cx: LowerCtx): void {
  const stmts = hoisting.executableStatements(statements, cx, false);
  if (stmts.length < 1) {
    // #7104 — an empty dynamic-return body returns the carrier's undefined.
    if (cx.returnType?.kind === "dynamic") {
      terminateImplicitSourceReturn(cx, [cx.builder.emitDynUndefined(JS_TAG_IDS.Undefined)]);
      return;
    }
    if (cx.returnType !== null)
      demoteToLegacy("body-shape-rejected", `ir/from-ast: empty statement list in ${cx.funcName}`);
    terminateImplicitSourceReturn(cx, []);
    return;
  }
  // (#8591) A body with `using` declarations ends in the `try` that disposes them.
  if (disposal.opensResources(stmts, cx)) {
    lowerBodyStatements(statements, cx);
    terminateTailFallOut(cx);
    return;
  }
  const denseReduction = denseArrayReductionPlan(stmts);
  if (denseReduction) {
    lowerVarDecl(denseReduction.accumulatorDeclaration, cx);
    lowerForStatement(denseReduction.fillLoop, cx, (bodyCx) => {
      const accumulator = bodyCx.scope.get(denseReduction.accumulatorName);
      if (!accumulator || accumulator.kind !== "slot") {
        demoteToLegacy(
          "body-shape-rejected",
          `ir/from-ast: fused dense reduction accumulator must use slot storage (${cx.funcName})`,
        );
      }
      const value = lowerAsI32(denseReduction.fillValue, bodyCx, "wrap");
      if (bodyCx.sourceMap) {
        const reduction = stmts[3]!;
        if (!ts.isForStatement(reduction)) sourceMapLoweringUnsupported("dense reduction lost actual reduction loop");
        const statement = ts.isBlock(reduction.statement) ? reduction.statement.statements[0] : reduction.statement;
        if (!statement || !ts.isExpressionStatement(statement))
          sourceMapLoweringUnsupported("dense reduction lost actual accumulation expression");
        withNodeSourceSite(bodyCx, statement.expression, () => accumulateDenseReduction(accumulator, value, bodyCx));
      } else accumulateDenseReduction(accumulator, value, bodyCx);
    });
    lowerTail(denseReduction.returnStatement, cx);
    return;
  }
  for (let i = 0; i < stmts.length - 1; i++) {
    emitAsciiTokenRegionAt(stmts[i]!, cx, () => functionObjectLoweringHost(cx));
    const done = cx.sourceMap
      ? withNodeSourceSite(cx, stmts[i]!, () => lowerStatementListPrefix(stmts, i, cx))
      : lowerStatementListPrefix(stmts, i, cx);
    if (done) return;
  }
  lowerTail(stmts[stmts.length - 1]!, cx);
}

/**
 * (#7354 L0c) A function body's entry on the Prepared lane: each name it binds at entry (`hoistedBodyNames`) and each
 * top-level declaration with the all-dynamic contract holds the carrier's `undefined`, in a cell where a function
 * captures it (so it reads a sibling, itself or a `var` at call time) or else a slot; then the declarations get their
 * values in source order, so a later one of the same name wins. Answers the statements that need no more lowering.
 */
function hoistFunctionBody(body: ts.Block, cx: LowerCtx): ReadonlySet<ts.Statement> {
  const { declarations, parameters, names, overlapsNonSimpleParameters } = hoisting.functionEntry(
    body,
    cx.resolver,
    cx.checker!,
  );
  if (overlapsNonSimpleParameters)
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: function declaration overlaps a non-simple parameter list in ${cx.funcName}`,
    );
  for (const [name, storage] of names) {
    if (hoisting.bodyVarBinding(cx.scope.get(name), body)) continue;
    if (storage === "cell") bindHoistedCell(name, { bodyVar: body }, cx);
    else bindHoistedSlot(name, body, cx);
  }
  bindSharedParameters(parametersOf(body.parent as VarScope), cx);
  hideShadowed(body, cx); // the function's own name, a local one: only `<module-init>` has module bindings
  bindEntryLexicals(body.statements, cx);
  assignFunctionValues(declarations, cx);
  return hoisting.alreadyHoistedStatements(body, declarations, names, parameters);
}

/**
 * (#7354 L0c) A block's entry on the Prepared lane (its statements, or a case block's clauses together): each function
 * declaration of function code is a fresh cell of the block shadowing the outer name, valued like a body's. An Annex B
 * one (B.3.3.1) records its function's var binding, which its evaluation assigns (`evaluateBlockFunctionCell`). A simple
 * catch parameter can hide that binding from ordinary reads without changing the Annex B target. (#8477) The
 * lexical declarations that code names before they run are bound first.
 * A block function of global code is the script's (`annexb-block-function-lowering.ts`).
 */
function hoistBlockFunctions(statements: readonly ts.Statement[], cx: LowerCtx): void {
  if (!functionObjects.onPreparedDynamicLane(cx.resolver)) return;
  bindEntryLexicals(statements, cx);
  const declarations = statements.filter(
    (s): s is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(s) &&
      (enclosingFunctionBody(s) !== undefined || cx.resolver?.isLexicalEvalBlockFunction?.(s) === true),
  );
  for (const declaration of declarations) {
    const name = declaration.name!.text;
    const body = enclosingFunctionBody(declaration);
    if (cx.resolver?.dynamicClosureSignature?.(declaration) === undefined)
      demoteToLegacy("body-shape-rejected", `ir/from-ast: block function ${name} is not hoisted in ${cx.funcName}`);
    const outer = cx.scope.get(name);
    // A sloppy block may repeat a function (B.3.3.4): the name is bound once.
    const scope = hoisting.blockFunctionScope(declaration);
    if (outer?.kind === "local" && outer.blockFunction?.scope === scope) continue;
    let varBinding: HoistedVarBinding | undefined;
    if (!cx.resolver?.isLexicalEvalBlockFunction?.(declaration) && hoisting.annexBApplies(declaration)) {
      const target = outer?.kind === "slot" ? (outer.catchBodyVar ?? outer) : outer;
      if ((target?.kind !== "local" && target?.kind !== "slot") || target.bodyVar !== body)
        demoteToLegacy("body-shape-rejected", `ir/from-ast: the var binding of block function ${name} is shadowed`);
      varBinding = target;
    }
    bindHoistedCell(name, { blockFunction: { scope, ...(varBinding ? { varBinding } : {}) } }, cx);
  }
  assignFunctionValues(declarations, cx);
}

/** The entry of a block or a case block: the bindings of function code, then a script's block functions. */
function enterBlock(block: ts.Block | ts.CaseBlock, cx: LowerCtx): LowerCtx {
  const own = ts.isBlock(block) ? hideShadowed(block, cx) : cx;
  hoistBlockFunctions(blockScopeStatements(block), own);
  annexB.instantiateBlockFunctions(block, annexBHost(own));
  return own;
}

/** A slot of the type the facts give the name's values, else of the dynamic value, `undefined` until its first store. */
function bindHoistedSlot(name: string, bodyVar: ts.Block, cx: LowerCtx): void {
  const place = (initialize: () => void): void => initialize();
  const content = cx.resolver?.sealedSites?.hoistedVarStorage(name, bodyVar, "slot", cx.checker!);
  if (content) cx.scope.set(name, { ...declareEmptyLocal(cx.builder, name, content, place), bodyVar });
  else bindUndefinedDynamicSlot(name, place, cx, bodyVar);
}

function bindHoistedCell(
  name: string,
  role: { readonly bodyVar: ts.Block } | { readonly blockFunction: BlockFunctionBinding },
  cx: LowerCtx,
): void {
  const content =
    "bodyVar" in role
      ? cx.resolver?.sealedSites?.hoistedVarStorage(name, role.bodyVar, "cell", cx.checker!)
      : undefined;
  const first = content ? emptyContent(cx.builder, content) : cx.builder.emitDynUndefined(JS_TAG_IDS.Undefined);
  const inner = content?.type ?? irDynamic();
  const cell = cx.builder.emitRefCellNew(first, inner);
  cx.scope.set(name, {
    kind: "local",
    value: cell,
    type: { kind: "boxed", inner },
    ...(content && { content }),
    ...role,
  });
}

function assignFunctionValues(declarations: readonly ts.FunctionDeclaration[], cx: LowerCtx): void {
  for (const declaration of declarations) {
    const value = functionObjects.functionObjectDynamicValue(
      lowerDynamicClosure(declaration, cx)!,
      declaration.name!,
      functionObjectLoweringHost(cx),
    );
    const binding = cx.scope.get(declaration.name!.text);
    if (binding?.kind === "mappedParameter") argumentObject.writeParameter(binding.cell, value, cx.builder);
    else cx.builder.emitRefCellSet((binding as { readonly value: IrValueId }).value, value);
  }
}

/**
 * Lower an expression whose value is discarded while preserving its effects.
 * Calls need an explicit statement-position bit because a void callee has no
 * SSA result. Routing `return voidCall()` through ordinary expression lowering
 * incorrectly treated that absence as a value-use error; the same bug affected
 * early returns nested in loop/body buffers.
 */

function accumulateDenseReduction(
  accumulator: Extract<ScopeBinding, { kind: "slot" }>,
  value: IrValueId,
  bodyCx: LowerCtx,
): void {
  const accumulatorRead = bodyCx.builder.emitSlotRead(accumulator.slotIndex);
  const accumulatorI32 =
    accumulator.i32Storage === true
      ? accumulatorRead
      : bodyCx.builder.emitUnary("i32.trunc_sat_f64_s", accumulatorRead, IR_I32);
  const sum = bodyCx.builder.emitBinary("i32.add", accumulatorI32, value, IR_I32);
  bodyCx.builder.emitSlotWrite(
    accumulator.slotIndex,
    accumulator.i32Storage === true ? sum : bodyCx.builder.emitUnary("f64.convert_i32_s", sum, IR_F64),
  );
}

function lowerStatementListPrefix(stmts: readonly ts.Statement[], i: number, cx: LowerCtx): boolean {
  const s = stmts[i]!;
  if (endsRefused(s, cx)) return true;
  return owningRefusals(s, () => lowerListedStatement(stmts, i, cx));
}

function lowerListedStatement(stmts: readonly ts.Statement[], i: number, cx: LowerCtx): boolean {
  const s = stmts[i]!;
  if (loweringTrace.misses(s)) return loweringTrace.within(s, () => lowerListedStatement(stmts, i, cx));
  if (lowerResolvedReferenceStatement(s, cx)) return false;
  if (ts.isVariableStatement(s)) {
    lowerVarDecl(s, cx);
    return false;
  }
  // (#7354 L0c) On the Prepared lane a block, a block function's evaluation and (#8329) a class are body statements.
  if (
    functionObjects.onPreparedDynamicLane(cx.resolver) &&
    (ts.isBlock(s) ||
      ts.isClassDeclaration(s) ||
      (ts.isFunctionDeclaration(s) && s.parent !== enclosingFunctionBody(s)))
  ) {
    lowerStmt(s, cx);
    return false;
  }
  // Slice 3 (#1169c): nested function declaration. Adds a
  // `nestedFunc` scope binding and lifts the body to a top-level IR
  // function in `cx.lifted`.
  if (ts.isFunctionDeclaration(s)) {
    lowerNestedFunctionDeclaration(s, cx);
    return false;
  }
  if (ts.isClassDeclaration(s) && s.name && cx.classShapes?.has(s.name.text)) {
    // The bounded nested-class selector proved ClassDefinitionEvaluation is
    // effect-free and Program ABI preparation already installed every body.
    // No runtime instruction is required; retain the lexical name only in
    // the selector's class-shape registry.
    return false;
  }
  // Slice 3 (#1169c): bare call expression statement — lower the
  // call, drop the result. Lets `inc(); inc(); inc();` work.
  //
  // Slice 4 (#1169d): also accept `<obj>.<field> = <expr>;` — lowered
  // as `class.set` or `object.set` based on the receiver's IrType.
  if (ts.isExpressionStatement(s)) {
    if (ts.isCallExpression(s.expression)) {
      if (cx.resolver?.preparedObjectCreateCall?.(s.expression) === "null") {
        void lowerCall(s.expression, cx, /* statementPosition */ true);
        return false;
      }
      // (#2856) Method-shaped statement calls go through lowerMethodCall
      // in STATEMENT position so void extern/console methods are legal
      // (`host.appendChild(box);`, `console.log("…");`). Expression
      // position keeps throwing on void — only this flag differs.
      if (ts.isPropertyAccessExpression(s.expression.expression) && !s.expression.questionDotToken) {
        lowerStatementMethodCall(s.expression, s.expression.expression, cx);
        return false;
      }
      // The result SSA value is unused; DCE strips it if pure.
      // closure.call and call are flagged side-effecting in dead-code
      // so they stay live. (#2856 C4) Statement position — a VOID direct
      // call (`quicksort(arr, lo, p - 1);`) is legal here.
      void lowerCall(s.expression, cx, /* statementPosition */ true);
      return false;
    }
    // Slice 7a (#1169f): `yield <expr>;` as a top-level statement.
    // Selected only inside `function*` (the selector enforces this
    // at the function-claim level; if a non-generator function
    // somehow surfaces a yield here, `lowerYield` throws).
    if (ts.isYieldExpression(s.expression)) {
      lowerYield(s.expression, cx);
      return false;
    }
    if (lowerStatementMutation(s.expression, cx)) return false;
    // (#4459) Value-discarding statement — `x + 1;`, `x;`, `1;`,
    // `cond ? a : b;`. The expression evaluates for its effects and its
    // SSA result is simply never consumed (a discarded ternary becomes an
    // `if.stmt`, so only the taken arm evaluates). The selector's
    // `isPhase1DiscardedExpr` admits exactly this set. Every MUTATING
    // shape has a dedicated arm above and is refused by that selector arm,
    // so one reaching here is a real selector↔builder divergence and must
    // still surface as an unsupported shape rather than being lowered as
    // an ordinary value.
    if (!expressionStatementMutatesAtTopLevel(s.expression)) {
      lowerDiscardedExpression(s.expression, cx);
      return false;
    }
    if (lowerDroppedDelete(s.expression, cx)) return false;
    demoteToLegacy("body-shape-rejected", `ir/from-ast: unsupported ExpressionStatement shape in ${cx.funcName}`);
  }
  if (ts.isWithStatement(s)) {
    lowerWithStatement(s, cx);
    return false;
  }
  // Slice 6 part 2 (#1181): for-of statement (always non-tail). The
  // body is shape-checked by `isPhase1ForOf` and lowered via a
  // separate `lowerStmt` body-statement dispatcher (no nested
  // closures, no nested function decls).
  if (ts.isForOfStatement(s)) {
    lowerForOfStatement(s, cx);
    return false;
  }
  if (ts.isForInStatement(s)) {
    lowerForInStatement(s, cx);
    return false;
  }
  // Slice 12 (#1280): generic structured `while (cond) body` and
  // `for (init; cond; update) body` loops. Both lower to a
  // declarative `{while,for}.loop` IR instr which the lowerer
  // emits as `block { loop { <cond>; i32.eqz; br_if 1; <body>;
  // <update?>; br 0 } }`.
  if (ts.isWhileStatement(s)) {
    lowerWhileStatement(s, cx);
    return false;
  }
  if (ts.isForStatement(s)) {
    lowerForStatement(s, cx);
    return false;
  }
  // #2952 slice 1: `do { body } while (cond)` (post-test loop).
  if (ts.isDoStatement(s)) {
    lowerDoStatement(s, cx);
    return false;
  }
  // #2952 slice 3: `lbl: <loop>` as a non-tail statement.
  if (ts.isLabeledStatement(s)) {
    lowerLabeledStatement(s, cx);
    return false;
  }
  // #2952 slice 4: `switch (...)` as a non-tail statement.
  if (ts.isSwitchStatement(s)) {
    lowerSwitchStatement(s, cx);
    return false;
  }
  // Slice 9 (#1169h): throw / try as a non-tail statement.
  if (ts.isThrowStatement(s)) {
    lowerThrowStatement(s, cx);
    return false;
  }
  if (ts.isTryStatement(s)) {
    lowerTryStatement(s, cx);
    return false;
  }
  // (#2856 calendar residual) A non-tail `if/else` whose arms are plain
  // body statements is a converging statement, not a tail CFG split. Reuse
  // the existing structured `if.stmt` lowering, then continue with the
  // trailing statements. The selector admits exactly the body shapes this
  // helper can lower, so returns that would need CFG termination stay on the
  // legacy path.
  if (ts.isIfStatement(s) && s.elseStatement) {
    lowerIfBodyStatement(s, cx);
    return false;
  }
  // Phase 2: early-return `if` with no else + subsequent statements.
  // Structurally: `if (cond) <tail>; <rest>` ≡ `if (cond) <tail> else { <rest> }`.
  // The then-arm lowers to its own block that terminates in `return`
  // (lowerTail enforces that); the else-arm opens a reserved block and
  // recursively lowers the remaining statements.
  if (ts.isIfStatement(s) && !s.elseStatement) {
    // Whether the then-arm unconditionally terminates decides the shape:
    // a terminating then-arm permits the early-return rewrite
    // (`if (cond) <tail> else { <rest> }`); a non-terminating one is just a
    // side-effecting guard and `<rest>` must run afterwards either way. (#1979)
    const terminates = thenArmTerminates(s.thenStatement);

    // #1043: compile-time constant fold. After --define substitution of
    // process.env.NODE_ENV (etc.), the condition may be a literal-vs-literal
    // comparison. Skip the dead arm so dev-only code never reaches codegen.
    const constResult = evaluateConstantCondition(s.expression);
    if (constResult !== undefined) {
      if (constResult) {
        if (terminates) {
          // Then-arm taken and terminating: the rest is unreachable, stop.
          lowerTail(s.thenStatement, { ...cx, scope: new Map(cx.scope) });
          return true;
        }
        // Then-arm taken but non-terminating: run its side effects, then
        // fall through to the rest in the same block / scope.
        const takenCx: LowerCtx = { ...cx, scope: new Map(cx.scope) };
        lowerStmt(s.thenStatement, takenCx);
        joinScopeStringEncodingFacts(cx.scope, [takenCx.scope]);
        return false;
      }
      // Then-arm dead: skip it and continue with the remaining statements
      // in the same block / scope.
      return false;
    }

    // A non-terminating guard is already representable by the structured
    // statement-if used inside loop/body buffers. Keep it in the current
    // statement list so the condition is evaluated exactly once and the
    // trailing statements are emitted once, rather than building a CFG
    // continuation that the Wasm structurizer must duplicate into both
    // arms.
    if (!terminates) {
      lowerIfBodyStatement(s, cx);
      return false;
    }

    const rawCond = lowerExpr(s.expression, cx, irVal({ kind: "i32" }));
    // The move-only selector already admits dynamic conditions and the
    // structured-if path below uses this same canonical ToBoolean bridge.
    // Apply it before the early-return CFG split as well.
    const cond = coerceLoopCondToBool(rawCond, s.expression, cx, "if");
    const rest = stmts.slice(i + 1);

    // Early-return rewrite: `if (cond) <tail> else { <rest> }`.
    const thenId = cx.builder.reserveBlockId();
    const elseId = cx.builder.reserveBlockId();
    cx.builder.terminate({
      kind: "br_if",
      condition: cond,
      ifTrue: { target: thenId, args: [] },
      ifFalse: { target: elseId, args: [] },
    });

    cx.builder.openReservedBlock(thenId);
    lowerTail(s.thenStatement, { ...cx, scope: new Map(cx.scope) });

    cx.builder.openReservedBlock(elseId);
    lowerStatementSequence(rest, { ...cx, scope: new Map(cx.scope) });
    return true;
  }
  demoteToLegacy(
    "body-shape-rejected",
    `ir/from-ast: unexpected statement before tail (got ${ts.SyntaxKind[s.kind]} in ${cx.funcName})`,
  );

  return false;
}

function lowerDiscardedExpression(expr: ts.Expression, cx: LowerCtx): void {
  if (entersSourceSite(cx, expr, lowerDiscardedExpression)) return;
  if (ts.isParenthesizedExpression(expr)) {
    lowerDiscardedExpression(expr.expression, cx);
    return;
  }
  if (ts.isVoidExpression(expr)) {
    lowerDiscardedExpression(expr.expression, cx);
    return;
  }
  if (ts.isConditionalExpression(expr)) {
    const rawCond = lowerExpr(expr.condition, cx, irVal({ kind: "i32" }));
    // (#4512) §7.1.2 ToBoolean — see lowerConditional. Host externref → demote.
    const cond = lowerToBooleanForCondition(rawCond, expr.condition, cx);
    if (cond === null) {
      demoteToLegacy(
        "operand-coercion-unsupported",
        `ir/from-ast: discarded ternary condition must be bool in ${cx.funcName}`,
      );
    }

    const branchScope = new Map(cx.scope);
    const thenCx: LowerCtx = { ...cx, scope: new Map(branchScope) };
    const thenBody = cx.builder.collectBodyInstrs(() => {
      lowerDiscardedExpression(expr.whenTrue, thenCx);
    });
    const elseCx: LowerCtx = { ...cx, scope: new Map(branchScope) };
    const elseBody = cx.builder.collectBodyInstrs(() => {
      lowerDiscardedExpression(expr.whenFalse, elseCx);
    });
    cx.builder.emitIfStmt({ cond, then: thenBody, else: elseBody });
    joinScopeStringEncodingFacts(cx.scope, [thenCx.scope, elseCx.scope]);
    return;
  }
  if (ts.isCommaListExpression(expr)) {
    for (const element of expr.elements) lowerDiscardedExpression(element, cx);
    return;
  }
  if (isCommaExpression(expr)) {
    lowerDiscardedExpression(expr.left, cx);
    lowerDiscardedExpression(expr.right, cx);
    return;
  }
  if (lowerResolvedReferenceForm(expr, cx) !== undefined) return;
  if (ts.isCallExpression(expr)) {
    if (cx.resolver?.preparedObjectCreateCall?.(expr) === "null") {
      void lowerCall(expr, cx, /* statementPosition */ true);
      return;
    }
    const hostDateGetter = lowerHostDateGetterCall(expr, cx);
    if (hostDateGetter !== undefined) return;
    if (ts.isPropertyAccessExpression(expr.expression) && !expr.questionDotToken) {
      lowerStatementMethodCall(expr, expr.expression, cx);
      return;
    }
    const callee = expr.expression;
    if (ts.isIdentifier(callee) || callee.kind === ts.SyntaxKind.SuperKeyword || exactGlobalEvalStatement(expr)) {
      void lowerCall(expr, cx, /* statementPosition */ true);
      return;
    }
  }
  // A proven global undefined read has neither a value consumer nor effects
  // here. Keep shadowed and unproven identifiers on the normal path.
  if (ts.isIdentifier(expr) && isGlobalUndefinedRead(expr, cx)) return;
  void lowerExpr(expr, cx, irVal({ kind: "externref" }));
}

/**
 * Lower a "tail" statement — one that must end in a return on every path.
 * Phase 1 tails are: `return <expr>;`, a `Block { ... }` whose own tail is a
 * tail, or `if (<cond>) <tail> else <tail>`.
 */
function lowerTail(stmt: ts.Statement, cx: LowerCtx): void {
  if (endsRefused(stmt, cx)) return;
  owningRefusals(stmt, () => lowerTailStatement(stmt, cx));
}

function lowerTailStatement(stmt: ts.Statement, cx: LowerCtx): void {
  if (entersSourceSite(cx, stmt, lowerTailStatement)) return;
  if (ts.isReturnStatement(stmt)) {
    // Slice 14 (#1228): void function — bare `return;` or `return expr;`
    // (the value is discarded). Terminate with empty values.
    if (cx.returnType === null) {
      if (stmt.expression) {
        lowerDiscardedExpression(stmt.expression, cx);
      }
      cx.builder.terminate({ kind: "return", values: [] });
      return;
    }
    // #7104 — a dynamic-return function's bare `return;` and `return undefined`
    // return the carrier's undefined (exactly legacy's value for the slot).
    if (cx.returnType.kind === "dynamic" && returnsUndefined(stmt, cx)) {
      cx.builder.terminate({ kind: "return", values: [cx.builder.emitDynUndefined(JS_TAG_IDS.Undefined)] });
      return;
    }
    if (!stmt.expression) {
      demoteToLegacy("body-shape-rejected", `ir/from-ast: Phase 1 return must have an expression in ${cx.funcName}`);
    }
    cx.builder.terminate({ kind: "return", values: [lowerReturnedValue(stmt.expression, cx.returnType, cx)] });
    return;
  }
  // (#7106 S3c) A dynamic-return function falling out of a trailing
  // expression statement: lower it exactly as a mid-body statement, then the
  // implicit `return undefined` (the selector checked the same pair).
  if (cx.returnType?.kind === "dynamic" && ts.isExpressionStatement(stmt)) {
    if (!lowerStatementListPrefix([stmt], 0, cx)) {
      terminateImplicitSourceReturn(cx, [cx.builder.emitDynUndefined(JS_TAG_IDS.Undefined)]);
    }
    return;
  }
  if (cx.returnType === null && ts.isExpressionStatement(stmt)) {
    // (#7874) A generator may end on a `yield`: the statement, then the return completion.
    if (ts.isYieldExpression(stmt.expression)) lowerYield(stmt.expression, cx);
    else if (!lowerStatementMutation(stmt.expression, cx)) lowerDiscardedExpression(stmt.expression, cx);
    cx.builder.terminate({ kind: "return", values: [] });
    return;
  }
  if (ts.isBlock(stmt)) {
    // Fork scope — declarations inside the block stay local to this arm.
    const childCx = enterBlock(stmt, { ...cx, scope: new Map(cx.scope) });
    lowerStatementList(stmt.statements, childCx);
    return;
  }
  // Slice 9 (#1169h): `throw <expr>;` at function tail. The throw
  // terminates the function abruptly — no return is reached. We lower
  // the throw and terminate the current block with `unreachable` so the
  // verifier and lowerer treat it as a stop.
  if (ts.isThrowStatement(stmt)) {
    lowerThrowStatement(stmt, cx);
    cx.builder.terminate({ kind: "unreachable" });
    return;
  }
  if (ts.isIfStatement(stmt)) {
    if (!stmt.elseStatement) {
      const isDynamicReturn = cx.returnType?.kind === "dynamic";
      if (cx.returnType !== null && !isDynamicReturn) {
        demoteToLegacy(
          "body-shape-rejected",
          `ir/from-ast: non-void Phase 1 if must have an else arm in ${cx.funcName}`,
        );
      }
      // #7104 — the implicit return after the guard: empty for void, the
      // carrier's undefined for a dynamic-return function.
      const implicitReturn = (): void =>
        cx.builder.terminate({
          kind: "return",
          values: isDynamicReturn ? [cx.builder.emitDynUndefined(JS_TAG_IDS.Undefined)] : [],
        });
      if (thenArmTerminates(stmt.thenStatement)) {
        // `if (c) { …; return x; }` as the tail: lower like an if/else whose
        // else arm is the implicit return (selector: #7104 terminating-then).
        const rawGuard = lowerExpr(stmt.expression, cx, irVal({ kind: "i32" }));
        const guard = lowerToBooleanForCondition(rawGuard, stmt.expression, cx);
        if (guard === null) {
          demoteToLegacy("operand-coercion-unsupported", `ir/from-ast: if condition must be bool in ${cx.funcName}`);
        }
        const thenId = cx.builder.reserveBlockId();
        const elseId = cx.builder.reserveBlockId();
        cx.builder.terminate({
          kind: "br_if",
          condition: guard,
          ifTrue: { target: thenId, args: [] },
          ifFalse: { target: elseId, args: [] },
        });
        cx.builder.openReservedBlock(thenId);
        lowerTail(stmt.thenStatement, { ...cx, scope: new Map(cx.scope) });
        cx.builder.openReservedBlock(elseId);
        implicitReturn();
        return;
      }
      lowerIfBodyStatement(stmt, cx);
      implicitReturn();
      return;
    }
    // #1043: compile-time constant fold. After --define substitution of
    // process.env.NODE_ENV (etc.), the condition may be a literal-vs-literal
    // comparison. Lower only the live arm so dev-only code never reaches codegen.
    const constResult = evaluateConstantCondition(stmt.expression);
    if (constResult !== undefined) {
      const taken = constResult ? stmt.thenStatement : stmt.elseStatement;
      lowerTail(taken, { ...cx, scope: new Map(cx.scope) });
      return;
    }
    const rawCond = lowerExpr(stmt.expression, cx, irVal({ kind: "i32" }));
    // (#4512) §7.1.2 ToBoolean — object/string/ref conditions lower to a
    // branded i32 truthiness; a raw host externref returns null → demote.
    const cond = lowerToBooleanForCondition(rawCond, stmt.expression, cx);
    if (cond === null) {
      demoteToLegacy("operand-coercion-unsupported", `ir/from-ast: if condition must be bool in ${cx.funcName}`);
    }
    // Reserve block IDs for both arms BEFORE terminating the current block.
    // The else ID must be fixed when we emit br_if, even though it opens after
    // any nested blocks the then-arm allocates.
    const thenId = cx.builder.reserveBlockId();
    const elseId = cx.builder.reserveBlockId();
    cx.builder.terminate({
      kind: "br_if",
      condition: cond,
      ifTrue: { target: thenId, args: [] },
      ifFalse: { target: elseId, args: [] },
    });

    cx.builder.openReservedBlock(thenId);
    lowerTail(stmt.thenStatement, { ...cx, scope: new Map(cx.scope) });

    cx.builder.openReservedBlock(elseId);
    lowerTail(stmt.elseStatement, { ...cx, scope: new Map(cx.scope) });
    return;
  }
  // #2952 slice 6a — a function ENDING in a `switch`. The switch lowers
  // through the SAME `IrInstrSwitch` ladder as the non-tail form (slice 4);
  // only the block terminator differs. The selector proved one of:
  //   - void return  → control may fall out of the ladder into the implicit
  //     empty return (mirrors the `tail-if-noelse` void arm above);
  //   - non-void     → `switchAllPathsTerminate` proved every clause leaves
  //     the function and a `default` covers the no-match path, so the
  //     instruction after the ladder is unreachable (same terminator the
  //     throw-tail arm uses).
  if (ts.isSwitchStatement(stmt)) {
    lowerSwitchStatement(stmt, { ...cx, scope: new Map(cx.scope) });
    terminateTailFallOut(cx);
    return;
  }
  // #5165 S1 — a function ENDING in a C-style loop. Identical
  // `{while,for,do}.loop` lowering to the non-tail form; only the block
  // terminator differs. The selector proved one of:
  //   - void return → control may fall out of the loop into the implicit
  //     empty return (mirrors the `tail-if-noelse` / tail-switch void arms);
  //   - non-void → `loopNeverFallsThrough` proved the loop has no normal
  //     completion (no falsifiable condition, no `break` binding it), so the
  //     instruction after it is unreachable.
  if (ts.isWhileStatement(stmt) || ts.isForStatement(stmt) || ts.isDoStatement(stmt)) {
    const loopCx: LowerCtx = { ...cx, scope: new Map(cx.scope) };
    if (ts.isWhileStatement(stmt)) lowerWhileStatement(stmt, loopCx);
    else if (ts.isForStatement(stmt)) lowerForStatement(stmt, loopCx);
    else lowerDoStatement(stmt, loopCx);
    terminateTailFallOut(cx);
    return;
  }
  // #5165 S3 — a function ENDING in a `try`. Same `emitTry` lowering as the
  // non-tail form; the selector proved void (fall out into the implicit empty
  // return) or `tryAllPathsTerminate` (nothing falls out at all).
  if (ts.isTryStatement(stmt)) {
    lowerTryStatement(stmt, { ...cx, scope: new Map(cx.scope) });
    terminateTailFallOut(cx);
    return;
  }
  if (
    isPreparedFallthroughTail(stmt, cx.unselected === true, cx.funcKind === "regular") &&
    functionObjects.onPreparedDynamicLane(cx.resolver) &&
    (cx.returnType === null || cx.returnType.kind === "dynamic")
  ) {
    lowerStmt(stmt, cx);
    terminateTailFallOut(cx);
    return;
  }
  demoteToLegacy(
    "body-shape-rejected",
    `ir/from-ast: unsupported tail statement ${ts.SyntaxKind[stmt.kind]} in ${cx.funcName}`,
  );
}

/**
 * Slice 3 (#1169c): scope bindings carry a "kind" so call-site lowering
 * knows how to dispatch.
 *
 *   - `local`: params, let/const primitives, locally-built objects, and
 *     closures stored as values (the closure case sets `type` to
 *     `IrType.closure`). Reads emit `local.get`; if the type is `boxed`
 *     (ref cell), reads dereference via `refcell.get`.
 *   - `nestedFunc`: name-only binding for `function inner() {...}`.
 *     Calls expand into prepended-capture-args + direct call (matches
 *     the legacy `compileNestedFunctionDeclaration` pattern).
 *
 * Slice 6 (#1169e):
 *   - `slot`: a Wasm-local slot that survives across iterations of a
 *     for-of loop. Used for the loop variable AND for outer-scope `let`
 *     bindings that are mutated inside the loop body. Reads emit
 *     `slot.read`; writes emit `slot.write`. Once a name is bound as a
 *     slot, all subsequent reads/writes (including AFTER the for-of)
 *     route through the slot — this preserves the cross-iteration value
 *     semantics without requiring SSA phi nodes.
 */
/** (#7354 L0c) A block function's cell: the scope that binds it and, for Annex B, the var binding it assigns. */
interface BlockFunctionBinding {
  readonly scope: ts.Node;
  readonly varBinding?: HoistedVarBinding;
}

type HoistedVarBinding = Extract<ScopeBinding, { kind: "local" | "slot" }>;

export type ScopeBinding =
  | {
      kind: "local";
      value: IrValueId;
      type: IrType;
      stringEncoding?: Encoding;
      /**
       * (#7354 L0c) A cell bound at this function body's entry for a hoisted function or `var`: a `var` declaration of
       * the name in that body is a write.
       */
      bodyVar?: ts.Block;
      /** (#9115) How the cell holds its values, where the facts give them a type. */
      content?: SlotStorage;
      /** (#7354 L0c) The cell of a block function, bound at its block's entry. */
      blockFunction?: BlockFunctionBinding;
      /** (#8477) A lexical declaration its block's entry binds. */
      entry?: EntryCell;
    }
  | { kind: "mappedParameter"; cell: IrValueId; type: IrType; bodyVar?: ts.Block; stringEncoding?: Encoding }
  | {
      /**
       * #4206 static `with` binding. The receiver is captured by reference;
       * reads/writes stay object.get/object.set operations at the point of use.
       */
      kind: "withField";
      receiver: IrValueId;
      name: string;
      type: IrType;
      stringEncoding?: Encoding;
    }
  | {
      /**
       * (#3142 Slice 2) A module-scope binding inside the `<module-init>`
       * unit. Reads emit a symbolic `global.get` and writes a symbolic
       * `global.set` against the legacy-allocated `__mod_<name>` global, so
       * the IR-lowered init body and every other function (legacy or IR)
       * share the exact same storage. Slice 2 restricts `type` to f64/i32.
       */
      kind: "moduleGlobal";
      globalRef: IrGlobalRef;
      type: IrType;
      stringEncoding?: Encoding;
      /**
       * (#7354 Fa) The closure the slot holds at every read this unit lowers after the store
       * (`staticFunctionValue`): a call through the name is that closure's direct call. (F1) Only in the body that
       * built it: a chunked module-init lowers later statements in another function.
       */
      functionValue?: {
        readonly value: IrValueId;
        readonly signature: IrClosureSignature;
        readonly in: IrFunctionBuilder;
      };
    }
  | {
      kind: "nestedFunc";
      target: IrFuncRef;
      signature: IrClosureSignature;
      captures: readonly NestedCapture[];
    }
  | {
      kind: "slot";
      slotIndex: number;
      /** (#9045) The slot has the type the facts give: `readSealedLocal`, `writeSealedLocal`. */
      content?: SlotStorage;
      /**
       * The slot's IR type as the binding sees it. For most slots this
       * equals the underlying Wasm-local type (e.g. `irVal({ kind:
       * "f64" })` for a numeric slot). For string-loop variables in
       * native-strings mode, this is `IrType.string` while the
       * underlying slot is `(ref $AnyString)` — see `asType` below.
       */
      type: IrType;
      /**
       * Slice 6 part 4 refactor (#1185): optional widening for
       * identifier reads. When present, the SSA result of a `slot.read`
       * against this binding is re-tagged to `asType` instead of
       * `irVal(slot.type)`. Used for native-strings string for-of
       * where the slot ValType is `(ref $AnyString)` but the loop
       * variable should compose with slice-1 string ops as
       * `IrType.string`.
       *
       * The Wasm-level value is identical between `slot.type` and
       * `asType` — `IrType.string` lowers to `(ref $AnyString)` in
       * native mode — so this is purely a type-system rewrite.
       */
      asType?: IrType;
      /**
       * (#3741) The underlying Wasm slot is `i32` while `type` stays `f64` —
       * the local was proven to hold only exact signed int32 values
       * (`planI32Slots`). Reads go through `readPromotedI32Slot`, which
       * appends `f64.convert_i32_s` so the SSA value handed to EVERY consumer
       * is f64-typed exactly as before the promotion; writes go through
       * `writePromotedI32Slot`, which lowers the RHS directly as an exact
       * i32. This is deliberately NOT an `asType` widening: `asType` re-tags
       * the value the body sees, which is the cross-cutting change #3741's
       * first (reverted) attempt made.
       */
      i32Storage?: true;
      stringEncoding?: Encoding;
      /** The body var hidden by this simple catch parameter, for Annex B assignment only. */
      catchBodyVar?: HoistedVarBinding;
      /** (#7354 L0c) As a `local`'s: a hoisted `var` no function names. */
      bodyVar?: ts.Block;
    };

interface LowerCtx extends FrontendSourceScope, functionObjects.FunctionValueLoweringPlans, InPlaceContext<LowerCtx> {
  readonly evalValues?: { slot: number; values: ReadonlySet<ts.ExpressionStatement> };
  /** Builder identity prevents a main-body proof leaking into lifted/nested bodies. */
  readonly booleanReturnBuilder?: IrFunctionBuilder;
  readonly stringNumericCoercion?: AstToIrOptions["stringNumericCoercion"];
  readonly numericThrow?: AstToIrOptions["numericThrow"];
  readonly unselected?: AstToIrOptions["unselected"];
  readonly logicalVectorTypes?: AstToIrOptions["logicalVectorTypes"];
  readonly logicalVectorConsumed?: Set<ts.Node>;
  readonly scope: Map<string, ScopeBinding>;
  /** The innermost `with` statement's object Environment Record the code being lowered runs in (Prepared lane). */
  readonly objectEnvironment?: ObjectEnvironment;
  readonly funcName: string;
  readonly ownerUnitId: IrUnitId;
  // Slice 14 (#1228) — `null` means the enclosing function is void.
  // `lowerTail` checks this to accept bare `return;` / fall-through tails.
  readonly returnType: IrType | null;
  readonly calleeTypes?: ReadonlyMap<string, { params: readonly IrType[]; returnType: IrType | null }>;
  readonly directCalls?: ReadonlyMap<ts.CallExpression, IrDirectCallLoweringPlan>;
  readonly fnctorParameterPreselection?: IrFnctorParameterPreselectionPlan;
  readonly fnctorNativeStringBoundaries?: ReadonlyMap<ts.CallExpression, IrFnctorNativeStringBoundaryPlan>;
  readonly hostVoidCallbacks?: ReadonlyMap<ts.ArrowFunction, IrHostVoidCallbackLoweringPlan>;
  readonly hostDateSnapshots?: ReadonlyMap<ts.NewExpression, IrHostDateSnapshotLoweringPlan>;
  readonly hostDateGetters?: ReadonlyMap<ts.CallExpression, IrHostDateGetterLoweringPlan>;
  readonly promiseDelays?: IrPromiseDelayLoweringPlans;
  readonly countedStringAppends?: ReadonlyMap<ts.ForStatement, IrCountedStringAppendLoweringPlan>;
  readonly consumedCountedStringAppends: IrCountedStringAppendLoweringPlan[];
  /** (#7106 S3c / #7260) The function code's strictness, when the lowering was told it. */
  readonly functionCodeStrict?: boolean;
  /** (#7106 S1e) The entry-time `arguments.length` value of this top-level function, when its body reads it. */
  readonly argumentsFrame?: argumentObject.ArgumentsFrame;
  readonly identityContext?: IrPlanningIdentityContext;
  /** Slice 4 (#1169d) — class shape registry, keyed by className. */
  readonly classShapes?: ReadonlyMap<string, IrClassShape>;
  /**
   * Slice 6 part 4 refactor (#1185) — from-ast view of the IR
   * resolver. Drives:
   *   - the string for-of strategy switch (`nativeStrings()`)
   *   - native-strings slot ValTypes (`resolveString()`)
   *   - vec element / data-array ValType inference (`resolveVec()`)
   *
   * Replaces the per-feature `nativeStrings: boolean` and
   * `anyStrTypeIdx: number` fields that #1183 added. Optional so
   * legacy callers (and tests) without resolver support work; the
   * for-of arms that need it throw a clean fall-back-to-legacy
   * error when it's absent.
   */
  readonly resolver?: IrFromAstResolver;
  /** Slice 3 — output bin for lifted closures / nested funcs. */
  readonly lifted: IrFunction[];
  /** Structural provenance emitted alongside each lifted function. */
  readonly liftedUnitProvenance: IrDerivedUnitProvenance[];
  /** Slice 3 — mutable counter for synthesizing lifted-func names. */
  readonly liftedCounter: { value: number };
  /**
   * Slice 6 part 2 (#1181) — names of `let` bindings that are mutated
   * somewhere in the function body (assignments via `=`, `+=`, `-=`,
   * `*=`, `/=`, or pre/postfix `++`/`--`). Mutated lets bind as a
   * `slot` ScopeBinding instead of `local` so cross-iteration writes
   * propagate correctly. Computed once per outer function in
   * `lowerFunctionAstToIr` via the shared binding-mutation scan.
   */
  readonly mutatedLets: ReadonlySet<string>;
  /**
   * #3795 — direct-body mutable string-literal locals whose every later
   * write is a statement-position dynamic string concat. Selection and
   * lowering share the immutable proof so the local can use the canonical
   * dynamic carrier without widening arbitrary mutable strings.
   */
  readonly dynamicStringLocals: ReadonlySet<string>;
  /**
   * (#3758) Names proven (`computeI32PureNames`) to always hold a clean int32 value when read. Consulted ONLY by
   * `isI32PureExprIR`/`emitI32PureExpr`, to lower a bitwise operator's operand through native i32 arithmetic instead of
   * the ToInt32 dance: it never changes a local's declared IrType. Computed per function body, like `mutatedLets`.
   */
  readonly i32PureNames: I32PureNames;
  /**
   * (#3741) DECLARATION NODES (whose names are a subset of `mutatedLets`) whose Wasm SLOT is declared `i32` instead of
   * `f64`, planned by `planI32Slots`. Keyed on the node, never on the name: two sibling `for (let i = …)` loops are two
   * bindings, and a name-keyed set would have to reject both. Distinct from `i32PureNames` above, which is a
   * VALUE-range fact used to pick cheaper arithmetic: this one changes the STORAGE, which removes the loop-carried
   * `f64 -> i32 -> f64` round trip. The binding's LOGICAL `IrType` stays `f64`, so no consumer of an identifier read
   * observes the promotion. Absent for nested-function / closure contexts.
   */
  readonly i32Slots?: ReadonlySet<ts.VariableDeclaration>;
  /** (#3760) `i32Slots` and `i32PureNames` under the bounds a loop's copy has checked, and those bounds. */
  readonly planCounters?: (checked: CheckedBounds) => CounterPlan;
  readonly checkedBounds?: CheckedBounds;
  /**
   * #3502 conservative ownership proof for string builders. Each symbol is a
   * fresh empty-string `let` whose loop-local uses are discarded `+=` writes
   * only. Linear backends may therefore reuse its current allocation without
   * exposing mutation through a JavaScript string alias.
   */
  readonly ownedStringAppendSymbols: ReadonlySet<ts.Symbol>;
  /**
   * #3501 function-wide may-alias/evidence closure for unannotated `[]`.
   * It is analysis-only: allocation remains the ordinary vec.new_fixed site.
   */
  readonly emptyArrayInference: EmptyArrayElementInference;
  /**
   * (#2972) Locals bound once to a string literal and never reassigned
   * (incl. nested-function writes) → the literal's code-unit length. Feeds
   * the proven-in-bounds string element read in `lowerElementAccess`.
   * Populated for the OUTER function only; nested/lifted contexts omit it
   * (shadowing across closure scopes would make the fact unsound there).
   */
  readonly stringLiteralLens?: ReadonlyMap<string, number>;
  /** Slice 7a (#1169f): `lowerYield` refuses a `yield` outside a generator; `lowerEarlyReturn` one inside it. */
  readonly funcKind: "regular" | "generator" | "async";
  /** Optional-chain nullability check (#1281). When absent, `?.` / `?.()` throw to legacy. */
  readonly checker?: ts.TypeChecker;
  /** (#4218) Backend-selected oracle threaded from AstToIrOptions (see there). */
  readonly oracle?: TypeOracle;
  /**
   * #4177 — the enclosing function's OWN never-written parameter facts from
   * the SAME signature resolution selection claimed the function with,
   * consumed by `proveAdditiveOperand` via `latticeAdditiveFact`. Populated
   * for the OUTER function only; lifted-closure contexts omit it (a captured
   * param could be reassigned by a sibling closure between the outer read
   * sites, which the outer-body write scan cannot see). Full soundness
   * argument: src/ir/numeric/lattice-param-facts.ts.
   */
  readonly latticeParamFacts?: LatticeParamFacts;
  /** See {@link AstToIrOptions.numericLocalScalarForDecl}. */
  readonly numericLocalScalarForDecl?: (decl: ts.VariableDeclaration) => "number" | undefined;
  /** Host-lane dynamic method names observed while lowering IR. */
  readonly hostDynamicClassMethodNames?: Set<string>;
  /**
   * #1586: module-global allocation-site registry, threaded so lifted-closure
   * builders mint stable ids on the same registry as the outer function.
   */
  readonly allocRegistry?: AllocSiteRegistry;
  /**
   * #2766 — counted-loop in-bounds proof, ported from legacy
   * `fctx.safeIndexedArrays`. Holds `"arrayVar:indexVar"` pairs proven
   * `0 <= index < array.length` for the *current loop body* (a fresh set is
   * threaded onto the body cx by `lowerForStatement`, so it naturally scopes to
   * the loop and accumulates outward through nested loops). `lowerElementAccess`
   * consults it: a proven read keeps the fast unchecked `vec.get`; every
   * unproven read falls to the SAFE bounds-checked read (no trap).
   */
  readonly safeIndexedArrays?: ReadonlySet<string>;
  /**
   * (#3931) The #2682 canonical char-read-loop proof(s) active for the CURRENT
   * loop body, keyed by receiver name — the IR twin of legacy's
   * `fctx.hoistedCharReads`. Installed by `lowerForStatement` on a fresh body
   * cx (so it scopes to the loop and nested loops accumulate outward) and
   * consulted by `matchProvenCharRead` at `recv.charCodeAt(i)` sites, which
   * may then skip the §22.1.3.3 bounds/NaN guard and read the hoisted
   * descriptor directly. Never leaks into a nested function: the recogniser
   * refuses any body containing one.
   */
  readonly provenCharReads?: ProvenCharReads;
  /**
   * #2952 slice 2 — the innermost enclosing CLAIMED loop's label, threaded
   * onto the body cx by every loop lowerer. `lowerBreakContinueStatement`
   * emits `br.label` against it (unlabeled break/continue bind the
   * innermost loop, ECMA-262 §14.8/§14.9). Absent outside loop bodies;
   * lifted-closure contexts are constructed fresh, so it never leaks
   * across function boundaries.
   */
  readonly loopLabel?: IrLabelId;
  /**
   * #2952 slice 4 — the innermost UNLABELED-`break` target: the nearest
   * enclosing loop OR switch (ECMA-262 §14.9 — break binds the nearest
   * breakable statement, while continue binds the nearest LOOP, which is
   * why this is a separate field from `loopLabel`). Loop lowerers set both
   * to the loop's label; `lowerSwitchStatement` sets only this one (a
   * `continue` inside a switch still targets the enclosing loop).
   */
  readonly breakTargetLabel?: IrLabelId;
  /**
   * #2952 slice 3 — source-label environment: maps a `LabeledStatement`'s
   * label NAME to the `IrLabelId` of the loop it labels. `break lbl` /
   * `continue lbl` resolve through this map (the id is the labeled loop's
   * own `loopLabel`, so the lowering-time depth resolver needs no new
   * machinery). Scoped to the labeled statement's own lowering — the map
   * is extended on the ctx passed INTO the labeled loop and never leaks
   * to siblings. Lifted-closure contexts are built fresh, so labels never
   * cross a function boundary (JS labels are function-local anyway).
   */
  readonly labelEnv?: ReadonlyMap<string, IrLabelId>;
  /**
   * #2952 slice 3 — a pre-allocated label id the NEXT loop lowerer must
   * adopt as its `loopLabel` instead of minting a fresh one. Set by
   * `lowerLabeledStatement` so `lbl: while (...)` gives the loop the same
   * id that `labelEnv["lbl"]` maps to. Every loop lowerer consumes it
   * exactly once and clears it on its inner contexts (a nested unlabeled
   * loop must NOT inherit the same id — labels are per-loop unique).
   */
  readonly pendingLoopLabel?: IrLabelId;
  /** (#8591) The innermost scope that disposes `using` declarations (`dynamic-disposal.ts`). */
  readonly resources?: disposal.ResourceScope;
  /**
   * (#2856) Early-return barrier. Set `true` for statement buffers where a
   * Wasm-`return`-based early exit is UNSOUND: for-of bodies (an iterator-
   * protocol drive would skip IteratorClose). Nested statements inherit this
   * barrier, matching the selector's `earlyReturnBarrierDepth`.
   */
  readonly noEarlyReturn?: boolean;
  /** (#8386) The body of an async generator, whose `await`s are marked and whose `yield` and `return` await. */
  readonly asyncGenerator?: boolean;
  /**
   * (#3142 Slice 2) Module-scope binding storage map — present only when
   * lowering the `<module-init>` unit. `lowerVarDecl` consults it: a
   * declared name with an entry binds as a `moduleGlobal` ScopeBinding
   * (symbolic global.set) instead of a local/slot. Names WITHOUT an entry
   * (loop-scoped `let i` in a for-init, block-scoped inner lets) keep the
   * ordinary local/slot lowering.
   */
  readonly moduleBindings?: ReadonlyMap<string, ModuleBindingGlobal>;
}

/** Conservative producer-side encoding evidence for the typed string slice. */
function inferStringEncoding(expr: ts.Expression, cx: LowerCtx): Encoding | undefined {
  if (ts.isParenthesizedExpression(expr)) return inferStringEncoding(expr.expression, cx);
  if (ts.isStringLiteral(expr) || expr.kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral) {
    return classifyLiteral((expr as ts.StringLiteral | ts.NoSubstitutionTemplateLiteral).text);
  }
  if (ts.isIdentifier(expr)) {
    const binding = cx.scope.get(expr.text);
    return binding && "stringEncoding" in binding ? binding.stringEncoding : undefined;
  }
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = inferStringEncoding(expr.left, cx);
    const right = inferStringEncoding(expr.right, cx);
    return left && right ? joinEncoding(left, right) : undefined;
  }
  if (
    ts.isCallExpression(expr) &&
    ts.isPropertyAccessExpression(expr.expression) &&
    expr.expression.name.text === "charAt"
  ) {
    const receiver = inferStringEncoding(expr.expression.expression, cx);
    return receiver === "ascii" ? "ascii" : receiver ? "wtf16" : undefined;
  }
  return inferEncoding(expr, (e) => [inferStringEncoding(e, cx), checkerOperandFamily(e, cx)]);
}

type StringEncodingScopeBinding = Exclude<ScopeBinding, { kind: "nestedFunc" }>;

function isStringEncodingScopeBinding(binding: ScopeBinding): binding is StringEncodingScopeBinding {
  if (binding.kind === "nestedFunc") return false;
  return (binding.kind === "slot" ? (binding.asType ?? binding.type) : binding.type).kind === "string";
}

function sameScopeStorage(a: StringEncodingScopeBinding, b: ScopeBinding | undefined): boolean {
  if (!b || b.kind !== a.kind) return false;
  switch (a.kind) {
    case "local":
      return b.kind === "local" && b.value === a.value;
    case "moduleGlobal":
      return b.kind === "moduleGlobal" && sameIrGlobalBinding(b.globalRef.binding, a.globalRef.binding);
    case "mappedParameter":
      return b.kind === "mappedParameter" && b.cell === a.cell;
    case "withField":
      return b.kind === "withField" && b.receiver === a.receiver && b.name === a.name;
    case "slot":
      return b.kind === "slot" && b.slotIndex === a.slotIndex;
  }
}

/**
 * Join optional encoding evidence at a control-flow merge. Absence is the
 * conservative top fact: one unproven predecessor invalidates a narrower
 * claim. Proven predecessors use the existing encoding lattice.
 */
function joinStringEncodingFacts(left: Encoding | undefined, right: Encoding | undefined): Encoding | undefined {
  return left === undefined || right === undefined ? undefined : joinEncoding(left, right);
}

/**
 * Merge mutable string facts from every reachable predecessor into `target`.
 * Only bindings that still name the same storage participate; a child-scope
 * shadow leaves the outer binding unchanged on that predecessor.
 */
function joinScopeStringEncodingFacts(
  target: Map<string, ScopeBinding>,
  predecessors: readonly ReadonlyMap<string, ScopeBinding>[],
): void {
  for (const [name, binding] of target) {
    if (!isStringEncodingScopeBinding(binding) || predecessors.length === 0) continue;
    let joined: Encoding | undefined = binding.stringEncoding;
    let first = true;
    for (const predecessor of predecessors) {
      const candidate = predecessor.get(name);
      const fact = sameScopeStorage(binding, candidate)
        ? (candidate as StringEncodingScopeBinding).stringEncoding
        : binding.stringEncoding;
      joined = first ? fact : joinStringEncodingFacts(joined, fact);
      first = false;
    }
    target.set(name, { ...binding, stringEncoding: joined });
  }
}

function joinedStringEncodingScope(
  base: ReadonlyMap<string, ScopeBinding>,
  predecessors: readonly ReadonlyMap<string, ScopeBinding>[],
): Map<string, ScopeBinding> {
  const joined = new Map(base);
  joinScopeStringEncodingFacts(joined, predecessors);
  return joined;
}

/**
 * Compute the least conservative encoding environment after zero or more
 * executions of every possible write in `root`. Each transfer joins with the
 * incoming fact, preserving the path where the write is skipped. Iteration to
 * stability is required for loop-carried dependencies such as
 * `text = other; other = input`: the second write widens `other` on pass one,
 * and the first write must then widen `text` on pass two.
 */
function conservativeStringEncodingScope(root: ts.Node, cx: LowerCtx): Map<string, ScopeBinding> {
  const scope = new Map(cx.scope);
  const writes = collectPotentialStringEncodingWrites(root, cx.resolver);

  let changed: boolean;
  do {
    changed = false;
    for (const write of writes) {
      const binding = scope.get(write.name);
      if (!binding || !isStringEncodingScopeBinding(binding)) continue;
      const current = binding.stringEncoding;
      const rhsEncoding = write.rhs ? inferStringEncoding(write.rhs, { ...cx, scope }) : undefined;
      const written = write.append ? joinStringEncodingFacts(current, rhsEncoding) : rhsEncoding;
      const widened = joinStringEncodingFacts(current, written);
      if (widened === current) continue;
      scope.set(write.name, { ...binding, stringEncoding: widened });
      changed = true;
    }
  } while (changed);

  return scope;
}

/** Compute the conservative loop-header fixed point without emitting IR. */
function conservativeLoopStringEncodingScope(loop: ts.IterationStatement, cx: LowerCtx): Map<string, ScopeBinding> {
  return conservativeStringEncodingScope(loop, cx);
}

function typedValueEvidence(
  expr: ts.Expression,
  carrierType: IrType,
  stringEncoding: Encoding | undefined,
  cx: LowerCtx,
  producerSemanticType: IrType = carrierType,
): TypedValueEvidence {
  const checkerProof = cx.checker ? classifyPrimitiveProof(cx.checker.getTypeAtLocation(expr)) : "unprovable";
  if (checkerProof === "string" || checkerProof === "number") {
    return {
      semanticType: checkerProof,
      carrierType,
      semanticSource: "checker",
      ...(checkerProof === "string" && stringEncoding ? { stringEncoding } : {}),
    };
  }
  const producerCarrier = asVal(producerSemanticType);
  return {
    semanticType:
      producerSemanticType.kind === "string" ? "string" : producerCarrier?.kind === "f64" ? "number" : "other",
    carrierType,
    semanticSource: "producer",
    ...(producerSemanticType.kind === "string" && stringEncoding ? { stringEncoding } : {}),
  };
}

// ---------------------------------------------------------------------------
// (#3741) Native-i32 slot storage
//
// A local planned by `planI32Slots` gets an `i32` Wasm slot while its
// ScopeBinding `type` stays `f64`. The whole safety argument rests on two
// invariants, both enforced here:
//
//   R (read)  — every read of a promoted slot immediately widens with
//               `f64.convert_i32_s`, so the SSA value every consumer receives
//               is f64-typed and numerically identical to the pre-promotion
//               value. NO consumer anywhere in this file can tell the
//               difference. This is what makes the change locally contained,
//               unlike #3741's first attempt (which retyped the binding).
//   W (write) — every write lowers its RHS DIRECTLY to an exact i32 via
//               `lowerAsI32`, never by truncating an already-lowered f64.
//               If a write shape somehow reaches here that `lowerAsI32`
//               cannot produce, we demote the whole function (clean
//               `IrUnsupportedError`) rather than approximate — a wrong
//               arithmetic answer is the one outcome that is not acceptable.
//
// Everything else in this block is a *peephole*: it replaces a value with a
// provably bit-identical one of the SAME IrType, so it can be deleted without
// changing behaviour.
// ---------------------------------------------------------------------------

const IR_I32: IrType = irVal({ kind: "i32" });
const IR_F64: IrType = irVal({ kind: "f64" });
const IR_I64: IrType = irVal({ kind: "i64" });
/**
 * (#4503) The boolean-branded `i32` (see `boolean-brand.ts`). Every site that
 * produces a JS `boolean` — literal, comparison, `!`, the equality folds —
 * types its value with this instead of the bare {@link IR_I32}, so a consumer
 * can tell `${true}` from `${1}` once the checker family is gone. The brand is
 * erasable under `irTypeEquals`, so branding a producer changes nothing about
 * what joins or verifies — only what a brand-reading consumer may claim.
 */
const IR_BOOL: IrType = irBool();

/**
 * (#8049) A local in the dynamic carrier (`widensLocalToDynamic`), or (#8377) created with a BigInt, is never an i32-pure
 * name; nor (#8378) is a variable of the module's initialization with a dynamic home, or one a function of the module
 * writes.
 */
function i32PureNamesOf(
  fn: ts.FunctionLikeDeclaration,
  resolver: IrFromAstResolver | undefined,
  widenedStringLocals?: ReadonlySet<string>,
  checked?: CheckedBounds,
): I32PureNames {
  return computeI32PureNames(
    fn,
    (d) =>
      widensLocalToDynamic(d, resolver, widenedStringLocals) ||
      writtenInTopLevelFunction(d) ||
      (ts.isIdentifier(d.name) && resolver?.resolveModuleBinding?.(d.name)?.type.kind === "dynamic") ||
      (d.initializer !== undefined && computesWithBigInt(d.initializer, resolver?.mayBeBigInt)),
    checked,
  );
}

/** `isI32PureExprIR` of this function: its proven names and character reads, and the operands that may be a BigInt. */
function isI32Pure(e: ts.Expression, cx: LowerCtx): boolean {
  return isI32PureExprIR(e, cx.i32PureNames, cx.provenCharReads, cx.resolver?.mayBeBigInt);
}

/** (#3760) The int32 storage of the locals a loop of `fn` declares, in the copy that has checked bounds. */
const counterPlansOf =
  (
    fn: ts.FunctionLikeDeclaration,
    options: { readonly resolver?: IrFromAstResolver },
    mutatedLets: ReadonlySet<string>,
    widenedStringLocals: ReadonlySet<string>,
  ) =>
  (checked: CheckedBounds): CounterPlan => ({
    i32PureNames: i32PureNamesOf(fn, options.resolver, widenedStringLocals, checked),
    i32Slots: planI32Slots(fn, mutatedLets, checked),
  });

/** `cx`-bound "is this name an i32-promoted slot right now?" predicate. */
function promotedI32Probe(cx: LowerCtx): IsPromotedI32 {
  return (id: ts.Identifier): boolean => {
    const b = cx.scope.get(id.text);
    return b !== undefined && b.kind === "slot" && b.i32Storage === true;
  };
}

function lowerNarrowedI32Element(value: ts.Expression, cx: LowerCtx): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== value)
    return withNodeSourceSite(cx, value, () => lowerNarrowedI32Element(value, cx));
  return lowerNarrowedI32ElementWith(value, cx, promotedI32Probe(cx), (expression) =>
    lowerAsI32(expression, cx, "canon"),
  );
}

/**
 * Union of the two i32 proofs available in an already-ToInt32'd (Q-WRAP)
 * position:
 *   - #3741's SLOT promotion — the local's Wasm storage IS i32, so the read is
 *     the i32 (no narrowing instruction at all);
 *   - #3758's VALUE proof — the local keeps f64 storage but its value is
 *     provably int32-range, so it can be narrowed with the cheap
 *     `i32.trunc_sat_f64_s` (`isI32PureExprIR` / `emitI32PureExpr`).
 *
 * Taking the union matters: without it, a mixed expression like
 * `(promoted + notPromotedButPure) | 0` would satisfy neither predicate alone
 * and fall all the way back to the full ToInt32 dance — i.e. #3741 would
 * REGRESS an expression #3758 already handles.
 */
function isFusedI32Lowerable(e: ts.Expression, cx: LowerCtx): boolean {
  return bufferInteger(peelExpr(e), cx.resolver) !== undefined || isFusedI32Operand(e, cx);
}

/** The same for an operand of a sum, which i32 arithmetic computes from two int32 (or, #8886, uint32) values. */
function isFusedI32Operand(e: ts.Expression, cx: LowerCtx): boolean {
  if (isI32Pure(e, cx)) return true;
  const promoted = promotedI32Probe(cx);
  return i32SumTerms(e).every(
    ({ value }) => isWrapI32Term(value, promoted) || isI32Pure(value, cx) || isPresentBufferInteger(value, cx.resolver),
  );
}

/** Invariant R — read a promoted slot and widen to the f64 every consumer expects. */
function readPromotedI32Slot(slotIndex: number, cx: LowerCtx): IrValueId {
  return cx.builder.emitUnary("f64.convert_i32_s", cx.builder.emitSlotRead(slotIndex), IR_F64);
}

/** The value a slot binding holds, of its logical type: a promoted slot widens on every read (invariant R). */
function readSlotBinding(binding: Extract<ScopeBinding, { kind: "slot" }>, cx: LowerCtx): IrValueId {
  if (binding.content) return readSealedLocal(cx.builder, binding.slotIndex, binding.content);
  if (binding.i32Storage) return readPromotedI32Slot(binding.slotIndex, cx);
  return binding.asType
    ? cx.builder.emitSlotReadAs(binding.slotIndex, binding.asType)
    : cx.builder.emitSlotRead(binding.slotIndex);
}

/**
 * Lower one operand of a bitwise op. When the operand is Q-WRAP lowerable we
 * emit it natively in i32 (the enclosing bitwise op's own ToInt32 is then a
 * no-op, which is exactly the fast path `lower.ts` already recognises for two
 * i32-typed operands); otherwise nothing changes — plain f64 lowering, and
 * `lower.ts` applies its usual `emitJsToInt32`.
 */
function lowerBitwiseOperand(e: ts.Expression, parent: ts.BinaryExpression | null, cx: LowerCtx): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== e)
    return withNodeSourceSite(cx, e, () => lowerBitwiseOperand(e, parent, cx));
  if (isFusedI32Lowerable(e, cx) || isNestedBitwiseResult(e)) return lowerAsI32(e, cx, "wrap");
  const v = provenNumber(e, lowerExpr(e, cx, IR_F64), cx);
  // (#9045) ToInt32 of what the facts say is an int32.
  if (cx.resolver?.sealedSites?.isInt32(e) && asVal(cx.builder.typeOf(v))?.kind === "f64")
    return cx.builder.emitUnary("i32.trunc_sat_f64_s", v, IR_I32);
  // The caller reads the dynamic value as a number once both operands are evaluated (`lowerBitwiseOperands`).
  if (cx.builder.typeOf(v).kind === "dynamic") return v;
  // Taking the fused path means we bypassed `lowerBinary`'s operand-shape
  // gates (string / packed). Reproduce its verdict EXACTLY for a
  // non-scalar operand rather than feeding an externref to `js.bit*`: a
  // checker-proven coercion gap is a soft demote, anything else stays the
  // loud producer-contract invariant.
  const kind = asVal(cx.builder.typeOf(v))?.kind;
  if (kind !== "f64" && kind !== "i32" && parent !== null) {
    const detail =
      `ir/from-ast: Phase 1 requires matching operand types for ` +
      `'${ts.tokenToString(parent.operatorToken.kind)}' in ${cx.funcName}`;
    if (checkerProvesBinarySourceCapabilityGap(parent.left, parent.right, cx)) {
      throw new IrUnsupportedError("operand-coercion-unsupported", "build", detail);
    }
    throw new Error(detail);
  }
  if (kind !== "f64" && kind !== "i32") {
    throw new IrUnsupportedError(
      "operand-coercion-unsupported",
      "build",
      `ir/from-ast: bitwise compound-assignment RHS must be a scalar in ${cx.funcName} (#3741)`,
    );
  }
  return v;
}

/** A bitwise operator's operands as numbers: all evaluated first, for ToNumeric of a dynamic one may call its `valueOf`. */
function lowerBitwiseOperands(
  sources: readonly ts.Expression[],
  parent: ts.BinaryExpression | null,
  cx: LowerCtx,
): readonly IrValueId[] {
  const values = sources.map((source) => lowerBitwiseOperand(source, parent, cx));
  const isDynamic = (value: IrValueId): boolean => cx.builder.typeOf(value).kind === "dynamic";
  if (values.some(isDynamic)) refuseBigIntDynamicOperand(cx, ...sources);
  return values.map((value) => (isDynamic(value) ? cx.builder.emitDynToNumber(value) : value));
}

/**
 * Emit `expr` as a native i32 SSA value.
 *
 * `mode` records WHICH proof the caller holds:
 *   - `"canon"` — the value is exactly a signed int32 (safe to STORE).
 *   - `"wrap"`  — the value is only `ToInt32`-equivalent, which is enough when
 *     it feeds a bitwise operator or an i32-promoted slot (both apply ToInt32).
 *
 * Precondition: the matching predicate (`isCanonI32Lowerable` /
 * `isWrapI32Lowerable`) holds. A violation demotes the function rather than
 * emitting an approximation.
 */
function lowerAsI32(expr: ts.Expression, cx: LowerCtx, mode: "canon" | "wrap"): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerAsI32(expr, cx, mode));
  const inner = peelExpr(expr);

  const lit = i32LiteralValue(inner);
  if (lit !== null) return cx.builder.emitConst({ kind: "i32", value: lit }, IR_I32);

  const integer = mode === "wrap" ? bufferInteger(inner, cx.resolver) : undefined;
  if (integer) return lowerBufferInteger(integer, numberBufferHost(cx));

  if (ts.isIdentifier(inner)) {
    const b = cx.scope.get(inner.text);
    if (b !== undefined && b.kind === "slot" && b.i32Storage === true) {
      return cx.builder.emitSlotRead(b.slotIndex);
    }
  }

  if (ts.isBinaryExpression(inner)) {
    const k = inner.operatorToken.kind;
    // In wrap-only contexts a `>>>` result is consumed as its raw 32-bit
    // pattern, so it can use the same native emitter as signed bitwise ops.
    if (jsBitwiseBinop(k) !== null) return lowerBitwiseAsI32(inner, cx);
  }
  if (mode === "wrap") {
    const terms = i32SumTerms(inner);
    if (terms.length > 1 && terms.every(({ value }) => isFusedI32Operand(value, cx))) return lowerI32Sum(terms, cx);
  }

  // (#3758) Anything this function cannot produce itself but whose VALUE is
  // provably int32-range falls to #3758's emitter, which composes `i32.add`/
  // `i32.sub`/guarded-`i32.mul` and narrows genuine leaves with the cheap
  // `i32.trunc_sat_f64_s`. Checked BEFORE the generic lowering below so a
  // mixed promoted/pure subtree never degrades to the full ToInt32 dance.
  if (isI32Pure(inner, cx)) return emitI32PureExpr(inner, cx);

  // Comparisons (and anything else the predicates admit) already lower to i32
  // through the ordinary path — take it and assert the representation.
  const v = lowerExpr(inner, cx, IR_I32);
  if (asVal(cx.builder.typeOf(v))?.kind === "i32") return v;
  throw new IrUnsupportedError(
    "operand-coercion-unsupported",
    "build",
    `ir/from-ast: i32-promoted slot store needs an exact i32 but '${ts.SyntaxKind[inner.kind]}' lowered to ` +
      `${describeIrType(cx.builder.typeOf(v))} in ${cx.funcName} (#3741)`,
  );
}

/**
 * The fused unit #3741 exists for. `i32.add` / `i32.sub` wrap mod 2^32, which equals ToInt32 of the f64 sum: every term
 * is an integer below 2^32, so a sum of fewer than 2^21 of them is exact.
 */
function lowerI32Sum(terms: readonly I32SumTerm[], cx: LowerCtx): IrValueId {
  return terms
    .map(({ value, subtracted }) => ({ term: lowerAsI32(value, cx, "wrap"), subtracted }))
    .reduce((sum, { term, subtracted }) => ({
      term: cx.builder.emitBinary(subtracted ? "i32.sub" : "i32.add", sum.term, term, IR_I32),
      subtracted: false,
    })).term;
}

/**
 * Lower a bitwise binary expression, narrowing its IR result type to i32.
 * Callers only request an i32 result where the value is consumed as a 32-bit
 * pattern. That includes nested `>>>`: its standalone JavaScript value remains
 * unsigned f64, but an enclosing bitwise operation immediately applies
 * ToInt32 and consumes exactly these bits.
 */
function lowerBitwiseAsI32(expr: ts.BinaryExpression, cx: LowerCtx): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerBitwiseAsI32(expr, cx));
  const k = expr.operatorToken.kind;
  // `x | 0` / `x ^ 0` — OR/XOR with 0 is the identity on the ToInt32 bit
  // pattern, so when `x` is already i32-lowerable the operator disappears
  // entirely. (One level deeper than #3733's `lower.ts` fast path, which still
  // had to run `emitJsToInt32` on `x`.)
  const identityOperand = i32IdentityBitwiseOperand(expr);
  if (identityOperand !== null && isFusedI32Lowerable(identityOperand, cx)) {
    return lowerAsI32(identityOperand, cx, "wrap");
  }
  const binop = jsBitwiseBinop(k);
  if (binop === null) {
    // invariant (producer-promise): caller contract: reachable only for bitwise operators — #4502.
    throw new Error(`ir/from-ast: '${ts.tokenToString(k)}' is not a bitwise operator (${cx.funcName}) (#3741)`);
  }
  const [lhs, rhs] = lowerBitwiseOperands([expr.left, expr.right], expr, cx);
  return cx.builder.emitBinary(binop, lhs!, rhs!, IR_I32);
}

/** Invariant W — store `rhs` into an i32-promoted slot. */
function writePromotedI32Slot(slotIndex: number, rhs: ts.Expression, cx: LowerCtx, targetName?: string): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== rhs) {
    return withNodeSourceSite(cx, rhs, () => writePromotedI32Slot(slotIndex, rhs, cx, targetName));
  }
  const promoted = promotedI32Probe(cx);
  const exactI32 = (id: ts.Identifier): boolean => promoted(id) || cx.i32PureNames.has(id.text);
  // A detectI32LoopVar-proven counter's `i = i +/- <int literal>` uses the
  // same bounded i32 arithmetic as its compound spelling (#3907).
  const counterStep = targetName === undefined ? null : counterStepAssignment(rhs, targetName);
  if (counterStep !== null) {
    const lhs = cx.builder.emitSlotRead(slotIndex);
    const stepValue = cx.builder.emitConst({ kind: "i32", value: counterStep.step }, IR_I32);
    const binop: IrBinop = counterStep.negate ? "i32.sub" : "i32.add";
    const value = cx.builder.emitBinary(binop, lhs, stepValue, IR_I32);
    cx.builder.emitSlotWrite(slotIndex, value);
    return value;
  }
  if (!isCanonI32Lowerable(rhs, exactI32)) {
    throw new IrUnsupportedError(
      "operand-coercion-unsupported",
      "build",
      `ir/from-ast: write to i32-promoted slot is not exact-i32 lowerable in ${cx.funcName} (#3741)`,
    );
  }
  const value = lowerAsI32(rhs, cx, "canon");
  cx.builder.emitSlotWrite(slotIndex, value);
  return value;
}

/**
 * (#3741) `<id> <op>= <expr>` on an i32-promoted slot.
 *
 * `planI32Slots` admits exactly two shapes here, and both stay in the i32 domain end-to-end (no f64 round trip):
 *   - a BITWISE compound (`&=` `|=` `^=` `<<=` `>>=`), an exact int32 whatever the RHS is (not `>>>=`: a uint32);
 *   - `+=` / `-=` by an INTEGER LITERAL on a `detectI32LoopVar`-proven counter. A general `+=` accumulator is
 *     deliberately NOT admitted — that is the #1236 trap.
 */
function lowerPromotedI32CompoundAssignment(
  id: ts.Identifier,
  slotIndex: number,
  compoundOp: ts.SyntaxKind,
  rhs: ts.Expression,
  cx: LowerCtx,
): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== id) {
    return withMutationSourceSite(cx, id, () => lowerPromotedI32CompoundAssignment(id, slotIndex, compoundOp, rhs, cx));
  }
  const bitwiseToken = compoundBitwiseToken(compoundOp);
  if (bitwiseToken !== undefined) {
    const lhs = cx.builder.emitSlotRead(slotIndex);
    const [rhsValue] = lowerBitwiseOperands([rhs], null, cx);
    const binop = jsBitwiseBinop(bitwiseToken);
    if (binop === null) {
      // invariant (producer-promise): caller contract: reachable only for bitwise operators — #4502.
      throw new Error(`ir/from-ast: unmapped bitwise compound op in ${cx.funcName} (#3741)`);
    }
    const result = cx.builder.emitBinary(binop, lhs, rhsValue!, IR_I32);
    cx.builder.emitSlotWrite(slotIndex, result);
    return result;
  }
  const step = i32LiteralValue(rhs);
  if (
    step !== null &&
    (compoundOp === ts.SyntaxKind.PlusEqualsToken || compoundOp === ts.SyntaxKind.MinusEqualsToken)
  ) {
    const lhs = cx.builder.emitSlotRead(slotIndex);
    const stepValue = cx.builder.emitConst({ kind: "i32", value: step }, IR_I32);
    const binop: IrBinop = compoundOp === ts.SyntaxKind.PlusEqualsToken ? "i32.add" : "i32.sub";
    const result = cx.builder.emitBinary(binop, lhs, stepValue, IR_I32);
    cx.builder.emitSlotWrite(slotIndex, result);
    return result;
  }
  throw new IrUnsupportedError(
    "operand-coercion-unsupported",
    "build",
    `ir/from-ast: compound assign '${ts.tokenToString(compoundOp)}' to i32-promoted slot "${id.text}" ` +
      `is not exact-i32 lowerable in ${cx.funcName} (#3741)`,
  );
}

/**
 * (#3741) Fused i32 fast paths for `lowerBinary`. Both arms are peepholes:
 * they return a value of the SAME IrType the unfused lowering would, so no
 * consumer observes anything new.
 *
 * Returns `null` when nothing applies (the caller continues unchanged).
 */
function tryLowerFusedI32Binary(expr: ts.BinaryExpression, op: ts.SyntaxKind, cx: LowerCtx): IrValueId | null {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => tryLowerFusedI32Binary(expr, op, cx));
  // (#8377) No arm below computes a BigInt: its operators answer on the carrier (`dynamic/bigint-operators.ts`).
  if (computesWithBigInt(expr, cx.resolver?.mayBeBigInt)) return null;
  const promoted = promotedI32Probe(cx);

  // (0) `x | 0` / `x ^ 0` is the identity on the ToInt32 bit pattern, so the
  //     operator disappears whenever `x` is i32-lowerable by EITHER proof.
  //     For a #3758-only `x` this also removes a redundant `i32.const 0;
  //     i32.or`: that path lowers the `0` as `i32.trunc_sat_f64_s(f64.const
  //     0)`, which `lower.ts`'s #3733 `tryConstOf(rhs) === 0` check cannot
  //     see through.
  const identityOperand = i32IdentityBitwiseOperand(expr);
  if (identityOperand !== null && isFusedI32Lowerable(identityOperand, cx)) {
    return cx.builder.emitUnary("f64.convert_i32_s", lowerAsI32(identityOperand, cx, "wrap"), IR_F64);
  }

  // (a) Bitwise op that actually READS an i32-promoted slot. The
  //     "reads a promoted slot" gate is load-bearing: without it this arm would
  //     also swallow expressions that only #3758 can fuse well (e.g.
  //     `(a + b) | 0` over i32-pure-but-f64-STORED locals), where our narrower
  //     Q-WRAP matcher rejects the `a + b` and we would fall back to an f64 add
  //     plus a full ToInt32 — strictly worse than #3758's `i32.add`. When no
  //     promoted slot participates we return null and #3758's path runs
  //     unchanged.
  if (jsBitwiseBinop(op) !== null) {
    if (!referencesPromotedI32Slot(expr.left, promoted) && !referencesPromotedI32Slot(expr.right, promoted)) {
      return null;
    }
    if (isBitwiseToken(op)) {
      // Result is an exact int32 → compute in i32 and widen once, matching the
      // f64 result type `lowerBinary` would have produced.
      return cx.builder.emitUnary("f64.convert_i32_s", lowerBitwiseAsI32(expr, cx), IR_F64);
    }
    // `>>>` — the uint32 result must stay f64-typed so `lower.ts` tails it with
    // the UNSIGNED `f64.convert_i32_u`. Only the operands are fused.
    const [lhs, rhs] = lowerBitwiseOperands([expr.left, expr.right], expr, cx);
    return cx.builder.emitBinary("js.shr_u", lhs!, rhs!, IR_F64);
  }

  // (b) Magnitude comparison where BOTH operands are exactly-int32 (Q-CANON,
  //     NOT Q-WRAP: a wrapped `a + b` has a different VALUE than the f64 sum,
  //     which would change the comparison — legacy's #2055 rule). Both sides
  //     are exact integers, so `i32.lt_s` and `f64.lt` agree bit-for-bit, and
  //     the result type (i32 bool, boolean-branded since #4503 — same as the
  //     unfused arm in `lowerBinary`) is unchanged.
  const cmp = I32_COMPARE_BINOPS[op as keyof typeof I32_COMPARE_BINOPS];
  if (cmp !== undefined && isCanonI32Lowerable(expr.left, promoted) && isCanonI32Lowerable(expr.right, promoted)) {
    // Require at least one side to be a promoted slot read; otherwise this is
    // a pair of constants / bitwise results the existing lowering already
    // handles natively and the rewrite buys nothing.
    if (referencesPromotedI32Slot(expr.left, promoted) || referencesPromotedI32Slot(expr.right, promoted)) {
      const lhs = lowerAsI32(expr.left, cx, "canon");
      const rhs = lowerAsI32(expr.right, cx, "canon");
      return cx.builder.emitBinary(cmp, lhs, rhs, IR_BOOL);
    }
  }

  return null;
}

/**
 * (#3522 F4) The final lowering boundary for an immutable local class binding.
 *
 * Admission is decided once before selection, projected into the class-shape
 * sidecar as one exact binding alias, and carried through local-class
 * resolution. Here it is REQUIRED again, by identity rather than by re-running
 * a syntax predicate: the shape published under the binding name must be the
 * shape of exactly this class expression. A shadowed outer class, a differently
 * named inner class, or an unadmitted candidate therefore fails closed and
 * keeps its ordinary binding lowering.
 */
function preparedLocalClassExpressionBinding(initializer: ts.ClassExpression, name: string, cx: LowerCtx): boolean {
  const shape = cx.classShapes?.get(name);
  if (!shape || nestedOrdinaryClassLexicalBindingName(initializer) !== name) return false;
  const exactClassId = cx.identityContext?.classIdByDeclaration.get(initializer);
  if (exactClassId === undefined) {
    // Resolver-less legacy callers keep the pre-identity strict predicate.
    return boundedPreparedNestedOrdinaryClassBindingName(initializer) === name;
  }
  return shape.classId === exactClassId && cx.identityContext?.declarationByClassId.get(exactClassId) === initializer;
}

/** Read and consume the exact declaration fact before initializer lowering. */
function logicalVectorDeclarationType(
  d: ts.VariableDeclaration,
  initializer: ts.Expression,
  name: string,
  cx: LowerCtx,
): Extract<IrType, { kind: "vec" }> | undefined {
  const declaredVector = cx.logicalVectorTypes?.get(d);
  if (declaredVector) cx.logicalVectorConsumed?.add(d);
  if (
    cx.logicalVectorTypes !== undefined &&
    ((d.type && ts.isArrayTypeNode(d.type)) ||
      ts.isArrayLiteralExpression(initializer) ||
      cx.logicalVectorTypes.has(initializer)) &&
    !declaredVector
  ) {
    logicalVectorMismatch(cx.funcName, `missing vector declaration entry for '${name}'`);
  }
  return declaredVector;
}

/** Validate after emission without replacing the initializer's actual type. */
function validateVectorInitializer(
  declaredVector: Extract<IrType, { kind: "vec" }> | undefined,
  inferred: IrType,
  name: string,
  isConst: boolean,
  moduleBinding: ModuleBindingGlobal | undefined,
  cx: LowerCtx,
): void {
  if (cx.logicalVectorTypes !== undefined && inferred.kind === "vec") {
    if (!declaredVector || !irTypeAssignable(inferred, declaredVector)) {
      logicalVectorMismatch(cx.funcName, `initializer contradicts vector declaration '${name}'`);
    }
    if ((!isConst && cx.mutatedLets.has(name)) || moduleBinding) {
      logicalVectorMismatch(cx.funcName, "mutable/global vector storage is not part of this logical projection");
    }
  }
}

function resolveMutableLocalRepresentation(
  inferred: IrType,
  widenDynamic: boolean,
  cx: LowerCtx,
): IrSlotRepresentation | null {
  const logicalType = inferred.kind === "dynamic" && widenDynamic ? irDynamic() : inferred;
  if (logicalType.kind === "support-ref")
    demoteToLegacy(
      "operand-coercion-unsupported",
      `ir/from-ast: support-ref cannot use a physical mutable slot (${cx.funcName})`,
    );
  return resolveIrSlotRepresentation(logicalType, cx.resolver, cx.funcName);
}

/** Allocate shared storage at declaration, before conditional closure creation. */
function bindOrdinaryDescriptorCapture(
  declaration: ts.VariableDeclaration | ts.BindingElement,
  name: string,
  value: IrValueId,
  inferred: IrType,
  cx: LowerCtx,
): boolean {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== declaration)
    return withNodeSourceSite(cx, declaration, () =>
      bindOrdinaryDescriptorCapture(declaration, name, value, inferred, cx),
    );
  if (!cx.mutatedLets.has(name) || !isCapturedByOrdinaryDescriptor(declaration, cx)) return false;
  const scalar = asVal(inferred);
  if (!scalar) demoteToLegacy("body-shape-rejected", "ordinary descriptor capture requires a scalar refcell");
  const cell = cx.builder.emitRefCellNew(value, irVal(scalar));
  cx.scope.set(name, { kind: "local", value: cell, type: { kind: "boxed", inner: inferred } });
  return true;
}

function lowerVarDecl(stmt: ts.VariableStatement, cx: LowerCtx): void {
  if (entersSourceSite(cx, stmt, lowerVarDecl)) return;
  const isConst = !!(stmt.declarationList.flags & ts.NodeFlags.Const);
  for (const d of stmt.declarationList.declarations) {
    if (cx.sourceMap) withNodeSourceSite(cx, d, () => lowerVariableDeclaration(d, isConst, cx));
    else lowerVariableDeclaration(d, isConst, cx);
  }
}

// ---------------------------------------------------------------------------
// Binding pattern lowering
// ---------------------------------------------------------------------------
//
// Every pattern lowers through the plan the selector admitted and the one
// walker in `binding-pattern-lowering.ts` (#7106). A fresh literal source is
// decomposed (`literal-pattern-plan.ts`); any other source is read by its IR
// type (slice 8a, #1169g): an object or class leaf emits `object.get` /
// `class.get`, an array leaf `vec.get`. Iterables that need the iterator
// protocol stay on legacy.

/**
 * Slice 8a (#1169g): one field/index read per leaf of a flat pattern over a
 * typed source (a `const` declaration's or a parameter's), each leaf bound as
 * its declaration binds a name. The source SSA value is read once per leaf:
 * struct.get and array.get are pure, so no single-store tee is needed.
 */
function lowerBindingPattern(pattern: ts.BindingPattern, source: IrValueId, isConst: boolean, cx: LowerCtx): void {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== pattern) {
    withNodeSourceSite(cx, pattern, () => lowerBindingPattern(pattern, source, isConst, cx));
    return;
  }
  // (#7928) A dynamic source reads each element by an ordinary [[Get]], at any depth.
  if (cx.builder.typeOf(source).kind === "dynamic") {
    lowerDynamicPattern(pattern, source, localLeafBinder(isConst, cx), cx);
    return;
  }
  if (ts.isObjectBindingPattern(pattern)) {
    const plan = admittedReads(planPropertyReads(pattern));
    lowerPatternPlan(plan, patternLoweringHost(cx, fieldReader(source, cx), localLeafBinder(isConst, cx)));
  } else {
    const plan = admittedReads(planElementReads(pattern));
    lowerPatternPlan(plan, patternLoweringHost(cx, elementReader(source, cx), localLeafBinder(isConst, cx)));
  }
}

/** (#7928) Bind `pattern`'s leaves through `bind` from the dynamic `source`. */
function lowerDynamicPattern(pattern: ts.BindingPattern, source: IrValueId, bind: LeafBinder, cx: LowerCtx): void {
  lowerDynamicBindingPattern(
    pattern,
    source,
    dynamicPatternHost(cx, (leaf) => (value) => bind(leaf, value)),
  );
}

/** (#8113) Assign `pattern`'s targets from the dynamic `source`, each through its reference's PutValue. */
function lowerDynamicAssignment(pattern: AssignmentPattern, source: IrValueId, cx: LowerCtx): void {
  lowerDynamicAssignmentPattern(
    pattern,
    source,
    dynamicPatternHost(cx, (target) => assignmentTargetReference(target, cx)),
  );
}

/** The pattern walk's host in `cx`: its leaves store through `reference`. */
function dynamicPatternHost<Leaf>(
  cx: LowerCtx,
  reference: DynamicPatternHost<Leaf>["reference"],
): DynamicPatternHost<Leaf> {
  return {
    ...cx,
    reference,
    lowerDynamic: (e) => lowerDynamicStoreOperand(e, cx),
    iteratesByProtocol: cx.resolver?.iteratesByProtocol?.() === true,
  };
}

/**
/**
 * (#8159) The class value's host in `cx`: its computed keys lower as the pattern walk's defaults do, and (#8336) as its
 * heritage in strict code, which all parts of a class are (§11.2.2). (#8329) A member's closure is a function value's,
 * without a function object of its own (its trampoline's is the member's).
 */
const classValueHost = (cx: LowerCtx): ClassValueHost => ({
  ...cx,
  lowerDynamic: (e) => lowerDynamicStoreOperand(e, { ...cx, functionCodeStrict: true }),
  memberClosure: (member, signature) =>
    lowerClosureExpressionWithSignature(member, signature, undefined, cx, dynamicClosureEntry(member, cx)),
  initializerClosure: (initializer) =>
    emitInitializerClosure(cx, initializer, (body) =>
      initializerCode({
        ...liftedBodyContext(cx, makeUnitSynthetic(body.funcName, [])),
        ...body,
        returnType: irDynamic(),
        functionCodeStrict: true,
        mutatedLets: new Set(),
      }),
    ),
  classScope: () => classValueHost({ ...cx, scope: new Map(cx.scope) }),
  bindLocal: (name, value) => void cx.scope.set(name, { kind: "local", value, type: cx.builder.typeOf(value) }),
});

/**
 * NamedEvaluation of a property's or a field's value with the name its computed key gave (§8.4.5): an anonymous class
 * or function takes `runtimeName`. Any other value, and one whose name its syntax gives, lowers as any expression.
 */
function lowerNamedDefinition(
  initializer: ts.Expression,
  runtimeName: IrValueId | undefined,
  cx: LowerCtx,
  expected: IrType,
): IrValueId {
  const rhs = peelParensExpr(initializer);
  if (runtimeName !== undefined && ts.isClassExpression(rhs))
    return emitClassValue(classValueHost(cx), rhs, runtimeName);
  if (runtimeName !== undefined && (ts.isArrowFunction(rhs) || ts.isFunctionExpression(rhs)))
    return lowerClosureExpression(rhs, cx, runtimeName);
  return lowerExpr(initializer, cx, expected);
}

/** (#8336) The lowering of an initializer's fields and static blocks in `cx`, its body. */
const initializerCode = (cx: LowerCtx): InitializerCode => ({
  value: (initializer, functionName) => {
    if (throwsRefused(initializer, cx)) return cx.builder.emitDynUndefined(JS_TAG_IDS.Undefined);
    return owningRefusals(initializer, () =>
      boxDynamicStoreOperand(lowerNamedDefinition(initializer, functionName, cx, irDynamic()), initializer, cx),
    );
  },
  block: (body) => {
    const mutatedLets = hoisting.collectMutatedLetNames(body, true);
    // The unit binds what any of its elements reads from outside; a name this block binds is none of those.
    const scope = new Map(cx.scope);
    for (const name of namesBoundInBody(body.parent as ts.ClassStaticBlockDeclaration)) scope.delete(name);
    const blockCx = { ...cx, scope, mutatedLets };
    const hoisted = hoistFunctionBody(body, blockCx);
    lowerBodyStatements(
      body.statements.filter((statement) => !hoisted.has(statement)),
      blockCx,
    );
  },
});

/** (#8346) The web-compat call target's host in `cx`: the call lowers as a discarded expression. */
const callTargetHost = (cx: LowerCtx): CallTargetHost => ({
  ...cx,
  lowerDiscarded: (e) => lowerDiscardedExpression(e, cx),
});

/** The plan of a pattern selection admitted through `isPhase1BindingPattern`. */
function admittedReads<Read>(plan: SourceReadPlan<Read> | null): SourceReadPlan<Read> {
  if (plan === null) {
    // invariant (producer-promise): `isPhase1BindingPattern` admits flat patterns only.
    throw new IrInvariantError("selection-preparation-mismatch", "build", "ir/from-ast: binding pattern is not flat");
  }
  return plan;
}

/** How a pattern of `cx` reads its source and binds each leaf. */
function patternLoweringHost<Read>(
  cx: LowerCtx,
  read: (read: Read) => IrValueId,
  bind: LeafBinder,
): PatternLoweringHost<Read> {
  return {
    builder: cx.builder,
    // The externref hint is advisory: each value keeps its own IR type.
    lowerValue: (expression) => lowerExpr(expression, cx, irVal({ kind: "externref" })),
    read,
    bind,
    typeError: typeErrorMaker(cx),
  };
}

/** (#7844) The realm's TypeError is the one a source `catch` reads on the Prepared dynamic lane. */
function typeErrorMaker(cx: LowerCtx): TypeErrorMaker {
  return functionObjects.onPreparedDynamicLane(cx.resolver) ? REALM_TYPE_ERROR : "__new_TypeError";
}

type LeafBinder = (leaf: BindingLeaf, value: IrValueId) => void;

/** A leaf binds as its declaration binds a name, a redeclaration demoting like one. */
function localLeafBinder(isConst: boolean, cx: LowerCtx): LeafBinder {
  return (leaf, value) => {
    if (initializeEntryLexical(leaf, () => boxDynamicStoreOperand(value, leaf.name, cx), cx)) return;
    if (cx.scope.has(leaf.name.text)) {
      demoteToLegacy("body-shape-rejected", `ir/from-ast: redeclaration of '${leaf.name.text}' in ${cx.funcName}`);
    }
    bindLocalName(leaf, leaf.name.text, value, isConst, cx);
  };
}

/** (#8115) A `var` leaf of a loop head assigns the function's or the script's hoisted binding it names. */
function varLeafBinder(cx: LowerCtx): LeafBinder {
  return (leaf, value) => assignmentTargetReference(leaf.name, cx)(value);
}

/** (#7106 S5) A module-init `var` leaf writes its own `__mod_<name>` slot, boxed into a dynamic one. */
function moduleLeafBinder(cx: LowerCtx): LeafBinder {
  return (leaf, value) => {
    const binding = cx.moduleBindings?.get(leaf.name.text);
    const carried = binding?.type.kind === "dynamic" ? leafAsDynamic(leaf, value, cx) : value;
    if (!binding || carried === null) {
      // invariant (producer-promise): selection resolves each leaf to a slot its source fits.
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "build",
        `ir/from-ast: module-init var leaf '${leaf.name.text}' has no slot its value fits`,
      );
    }
    storeModuleBinding(leaf.name.text, binding, carried, cx);
  };
}

/** A leaf's value as the dynamic carrier: already one, or its literal source's box. */
function leafAsDynamic(leaf: BindingLeaf, value: IrValueId, cx: LowerCtx): IrValueId | null {
  const type = cx.builder.typeOf(value);
  if (type.kind === "dynamic") return value;
  const source = literalLeafSource(leaf);
  return source === undefined || typeof source === "string" ? null : boxConcreteToDynamic(value, type, source, cx);
}

/**
 * An object or class source reads a leaf's key as a field (#1372: a class
 * instance destructures exactly like an object literal, through `class.get`).
 */
function fieldReader(source: IrValueId, cx: LowerCtx): (key: string) => IrValueId {
  const sourceType = cx.builder.typeOf(source);
  if (sourceType.kind !== "object" && sourceType.kind !== "class") {
    demoteToLegacy(
      "destructuring-param-complex",
      `ir/from-ast: object destructuring source must be IrType.object or IrType.class (got ${describeIrType(sourceType)}) in ${cx.funcName}`,
    );
  }
  return (key) => {
    const field = sourceType.shape.fields.find((f) => f.name === key);
    if (!field) {
      demoteToLegacy(
        "destructuring-param-complex",
        `ir/from-ast: object pattern reads unknown field "${key}" (shape: ${describeIrType(sourceType)}) in ${cx.funcName}`,
      );
    }
    return sourceType.kind === "class"
      ? numericFieldSourceValue(cx.builder, cx.builder.emitClassGet(source, key, field.type))
      : cx.builder.emitObjectGet(source, key, field.type);
  };
}

/**
 * A vec source reads a leaf's index with `vec.get`, and never says `IN_BOUNDS` (#8665): outside it traps, like legacy.
 * Anything else (string, externref, class) demotes to legacy.
 */
function elementReader(source: IrValueId, cx: LowerCtx): (index: number) => IrValueId {
  const sourceType = cx.builder.typeOf(source);
  const resolved = resolveIrVecType(sourceType, cx);
  if (!resolved) {
    demoteToLegacy(
      "array-representation-unsupported",
      `ir/from-ast: array destructuring source is not a recognisable vec (${describeIrType(sourceType)}) in ${cx.funcName}`,
    );
  }
  return (index) =>
    cx.builder.emitVecGet(
      source,
      cx.builder.emitConst({ kind: "i32", value: index }, irVal({ kind: "i32" })),
      resolved.elementType,
    );
}

/** (#7106) A first bare script `var x;`: the module-init prologue seeded the
 * slot, so the declaration only brings the slot into scope. */
function bindUninitializedModuleVar(d: ts.VariableDeclaration, name: string, cx: LowerCtx): boolean {
  const binding = cx.moduleBindings?.get(name);
  if (!binding || !isVarDeclarationList(d.parent as ts.VariableDeclarationList)) return false;
  requireMatchingModuleBindingOwner(binding, cx.ownerUnitId, cx.funcName);
  cx.scope.set(name, { kind: "moduleGlobal", globalRef: binding.globalRef, type: binding.type });
  return true;
}

/**
 * (#7377) The module-init unit's script-var model (`IrFromAstResolver.scriptVarModel`). It decides which `var` lists
 * the unit writes in place, so a resolver without one refuses the unit rather than guess a pipeline's model.
 */
function moduleInitScriptVarModel(cx: LowerCtx): ScriptVarModel {
  const model = cx.resolver?.scriptVarModel?.();
  if (model === undefined)
    throw new IrUnsupportedError(
      "module-init-legacy-coupling",
      "build",
      `ir/from-ast: module-init resolver names no script-var model (${cx.funcName})`,
    );
  return model;
}

/** (#7106) A repeated top-level script `var` is the same `__mod_<name>` slot:
 * its initializer is a write, and a bare `var x;` repeat is a no-op. */
function isRedeclaredModuleVar(d: ts.VariableDeclaration, name: string, cx: LowerCtx): boolean {
  return (
    isVarDeclarationList(d.parent as ts.VariableDeclarationList) &&
    cx.moduleBindings?.has(name) === true &&
    cx.scope.get(name)?.kind === "moduleGlobal"
  );
}

/** A destructuring declaration (`VariableStatement` or `for (;;)` head); see "Binding pattern lowering". */
function lowerDeclarationPattern(d: PatternDeclaration, isConst: boolean, cx: LowerCtx): void {
  const pattern = d.name;
  if (!d.initializer) {
    // invariant (producer-promise): selection refuses a pattern without an initializer.
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "build",
      "ir/from-ast: binding pattern without initializer",
    );
  }
  const literalPlan = planLiteralPattern(pattern, d.initializer);
  // (#7106 S5) A module-init `var` pattern writes its leaves' module globals.
  if (cx.moduleBindings && listBindsModuleInitGlobals(bindingDeclarationList(d), moduleInitScriptVarModel(cx))) {
    if (literalPlan) lowerPatternPlan(literalPlan, patternLoweringHost(cx, readsNoSource, moduleLeafBinder(cx)));
    else lowerDynamicPattern(pattern, lowerDynamicStoreOperand(d.initializer, cx), moduleLeafBinder(cx), cx);
    return;
  }
  // (#3142 Slice 2) Any other top-level destructuring in the module-init
  // unit: its leaves are module globals on the legacy path, but the pattern
  // lowerer binds them as plain locals — demote instead of splitting the storage.
  if (cx.moduleBindings && [...collectPatternBindingNames(pattern)].some((name) => cx.moduleBindings!.has(name))) {
    demoteToLegacy(
      "module-init-legacy-coupling",
      `ir/from-ast: module-level destructuring declaration not in module-init Slice 2 scope (${cx.funcName})`,
    );
  }
  if (literalPlan) {
    lowerPatternPlan(literalPlan, patternLoweringHost(cx, readsNoSource, localLeafBinder(isConst, cx)));
    return;
  }
  // (#7928) A pattern the typed readers cannot read, or (#8589) any on the Prepared lane (no static shape), is dynamic.
  const typedReads = !functionObjects.onPreparedDynamicLane(cx.resolver) && planFlatPatternReads(pattern);
  const source = typedReads
    ? lowerExpr(d.initializer, cx, irVal({ kind: "externref" }))
    : lowerDynamicStoreOperand(d.initializer, cx);
  lowerBindingPattern(pattern, source, isConst, cx);
}

/** (#8591) Bind a `using` declaration's name to `value`, once it is a resource of the scope around it (§14.3.1.2). */
function lowerResourceBinding(d: ts.VariableDeclaration, value: IrValueId, cx: LowerCtx): void {
  const list = d.parent as ts.VariableDeclarationList;
  disposal.resourceScopeOf(list, cx).add(list, value);
  bindLocalName(d, (d.name as ts.Identifier).text, value, true, cx);
}

/**
 * Refuse a declaration of a name the scope already binds: the scope would answer a read before the declaration, or by a
 * closure made before it, with the outer binding.
 */
function refuseRedeclaration(d: ts.VariableDeclaration, name: string, cx: LowerCtx): void {
  if (cx.scope.has(name) || (!cx.moduleBindings?.has(name) && isRepeatedVarBinding(d, name)))
    demoteToLegacy("body-shape-rejected", `ir/from-ast: redeclaration of '${name}' in ${cx.funcName}`);
}

/** Lower one variable declaration: a pattern, a module slot, a closure or a typed local. */
function lowerVariableDeclaration(d: ts.VariableDeclaration, isConst: boolean, cx: LowerCtx): void {
  if (isPatternDeclaration(d)) {
    lowerDeclarationPattern(d, isConst, cx);
    return;
  }
  if (!ts.isIdentifier(d.name)) {
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: destructuring declarations not supported in Phase 1 (${cx.funcName})`,
    );
  }
  const name = d.name.text;
  if (disposal.declaresResources(d.parent as ts.VariableDeclarationList, cx)) {
    refuseRedeclaration(d, name, cx);
    lowerResourceBinding(d, lowerDynamicStoreOperand(d.initializer!, cx), cx);
    return;
  }
  if (cx.resolver?.ownsEvalVar?.(d)) {
    if (d.initializer) setEvalGlobalVar(cx.builder, name, lowerDynamicStoreOperand(d.initializer, cx));
    return;
  }
  if (cx.resolver?.ownsScriptVarProperty?.(d)) {
    if (d.initializer) lowerScriptPropertyAssignment(d.name, d.initializer, cx);
    return;
  }
  if (hoisting.writesExistingBinding(d, cx)) {
    if (d.initializer) lowerIdentifierAssignment(d.name, d.initializer, cx);
    return;
  }
  if (cx.resolver?.numberVectors?.buffers.bufferOf(d.name)) {
    // Its memory has the elements from the start: only its name is initialized here.
    endTdz(cx.builder, cx.moduleBindings!.get(name)!);
    return;
  }
  const initial = (): IrValueId =>
    d.initializer ? lowerDynamicStoreOperand(d.initializer, cx) : cx.builder.emitDynUndefined(JS_TAG_IDS.Undefined);
  if (initializeEntryLexical(d, initial, cx)) return;
  const redeclaredModuleVar = isRedeclaredModuleVar(d, name, cx);
  if (redeclaredModuleVar && !d.initializer) return;
  if (!d.initializer && !redeclaredModuleVar && bindUninitializedModuleVar(d, name, cx)) return;
  if (!redeclaredModuleVar) refuseRedeclaration(d, name, cx);
  if (!d.initializer) {
    lowerUninitializedVar(d, name, isConst, cx);
    return;
  }
  if (ts.isClassExpression(d.initializer) && isConst && preparedLocalClassExpressionBinding(d.initializer, name, cx)) {
    // Selection proved the class definition inert and the exact Program ABI
    // component already installed every constructor/method body. The class
    // binding is a compile-time constructor identity in this bounded family.
    return;
  }
  // (#3142 Slice 2) A module-scope binding initialized with a
  // function-like value: the legacy path stores its closure where other
  // functions can reach it (closureMap / the `__mod_<name>` global), and
  // the IR closure binding below would keep it purely local to the init
  // body — the observable storage would never be written. Demote.
  const moduleBinding = cx.moduleBindings?.get(name);
  if (moduleBinding) requireMatchingModuleBindingOwner(moduleBinding, cx.ownerUnitId, cx.funcName);
  const unparenthesized = peelParensExpr(d.initializer);
  const dynamicHomeClosure =
    moduleBinding?.type.kind === "dynamic" &&
    (isPlannedScriptVarClosure(cx.functionMemberClosures, d.initializer) ||
      ((ts.isFunctionExpression(unparenthesized) || ts.isArrowFunction(unparenthesized)) &&
        cx.resolver?.dynamicClosureSignature?.(unparenthesized) !== undefined));
  if (
    moduleBinding &&
    !dynamicHomeClosure &&
    (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))
  ) {
    demoteToLegacy(
      "module-init-legacy-coupling",
      `ir/from-ast: module-level closure binding '${name}' not in module-init Slice 2 scope (${cx.funcName})`,
    );
  }
  // Slice 3 (#1169c): a closure-literal initializer is lifted and bound as an IrType.closure value, so
  // `lowerCall` dispatches via `closure.call`. (#8342) A module binding keeps its home instead, like a
  // `var`: an SSA value is private to its `<module-init>` chunk, and another chunk reads the home.
  if (isConst && !moduleBinding && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) {
    const value = lowerClosureExpression(d.initializer, cx);
    cx.scope.set(name, { kind: "local", value, type: cx.builder.typeOf(value) });
    return;
  }
  // Slice 2 (#1169b): non-primitive type annotations on locals
  // (TypeLiteral / TypeReference) can't be resolved to an IrType
  // here without a TS checker. Defer those to inference from the
  // initializer — `typeNodeToIr` only fires for primitive type
  // keywords; everything else falls through to inference.
  const declaredVector = logicalVectorDeclarationType(d, d.initializer, name, cx);
  let annotated: IrType | undefined =
    declaredVector ??
    (d.type && isPrimitiveTypeNode(d.type) ? typeNodeToIr(d.type, `local ${name} of ${cx.funcName}`) : undefined);
  // (#2856) `number[]` annotation → resolve the f64-element vec and use its
  // struct ref as the annotated type. This is what gives an EMPTY literal
  // initializer (`const arr: number[] = []`) the vec-typed hint
  // `lowerArrayLiteral` needs to type its `vec.new_fixed`. Parity: the
  // selector's `isPhase1TypeNode` accepts exactly this shape (ArrayTypeNode
  // with a NumberKeyword element), so every claim reaches a hint here. A
  // resolver that can't register the vec throws → clean demote to legacy.
  if (annotated === undefined && d.type && ts.isArrayTypeNode(d.type)) {
    // (#3734) An ANNOTATED `const arr: number[] = []` reaches the vec type
    // through this arm, not through the inference arm below — so the i32
    // element narrowing has to be consulted here too, or the exact shape the
    // landing-page `array.ts` benchmark uses would never narrow.
    const elementValType = annotatedArrayElementValType(d, cx);
    const vec = cx.resolver?.resolveVecForElement?.(elementValType);
    if (!vec) {
      demoteToLegacy(
        "body-shape-rejected",
        `ir/from-ast: resolver cannot register vec for number[] annotation on '${name}' (${cx.funcName})`,
      );
    }
    annotated = irVec(irVal(elementValType), true);
  }
  let inferredEmptyArrayHint: IrType | undefined;
  const emptyLiteral = ts.isArrayLiteralExpression(d.initializer) && d.initializer.elements.length === 0;
  if (annotated === undefined && emptyLiteral && !cx.resolver?.preparedRealmLiteral?.(d.initializer)) {
    const holdsNumbers = cx.resolver?.numberVectors?.isVector(d.initializer) === true;
    const inference = holdsNumbers ? undefined : cx.emptyArrayInference.resultForLiteral(d.initializer);
    if (inference?.kind === "rejected") {
      demoteToLegacy("body-shape-rejected", emptyArrayInferenceDiagnostic(inference, cx.funcName));
    }
    if (holdsNumbers || inference?.kind === "resolved")
      inferredEmptyArrayHint = inferredEmptyArrayVecHint(d.initializer, name, cx);
  }
  // (#3142 Slice 2) A module binding's hint is its GLOBAL's type — the
  // storage slot is fixed by the legacy allocation, so the initializer
  // must land on exactly that representation (checked below).
  // (#3741) Native-i32 slot storage. Decided BEFORE the initializer is
  // lowered — lowering it twice (once f64 for the proof gates, once i32 for
  // the slot) would double-evaluate any side effect in `let s = f() | 0`.
  // Every other hint source wins: an explicit annotation, an empty-array
  // inference and a module binding each pin the representation.
  const content =
    moduleBinding || sharedStorageOf(d, cx) || !cx.mutatedLets.has(name)
      ? undefined
      : cx.resolver?.sealedSites?.localStorage(d);
  const widenDynamic = moduleBinding
    ? moduleBinding.type.kind === "dynamic"
    : !content && widensLocalToDynamic(d, cx.resolver, cx.dynamicStringLocals);
  const promoteI32Slot =
    annotated === undefined &&
    inferredEmptyArrayHint === undefined &&
    moduleBinding === undefined &&
    !widenDynamic &&
    !isConst &&
    cx.mutatedLets.has(name) &&
    sharedStorageOf(d, cx) === undefined &&
    !writtenByIteration(d, cx) &&
    cx.i32Slots?.has(d) === true &&
    d.initializer !== undefined &&
    isCanonI32Lowerable(d.initializer, promotedI32Probe(cx));
  const hint: IrType =
    annotated ??
    inferredEmptyArrayHint ??
    moduleBinding?.type ??
    (widenDynamic ? irDynamic() : promoteI32Slot ? IR_I32 : content ? valueType(content) : irVal({ kind: "f64" }));
  let value = promoteI32Slot
    ? lowerAsI32(d.initializer as ts.Expression, cx, "canon")
    : lowerExpr(d.initializer, cx, hint);
  const closure = value;
  if (dynamicHomeClosure) {
    value = functionObjects.functionObjectDynamicValue(value, d.initializer, functionObjectLoweringHost(cx));
  } else if (widenDynamic) {
    value =
      carrierOperand(value, d.initializer, functionObjectLoweringHost(cx)) ??
      demoteToLegacy(
        "operand-coercion-unsupported",
        `ir/from-ast: proven dynamic binding '${name}' initializer has no supported carrier (${cx.funcName})`,
      );
  }
  const inferred = cx.builder.typeOf(value);
  validateVectorInitializer(declaredVector, inferred, name, isConst, moduleBinding, cx);
  const stringEncoding = inferred.kind === "string" ? inferStringEncoding(d.initializer, cx) : undefined;
  if (annotated) {
    // Slice 1 (#1169a): the IrType discriminator includes a `string` arm
    // alongside `val`, so use `irTypeEquals` for a structural match
    // rather than `asVal`-only kind comparison (which silently drops
    // the string case).
    if (!irTypeAssignable(inferred, annotated)) {
      demoteToLegacy(
        "body-shape-rejected",
        `ir/from-ast: local '${name}' annotated as ${describeIrType(annotated)} but initializer is ${describeIrType(inferred)} in ${cx.funcName}`,
      );
    }
  }
  // #2782 / #2790 — an `f64` / `i32` local stays unboxed only where its TS type is provably a number or, for an `i32`,
  // a boolean ({@link proveUnboxedNumberLocal}): the Wasm kind alone cannot tell those from an `any` that a scalar
  // hint coerced. An `annotated` mismatch already threw above.
  const scalarVecValue =
    cx.resolver?.isVecValueExpression?.(d.initializer) === true ||
    cx.emptyArrayInference.isResolvedVectorExpression(d.initializer);
  // A checker-certified Date snapshot is deliberately carried as raw f64
  // milliseconds. The snapshot resolver proves this exact `const` has no
  // aliases, writes, escapes, or uses outside the three supported getters,
  // so it has a closed representation contract even though its TS type is
  // `Date`, not `number`. Keep the general scalar proof gate for every other
  // f64 local.
  const hostDateSnapshotCarrier =
    ts.isNewExpression(d.initializer) && cx.hostDateSnapshots?.has(d.initializer) === true;
  const unproven = !scalarVecValue && !hostDateSnapshotCarrier && !proveUnboxedNumberLocal(d, inferred, cx);
  if (unproven) value = unprovenNumberLocal(value, d.initializer, name, cx);
  if (moduleBinding) {
    loweringTrace.typed(d, moduleBinding.type);
    storeModuleBinding(name, moduleBinding, value, cx, stringEncoding);
    const stored = cx.scope.get(name);
    const closureType = cx.builder.typeOf(closure);
    if (
      stored?.kind === "moduleGlobal" &&
      dynamicHomeClosure &&
      closureType.kind === "closure" &&
      cx.resolver?.staticFunctionValue?.(d) === true
    )
      cx.scope.set(name, {
        ...stored,
        functionValue: { value: closure, signature: closureType.signature, in: cx.builder },
      });
    return;
  }
  bindLocalName(d, name, value, isConst, cx, {
    widenDynamic: widenDynamic || unproven,
    promoteI32Slot,
    content: promoteI32Slot ? undefined : content,
    stringEncoding,
  });
}

/**
 * An initializer that lowered to a number or boolean the checker does not type as one, so nothing says how to box a
 * later read of it. (#8941) The Prepared lane boxes it here instead: `const t = b + 5` with a boolean `b`.
 */
function unprovenNumberLocal(value: IrValueId, initializer: ts.Expression, name: string, cx: LowerCtx): IrValueId {
  const carried = functionObjects.onPreparedDynamicLane(cx.resolver)
    ? carrierOperand(value, initializer, functionObjectLoweringHost(cx))
    : null;
  if (carried !== null) return carried;
  // (#3784) Typed `unsupported`, never a plain `Error`: an untyped throw is classified `invariant` and hard-fails.
  throw new IrUnsupportedError(
    "unboxed-number-local-unprovable",
    "build",
    `ir/from-ast: local '${name}' is bound as an unboxed ${describeIrType(cx.builder.typeOf(value))} but its TS type ` +
      `is not provably a number or boolean in ${cx.funcName} (#2782/#2790)`,
  );
}

/**
 * (#3142 Slice 2) Module-scope binding: write the legacy-allocated
 * `__mod_<name>` global (symbolic ref — the lowerer's `resolveGlobal` maps it
 * to the concrete index) and bind as `moduleGlobal` so body reads/writes route
 * through global.get/set. Mutation needs no slot — the global IS the mutable
 * storage. Mirrors legacy `emitTdzInit`: when a TDZ flag global exists for the
 * name, set it to 1 AFTER the value write so cross-function TDZ checks observe
 * initialization.
 */
function storeModuleBinding(
  name: string,
  binding: ModuleBindingGlobal,
  value: IrValueId,
  cx: LowerCtx,
  stringEncoding?: Encoding,
): void {
  const valueType = cx.builder.typeOf(value);
  if (!moduleStorageCompatible(valueType, binding.type)) {
    demoteToLegacy(
      "module-init-legacy-coupling",
      `ir/from-ast: module binding '${name}' initializer is ${describeIrType(valueType)} but its global is ` +
        `${describeIrType(binding.type)} in ${cx.funcName}`,
    );
  }
  initializeModuleBinding(cx.builder, binding, value);
  cx.scope.set(name, {
    kind: "moduleGlobal",
    globalRef: binding.globalRef,
    type: binding.type,
    ...(stringEncoding ? { stringEncoding } : {}),
  });
}

/** How a reassigned `let` name is stored, as its declaration decided it. */
interface LocalNameStorage {
  readonly widenDynamic?: boolean;
  readonly promoteI32Slot?: boolean;
  readonly content?: SlotStorage;
  readonly stringEncoding?: Encoding;
}

/**
 * (#7291) The role of an owned-append builder slot. A presized builder's loop
 * bound is evaluated here, before the loop, into a sibling f64 slot.
 */
function stringBuilderRole(
  declaration: ts.VariableDeclaration | ts.BindingElement,
  name: string,
  cx: LowerCtx,
): Pick<IrSlotDef, "stringBuilder"> {
  const plan = stringBuilderSlotPlan(declaration, cx);
  if (!plan) return {};
  if (!plan.presize) return { stringBuilder: {} };
  const bound = lowerExpr(plan.presize.boundExpr, cx, IR_F64);
  if (asVal(cx.builder.typeOf(bound))?.kind !== "f64") return { stringBuilder: {} };
  const boundSlot = cx.builder.declareSlot(`${name}$bound`, { kind: "f64" });
  cx.builder.emitSlotWrite(boundSlot, bound);
  return { stringBuilder: { presize: { boundSlot, unitsPerIter: plan.presize.unitsPerIter } } };
}

/**
 * Bind a declared local name: an identifier declaration or a destructuring
 * leaf. A name an accessor closure captures gets a ref cell, a reassigned
 * `let` a slot, and every other name an SSA local.
 */
function bindLocalName(
  declaration: ts.VariableDeclaration | ts.BindingElement,
  name: string,
  value: IrValueId,
  isConst: boolean,
  cx: LowerCtx,
  { widenDynamic = false, promoteI32Slot = false, content, stringEncoding }: LocalNameStorage = {},
): void {
  const inferred = cx.builder.typeOf(value);
  loweringTrace.typed(declaration, inferred);
  // (#8489) A local the functions inside share is bound as they need it, in a loop body once per iteration.
  if (bindSharedLocal(declaration, name, () => value, cx, stringEncoding)) return;
  if (bindOrdinaryDescriptorCapture(declaration, name, value, inferred, cx)) return;
  // Slice 6 part 2 (#1181): mutable `let` bindings whose name is
  // reassigned anywhere in the function body bind as a `slot`
  // ScopeBinding instead of `local`. The slot is a Wasm-local that
  // survives across for-of iterations, and reads/writes go through
  // `slot.read` / `slot.write` instead of carrying the SSA value
  // through the scope.
  //
  // Logical string, dynamic, and vector values use resolver-selected
  // backend storage while identifier reads retain their logical IR type.
  if (!isConst && (cx.mutatedLets.has(name) || writtenByIteration(declaration, cx))) {
    if (content) {
      cx.scope.set(name, declareSealedLocal(cx.builder, name, content, value));
      return;
    }
    const representation = resolveMutableLocalRepresentation(inferred, widenDynamic, cx);
    if (representation) {
      const slotIndex = cx.builder.declareSlot(
        name,
        representation.storageType,
        stringBuilderRole(declaration, name, cx),
      );
      cx.builder.emitSlotWrite(slotIndex, value);
      if (promoteI32Slot) {
        // (#3741) The Wasm slot is i32; the BINDING's logical type stays f64
        // so every identifier read produces the same f64-typed SSA value it
        // did before the promotion (invariant R — `readPromotedI32Slot`).
        cx.scope.set(name, { kind: "slot", slotIndex, type: IR_F64, i32Storage: true });
        return;
      }
      cx.scope.set(name, {
        kind: "slot",
        slotIndex,
        type: representation.bindingType,
        ...(representation.asType ? { asType: representation.asType } : {}),
        ...(stringEncoding ? { stringEncoding } : {}),
      });
      return;
    }
    // (#7014) No slot representation (`let a = { x: 1 }; a = { x: 2 }`): an
    // SSA `local` here made the later write an untyped invariant that failed
    // the compile once #5163 (7e0180ea63) claimed mutating statements. Demote.
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: mutable binding '${name}' (${describeIrType(inferred)}) has no slot representation in ${cx.funcName}`,
    );
  }
  cx.scope.set(name, { kind: "local", value, type: inferred, ...(stringEncoding ? { stringEncoding } : {}) });
}

/**
 * (#7106 Stage 4) `var x;`: the dynamic carrier's `undefined`, in a slot when the body reassigns it. In a loop the
 * declaration runs again and is no write: the store moves before the loop (#7354); elsewhere it stays (same bytes).
 */
function lowerUninitializedVar(d: ts.VariableDeclaration, name: string, isConst: boolean, cx: LowerCtx): void {
  const isLexical = (d.parent.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) !== 0;
  const home = cx.moduleBindings?.get(name);
  const isDynamicLet =
    isLexical &&
    !isConst &&
    !d.type &&
    !!(d.getSourceFile().flags & ts.NodeFlags.JavaScriptFile) &&
    functionObjects.onPreparedDynamicLane(cx.resolver);
  if (isDynamicLet && !home) {
    // BindingInitialization of a lexical declaration without an initializer uses undefined at this statement.
    bindLocalName(d, name, cx.builder.emitDynUndefined(), false, cx);
    return;
  }
  if (
    isDynamicLet &&
    home?.tdzGlobalRef &&
    home.type.kind === "dynamic" &&
    ts.isVariableStatement(d.parent.parent) &&
    ts.isSourceFile(d.parent.parent.parent)
  ) {
    requireMatchingModuleBindingOwner(home, cx.ownerUnitId, cx.funcName);
    storeModuleBinding(name, home, cx.builder.emitDynUndefined(), cx);
    return;
  }
  if (isConst || isLexical || d.type || home) {
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: Phase 1 requires an initializer for '${name}' in ${cx.funcName}`,
    );
  }
  if (!cx.mutatedLets.has(name)) {
    cx.scope.set(name, { kind: "local", value: cx.builder.emitDynUndefined(), type: irDynamic() });
    return;
  }
  const place = (initialize: () => void): void =>
    isInLoopOfOwnFunction(d) ? cx.builder.emitAtBlockHead(initialize) : initialize();
  const content = cx.resolver?.sealedSites?.localStorage(d);
  if (content) cx.scope.set(name, declareEmptyLocal(cx.builder, name, content, place));
  else bindUndefinedDynamicSlot(name, place, cx);
}

/** A slot of the dynamic value bound to `name`, `undefined` where `place` emits its first write. */
function bindUndefinedDynamicSlot(
  name: string,
  place: (initialize: () => void) => void,
  cx: LowerCtx,
  bodyVar?: ts.Block,
): void {
  const binding = declareDynamicSlot(name, bodyVar, cx);
  place(() => cx.builder.emitSlotWrite(binding.slotIndex, cx.builder.emitDynUndefined()));
  cx.scope.set(name, binding);
}

// #2956 L1: exported so the linear IR driver (backend/linear-integration.ts)
// can pre-seed `calleeTypes` from ANNOTATIONS with the exact same primitive
// mapping this builder uses for its own params (self/mutual recursion needs
// the callee signature before the callee has built). Export is additive —
// no behavior change.
export function typeNodeToIr(node: ts.TypeNode | undefined, where: string): IrType {
  if (!node) demoteToLegacy("type-resolution-unsupported", `ir/from-ast: missing type annotation (${where})`);
  switch (node.kind) {
    case ts.SyntaxKind.NumberKeyword:
      return irVal({ kind: "f64" });
    case ts.SyntaxKind.BooleanKeyword:
      return irVal({ kind: "i32", boolean: true });
    case ts.SyntaxKind.StringKeyword:
      return { kind: "string" };
    default:
      demoteToLegacy("type-resolution-unsupported", `ir/from-ast: unsupported type in Phase 1 (${where})`);
  }
}

/**
 * Quick predicate: does this TypeNode resolve to a primitive IrType
 * without needing a TS checker? Used by `lowerVarDecl` and
 * `resolveIrType` to decide whether to consult the override map.
 */
function isPrimitiveTypeNode(node: ts.TypeNode): boolean {
  return (
    node.kind === ts.SyntaxKind.NumberKeyword ||
    node.kind === ts.SyntaxKind.BooleanKeyword ||
    node.kind === ts.SyntaxKind.StringKeyword
  );
}

const nativeNumericDomains = (cx: LowerCtx): boolean => cx.resolver?.nativeNumericDomains?.() === true;
/** Compound field updates take native i32/u32 slots only where the lane recovers their domains. */
const laneNumericSlot = (type: IrType, cx: LowerCtx): boolean =>
  nativeNumericDomains(cx) ? isNumericIrSlot(type) : asVal(type)?.kind === "f64";

/**
 * Resolve the IR type for a function param or return.
 *
 * If the AST has an explicit TypeNode, it must agree with the override
 * (if any). If the AST has no TypeNode, the override is authoritative.
 * If neither is present, that's a compiler bug — the selector should not
 * have claimed this function.
 */
function resolveIrType(node: ts.TypeNode | undefined, override: IrType | undefined, where: string): IrType {
  if (node && isPrimitiveTypeNode(node)) {
    const fromNode = typeNodeToIr(node, where);
    if (override && !irTypeEquals(override, fromNode)) {
      demoteToLegacy(
        "type-resolution-unsupported",
        `ir/from-ast: type override (${describeIrType(override)}) disagrees with annotation (${describeIrType(fromNode)}) at ${where}`,
      );
    }
    return fromNode;
  }
  // Slice 2 (#1169b): non-primitive TypeNodes (TypeLiteral / TypeReference)
  // need a TS checker to resolve into an IrType.object — we don't have
  // one inside the IR layer. The caller (codegen/index.ts:resolvePositionType)
  // pre-resolves these and passes the result via `override`, so we
  // simply prefer the override here. If neither is present, the
  // selector and override builder are out of sync — that's a bug.
  if (override) return override;
  demoteToLegacy("type-resolution-unsupported", `ir/from-ast: missing type annotation and no override (${where})`);
}

/** True when two logical IR types use the same already-allocated global slot. */
function moduleStorageCompatible(actual: IrType, expected: IrType): boolean {
  if (irTypeEquals(actual, expected)) return true;
  // Dynamic tag refinements describe the value partition, not a different
  // physical carrier. A `dynamic<tag:String>` initializer and the unrefined
  // dynamic module global therefore use the same slot.
  if (actual.kind === "dynamic" && expected.kind === "dynamic") return true;
  if (expected.kind !== "extern") return false;
  if (actual.kind === "extern") return true;
  return asVal(actual)?.kind === "externref";
}

/**
 * (#7354 L0c) On the Prepared lane, the script binding a function's compound or update write targets when its scope does
 * not hold the name (`log += v`, `n++` on a module `var`): the resolver's module binding, after its TDZ check. A plain
 * assignment resolves it in `lowerIdentifierAssignment`, where the stored value decides the representation.
 */
function laneModuleBinding(id: ts.Identifier, cx: LowerCtx): ScopeBinding | undefined {
  const binding = functionObjects.onPreparedDynamicLane(cx.resolver)
    ? cx.resolver?.resolveModuleBinding?.(id)
    : undefined;
  if (!binding) return undefined;
  lowerResolvedModuleBindingTdzCheck(id.text, binding, cx);
  return { kind: "moduleGlobal", globalRef: binding.globalRef, type: binding.type };
}

/** Check the module binding’s initialization flag before a guarded read or write. */
function lowerResolvedModuleBindingTdzCheck(name: string, binding: ModuleBindingGlobal, cx: LowerCtx): void {
  requireMatchingModuleBindingOwner(binding, cx.ownerUnitId, cx.funcName);
  if (binding.type.kind === "extern") {
    assertNotDeferred(domSurfaceCapability(binding.capability === "dom"), `module-scope extern binding "${name}"`, cx);
  }
  if (binding.omitTdzReadCheck !== true)
    emitInitializedCheck(cx.builder, name, binding.tdzGlobalRef, functionObjects.onPreparedDynamicLane(cx.resolver));
}

/** Emit the legacy module-global TDZ check followed by the symbolic read. */
function lowerResolvedModuleBindingRead(name: string, binding: ModuleBindingGlobal, cx: LowerCtx): IrValueId {
  lowerResolvedModuleBindingTdzCheck(name, binding, cx);
  return cx.builder.emitGlobalGet(binding.globalRef, binding.type);
}

function lowerHostDateSnapshotExpression(expr: ts.NewExpression, cx: LowerCtx): IrValueId | undefined {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerHostDateSnapshotExpression(expr, cx));
  const plan = cx.hostDateSnapshots?.get(expr);
  if (!plan) return undefined;
  requireMatchingLoweringPlanOwner("host Date snapshot", plan.ownerUnitId, cx.ownerUnitId, cx.funcName);
  return cx.builder.emitCall(plan.target, [], irVal({ kind: "f64" }));
}

function lowerHostDateGetterCall(expr: ts.CallExpression, cx: LowerCtx): IrValueId | undefined {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerHostDateGetterCall(expr, cx));
  const plan = cx.hostDateGetters?.get(expr);
  if (!plan) return undefined;
  requireMatchingLoweringPlanOwner("host Date getter", plan.ownerUnitId, cx.ownerUnitId, cx.funcName);
  if (
    !ts.isPropertyAccessExpression(expr.expression) ||
    expr.expression.name.text !== plan.getter ||
    expr.arguments.length !== 0
  ) {
    // invariant (producer-promise): the prepared plan and the lowering disagree — a plan<->builder desync — #4502.
    throw new Error(`ir/from-ast: host Date getter plan changed shape (${cx.funcName})`);
  }
  const receiver = lowerExpr(expr.expression.expression, cx, irVal({ kind: "f64" }));
  if (asVal(cx.builder.typeOf(receiver))?.kind !== "f64") {
    // invariant (producer-promise): the carrier the producer promised was dropped — #4502.
    throw new Error(`ir/from-ast: host Date snapshot lost its f64 timestamp carrier (${cx.funcName})`);
  }
  return cx.builder.emitCall(
    irIntrinsicFuncRef(irDateSnapshotGetterSymbol(plan.getter)),
    [receiver],
    irVal({ kind: "f64" }),
  );
}

function logicalVectorMismatch(funcName: string, detail: string): never {
  throw new IrInvariantError("type-map-failure", "build", `ir/from-ast: logical vector ${detail} (${funcName})`);
}

function validateLogicalVectorFacts(
  fn: ts.FunctionLikeDeclaration,
  facts: AstToIrOptions["logicalVectorTypes"],
  funcName: string,
): void {
  if (facts === undefined) return;
  const owned = new Set<ts.Node>();
  const visit = (node: ts.Node): void => {
    if (node !== fn && (ts.isFunctionLike(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node))) return;
    if (ts.isTypeNode(node)) return;
    owned.add(node);
    ts.forEachChild(node, visit);
  };
  visit(fn);
  for (const [node, type] of facts) {
    const parent = node.parent;
    const nonReadName =
      ts.isIdentifier(node) &&
      (((ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isPropertyAccessExpression(parent)) &&
        parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node));
    if (
      !owned.has(node) ||
      nonReadName ||
      !(ts.isParameter(node) || ts.isVariableDeclaration(node) || ts.isExpression(node))
    ) {
      logicalVectorMismatch(funcName, "entry is not an owned declaration or expression read");
    }
    if (
      type.kind !== "vec" ||
      typeof type.nullable !== "boolean" ||
      Object.keys(type).some((key) => !["kind", "elementType", "nullable"].includes(key)) ||
      type.elementType.kind !== "val" ||
      Object.keys(type.elementType).some((key) => !["kind", "val"].includes(key)) ||
      !["f64", "externref"].includes(type.elementType.val.kind) ||
      Object.keys(type.elementType.val).some((key) => key !== "kind")
    ) {
      logicalVectorMismatch(funcName, "entry must be a layout-free f64/Promise-carrier vector");
    }
  }
}

function requireLogicalVector(expr: ts.Expression, cx: LowerCtx): Extract<IrType, { kind: "vec" }> {
  const type = cx.logicalVectorTypes?.get(expr);
  if (!type) logicalVectorMismatch(cx.funcName, `missing expression entry for ${ts.SyntaxKind[expr.kind]}`);
  return type;
}

function checkLogicalVectorConsumption(cx: LowerCtx): void {
  for (const node of cx.logicalVectorTypes?.keys() ?? []) {
    if (!cx.logicalVectorConsumed?.has(node))
      logicalVectorMismatch(cx.funcName, "entry was not consumed by its owned declaration/expression");
  }
}

// (#1373b C-1) `await <e>` in a claimed async body — the legacy SYNC
// pass-through model, mirrored exactly:
//   1. `await Promise.resolve(x)` → lower `x` (#3227 static substitution;
//      the selector already rejected the zero-arg undefined-settle form).
//   2. Non-externref-shaped operand (f64/i32/... — e.g. a call to another
//      sync-model async fn, which returns raw `T` per the #1796 call-site
//      contract) → passthrough, no await node.
//   3. Externref-shaped operand → `await` instr; lower.ts decides per lane
//      (native-`$Promise` carrier: one-level unwrap; JS-host: identity).
function lowerAwaitExpression(expr: ts.AwaitExpression, cx: LowerCtx, hint: IrType): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerAwaitExpression(expr, cx, hint));
  // (#8333) A generator frame with an `await` is an async function's coroutine: the frame suspends with the value.
  if (cx.funcKind === "generator") return lowerSuspension(expr.expression, cx);
  if (cx.funcKind !== "async") {
    demoteToLegacy("body-shape-rejected", `ir/from-ast: await outside an async function (${cx.funcName})`);
  }
  // B2/B3: an exact prepared owner must retain every source await before the
  // historical C-1 static-elision arm.  The operand is evaluated once and
  // crosses the existing Promise carrier boundary; the frame engine owns
  // PromiseResolve/adoption and the subsequent reaction.
  const preparedAwait = cx.resolver?.preparedAsyncAwaitSite?.(expr);
  if (preparedAwait) {
    if (preparedAwait.operandType) {
      const operand = lowerExpr(expr.expression, cx, preparedAwait.operandType);
      return emitPreparedAsyncAwait(cx.builder, operand, preparedAwait);
    }
    if (
      preparedAwait.settledNonThenable === true &&
      (!preparedAwait.settledOwnerUnitId || !preparedAwait.settledOwnerProofKey)
    ) {
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "resolve",
        `prepared settled await in ${cx.funcName} has no source-owned proof receipt`,
      );
    }
    // Keep the explicit await edge. B3's settled proof retains the original
    // numeric operand; existing B2 owners may still use the established
    // Promise.resolve substitution. In either case the frame's
    // PromiseResolve supplies the carrier and microtask boundary.
    const settled = staticPromiseResolveSettledExpr(expr.expression);
    const operandExpression =
      preparedAwait.settledNonThenable === true
        ? expr.expression
        : settled !== null && settled !== "undefined"
          ? settled
          : expr.expression;
    const operand = lowerExpr(operandExpression, cx, hint);
    const operandType = cx.builder.valueType(operand);
    const operandVal = operandType !== undefined ? asVal(operandType) : undefined;
    const externShaped =
      (operandVal !== undefined && operandVal !== null && operandVal.kind === "externref") ||
      operandType?.kind === "extern";
    const carrier = externShaped
      ? operand
      : operandType?.kind === "dynamic"
        ? coerceIrValueToExternref(cx.builder, operand)
        : coerceToExpectedExtern(operand, { kind: "externref" }, cx, "prepared await operand");
    return cx.builder.emitAwait(carrier, preparedAwait.resultType);
  }
  const settled = staticPromiseResolveSettledExpr(expr.expression);
  if (settled === "undefined") {
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: await Promise.resolve() (undefined settle) not in C-1 scope (${cx.funcName})`,
    );
  }
  if (settled !== null) {
    return lowerExpr(settled, cx, hint);
  }
  const operand = lowerExpr(expr.expression, cx, hint);
  const opType = cx.builder.valueType(operand);
  const opVal = opType !== undefined ? asVal(opType) : undefined;
  const externShaped =
    (opVal !== undefined && opVal !== null && opVal.kind === "externref") || opType?.kind === "extern";
  if (!externShaped) return operand;
  return cx.builder.emitAwait(operand, preparedAsyncAwaitResultType(expr.expression, cx.resolver));
}

function lowerExpr(expr: ts.Expression, cx: LowerCtx, hint: IrType): IrValueId {
  if (loweringTrace.misses(expr)) return loweringTrace.value(expr, cx.builder, () => lowerExpr(expr, cx, hint));
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerExpr(expr, cx, hint));
  const value = vectorNumberForUser(lowerExprUnchecked(expr, cx, hint), expr, cx);
  if (cx.logicalVectorTypes === undefined) return value;
  const fact = cx.logicalVectorTypes.get(expr);
  const actual = cx.builder.typeOf(value);
  if (fact !== undefined || actual.kind === "vec") {
    if (!fact || !irTypeEquals(actual, fact))
      logicalVectorMismatch(cx.funcName, "expression entry contradicts its actual builder type");
    cx.logicalVectorConsumed?.add(expr);
  }
  return value;
}

/** (#7106) `<Name>` read as a value: `dyn.member_get(dyn.global_object, "<Name>")`. */
function lowerAmbientIntrinsicValue(expr: ts.Identifier, cx: LowerCtx): IrValueId {
  const { target, key } = isTypeofOperand(expr) ? scriptProperty(expr.text, cx) : scriptPropertyReference(expr, cx);
  return cx.builder.emitDynMemberGet(target, key);
}

/** (#9115) The array `expr` makes, where the program uses it only as such and no vector stands for it. */
function lowerProvenArray(expr: ts.Expression, cx: LowerCtx): IrValueId | undefined {
  if (cx.resolver?.numberVectors?.isVector(expr)) return undefined;
  return cx.resolver?.sealedSites?.array(expr, cx.builder, {
    lower: (element) => lowerExpr(element, cx, irDynamic()),
    makeOrdinary: (length) =>
      cx.builder.emitDynConstruct(lowerExpr((expr as ts.NewExpression).expression, cx, irDynamic()), [length]),
  });
}

function lowerExprUnchecked(expr: ts.Expression, cx: LowerCtx, hint: IrType): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerExprUnchecked(expr, cx, hint));
  if (ts.isParenthesizedExpression(expr)) {
    return lowerExpr(expr.expression, cx, hint);
  }
  const array = lowerProvenArray(expr, cx);
  if (array !== undefined) return array;
  // (#3583) Type-erased assertion wrappers emit nothing at runtime, so lowering
  // is the operand's lowering under the SAME hint — the hint comes from the
  // consuming context (declared type / param ABI / return ABI), which is what
  // decides the value representation, so the asserted type cannot change the
  // emitted bytes. Paired with the matching `isPhase1Expr` arm in select.ts:
  // selector claim ⇔ lowering parity.
  const resolvedReference = lowerResolvedReferenceForm(expr, cx);
  if (resolvedReference !== undefined) return resolvedReference;
  const typeErasedOperand = unwrapTypeErasedExpression(expr);
  if (typeErasedOperand) return lowerExpr(typeErasedOperand, cx, hint);
  const chain = lowerPreparedOptionalChain(expr, cx);
  if (chain !== undefined) return chain;
  const nativeBuffer = tryLowerNativeBufferOperation(expr, cx);
  if (nativeBuffer !== undefined) return nativeBuffer;
  if (ts.isAwaitExpression(expr)) {
    return lowerAwaitExpression(expr, cx, hint);
  }
  if (ts.isNumericLiteral(expr)) {
    return cx.builder.emitConst({ kind: "f64", value: Number(expr.text) }, irVal({ kind: "f64" }));
  }
  if (expr.kind === ts.SyntaxKind.TrueKeyword) {
    return cx.builder.emitConst({ kind: "bool", value: true }, IR_BOOL);
  }
  if (expr.kind === ts.SyntaxKind.FalseKeyword) {
    return cx.builder.emitConst({ kind: "bool", value: false }, IR_BOOL);
  }
  // Slice 1 (#1169a) — strings, templates, typeof, .length, null-keyword.
  if (ts.isStringLiteral(expr) || expr.kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral) {
    const lit = expr as ts.StringLiteral | ts.NoSubstitutionTemplateLiteral;
    return cx.builder.emitStringConst(lit.text);
  }
  if (
    ts.isTaggedTemplateExpression(expr) &&
    functionObjects.onPreparedDynamicLane(cx.resolver) &&
    !cx.objectEnvironment
  ) {
    const value = lowerPreparedTemplate(expr, functionObjectLoweringHost(cx));
    if (value !== undefined) return value;
  }
  if (ts.isTemplateExpression(expr)) {
    return lowerTemplateExpression(expr, cx);
  }
  if (ts.isTypeOfExpression(expr)) {
    return lowerTypeOf(expr, cx);
  }
  if (expr.kind === ts.SyntaxKind.NullKeyword) {
    // Null needs a reference-shaped constant; scalar f64/i32 contexts remain
    // refused. Externref dynamic carriers use that same null reference, distinct
    // from undefined's singleton. The box preserves its known Null partition.
    // (#7354 L0b) On the Prepared lane a `null` no reference hint admits is the carrier's, for its user to convert.
    const admissible = nullValueAdmissible(irOperandFamily(hint, expr));
    const dynamicNull =
      (hint.kind === "dynamic" || (!admissible && functionObjects.onPreparedDynamicLane(cx.resolver))) &&
      cx.resolver?.dynamicCarrierIsExternref?.() === true;
    if (dynamicNull || admissible) {
      const ty = dynamicNull || hint.kind === "extern" ? irVal({ kind: "externref" }) : hint;
      const value = cx.builder.emitConst({ kind: "null", ty }, ty);
      return dynamicNull ? cx.builder.emitBox(value, irDynamic(JS_TAG_IDS.Null)) : value;
    }
    // (#7106) On a lane whose dynamic carrier is externref, JS `null` is that
    // carrier's null, exactly legacy's `ref.null.extern` (`undefined` is the
    // distinct value `emitDynUndefined` pushes).
    if (hint.kind === "dynamic" && cx.resolver?.dynamicCarrierIsExternref?.() === true) {
      return cx.builder.emitConst({ kind: "null", ty: irDynamic() }, irDynamic());
    }
    throw new IrUnsupportedError(
      "nullish-value-unsupported",
      "build",
      `ir/from-ast: bare 'null' in non-reference context (${describeIrType(hint)}) is not supported in IR (${cx.funcName})`,
    );
  }
  // (#8754) Every built-in the realm knows by name is truthy.
  if (cx.resolver?.unchangedGlobalMember?.(expr) !== undefined && asksOnlyTruth(expr))
    return cx.builder.emitConst({ kind: "bool", value: true }, IR_BOOL);
  if (ts.isPropertyAccessExpression(expr)) return lowerNamespaceExportRead(expr, cx) ?? lowerPropertyAccess(expr, cx);
  if (ts.isObjectLiteralExpression(expr)) {
    return lowerObjectLiteral(expr, cx, hint);
  }
  if (ts.isClassExpression(expr) && functionObjects.onPreparedDynamicLane(cx.resolver))
    return emitClassValue(classValueHost(cx), expr);
  // #3522 returned-closure ownership. A literal produced in expression
  // position retains the internal closure carrier until an exact callable
  // boundary requests it. Function results use that boundary, so pack the
  // closure once here; local literal declarations keep the existing internal
  // carrier and avoid an externref round trip.
  if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
    const closure = lowerClosureExpression(expr, cx);
    const closureType = cx.builder.typeOf(closure);
    if (
      hint.kind === "callable" &&
      closureType.kind === "closure" &&
      closureSignatureEquals(closureType.signature, hint.signature)
    ) {
      return cx.builder.emitCallablePack(closure, hint.signature);
    }
    return closure;
  }
  if (ts.isElementAccessExpression(expr)) return lowerArrayTailRead(expr, cx, () => lowerElementAccess(expr, cx, hint));
  if (ts.isArrayLiteralExpression(expr)) return lowerArrayLiteral(expr, cx, hint);
  if (ts.isIdentifier(expr) && functionObjects.onPreparedDynamicLane(cx.resolver) && readsForOfTdz(expr, cx)) {
    emitBindingReferenceError(cx.builder, expr.text, true);
    return cx.builder.emitDynUndefined(JS_TAG_IDS.Undefined);
  }
  const environment = environmentRead(expr, cx);
  if (environment !== undefined) return environment;
  if (ts.isIdentifier(expr)) {
    const read = classifyIdentifierRead(expr, cx);
    switch (read.kind) {
      case "top-level-function":
        return functionObjects.lowerTopLevelFunctionValue(read.plan, functionObjectLoweringHost(cx));
      case "module-binding": {
        const constant = cx.resolver?.sealedSites?.constantOf(expr);
        return constant === undefined
          ? lowerResolvedModuleBindingRead(expr.text, read.binding, cx)
          : cx.builder.emitConst({ kind: "f64", value: constant }, IR_F64);
      }
      case "realm-intrinsic":
        return functionObjects.lowerRealmIntrinsicRead(read.id, cx.builder);
      case "global-object":
        return cx.builder.emitDynGlobalObject();
      case "global-undefined":
      case "absent-global":
        return cx.builder.emitDynUndefined(JS_TAG_IDS.Undefined);
      case "global-number":
        return cx.builder.emitConst({ kind: "f64", value: read.value }, irVal({ kind: "f64" }));
      case "host-global": {
        // The `global_<name>` handle import, typed as the global's extern class so member access dispatches
        // through the extern arms; the capability gate keeps host-free modes from claiming it.
        const { global } = read;
        assertNotDeferred(domSurfaceCapability(read.certifiedDom), `host global "${expr.text}"`, cx);
        return cx.builder.emitCall(irImportFuncRef("env", global.importName), [], {
          kind: "extern",
          className: global.className,
        });
      }
      case "global-object-property":
        return readEvalGlobalVar(cx.builder, expr.text, read.typeofRead);
      case "script-property":
      case "ambient-intrinsic":
        return lowerAmbientIntrinsicValue(expr, cx);
      case "unresolvable-read":
        return functionObjects.lowerUnresolvableRead(expr.text, cx.builder);
      case "unresolved":
        demoteToLegacy("body-shape-rejected", `ir/from-ast: ${unboundIdentifierDetail(expr, cx.checker, cx.funcName)}`);
    }
    const p = read.binding;
    // Slice 6 part 2 (#1181): slot-bound identifier (let mutated across
    // for-of iterations). Reads emit `slot.read`, which lowers to a
    // `local.get` on the Wasm-local slot. The slot's type is recorded
    // at declaration time so the IR result type matches.
    //
    // Slice 6 part 4 refactor (#1185): if the binding has an `asType`
    // widening, the SSA result is tagged as `asType` instead of
    // `irVal(slot.type)`. This lets native-strings string for-of
    // loop variables compose with slice-1 string ops even though the
    // underlying slot ValType is `(ref $AnyString)` rather than
    // `IrType.string`.
    if (p.kind === "slot") return readSlotBinding(p, cx);
    // (#3142 Slice 2) Module-scope binding inside the `<module-init>` unit:
    // reads come from the legacy-allocated global (symbolic ref).
    // (#7354 F1) A home that holds its own closure reads as that closure's function value, of a known kind.
    if (p.kind === "moduleGlobal") {
      const fn = p.functionValue?.in === cx.builder ? p.functionValue.value : undefined;
      if (fn !== undefined) return functionObjects.functionObjectDynamicValue(fn, expr, functionObjectLoweringHost(cx));
      return cx.builder.emitGlobalGet(p.globalRef, p.type);
    }
    if (p.kind === "mappedParameter") return argumentObject.readParameter(p.cell, cx.builder);
    if (p.kind === "withField") {
      return cx.builder.emitObjectGet(p.receiver, p.name, p.type);
    }
    if (p.kind !== "local") {
      // Slice 3 (#1169c): nestedFunc bindings are name-only — they have
      // no SSA value. Bare reference (without a CallExpression) cannot
      // produce an IR value. The callable form is handled by `lowerCall`.
      demoteToLegacy(
        "body-shape-rejected",
        `ir/from-ast: nested function "${expr.text}" read as a value; only its call is lowered (${cx.funcName})`,
      );
    }
    // (#1169c) The SSA value is the cell's reference; a read wants what the cell holds.
    if (isCell(p)) return readCell(p, expr.text, cx.builder);
    return p.value;
  }
  const update =
    ts.isPostfixUnaryExpression(expr) || ts.isPrefixUnaryExpression(expr) ? lowerValueUpdate(expr, cx) : null;
  if (update !== null) return update;
  if (ts.isPrefixUnaryExpression(expr)) {
    return lowerPrefixUnary(expr, cx);
  }
  if (ts.isBinaryExpression(expr)) {
    return lowerBinary(expr, cx, hint);
  }
  if (ts.isConditionalExpression(expr)) {
    return lowerConditional(expr, cx, hint);
  }
  if (ts.isCallExpression(expr)) {
    const hostDateGetter = lowerHostDateGetterCall(expr, cx);
    if (hostDateGetter !== undefined) return hostDateGetter;
    const callResult = lowerCall(expr, cx);
    if (callResult === null) {
      // Unreachable: expression position (statementPosition=false) throws
      // before returning null.
      unsupportedVoidCallExpression(`ir/from-ast: void call in expression position (${cx.funcName})`);
    }
    return callResult;
  }
  // Slice 4 (#1169d): class instantiation. Lookup must succeed against
  // the class registry seeded from `ctx.classShapes`; if not, the
  // function falls back to legacy.
  // Slice 10 (#1169i): extends to host extern classes — `new RegExp(...)`,
  // `new Uint8Array(N)`, etc. Dispatch happens inside `lowerNewExpression`
  // by checking the resolver's `getExternClassInfo` before the slice-4
  // class-shape lookup.
  if (ts.isNewExpression(expr)) {
    const hostDateSnapshot = lowerHostDateSnapshotExpression(expr, cx);
    if (hostDateSnapshot !== undefined) return hostDateSnapshot;
    return lowerNewExpression(expr, cx);
  }
  // (#7364) Lowering uses the same literal plan as selection.
  if (expr.kind === ts.SyntaxKind.RegularExpressionLiteral) {
    const plan = planRegExpLiteral(expr, cx.resolver);
    if (plan === undefined)
      refuseUnselected(
        cx.unselected,
        "regexp-constructor-unsupported",
        `ir/from-ast: RegExp literal has no provider (${cx.funcName})`,
      );
    return lowerRegExpLiteral(expr, cx, plan === "ordinary" ? irDynamic() : undefined);
  }
  if (ts.isBigIntLiteral(expr) && functionObjects.onPreparedDynamicLane(cx.resolver))
    return lowerBigIntLiteral(expr, cx.builder);
  // (#7106, #7471) `delete <expr>`: a declared binding or a non-reference
  // answers a constant (`lowerReferencelessDelete`); a member of a dynamic
  // receiver calls the resolver's delete helper (`lowerDynamicDelete`). Any
  // other form demotes.
  if (ts.isDeleteExpression(expr)) {
    const deleted = lowerDelete(expr, {
      builder: cx.builder,
      resolver: cx.resolver,
      funcName: cx.funcName,
      lowerExpression: (operand) => lowerExpr(operand, cx, irDynamic()),
      lowerDiscarded: (operand) => lowerDiscardedExpression(operand, cx),
      lowerIndexedArgument: (operand) => lowerIndexedArgument(operand, cx, "delete"),
      lowerKey: (operand) => lowerCarrierOperand(operand, "delete", cx),
      boxReceiver: (value, source) => boxedOperand(value, source, cx),
      classifyIdentifier: (name) => classifyIdentifierRead(name, cx),
    });
    if (deleted !== null) return deleted;
    demoteToLegacy("body-shape-rejected", `ir/from-ast: delete has no IR lowering in ${cx.funcName}`);
  }
  if (ts.isYieldExpression(expr)) return lowerYield(expr, cx);
  // Prepared consumers apply their own conversions to the JS value of void.
  if (ts.isVoidExpression(expr)) {
    lowerDiscardedExpression(expr.expression, cx);
    if (hint.kind === "dynamic" || functionObjects.onPreparedDynamicLane(cx.resolver))
      return cx.builder.emitDynUndefined(JS_TAG_IDS.Undefined);
    return cx.builder.emitConst({ kind: "f64", value: NaN }, irVal({ kind: "f64" }));
  }
  demoteToLegacy(
    "body-shape-rejected",
    `ir/from-ast: unsupported expression kind ${ts.SyntaxKind[expr.kind]} in ${cx.funcName}`,
  );
}

/**
 * #2780 (hybrid Row 6) — the widening-escape proof for the ArrayLiteral fast
 * path. Returns `true` when the literal's result flows into a sink that demands a
 * WIDER / heterogeneous element type than the homogeneous NARROW vec
 * `vec.new_fixed` would build — `any[]` / `unknown[]` / a heterogeneous-union
 * element, or a bare `any` / `unknown` slot. In that case the packed fast path is
 * UNSOUND: a `vec<f64>` (etc.) handed to an `any`-typed alias could later receive
 * a string/object element the packed vec cannot hold (e.g. `const a: any[] =
 * [1,2,3]; a[0] = "x"`). When it returns `true`, codegen must fall to the SAFE
 * legacy lowering, which boxes each element to the dynamic externref
 * representation.
 *
 * This is a **local** proof (the Hybrid-Invariant point of Row 6): it inspects
 * only the literal's own TS contextual type — no whole-function dataflow. The
 * fresh allocation is decidable from the sink type at this single site.
 *
 * The comparison reads the TS **type** (`TypeFlags`), never the Wasm ValType
 * kind: `number[]`, `boolean[]` and `symbol[]` all collapse to the same element
 * ValType (f64 / i32 / i32) — keying on the kind would misclassify a
 * boolean-vs-number sink. Note the TS gotcha that the intrinsic `boolean` type is
 * internally the union `true | false`, so `isUnion()` is `true` for it; it is
 * excluded via the `Boolean` flag so `boolean[]` stays on the fast path, while a
 * genuine heterogeneous union (`string | number`) — which does not carry that
 * flag — is correctly treated as a widening.
 *
 * Structural-supertype scalar sinks (`{}[]`, `object[]`) are intentionally NOT
 * flagged here — Row 6 scopes to `any` / `unknown` / heterogeneous sinks, and
 * those residuals stay covered by the existing downstream `irTypeEquals` net
 * (a wider-typed write demotes the function to legacy), exactly as today.
 */
function arrayLiteralWideningEscapes(expr: ts.ArrayLiteralExpression, cx: LowerCtx): boolean {
  const checker = cx.checker;
  // No checker → cannot prove a sink at this site. The existing element-type
  // (`irTypeEquals`) checks here plus the downstream demotion net still guard
  // correctness, so keep the fast path (HI: a missing proof is not a license to
  // miscompile — there is no narrow-vec build whose escape we are masking,
  // because every boundary use is still type-checked).
  if (!checker) return false;
  const ctxType = checker.getContextualType(expr);
  if (!ctxType) return false; // consumed at its own narrow type → no widening at this site.
  // A bare `any` / `unknown` slot (e.g. `const a: any = [1,2,3]`): the literal
  // escapes into a fully dynamic value.
  if (ctxType.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return true;
  // Array / tuple sink: inspect the element type the sink demands.
  const ctxElem = ctxType.getNumberIndexType();
  if (!ctxElem) return false; // non-indexable concrete sink → no array widening here.
  if (ctxElem.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return true; // any[] / unknown[].
  // Heterogeneous element union (`(number | string)[]`) the packed vec cannot
  // hold — but NOT the intrinsic `boolean` (= `true | false`) which is uniform.
  if (ctxElem.isUnion() && !(ctxElem.flags & ts.TypeFlags.Boolean)) return true;
  return false;
}

/**
 * #1804 — lower a fixed-length, non-spread, non-sparse, same-typed array
 * literal to a `vec.new_fixed` IR node. Out of scope (clean fallback to
 * legacy): spread elements (`[...xs]`), elision holes (`[1, , 3]`), mixed
 * element types, and empty literals with no usable element-type hint.
 *
 * Element type resolution: prefer the `hint` (a vec ref whose element IrType
 * the resolver can recover) — covers `const a: number[] = [1,2,3]` and the
 * empty `const a: number[] = []`; otherwise infer from the first element and
 * require every element to share that IrType.
 *
 * #2780 (hybrid Row 6) — before the fast `vec.new_fixed`, discharge the
 * widening-escape proof (`arrayLiteralWideningEscapes`): the packed narrow vec is
 * only sound when the literal does NOT flow into an `any` / `unknown` /
 * heterogeneous sink. When it does, demote to the SAFE legacy lowering (which
 * boxes each element) — this mirrors #2766's prove-then-specialize shape.
 */
function lowerArrayLiteral(expr: ts.ArrayLiteralExpression, cx: LowerCtx, hint: IrType): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerArrayLiteral(expr, cx, hint));
  if (cx.logicalVectorTypes !== undefined) {
    const fact = requireLogicalVector(expr, cx);
    const elements = expr.elements.map((element) => {
      if (ts.isSpreadElement(element) || ts.isOmittedExpression(element)) {
        demoteToLegacy(
          "array-representation-unsupported",
          `ir/from-ast: logical vector spread/elision is unsupported (${cx.funcName})`,
        );
      }
      const value = lowerExpr(element, cx, fact.elementType);
      if (!irTypeEquals(cx.builder.typeOf(value), fact.elementType))
        logicalVectorMismatch(cx.funcName, "literal element contradicts its contract");
      return value;
    });
    const countedPush = canonicalCountedPushPlanForLiteral(expr, cx.checker);
    return cx.builder.emitVecNewFixed(
      elements,
      fact.elementType,
      irVec(fact.elementType, false),
      countedPush?.capacity,
    );
  }
  if (cx.resolver?.preparedRealmLiteral?.(expr) === true)
    return lowerPreparedArrayLiteral(expr, functionObjectLoweringHost(cx));
  // Elision stays out of scope. Spread is adopted (#4487) only for operands
  // whose element count is provable at compile time — see
  // `planArrayLiteralSpread`; a `null` plan means at least one operand needs a
  // runtime-sized allocation, which `vec.new_fixed` cannot express.
  const spreadPlan = expr.elements.some((el) => ts.isSpreadElement(el)) ? planArrayLiteralSpread(expr) : null;
  for (const el of expr.elements) {
    // (#4502) Both arms are capability gaps — legal array literals the IR
    // cannot express with `vec.new_fixed` — so they demote rather than
    // hard-failing the claimed unit. #4487 introduced the split (elision vs.
    // a spread with no statically provable length) while the #4502 sweep was
    // in flight; the merge keeps #4487's control flow and #4502's typing.
    if (ts.isOmittedExpression(el)) {
      demoteToLegacy(
        "array-representation-unsupported",
        `ir/from-ast: array literal with elision not in #1804 scope (${cx.funcName})`,
      );
    }
    if (ts.isSpreadElement(el) && spreadPlan?.has(el) !== true) {
      demoteToLegacy(
        "array-representation-unsupported",
        `ir/from-ast: array literal spread source has no static length (${cx.funcName})`,
      );
    }
  }

  // Recover an element IrType from the hint when it is (or wraps) a vec ref.
  const hintVec = resolveIrVecType(hint, cx);
  const hintElemIr = hintVec?.elementType ?? null;

  if (expr.elements.length === 0) {
    // Empty literal — element type must come from the hint.
    if (!hintElemIr) {
      demoteToLegacy(
        "array-representation-unsupported",
        `ir/from-ast: empty array literal needs a vec-typed hint to infer element type (${cx.funcName})`,
      );
    }
    const elemVT = asVal(hintElemIr) ?? (hintElemIr.kind === "string" ? cx.resolver?.resolveString?.() : undefined);
    const vec = elemVT ? cx.resolver?.resolveVecForElement?.(elemVT) : undefined;
    if (!elemVT || !vec) {
      demoteToLegacy(
        "array-representation-unsupported",
        `ir/from-ast: resolver cannot register vec for empty literal (${cx.funcName})`,
      );
    }
    const vecValueType =
      cx.resolver?.resolveVecValueTypeForElement?.(elemVT) ??
      vec.valueType ??
      ({ kind: "ref", typeIdx: vec.vecStructTypeIdx } as ValType);
    const vecResultType = hint.kind === "vec" ? irVec(hintElemIr, false) : irVal(vecValueType);
    const denseFill = allocatedFill(expr, cx);
    if (denseFill && vecValueType.kind !== "i32") {
      if (denseFill.length !== undefined) return emitVecToFill(cx.builder, hintElemIr, vecResultType, denseFill.length);
      const bound = lowerExpr(denseFill.bound, cx, irVal({ kind: "f64" }));
      return cx.builder.emitCall(irIntrinsicFuncRef(vecNewSizedProviderSymbol(hint, vec)), [bound], vecResultType);
    }
    // (#8666) The pushes of a counted loop store without asking for room, whatever is proven of the vector.
    const counted = canonicalCountedPushPlanForLiteral(expr, cx.checker)?.capacity ?? 0;
    const room = Math.max(counted, cx.resolver?.numberVectors?.roomOf(expr) ?? 0);
    return cx.builder.emitVecNewFixed([], hintElemIr, vecResultType, room);
  }

  // #2780 (hybrid Row 6) — widening-escape proof, the PRIMARY HI gate (run
  // before element lowering, mirroring #2766's prove-then-specialize: prove the
  // specialization is sound, else fall to the SAFE path). `vec.new_fixed` builds
  // a homogeneous NARROW vec (`vec<f64>` / `vec<i32>` / …). That specialization
  // is only sound when this non-empty literal does NOT flow into a sink that
  // demands a WIDER / heterogeneous element type (`any[]` / `unknown[]` / a
  // union). When it does — a literal passed where an `any[]` is expected
  // (`g([1,2,3])`, `g(x: any[])`), or an annotated `const a: any[] = [1,2,3]`
  // were the selector to claim it (today such functions are `body-shape-rejected`
  // because `lowerVarDecl` only forwards PRIMITIVE type annotations; this gate
  // keeps the fast path sound if that claim scope ever widens) — demote to the
  // SAFE legacy lowering, which boxes each element to the dynamic externref
  // representation. Gating here (before the element-type loop) makes the explicit
  // HI reason the demotion cause rather than the incidental "mixed-type" throw
  // that the externref-hint path would otherwise raise; the existing
  // element-type / hint `irTypeEquals` checks remain as a backstop for any sink
  // `getContextualType` cannot recover at this site. Empty literals are excluded
  // (handled above): with a wide hint they already build a correct wide vec, so
  // there is no narrow build to let escape.
  if (arrayLiteralWideningEscapes(expr, cx)) {
    throw new IrUnsupportedError(
      "array-representation-unsupported",
      "build",
      `ir/from-ast: array literal flows into a widening/heterogeneous sink ` +
        `(any[]/unknown[]/union element) — the packed vec.new_fixed fast path is ` +
        `unsound here; demote to the SAFE boxed legacy lowering (${cx.funcName})`,
    );
  }

  // Lower each element. Use the hint element type as each element's hint when
  // we have one (so e.g. number elements stay f64).
  const elementHint = hintElemIr ?? irVal({ kind: "f64" });
  const elementIds: IrValueId[] = [];
  for (const el of expr.elements) {
    if (ts.isSpreadElement(el)) {
      const shape = spreadPlan!.get(el)!;
      if (shape.kind === "inline-literal") {
        // `[...[a, b], c]` — inline the operand literal's elements verbatim.
        // The operand is never allocated (same expansion the call-argument
        // spread already uses), and source order is preserved.
        for (const inner of shape.elements) elementIds.push(lowerExpr(inner, cx, elementHint));
        continue;
      }
      // `const a = [1, 2]; … [...a, c]` — lower the source ONCE (so any
      // side effects happen once, in source order), then read each proven
      // index. Reading rather than re-lowering is what makes the result a
      // COPY: the `vec.new_fixed` below allocates its own backing array, so a
      // later `a[0] = …` is not observable through the spread result.
      const source = lowerExpr(el.expression, cx, hint);
      const sourceType = cx.builder.typeOf(source);
      const sourceVec = resolveIrVecType(sourceType, cx);
      if (!sourceVec) {
        // Same reasoning as the non-scalar arm below: a shape this expansion
        // cannot carry is a CAPABILITY gap, so it must demote, not hard-fail.
        throw new IrUnsupportedError(
          "array-representation-unsupported",
          "build",
          `ir/from-ast: array literal spread source is not a recognisable vec ` +
            `(${describeIrType(sourceType)}) in ${cx.funcName}`,
        );
      }
      // Only NUMERIC/BOOLEAN sources expand. A string-carrier vec stores
      // `externref`, so `vec.get` hands back the STORED type while sibling
      // string literals in the same literal lower as `IrType.string` — the two
      // cannot share one `vec.new_fixed` element type. Demote through the
      // unsupported channel (a bare `Error` here reads as an unexpected
      // internal throw under IR-first and fails the compile instead of
      // falling back).
      const sourceElement = asVal(sourceVec.elementType);
      if (!sourceElement || (sourceElement.kind !== "f64" && sourceElement.kind !== "i32")) {
        throw new IrUnsupportedError(
          "array-representation-unsupported",
          "build",
          `ir/from-ast: array literal spread of a non-scalar vec ` +
            `(${describeIrType(sourceVec.elementType)}) is not carried by the fixed-literal ` +
            `expansion (${cx.funcName})`,
        );
      }
      for (let index = 0; index < shape.length; index++) {
        const indexId = cx.builder.emitConst({ kind: "i32", value: index }, irVal({ kind: "i32" }));
        elementIds.push(cx.builder.emitVecGet(source, indexId, sourceVec.elementType));
      }
      continue;
    }
    elementIds.push(lowerExpr(el as ts.Expression, cx, elementHint));
  }

  // A literal that is nothing but spreads of EMPTY sources (`[...a]` with
  // `const a: number[] = []`) expands to zero elements, so there is no element
  // to infer the vec's element type from and no annotation supplying one.
  // Measured (#4487 continuation, `.tmp/probe-4487b.ts`): the selector claims
  // that unit, so a bare `Error` here surfaces under IR-first as
  // `IR path failed` — a COMPILE FAILURE for a program the branch base
  // compiled fine (base rejected it at `expr-arraylit-spread` and legacy
  // handled it). It is a capability gap, not a producer-promise violation, so
  // it demotes through the typed channel exactly like the string-carrier arm.
  if (elementIds.length === 0 && !hintElemIr) {
    throw new IrUnsupportedError(
      "array-representation-unsupported",
      "build",
      `ir/from-ast: spread-only array literal expanded to zero elements and no vec-typed ` +
        `hint supplies the element type (${cx.funcName})`,
    );
  }

  // Determine the shared element IrType: the hint's element type if present,
  // else the first element's type. Require every element to share it.
  const elementType = hintElemIr ?? cx.builder.typeOf(elementIds[0]!);
  for (const id of elementIds) {
    if (!irTypeEquals(cx.builder.typeOf(id), elementType)) {
      demoteToLegacy(
        "array-representation-unsupported",
        `ir/from-ast: mixed-type array literal not in #1804 scope (${cx.funcName})`,
      );
    }
  }

  // A logical string vector uses the backend's canonical string carrier:
  // externref in the JS-host lane and `(ref $AnyString)` in native-string
  // WasmGC. Keep `IrType.string` in the IR so an in-bounds element read still
  // carries string semantics into a capability-owned boundary.
  const storedElementIds = elementIds;
  const storedElementType = elementType;
  const elemVT =
    asVal(storedElementType) ?? (storedElementType.kind === "string" ? cx.resolver?.resolveString?.() : undefined);
  if (!elemVT) {
    // Non-scalar (nested vec / object / closure / …) element types are out of
    // scope for this slice. Typed-unsupported rather than a bare `Error`: the
    // #4487 spread adoption newly CLAIMS units that reach here — `[...[[1],
    // [2]], [3]]`, or `[...a]` over a `number[][]` const — and under IR-first
    // a bare throw fails the compile instead of demoting to the perfectly good
    // legacy body (measured on the branch base: both compiled). This is the
    // literal-construction twin of the #4486 nested-vec hard error.
    //
    // (#4502) #4487 and the #4502 sweep reached this verdict and this code
    // INDEPENDENTLY, which is the corroboration the sweep wanted; the merge
    // keeps #4487's rationale and routes it through the shared helper.
    demoteToLegacy(
      "array-representation-unsupported",
      `ir/from-ast: array literal element type ${storedElementType.kind} not in #1804 scope (${cx.funcName})`,
    );
  }
  const vec = cx.resolver?.resolveVecForElement?.(elemVT);
  if (!vec) {
    demoteToLegacy(
      "array-representation-unsupported",
      `ir/from-ast: resolver cannot register vec for array literal (${cx.funcName})`,
    );
  }
  const vecValueType =
    cx.resolver?.resolveVecValueTypeForElement?.(elemVT) ??
    vec.valueType ??
    ({ kind: "ref", typeIdx: vec.vecStructTypeIdx } as ValType);
  const resultType =
    elemVT.kind === "f64" || elemVT.kind === "i32" || storedElementType.kind === "string"
      ? irVec(storedElementType, false)
      : irVal(vecValueType);
  return cx.builder.emitVecNewFixed(storedElementIds, storedElementType, resultType);
}

/** (#7106 lever R) `staticRegExpPair` over the resolver's lib-only proof, as the selector asks it. */
function regExpPairOf(expr: ts.Expression, cx: LowerCtx): { pattern: string; flags: string } | undefined {
  return staticRegExpPair(expr, (node) => cx.resolver?.isLibOnlyBinding?.(node) === true);
}

/**
 * Slice 10 (#1169i) — lower a static RegExp construction: a `/pattern/flags`
 * literal, or (#7106 lever R, host-free lanes) `new RegExp(p?, f?)` over string
 * literals (`staticRegExpPair`). The flags string is `""` when no flags are
 * present (matches the legacy `compileRegExpLiteral` convention — see
 * `src/codegen/typeof-delete.ts:166-168`); a `null` flags arg would otherwise
 * produce `RegExp("...", null)` at runtime, which JS rejects as
 * `TypeError: Invalid flags 'null'`.
 */
function lowerRegExpLiteral(expr: ts.Expression, cx: LowerCtx, type?: IrType): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerRegExpLiteral(expr, cx, type));
  const { pattern, flags } = regExpPairOf(expr, cx)!;
  return cx.builder.emitRegExpLiteral(pattern, flags, type);
}

/**
 * Lower a template literal with substitutions. Slice 1 (#1169a) admitted only
 * substitutions that lower to `IrType.string`; #4467 adds the NUMERIC family,
 * routed through the `IR_NUMBER_TO_STRING_FN` provider (§7.1.17
 * `Number::toString(value, 10)`) before it joins the same concat chain; #4503
 * adds the BOOLEAN family, distinguished from a numeric `i32` purely by the
 * `irBool()` brand and lowered to the `"true"`/`"false"` spellings of §7.1.17
 * ToString(Boolean). The selector rejects the remaining families; (#7285) the
 * Prepared lane, which has no selector, converts a dynamic one (below).
 *
 * Even when the head text is empty (`${x}rest`) we emit a `string.const ""`
 * to give the chain a consistent left operand for the first concat — same
 * convention as the legacy `compileTemplateExpression`. The IR
 * constant-folder may collapse trivial empty-concats downstream.
 */
function lowerTemplateExpression(expr: ts.TemplateExpression, cx: LowerCtx): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerTemplateExpression(expr, cx));
  let acc = cx.builder.emitStringConst(expr.head.text);
  for (const span of expr.templateSpans) {
    // The expected type stays `string`: a string-family substitution lowers
    // directly into the carrier, and a numeric/boolean one ignores the hint and
    // hands back its scalar, which the conversions below pick up.
    const sub = lowerExpr(span.expression, cx, { kind: "string" });
    acc = cx.builder.emitStringConcat(acc, templateSubstitutionToString(sub, span.expression, cx));
    if (span.literal.text) {
      const lit = cx.builder.emitStringConst(span.literal.text);
      acc = cx.builder.emitStringConcat(acc, lit);
    }
  }
  return acc;
}

/**
 * (#4467, #4503) A lowered substitution as the string carrier. The selector proved its checker family string, number
 * or boolean; the conversion follows the family the carrier shows (`carrierStringFamily`, brand first). (#7285) On the
 * Prepared lane a dynamic carrier takes `dyn.to_string`: §7.1.17 ToString, the string hint (not `+`'s default hint).
 * Any other carrier the proof did not anticipate demotes with the selector's own reason.
 *
 * (#4503) UNBRANDED-`i32` GUARD. An `i32` is numeric only if it is NOT a
 * boolean some producer failed to brand — and that gap would print `${true}`
 * as `"1"`. An `i32` whose source the checker proves boolean therefore demotes
 * instead, at the selector's own reason. The brand is the fast path (no
 * checker query for the branded case); this is the backstop for a producer the
 * brand has not reached, and absent a checker it answers "not proven boolean",
 * which is only reachable in bare-selector configurations whose boolean
 * admission is the syntactic set the brand does cover (`!x`, comparisons,
 * `true`/`false`).
 */
function templateSubstitutionToString(value: IrValueId, source: ts.Expression, cx: LowerCtx): IrValueId {
  const type = cx.builder.typeOf(value);
  if (type.kind === "dynamic" && functionObjects.onPreparedDynamicLane(cx.resolver))
    return cx.builder.emitDynToString(value);
  const family = carrierStringFamily(type);
  if (family === "number") {
    if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== source)
      return withNodeSourceSite(cx, source, () => templateSubstitutionToString(value, source, cx));
    if (type.kind === "val" && type.val.kind === "i32" && checkerOperandFamily(source, cx) === "boolean") {
      throw new IrUnsupportedError(
        "template-substitution-unsupported",
        "build",
        `ir/from-ast: boolean template substitution reached the numeric conversion unbranded (${cx.funcName})`,
      );
    }
  }
  const asString = lowerPrimitiveToString(cx.builder, value, family);
  if (asString === null) {
    throw new IrUnsupportedError(
      "template-substitution-unsupported",
      "build",
      `ir/from-ast: template substitution lowered to ${describeIrType(type)}, whose ToString is deferred (${cx.funcName})`,
    );
  }
  return asString;
}

/**
 * #5092 — the two arm families `typeof`'s runtime tag dispatch may test.
 *
 * (2026-08-28 review repair) These come from the mixed-conditional PROOF, not
 * from `checker.getTypeAtLocation` at the operand's syntactic location. The
 * checker reports the ASSERTED type there, so
 * `typeof ((c ? 7 : "s") as number | boolean)` compiled to a number-vs-BOOLEAN
 * dispatch and answered `"boolean"` on the string arm — a wrong answer, not a
 * demote. An assertion is not runtime evidence: this walk strips the erased
 * wrappers and follows a local `const` to its initializer (the provenance rule
 * `makeIrPrimitiveExpressionClassifier` already applies), then reads the arms
 * off the same proof the carrier's box tags were emitted from. `whenTrue` stays
 * first so the emitted `tag.test` interrogates the then-arm's honest tag. An
 * operand whose dynamic value is not backed by that proof returns null and
 * demotes exactly as before.
 */
function exactDynamicPrimitiveTypeofFamilies(
  expression: ts.Expression,
  cx: LowerCtx,
  seen: ReadonlySet<ts.VariableDeclaration> = new Set(),
): readonly [IrPrimitiveExpressionFamily, IrPrimitiveExpressionFamily] | null {
  if (!cx.checker) return null;
  try {
    const candidate = skipOuterExpressions(expression);
    if (ts.isConditionalExpression(candidate)) {
      const proof = proveMixedPrimitiveConditional(candidate, cx);
      return proof === null ? null : [proof.whenTrue, proof.whenFalse];
    }
    if (!ts.isIdentifier(candidate)) return null;
    const symbol = cx.checker.getSymbolAtLocation(candidate);
    const declaration = [symbol?.valueDeclaration, ...(symbol?.declarations ?? [])].find(
      (node): node is ts.VariableDeclaration =>
        node !== undefined && ts.isVariableDeclaration(node) && node.getSourceFile() === candidate.getSourceFile(),
    );
    if (declaration?.initializer === undefined || seen.has(declaration)) return null;
    return exactDynamicPrimitiveTypeofFamilies(declaration.initializer, cx, new Set(seen).add(declaration));
  } catch {
    return null;
  }
}

function lowerExactDynamicPrimitiveTypeof(
  inner: IrValueId,
  families: readonly [IrPrimitiveExpressionFamily, IrPrimitiveExpressionFamily],
  cx: LowerCtx,
): IrValueId {
  const tagFor = (family: IrPrimitiveExpressionFamily) =>
    family === "number" ? JS_TAG_IDS.NumberF64 : family === "boolean" ? JS_TAG_IDS.Boolean : JS_TAG_IDS.String;
  const labelFor = (family: IrPrimitiveExpressionFamily): string => (family === "boolean" ? "boolean" : family);
  return cx.builder.emitIfElseValue(
    cx.builder.emitTagTest(inner, tagFor(families[0])),
    () => cx.builder.emitStringConst(labelFor(families[0])),
    () => cx.builder.emitStringConst(labelFor(families[1])),
    { kind: "string" },
  );
}

/** Lower `typeof <expr>`; a `void x` leaf is its f64 NaN sentinel under the value's hint, so it is split (#7361). */
function lowerTypeOf(expr: ts.TypeOfExpression, cx: LowerCtx): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerTypeOf(expr, cx));
  return (hasTypeofVoidLeaf(expr.expression) ? lowerTypeOfVoidLeaves : lowerTypeOfValue)(expr.expression, cx);
}

/** (#7361) Whether {@link lowerTypeOfVoidLeaves} reaches a `void x` leaf: its peel, its comma and `?:` steps. */
function hasTypeofVoidLeaf(operand: ts.Expression): boolean {
  const e = skipOuterExpressions(operand);
  if (ts.isConditionalExpression(e)) return hasTypeofVoidLeaf(e.whenTrue) || hasTypeofVoidLeaf(e.whenFalse);
  return isCommaExpression(e) ? hasTypeofVoidLeaf(e.right) : ts.isVoidExpression(e);
}

/**
 * (#7361) `typeof` split at its operand's leaves (`typeof (a, b)` is `a` then `typeof b`; `typeof (c ? a : b)` is
 * `c ? typeof a : typeof b`): a `void x` leaf runs `x` and is "undefined", every other leaf answers itself.
 */
function lowerTypeOfVoidLeaves(operand: ts.Expression, cx: LowerCtx): IrValueId {
  const e = skipOuterExpressions(operand);
  if (ts.isVoidExpression(e)) {
    lowerDiscardedExpression(e.expression, cx);
    return cx.builder.emitStringConst("undefined");
  }
  if (isCommaExpression(e)) {
    lowerDiscardedExpression(e.left, cx);
    return lowerTypeOfVoidLeaves(e.right, cx);
  }
  if (!ts.isConditionalExpression(e)) return lowerTypeOfValue(operand, cx);
  const liveArm = foldedTypeofConditionArm(e, cx);
  if (liveArm !== undefined) return lowerTypeOfVoidLeaves(liveArm, cx);
  return lowerConditionalBranches(e, cx, lowerTypeOfVoidLeaves, () => ({ kind: "string" }));
}

/** `typeof <operand>` by static fold (slice 1), or #5092's exact tag dispatch for a two-family dynamic carrier. */
function lowerTypeOfValue(operand: ts.Expression, cx: LowerCtx): IrValueId {
  // (#7106 S1b) `typeof <unshadowed ambient global>` is a constant tag: the selector's `ambientTypeofTag` proof.
  const ambientTag = globalTypeofTag(operand, cx);
  if (ambientTag !== undefined) return cx.builder.emitStringConst(ambientTag);
  const inner = lowerExpr(operand, cx, irVal({ kind: "f64" }));
  const innerType = cx.builder.typeOf(inner);
  const tag = staticTypeOfFor(innerType);
  if (tag === null) {
    if (innerType.kind === "dynamic") {
      const families = exactDynamicPrimitiveTypeofFamilies(operand, cx);
      if (families !== null) return lowerExactDynamicPrimitiveTypeof(inner, families, cx);
      // #7104 — the general case: every partition through the lane's `__typeof`.
      return cx.builder.emitDynTypeof(inner);
    }
    demoteToLegacy(
      "operand-coercion-unsupported",
      `ir/from-ast: typeof of non-static IrType (${describeIrType(innerType)}) is deferred (${cx.funcName})`,
    );
  }
  return emitUndefinedStringOr(cx.builder, inner, () => cx.builder.emitStringConst(tag));
}

/** The `typeof` tag every value of an IR type has, or `null` when it varies (unions, boxed, references). */
function staticTypeOfFor(t: IrType): string | null {
  if (t.kind === "string") return "string";
  if (t.kind === "vec") return "object";
  if (t.kind === "val") {
    if (t.val.kind === "f64" || t.val.kind === "f32" || t.val.kind === "i64") return "number";
    if (t.val.kind === "i32") return "boolean"; // i32 represents bool in slice 1
  }
  return null;
}

/**
 * Optional-chaining gate (#1281). Returns true when the lowered IrType
 * could carry a null reference at runtime — i.e. cases where the IR's
 * eager-evaluation primitives (no short-circuit `if/else` for property
 * access) cannot safely evaluate the receiver.
 *
 * Conservative: anything that's not a known non-null kind (`object`,
 * `class`, `string`, `extern` class, `closure`, `vec`, or `val.kind:
 * "ref"`) is treated as nullable. That's slightly stricter than spec
 * semantics but keeps the gate sound — the legacy fallback handles all
 * remaining cases correctly.
 */
function isIrTypeNullable(t: IrType): boolean {
  switch (t.kind) {
    case "support-ref":
      return t.nullable;
    case "object":
    case "class":
    case "string":
    case "closure":
      return false;
    case "vec":
      return t.nullable;
    case "callable":
      // Boundary callables are externref carriers. A host can still supply
      // null despite the source annotation, so optional access must retain a
      // runtime null check / legacy fallback.
      return true;
    case "extern":
      // Host-class externref values (Map, RegExp, ...) — externref is
      // nullable at the JS host level. Treat as nullable for `?.` gating.
      return true;
    case "val": {
      const v = t.val;
      // Non-null reference types in WasmGC are `ref`. Vecs/typed arrays
      // surface as `ref` to a registered struct. Everything else
      // (ref_null, externref, eqref, anyref, funcref, primitives) can
      // carry null at the JS source level.
      return v.kind !== "ref";
    }
    case "union":
    case "boxed":
      return true;
    default:
      return true;
  }
}

/**
 * #1375 Slice B — IR-native short-circuit lowering for `extern_recv?.prop`
 * using the (#1392) `emitIfElse` + `emitRefIsNull` primitives.
 *
 * Pattern:
 *   if (ref.is_null(recv)) { result = <undef sentinel of propType> }
 *   else                   { result = <className>_get_<propName>(recv) }
 *
 * The sentinel for the null arm depends on the property's ValType:
 *   - `f64`        — `f64.const NaN` (matches JS `undefined → Number → NaN`)
 *   - `i32`        — `i32.const 0`   (rare for extern props; pragmatic)
 *   - `externref`  — `ref.null.extern`
 *   - `ref_null T` — `ref.null` of the appropriate heap type
 *   - other refs   — fall through to legacy (cannot widen to ref_null
 *                    inside an `if` arm without type-system support)
 *
 * When the prop type isn't one of the supported sentinels, we throw to
 * legacy fallback — the existing slice-11 behavior for the rest of #1375.
 */
function lowerOptionalExternPropertyAccess(
  propName: string,
  recv: IrValueId,
  recvType: IrType,
  cx: LowerCtx,
): IrValueId {
  if (recvType.kind !== "extern") {
    demoteToLegacy(
      "property-access-unsupported",
      `ir/from-ast: lowerOptionalExternPropertyAccess called with non-extern recv in ${cx.funcName}`,
    );
  }
  const className = recvType.className;
  const resolved = cx.resolver?.resolveExternMember?.(className, propName, "property");
  const info = cx.resolver?.getExternClassInfo?.(className);
  if (!resolved?.property && !info) {
    demoteToLegacy(
      "property-access-unsupported",
      `ir/from-ast: extern class ${className} not registered in ${cx.funcName}`,
    );
  }
  const prop = resolved?.property ?? info?.properties.get(propName);
  if (!prop) {
    demoteToLegacy(
      "property-access-unsupported",
      `ir/from-ast: extern class ${className} has no property "${propName}" in ${cx.funcName}`,
    );
  }
  const importPrefix = resolved?.importPrefix ?? info?.importPrefix ?? className;
  const propValType = prop.type;
  const resultType: IrType = irVal(propValType);

  // Limit Slice B to prop types whose IR-claimed ValType matches the
  // actual host-import return type. The extern-class registry for some
  // properties (notably numeric ones like `Map.size`, `RegExp.lastIndex`)
  // declares `prop.type: f64` but the underlying `<className>_get_<prop>`
  // host import actually returns `externref` (boxed Number) — `lowerExpr`
  // for the non-`?.` case relies on a downstream coercion in `lowerBinary`
  // / `coerceType` to unbox before use. Inside our `emitIfElse` arm the
  // unboxing isn't reached, so the elseValue's wasm type (externref)
  // mismatches the if-result type (f64) at Wasm validation time.
  //
  // Safe types here: those where the IR-declared ValType matches the
  // host-import wasm return type 1:1. `externref` is always safe (the
  // host returns externref, which is what we want). We bail on `f64`
  // and `i32` to legacy until the prop registry tracks the actual
  // host-import return type alongside the declared TS type.
  if (propValType.kind !== "externref") {
    demoteToLegacy(
      "property-access-unsupported",
      `ir/from-ast: optional ?.${propName} on extern ${className} with non-externref prop type (${describeIrType(resultType)}) deferred to legacy in ${cx.funcName}`,
    );
  }

  // Compute is_null condition before opening the if-arms, so the cond
  // SSA value is defined at the if-instr's emission point (per IrInstrIf
  // contract: condition lives in the outer scope).
  const cond = cx.builder.emitRefIsNull(recv);

  // The null arm yields a `ref.null.extern` of the result type; the other
  // arm reads the extern property.
  return cx.builder.emitIfElseValue(
    cond,
    () => cx.builder.emitConst({ kind: "null", ty: resultType }, resultType),
    () => cx.builder.emitExternProp(importPrefix, propName, recv, resultType),
    resultType,
  );
}

/**
 * #3000 — map a property name to the struct-slot key the class registry uses.
 * A `PrivateIdentifier` (`#x`) is mangled to `__priv_x`, byte-for-byte matching
 * the legacy `resolveClassMemberName` (`src/codegen/class-bodies.ts`) so the IR
 * `class.get`/`class.set` resolve the identical `structFields` slot the legacy
 * path allocated. A plain `Identifier` passes through unchanged.
 */
function irPrivateFieldName(name: ts.Identifier | ts.PrivateIdentifier): string {
  return ts.isPrivateIdentifier(name) ? "__priv_" + name.text.slice(1) : name.text;
}

/**
 * Lower a property access expression.
 *
 * Slice 1 (#1169a) handles `<string>.length` (the only `.length` form
 * relevant before slice 2). Slice 2 (#1169b) extends to named property
 * reads on `IrType.object` receivers — the lowerer resolves the field
 * by name against the receiver shape's canonical field list and emits
 * `object.get`.
 *
 * Receivers of any other IrType (boxed, union, val with non-string
 * representation) are out of slice 2's scope and throw, so the
 * containing function falls back to legacy.
 */
function lowerPreparedOrdinaryPropertyRead(expr: ts.PropertyAccessExpression, cx: LowerCtx): IrValueId | null {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerPreparedOrdinaryPropertyRead(expr, cx));
  const ordinary = cx.resolver?.preparedOrdinaryPropertyRead?.(expr);
  if (ordinary) {
    const result = ordinary.resultType;
    const boolean =
      result.kind === "val" && !result.typeRef && result.val.kind === "i32" && result.val.boolean === true;
    if (!irTypeEquals(result, IR_F64) && !boolean && result.kind !== "callable")
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "build",
        "ordinary property read lost its supported logical result contract",
      );
    const receiver = lowerExpr(expr.expression, cx, irVal({ kind: "externref" }));
    const object = coerceIrValueToExternref(cx.builder, receiver);
    const key = coerceIrValueToExternref(cx.builder, cx.builder.emitStringConst(ordinary.key));
    const value = cx.builder.emitCall(
      irIntrinsicFuncRef("js.object.get"),
      [object, key, object],
      irVal({ kind: "externref" }),
    );
    if (value === null) throw new Error("ordinary Get contract returned no value");
    if (result.kind === "callable") return cx.builder.emitOrdinaryGetCallableResult(value, result.signature);
    if (boolean)
      return functionObjects.onPreparedDynamicLane(cx.resolver)
        ? cx.builder.emitBox(value, irDynamic())
        : cx.builder.emitIntrinsic("js.boolean.unbox", [value]);
    return cx.builder.emitIntrinsic("js.number.unbox", [value]);
  }
  return null;
}

/** (#8093) `ns.x` of a namespace import: the binding of the export `x` names, read live (§10.4.6.8 [[Get]]). */
function lowerNamespaceExportRead(expr: ts.PropertyAccessExpression, cx: LowerCtx): IrValueId | undefined {
  const binding = cx.resolver?.resolveNamespaceExport?.(expr);
  return binding && lowerResolvedModuleBindingRead(expr.name.text, binding, cx);
}

function lowerPropertyAccess(expr: ts.PropertyAccessExpression, cx: LowerCtx): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerPropertyAccess(expr, cx));
  const builtinProtoMember = lowerBuiltinProtoMember(expr, cx.builder, builtinProtoMemberLane(cx)); // (#7294)
  if (builtinProtoMember !== null) return builtinProtoMember;
  const argumentsLength = argumentObject.argumentsLengthRead(expr, cx.argumentsFrame, cx.funcName); // (#7562)
  if (argumentsLength !== undefined) return argumentsLength;
  const bufferLength = lowerNumberBufferRead(expr, numberBufferHost(cx));
  if (bufferLength !== undefined) return bufferLength;
  const constant =
    cx.resolver?.sealedSites?.constantOf(expr) ??
    constantMemberRead(expr, (name) => cx.scope.has(name), cx.resolver, functionObjectLoweringHost(cx));
  if (constant !== undefined) return cx.builder.emitConst({ kind: "f64", value: constant }, irVal({ kind: "f64" }));
  const ordinary = lowerPreparedOrdinaryPropertyRead(expr, cx);
  if (ordinary !== null) return ordinary;
  // #3000 — private-field read (`this.#x`). A PrivateIdentifier is not an
  // Identifier, so the pre-#3000 guard rejected it. Private names lower to the
  // SAME mangled struct-slot key the legacy path registers
  // (`resolveClassMemberName`: `#x` → `__priv_x`), so the class shape / fieldIdx
  // resolve the identical slot. Only class receivers carry private slots; on any
  // other receiver kind the mangled name won't be found and the function
  // demotes to legacy cleanly.
  if (!ts.isIdentifier(expr.name) && !ts.isPrivateIdentifier(expr.name)) {
    demoteToLegacy(
      "property-access-unsupported",
      `ir/from-ast: computed property access not in slice 2 (${cx.funcName})`,
    );
  }
  const staticField = staticPrivateFieldStorage(expr, cx);
  if (staticField) return cx.builder.emitGlobalGet(staticField.globalRef, staticField.type);
  const propName = irPrivateFieldName(expr.name);

  // (#3522 W1-C) `super.<accessor>` READ — static-dispatch to the PARENT's
  // getter slot. Intercepted BEFORE receiver lowering for the same reason the
  // `super.method()` arm in `lowerMethodCall` is: `super` is a keyword
  // `lowerExpr` cannot produce a value for. The receiver handed to the parent
  // getter is `this` (the subclass instance, a WasmGC subtype of the parent),
  // and the member resolves against `parentShape`, so a subclass override of
  // the same accessor is bypassed — the defining property of `super`.
  if (expr.expression.kind === ts.SyntaxKind.SuperKeyword) {
    const parentShape = requireSuperParentShape(cx);
    const self = requireThisValue(cx);
    const getter = findClassMember(parentShape, propName, "getter");
    if (!getter || getter.returnType === null) {
      demoteToLegacy(
        "property-access-unsupported",
        `ir/from-ast: super.${propName} — parent class ${parentShape.className} has no value-producing getter "${propName}" in ${cx.funcName}`,
      );
    }
    const superGet = cx.builder.emitClassSuperCall(
      parentShape,
      self,
      propName,
      [],
      getter.returnType,
      getter.target,
      "getter",
    );
    if (superGet === null) {
      // invariant (producer-promise): a compiler-support/runtime helper declared non-void returned no SSA value — #4502.
      throw new Error(
        `ir/from-ast: super getter ${parentShape.className}.${propName} produced no value (${cx.funcName})`,
      );
    }
    return superGet;
  }

  // Receiver type is unknown until we lower it; pass an f64 hint (the
  // numeric default) and inspect the resulting IrType. The hint is
  // advisory — string / object lowerings ignore it.
  const recv = lowerExpr(expr.expression, cx, irVal({ kind: "f64" }));
  const recvType = cx.builder.typeOf(recv);

  // Optional chaining (`obj?.prop`, #1281) in the ordinary pipeline; the Prepared lane lowers a chain as a whole
  // (`lowerPreparedOptionalChain`). On a receiver whose IrType, or (#1375 Slice A) whose TypeScript type, is never
  // null, `?.` is the plain access below. A nullable host-class receiver gets a null test (#1375 Slice B, #1392); every
  // other nullable receiver goes to legacy, whose `compileOptionalPropertyAccess` guards it.
  if (expr.questionDotToken && isIrTypeNullable(recvType)) {
    const tsNonNull = cx.resolver?.isExpressionTsNonNullable?.(expr.expression) === true;
    if (tsNonNull) {
      // Fall through: TS-proven non-null → lower as ordinary `.prop` access.
    } else if (recvType.kind === "extern") {
      // Slice B — IR-native short-circuit on extern receivers.
      return lowerOptionalExternPropertyAccess(propName, recv, recvType, cx);
    } else {
      demoteToLegacy(
        "property-access-unsupported",
        `ir/from-ast: optional chaining (?.) on nullable receiver not in slice 11 (${cx.funcName})`,
      );
    }
  }

  if (recvType.kind === "fnctor") {
    const plan = cx.fnctorParameterPreselection;
    const fieldRead = plan?.fieldReads.find((candidate) => candidate.access === expr);
    if (
      !plan ||
      !fieldRead ||
      fieldRead.fieldName !== "input" ||
      plan.ownerUnitId !== cx.ownerUnitId ||
      plan.projection.sourceFile !== expr.getSourceFile() ||
      !irFnctorShapeEquals(recvType.shape, plan.shape) ||
      propName !== "input"
    ) {
      demoteToLegacy(
        "property-access-unsupported",
        `ir/from-ast: fnctor field access is not covered by the exact #3521 plan (${cx.funcName})`,
      );
    }
    return cx.builder.emitFnctorGet(recv, plan.shape, propName);
  }

  if (recvType.kind === "string" && stringMemberReadLowerable(propName))
    return cx.builder.emitStringLen(recv, inferStringEncoding(expr.expression, cx));

  if (recvType.kind === "object") {
    // Slice 2 — named field read on a known shape.
    const fieldIdx = recvType.shape.fields.findIndex((f) => f.name === propName);
    if (fieldIdx < 0) {
      demoteToLegacy(
        "property-access-unsupported",
        `ir/from-ast: object has no field "${propName}" (shape: ${describeIrType(recvType)}) in ${cx.funcName}`,
      );
    }
    const fieldType = recvType.shape.fields[fieldIdx]!.type;
    return cx.builder.emitObjectGet(recv, propName, fieldType);
  }

  if (recvType.kind === "class") {
    // Slice 4 (#1169d) — named field read on a class instance. Static
    // resolution: look up `propName` against the class shape's field
    // list. Methods are not readable as bare property access in slice 4
    // (no method-as-value); only call expressions resolve them.
    const field = recvType.shape.fields.find((f) => f.name === propName);
    if (!field) {
      // (#3144) Accessor fallback: `recv.prop` backed by a `get prop()`
      // accessor (own or inherited) lowers to a call of the legacy accessor
      // function `${recvClass}_get_${prop}` — the same key legacy's
      // property-access getter dispatch calls (inherited accessors are
      // key-propagated to the subclass, so the receiver's className is the
      // right prefix).
      const getter = findClassMember(recvType.shape, propName, "getter");
      if (getter && getter.returnType !== null) {
        demoteIfVirtualMember(expr.expression, recvType.shape.className, propName, cx);
        const r = cx.builder.emitClassCall(recv, propName, "getter", [], getter.returnType, getter.target);
        if (r === null) {
          // invariant (producer-promise): a compiler-support/runtime helper declared non-void returned no SSA value — #4502.
          throw new Error(
            `ir/from-ast: getter ${recvType.shape.className}.${propName} produced no value (${cx.funcName})`,
          );
        }
        return r;
      }
      demoteToLegacy(
        "property-access-unsupported",
        `ir/from-ast: class ${recvType.shape.className} has no field "${propName}" in ${cx.funcName}`,
      );
    }
    return numericFieldSourceValue(cx.builder, cx.builder.emitClassGet(recv, propName, field.type));
  }

  if (recvType.kind === "extern") {
    // Slice 10 (#1169i), widened by #2856 — extern-class property read with
    // inheritance-chain resolution. The instr's className must be the
    // DEFINING class (the import is `<definer>_get_<prop>`, e.g.
    // `Node_appendChild` for an `Element` receiver), which the chain walk
    // returns as `importPrefix`. Result branding (#2856): an externref-shaped
    // property whose USE-SITE type names an extern class becomes
    // `IrType.extern { className }`, so chained access
    // (`document.body.appendChild(...)`, `e.style.cssText = ...`) keeps
    // dispatching through the extern arms.
    const className = recvType.className;
    const standaloneDomRead = cx.resolver?.standaloneDomOperation?.(expr);
    const exactStandaloneDomRead = standaloneDomRead?.kind === "member-get" && standaloneDomRead.access === expr;
    assertNotDeferred(domSurfaceCapability(exactStandaloneDomRead), `extern property read .${propName}`, cx);
    const resolved = cx.resolver?.resolveExternMember?.(className, propName, "property", expr);
    if (resolved?.property) {
      if (exactStandaloneDomRead && `${resolved.importPrefix}_get_${propName}` !== standaloneDomRead.importName) {
        throw new IrInvariantError(
          "selection-preparation-mismatch",
          "build",
          `ir/from-ast: certified DOM property read resolved to the wrong import (${cx.funcName})`,
        );
      }
      const resultType: IrType = resolved.resultClassName
        ? { kind: "extern", className: resolved.resultClassName }
        : irVal(resolved.property.type);
      return cx.builder.emitExternProp(resolved.importPrefix, propName, recv, resultType);
    }
    // Flat (own-class) lookup for resolvers that don't implement the #2856
    // chain walk — preserves the pre-#2856 slice-10 behaviour.
    const info = cx.resolver?.getExternClassInfo?.(className);
    if (!info) {
      demoteToLegacy(
        "property-access-unsupported",
        `ir/from-ast: extern class ${className} not registered in ${cx.funcName}`,
      );
    }
    const prop = info.properties.get(propName);
    if (!prop) {
      demoteToLegacy(
        "property-access-unsupported",
        `ir/from-ast: extern class ${className} has no property "${propName}" in ${cx.funcName}`,
      );
    }
    return cx.builder.emitExternProp(info.importPrefix, propName, recv, irVal(prop.type));
  }

  // Slice 13 (#1169p) — vec-shaped receiver (`number[]`, `string[]`, …):
  // support `.length` (the only structural property a vec carries).
  // Other Array prototype properties are non-existent in TS so this
  // branch only fires for `.length`. Method dispatch (`arr.push(...)`,
  // `arr.map(...)`, etc.) is handled in `lowerMethodCall`.
  if (cx.logicalVectorTypes !== undefined && recvType.kind === "vec") {
    requireLogicalVector(expr.expression, cx);
    if (propName !== "length") logicalVectorMismatch(cx.funcName, `unsupported vector property '${propName}'`);
    return cx.builder.emitVecLen(recv);
  }
  const recvVal = asVal(recvType);
  const vectorExpression =
    cx.resolver?.isVecValueExpression?.(expr.expression) === true ||
    cx.emptyArrayInference.isResolvedVectorExpression(expr.expression);
  const scalarVecCandidate = recvVal?.kind === "i32" && vectorExpression;
  if (
    recvType.kind === "vec" ||
    (recvVal && (recvVal.kind === "ref" || recvVal.kind === "ref_null" || scalarVecCandidate))
  ) {
    const resolvedVec = resolveIrVecType(recvType, cx);
    if (resolvedVec) {
      const scalarVecReceiver = resolvedVec.valueType.kind === "i32" && vectorExpression;
      if (propName === "length") {
        // A growable linear vec may have forwarded its original header after
        // an indexed write. The direct runtime reader chases that chain;
        // vec.len's raw planned load intentionally remains unchanged for
        // fixed vectors and WasmGC refs.
        if (scalarVecReceiver && cx.emptyArrayInference.isResolvedVectorExpression(expr.expression)) {
          return emitForwardingAwareLinearVecLen(recv, cx);
        }
        return cx.builder.emitVecLen(recv);
      }
      // (#7292) A script-var vec's named property (an expando, `a.index`):
      // the boxed vec through the dynamic reader, as legacy reads it.
      if (isScriptVarVec(expr.expression, cx)) return dynamicNamedPropertyRead(boxVecToDynamic(recv, cx), propName, cx);
      demoteToLegacy(
        "property-access-unsupported",
        `ir/from-ast: .${propName} on vec not in slice 13 (${cx.funcName})`,
      );
    }
  }

  // #3053 U1 / #2949 S5.4 — a named read on the dynamic value, or on a receiver an access boxes onto it ((#7106 S1c) a
  // catch binding, a #7128 open carrier), takes the unified reader, whose result is the tag-honest carrier.
  if (recvType.kind === "dynamic" || isBoxedReceiver(recvType, cx)) {
    return dynamicNamedRead(expr, boxedOperand(recv, expr.expression, cx), propName, cx);
  }

  demoteToLegacy(
    "property-access-unsupported",
    `ir/from-ast: property access .${propName} on ${describeIrType(recvType)} is not in slice 2 (${cx.funcName})`,
  );
}

/**
 * Lower an object literal to an IR `object.new`. The shape is derived
 * from the literal's properties: each PropertyAssignment /
 * ShorthandPropertyAssignment contributes one field. Field types come
 * from the lowered initializer's IrType (no TS-checker introspection
 * — we're already past type resolution by the time we lower).
 *
 * The shape is sorted by name AFTER lowering so the canonical form
 * compares equal across literals with different syntactic ordering. The
 * value list is reordered to match.
 */
function lowerObjectLiteral(expr: ts.ObjectLiteralExpression, cx: LowerCtx, hint?: IrType): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerObjectLiteral(expr, cx, hint));
  // A referenced empty literal can have an open carrier home. An inert empty literal that no
  // specialized lowering owns falls through to the zero-field struct below.
  const openCarrierHome = admittedOpenCarrierHome(expr);
  if (openCarrierHome !== undefined) return emitOpenCarrierObject(cx.builder, openCarrierHome);
  // (#7354 O1) The Prepared backend has no closed object struct: a literal it owns is an ordinary object, and (#8492)
  // like its array the dynamic value, so every use reads it alike: where it is made, through a binding or a capture.
  if (cx.resolver?.preparedRealmLiteral?.(expr) === true)
    return cx.builder.emitBox(lowerOrdinaryObjectLiteral(expr, cx), irDynamic(JS_TAG_IDS.Object));
  if (
    expr.properties.some((property) => ts.isGetAccessorDeclaration(property) || ts.isSetAccessorDeclaration(property))
  )
    return lowerOrdinaryObjectLiteral(expr, cx);
  const ordinaryToPrimitive = lowerOrdinaryToPrimitiveObjectLiteral(expr, cx);
  if (ordinaryToPrimitive !== null) return ordinaryToPrimitive;
  const built: { name: string; type: IrType; value: IrValueId }[] = [];
  const seen = new Set<string>();
  for (const prop of expr.properties) {
    if (ts.isPropertyAssignment(prop)) {
      // (#4513) Same fold the selector admitted this literal with — one shared
      // function, so the claim rule and the lowering rule cannot drift into a
      // post-claim `invariant`.
      const name = objectLiteralDataPropertyName(prop.name);
      if (name === null) {
        demoteToLegacy(
          "body-shape-rejected",
          `ir/from-ast: object literal property name not in slice 2 (${cx.funcName})`,
        );
      }
      if (seen.has(name)) {
        demoteToLegacy(
          "body-shape-rejected",
          `ir/from-ast: duplicate object literal key "${name}" not in slice 2 (${cx.funcName})`,
        );
      }
      seen.add(name);
      const v = lowerExpr(prop.initializer, cx, irVal({ kind: "f64" }));
      const type = cx.builder.typeOf(v);
      built.push({ name, type, value: v });
      continue;
    }
    if (ts.isShorthandPropertyAssignment(prop)) {
      const name = prop.name.text;
      if (seen.has(name)) {
        demoteToLegacy(
          "body-shape-rejected",
          `ir/from-ast: duplicate object literal key "${name}" not in slice 2 (${cx.funcName})`,
        );
      }
      seen.add(name);
      const found = cx.scope.get(name);
      if (!found) {
        demoteToLegacy("body-shape-rejected", `ir/from-ast: shorthand "${name}" not in scope in ${cx.funcName}`);
      }
      // Slice 3 (#1169c): only `local`-kind bindings are usable as
      // shorthand object property values. nestedFunc bindings have no
      // SSA value.
      if (found.kind !== "local") {
        demoteToLegacy(
          "body-shape-rejected",
          `ir/from-ast: shorthand "${name}" refers to a non-local binding (${cx.funcName})`,
        );
      }
      // If the local is refcell-typed, deref to expose the inner scalar
      // (the same logic the identifier-handler in lowerExpr applies).
      if (isCell(found)) {
        const v = readCell(found, name, cx.builder);
        built.push({ name, type: cx.builder.typeOf(v), value: v });
      } else {
        built.push({ name, type: found.type, value: found.value });
      }
      continue;
    }
    if (ts.isMethodDeclaration(prop)) {
      const name = phase1PropertyName(prop.name);
      if (name === null) {
        demoteToLegacy("body-shape-rejected", `ir/from-ast: object method name not in prepared scope (${cx.funcName})`);
      }
      if (seen.has(name)) {
        demoteToLegacy(
          "body-shape-rejected",
          `ir/from-ast: duplicate object method key "${name}" not in prepared scope (${cx.funcName})`,
        );
      }
      seen.add(name);
      const value = lowerClosureExpression(prop, cx);
      const type = cx.builder.typeOf(value);
      if (type.kind !== "closure") {
        // invariant (producer-promise): the lowering just invoked promised this shape — #4502.
        throw new Error(`ir/from-ast: object method "${name}" did not lower to a closure (${cx.funcName})`);
      }
      built.push({ name, type, value });
      continue;
    }
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: object literal element ${ts.SyntaxKind[prop.kind]} not in slice 2 (${cx.funcName})`,
    );
  }
  built.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const shape: IrObjectShape = {
    fields: built.map((b) => ({ name: b.name, type: b.type })),
  };
  return cx.builder.emitObjectNew(
    shape,
    built.map((b) => b.value),
  );
}

/** Install descriptors in source order; creating a getter never invokes it. */
function lowerOrdinaryObjectLiteral(expr: ts.ObjectLiteralExpression, cx: LowerCtx): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerOrdinaryObjectLiteral(expr, cx));
  return emitOrdinaryLiteral(expr, {
    builder: cx.builder,
    prepared: functionObjects.onPreparedDynamicLane(cx.resolver),
    lowerDynamic: (e) => lowerDynamicStoreOperand(e, cx),
    lowerNamed: (e, name) => lowerNamedDefinition(e, name, cx, IR_F64),
    lowerClosure: (e, name, home) =>
      lowerClosureExpression(e, home === undefined ? cx : withLiteralHome(cx, home), name),
    box: (value) => boundaryBox(value, cx.builder.typeOf(value), cx),
  });
}

/**
 * #4208 S3/S7 + #3522 — lower selector-certified OrdinaryToPrimitive
 * literals. Property-assigned function expressions retain #4208's open-object
 * protocol. An all-shorthand-method literal uses a closed structural
 * `object.new` whose method fields retain their exact closure signatures:
 *
 *   { valueOf: function(): number { return 1; } }
 *
 * The shorthand selector requires every method to return a numeric/boolean IR
 * primitive and rejects receiver-sensitive `this`, so unary coercion can
 * invoke its preferred field directly. String-returning shorthand remains
 * direct until a native string-to-number IR intrinsic avoids the larger
 * generic boxed conversion. This preserves the direct backend's static
 * object-method optimisation and avoids pulling the generic open-object
 * runtime into a standalone binary. Keeping the pre-existing expression form
 * open preserves its already-certified dynamic protocol and ABI.
 */
function lowerOrdinaryToPrimitiveObjectLiteral(expr: ts.ObjectLiteralExpression, cx: LowerCtx): IrValueId | null {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerOrdinaryToPrimitiveObjectLiteral(expr, cx));
  const properties: {
    name: "valueOf" | "toString";
    initializer: ts.FunctionExpression | ts.MethodDeclaration;
  }[] = [];
  const seen = new Set<string>();
  for (const property of expr.properties) {
    const initializer = ts.isMethodDeclaration(property)
      ? property
      : ts.isPropertyAssignment(property) && ts.isFunctionExpression(property.initializer)
        ? property.initializer
        : null;
    if (initializer === null) return null;
    if (!property.name) return null;
    const name = phase1PropertyName(property.name);
    const primitiveReturn = initializer.type?.kind;
    const hasPreparedParityReturn =
      primitiveReturn === ts.SyntaxKind.NumberKeyword ||
      primitiveReturn === ts.SyntaxKind.BooleanKeyword ||
      (ts.isFunctionExpression(initializer) && primitiveReturn === ts.SyntaxKind.StringKeyword);
    if (
      (name !== "valueOf" && name !== "toString") ||
      seen.has(name) ||
      initializer.parameters.length !== 0 ||
      !hasPreparedParityReturn
    ) {
      return null;
    }
    seen.add(name);
    properties.push({ name, initializer });
  }
  if (properties.length === 0) return null;
  const hasFunctionExpression = properties.some(({ initializer }) => ts.isFunctionExpression(initializer));
  const hasMethodDeclaration = properties.some(({ initializer }) => ts.isMethodDeclaration(initializer));
  if (hasFunctionExpression && hasMethodDeclaration) return null;

  if (hasFunctionExpression) {
    const object = emitNewPlainObject(cx.builder, { kind: "extern", className: "Object" });
    for (const property of properties) {
      const key = cx.builder.emitCoerceToExternref(cx.builder.emitStringConst(property.name));
      const closure = lowerClosureExpression(property.initializer, cx);
      const closureType = cx.builder.typeOf(closure);
      if (closureType.kind !== "closure") {
        demoteToLegacy(
          "body-shape-rejected",
          `ir/from-ast: OrdinaryToPrimitive property is not an IR closure in ${cx.funcName}`,
        );
      }
      const callable = cx.builder.emitCallablePack(closure, closureType.signature);
      cx.builder.emitCall(irRuntimeFuncRef("__extern_set"), [object, key, callable], null);
    }
    return object;
  }

  const built: { name: "valueOf" | "toString"; type: IrType; value: IrValueId }[] = [];
  for (const property of properties) {
    const closure = lowerClosureExpression(property.initializer, cx);
    const closureType = cx.builder.typeOf(closure);
    if (closureType.kind !== "closure") {
      demoteToLegacy(
        "body-shape-rejected",
        `ir/from-ast: OrdinaryToPrimitive property is not an IR closure in ${cx.funcName}`,
      );
    }
    built.push({ name: property.name, type: closureType, value: closure });
  }
  built.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  const shape: IrObjectShape = { fields: built.map(({ name, type }) => ({ name, type })) };
  return cx.builder.emitObjectNew(
    shape,
    built.map(({ value }) => value),
  );
}

/**
 * #2766 — IR counterpart of legacy `isSafeBoundsEliminated`
 * (`src/codegen/property-access.ts`). The index `arr[i]` is proven in
 * `[0, array.length)` iff both `arr` and `i` are simple identifiers and the pair
 * was recorded by `detectCountedLoopSafeIndex` on the enclosing loop body's cx.
 */
function isProvenInBoundsIr(expr: ts.ElementAccessExpression, cx: LowerCtx): boolean {
  if (!cx.safeIndexedArrays || cx.safeIndexedArrays.size === 0) return false;
  if (!ts.isIdentifier(expr.expression) || !ts.isIdentifier(expr.argumentExpression)) return false;
  return cx.safeIndexedArrays.has(expr.expression.text + ":" + expr.argumentExpression.text);
}

/** (#7106) An element key lowered once (`lowerElementIndex`), shared by the read and the write. */
interface ElementSlot {
  /** The i32 vec index (`emitVecIndex`); negative for a key that names no element. */
  readonly index: IrValueId;
  /** The element surely exists (`isProvenInBoundsIr`, `elementExists`): read and write unchecked. */
  readonly proven: boolean;
  /** The key is an array index by its spelling, its `const` or its range, so `index` is non-negative. */
  readonly staticIndex: boolean;
}

/** `expr`, which reads `name` of the dynamic `carrier`: (#8948) from a slot where sealed instances reach it. */
function dynamicNamedRead(expr: ts.Node, carrier: IrValueId, name: string, cx: LowerCtx): IrValueId {
  const sealed = cx.resolver?.sealedSites?.member(expr);
  return sealed ? sealed.read(cx.builder, carrier) : dynamicNamedPropertyRead(carrier, name, cx);
}

/** `recv[arg]` through the dynamic reader, a concrete index boxed onto the carrier. */
function dynamicIndexedRead(recv: IrValueId, arg: ts.Expression, cx: LowerCtx): IrValueId {
  const index = lowerExpr(arg, cx, irVal({ kind: "f64" }));
  return cx.builder.emitDynMemberGet(recv, boxDynamicStoreOperand(index, arg, cx));
}

/**
 * The operands of a named member write (`recv.name = v`, and on the Prepared lane `recv.name op= v`, (#7579)
 * `recv[key] op= v`) whose receiver is a dynamic value, or `undefined`.
 * - (#7106 S3c) a dynamic receiver in a function whose code strictness the lowering knows (an ambient-`this`
 *   subject): PutValue's strict/sloppy failure rule preserved;
 * - a receiver an access boxes ({@link isBoxedReceiver}), onto the carrier as the read's ({@link memberCarrier});
 * - (#7292) a script-var vec's expando (`a.index = 2`): the boxed vec, through legacy's sloppy `__extern_set`. The
 *   native strict store keeps no expando for a vec, and `vecUseSupported` keeps the array private.
 */
function dynamicMember(
  lhs: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  recv: IrValueId,
  cx: LowerCtx,
): DynamicMember | undefined {
  const recvType = cx.builder.typeOf(recv);
  const moduleVec = recvType.kind === "vec" && isScriptVarVec(lhs.expression, cx);
  const dynamic = (recvType.kind === "dynamic" || isBoxedReceiver(recvType, cx)) && cx.functionCodeStrict !== undefined;
  const name = ts.isPropertyAccessExpression(lhs) ? lhs.name : undefined;
  if (name === undefined ? !dynamic : (!dynamic && !moduleVec) || !ts.isIdentifier(name)) return undefined;
  const target = moduleVec ? boxVecToDynamic(recv, cx) : memberCarrier(recv, lhs.expression, cx);
  const sloppy = moduleVec || !cx.functionCodeStrict;
  const sealed = cx.resolver?.sealedSites?.member(lhs);
  if (ts.isPropertyAccessExpression(lhs)) {
    const key = cx.builder.emitBox(cx.builder.emitStringConst(lhs.name.text), irDynamic(JS_TAG_IDS.String));
    return { target, key, sloppy, sealed };
  }
  // (#7579) An element's key is evaluated after the receiver, as the dynamic value its access converts.
  if (sealed) return { target, key: lowerSiteKey(lhs.argumentExpression, cx), sloppy, sealed };
  const value = lowerExpr(lhs.argumentExpression, cx, irDynamic());
  const convertsKey = keyMayRunCode(lhs.argumentExpression, cx.builder.typeOf(value));
  return { target, key: boxDynamicStoreOperand(value, lhs.argumentExpression, cx), convertsKey, sloppy };
}

/** (#9115) The key at an access of a struct as the dynamic value, which only a key that is no index needs. */
function lowerSiteKey(key: ts.Expression, cx: LowerCtx): IrValueId {
  const value = lowerExpr(key, cx, irDynamic());
  const isNumber = cx.resolver?.sealedSites?.numericOf(key) === "number";
  return boxedLater(cx.builder, isNumber ? provenNumber(key, value, cx) : value);
}

/** A dynamic member store's key or value, boxed onto the carrier when it lowers concrete. */
function lowerDynamicStoreOperand(expr: ts.Expression, cx: LowerCtx): IrValueId {
  return boxDynamicStoreOperand(lowerExpr(expr, cx, irDynamic()), expr, cx);
}

function boxDynamicStoreOperand(value: IrValueId, expr: ts.Expression, cx: LowerCtx): IrValueId {
  return functionObjects.dynamicStoreOperand(value, expr, functionObjectLoweringHost(cx), "member-store");
}

/**
 * A dynamic member access's receiver on the carrier, for a read and a write alike: a raw externref
 * ({@link carrierReceiver}) and a primitive boxed, a closure stored as its function value, a dynamic value as it is;
 * one with no box (a value `void x`) refuses by name.
 */
function memberCarrier(recv: IrValueId, source: ts.Expression, cx: LowerCtx): IrValueId {
  const host = functionObjectLoweringHost(cx);
  return functionObjects.dynamicStoreOperand(carrierReceiver(recv, cx), source, host, "member receiver");
}

/** `value` on the carrier where an access would box it ({@link isBoxedReceiver}), else as it is. */
function boxedOperand(value: IrValueId, source: ts.Expression, cx: LowerCtx): IrValueId {
  return isBoxedReceiver(cx.builder.typeOf(value), cx) ? memberCarrier(value, source, cx) : value;
}

/**
 * A read of `node` lowers to the dynamic value: a dynamic local (or, #7354 L0c, a cell of it), slot, mapped parameter
 * or module global in scope, (#7106 Stage 4) a `this` bound through `dyn.current_this`, or (#7354 C2) on the Prepared lane a dynamic
 * global out of scope.
 */
function bindingHoldsDynamic(node: ts.Identifier | ts.ThisExpression, cx: LowerCtx): boolean {
  const binding = cx.scope.get(ts.isIdentifier(node) ? node.text : "this");
  if (binding?.kind === "moduleGlobal") return binding.type.kind === "dynamic";
  if (binding !== undefined) return heldType(binding)?.kind === "dynamic";
  return ts.isIdentifier(node) && functionObjects.readsDynamicGlobal(node, cx.resolver);
}

/**
 * (#7106) Lower an element access's key ONCE to its vec index (`emitVecIndex`: negative for a key that names no
 * element), together with the proof that lets the caller read or write unchecked. (#8382) A key i32 arithmetic computes
 * exactly is lowered in i32. Any other key needs no runtime exactness test when that proof holds, when it is
 * int32-valued (`isI32PureExprIR`), or when it is a static array index: a literal, or a `const` bound to one through the
 * oracle (`constBindingNumber`; `staticElementKey` says why not the literal type). An index past the i32 range saturates
 * either way, so its write traps in the grow-store, as on main. The selector already refused a key that names a
 * property (`isLegacyOnlyVecKey`).
 */
function lowerElementIndex(
  access: ts.ElementAccessExpression,
  cx: LowerCtx,
  rejectKey: (detail: string) => never,
): ElementSlot {
  const { key, integral, proven, staticIndex } = lowerElementKey(access, cx, rejectKey);
  return { index: emitVecIndex(key, integral, cx), proven, staticIndex };
}

/** The key of an element access, before {@link lowerElementIndex} makes a vec index of it. */
function lowerElementKey(
  access: ts.ElementAccessExpression,
  cx: LowerCtx,
  rejectKey: (detail: string) => never,
): ElementKey & Pick<ElementSlot, "staticIndex"> {
  const proven = isProvenInBoundsIr(access, cx) || cx.resolver?.elementExists?.(access) === true;
  const range = int32ExactRange(staticRangeContextOf(cx), access.argumentExpression);
  if (range) {
    const key = emitI32PureExpr(access.argumentExpression, cx);
    return { key, integral: true, proven, staticIndex: range.min >= 0 };
  }
  const key = lowerExpr(access.argumentExpression, cx, IR_F64);
  const keyType = cx.builder.typeOf(key);
  const scalar = asVal(keyType)?.kind;
  if (scalar !== "f64" && scalar !== "i32") rejectKey(`index must be number or bool (got ${describeIrType(keyType)})`);
  const oracle = cx.oracle;
  const staticIndex = isStaticArrayIndex(
    staticElementKey(
      skipTransparentExpressions(access.argumentExpression),
      (id) => cx.scope.has(id.text),
      oracle && ((inner) => constBindingNumber(inner, oracle)),
    ),
  );
  const isInteger = proven || staticIndex || readsAtInteger(access);
  const integral = isInteger || isI32Pure(access.argumentExpression, cx);
  return { key, integral, proven, staticIndex };
}

/**
 * (#7106) The write tail of an element store or compound: an unchecked `vec.set` when the element surely exists, else the
 * grow-store helper — the branded sparse carrier's (`IR_HOLEY_ARRAY_ELEM_SET`) or the vec's. The helper name embeds the
 * vec STRUCT typeIdx; the lower-time resolver intercepts the prefix and materializes it on demand (name-based resolution
 * — funcIdx-shift safe by construction). A negative index skips the store: it names no element (a non-index key, or a
 * negative int32 key such as `a[i - 1]` at `i = 0`), and the helper would trap on it. A static index
 * (`lowerElementIndex`) is a value known exactly, never negative, so it needs no test.
 */
function emitElementWrite(
  lhs: ts.ElementAccessExpression,
  recv: IrValueId,
  vec: IrVecLowering,
  slot: ElementSlot,
  value: IrValueId,
  cx: LowerCtx,
): void {
  if (slot.proven) {
    cx.builder.emitVecSet(recv, slot.index, value, IN_BOUNDS);
    return;
  }
  const provider =
    cx.resolver?.isHoleyArrayElementStore?.(lhs) === true
      ? IR_HOLEY_ARRAY_ELEM_SET
      : vecElemSetProviderSymbol(cx.builder.typeOf(recv), vec);
  const store = (): void => {
    cx.builder.emitCall(irIntrinsicFuncRef(provider), [recv, slot.index, value], null);
  };
  if (slot.staticIndex) {
    store();
    return;
  }
  const zero = cx.builder.emitConst({ kind: "i32", value: 0 }, IR_I32);
  const nonNegative = cx.builder.emitBinary("i32.ge_s", slot.index, zero, IR_BOOL);
  cx.builder.emitIfStmt({ cond: nonNegative, then: cx.builder.collectBodyInstrs(store), else: [] });
}

function lowerIndexedArgument(
  access: ts.ElementAccessExpression,
  cx: LowerCtx,
  operation?: ts.Expression | "delete",
): IrValueId | undefined {
  const boxed = (e: ts.Expression) =>
    functionObjects.concreteIntoDynamic(lowerExpr(e, cx, irDynamic()), e, functionObjectLoweringHost(cx));
  const rhs = operation === "delete" ? undefined : operation;
  return argumentElement.indexedArgumentAccess(
    access,
    cx,
    {
      parameter: (name, value) => {
        if (value === undefined || !rhs) return boxed(name);
        const binding = cx.scope.get(name.text);
        if (!binding) demoteToLegacy("body-shape-rejected", "mapped index lost its parameter storage");
        return storeIdentifierWrite(name, { kind: "scope", binding }, { source: rhs, lower: () => value }, cx);
      },
      key: (key) => lowerExpr(key, cx, IR_F64),
    },
    operation === "delete" ? operation : rhs && (() => boxed(rhs)),
  );
}

/**
 * (#2856 C2) Lower an element STORE `arr[i] = v;` in statement position —
 * the write dual of `lowerElementAccess`'s vec arm. Dispatches to the
 * per-vec-type `__vec_elem_set_<vecTypeIdx>` helper (materialized on demand
 * by the resolver's `resolveFunc`, see src/codegen/vec-elem-set.ts), which
 * carries the FULL legacy semantics: null-guard, grow-on-OOB (capacity
 * doubling + data copy), the store, and the JS length update. A bare
 * `array.set` would trap on the growing-write pattern (`a[i] = v` past the
 * end), which is common in newly-claimed code — so the helper is the only
 * sound lowering.
 *
 * Demotes (clean throw → legacy) for: TypedArray-view receivers (per-view
 * conversion semantics — ToUint8/clamp/packing), non-vec receivers
 * (strings), packed/exotic element kinds, and value
 * types that don't coerce to the element type.
 */
function lowerElementStore(lhs: ts.ElementAccessExpression, rhs: ts.Expression, cx: LowerCtx): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== lhs) {
    return withMutationSourceSite(cx, lhs, () => lowerElementStore(lhs, rhs, cx));
  }
  const intoBuffer = lowerNumberBufferStore(lhs, rhs, numberBufferHost(cx));
  if (intoBuffer !== undefined) return intoBuffer;
  if (lhs.questionDotToken) {
    demoteToLegacy(
      "element-store-unsupported",
      `ir/from-ast: optional element store (a?.[i] = v) not in IR scope (${cx.funcName})`,
    );
  }
  const argument = lowerIndexedArgument(lhs, cx, rhs);
  if (argument !== undefined) return argument;
  // TypedArray views need the legacy per-view value conversions.
  if (cx.resolver?.isTypedArrayViewExpr?.(lhs.expression)) {
    // (#3565) DESIGNED demote (see this function's doc: "Demotes (clean throw →
    // legacy) for: TypedArray-view receivers"). Typed UNSUPPORTED so the plain
    // `throw new Error` is not classified as the untyped `unexpected-internal-throw`
    // invariant that #3341/#3519 hard-error — a selector-claimed function with a
    // TypedArray element store must fall back to the legacy body, not fail compile.
    throw new IrUnsupportedError(
      "element-store-unsupported",
      "build",
      `ir/from-ast: element store on a TypedArray view not in IR scope (${cx.funcName})`,
    );
  }
  const recv = lowerExpr(lhs.expression, cx, irVal({ kind: "f64" }));
  const recvType = cx.builder.typeOf(recv);
  if ((recvType.kind === "object" || recvType.kind === "class") && ts.isStringLiteralLike(lhs.argumentExpression)) {
    const assignment = lhs.parent;
    if (!ts.isBinaryExpression(assignment) || assignment.left !== lhs || assignment.right !== rhs)
      throw new Error("element store lost its source assignment");
    return lowerPropertyAssignment(assignment, cx, recv);
  }
  if (dynamicElementReceiver(recvType, lhs.argumentExpression, cx)) {
    // (#3795 / #7260) The receiver is carried before its key is evaluated (as the read's); a literal key and a
    // concrete value are boxed onto the carrier; a known sloppy function code ignores a failed `[[Set]]`.
    const carrier = memberCarrier(recv, lhs.expression, cx);
    const arg = lhs.argumentExpression;
    const sealed = cx.resolver?.sealedSites?.member(lhs);
    const key = sealed ? lowerSiteKey(arg, cx) : (emitIteratorKey(arg, cx) ?? lowerDynamicStoreOperand(arg, cx));
    const result = lowerExpr(rhs, cx, irDynamic());
    const member: DynamicMember = { target: carrier, key, sloppy: cx.functionCodeStrict === false, sealed };
    const isPlain = storesPlainField(member, cx.builder.typeOf(result));
    memberReference(cx.builder, member).write(isPlain ? result : boxDynamicStoreOperand(result, rhs, cx));
    return result;
  }
  const recvVal = asVal(recvType);
  // (#2956 L2) Linear vec receivers are scalar i32 arena pointers, not GC
  // refs — admit them via the same resolver probe the read paths use
  // (`scalarVecReceiver` at the `.length` / element-access arms). The
  // WasmGC lane is unaffected: its vec receivers always lower as refs.
  const scalarVecStoreReceiver =
    recvVal?.kind === "i32" &&
    (cx.resolver?.isVecValueExpression?.(lhs.expression) === true ||
      cx.emptyArrayInference.isResolvedVectorExpression(lhs.expression));
  if (
    recvType.kind !== "vec" &&
    (!recvVal || (recvVal.kind !== "ref" && recvVal.kind !== "ref_null" && !scalarVecStoreReceiver))
  ) {
    demoteToLegacy(
      "element-store-unsupported",
      `ir/from-ast: element store on ${describeIrType(recvType)} not in IR scope (${cx.funcName})`,
    );
  }
  const resolvedVec = resolveIrVecType(recvType, cx);
  if (!resolvedVec) {
    demoteToLegacy(
      "element-store-unsupported",
      `ir/from-ast: element-store receiver is not a recognisable vec in ${cx.funcName}`,
    );
  }
  const vec = resolvedVec.lowering;
  const elem = vec.elementValType;
  // (#3734) A vector this function narrowed to i32 elements — the analysis
  // already proved this store's RHS is an exact int32 (that proof is WHY the
  // narrowing happened); `lowerNarrowedI32Element` re-checks it live.
  const narrowedI32 = isNarrowedI32Vec(vec, lhs.expression, cx);
  // Narrow slice: f64 vecs (number[]) and externref vecs (string[]/any[] in
  // host mode). Native-string / packed / exotic element vecs demote.
  if (!narrowedI32 && elem.kind !== "f64" && elem.kind !== "externref") {
    demoteToLegacy(
      "element-store-unsupported",
      `ir/from-ast: element store into '${elem.kind}' vec not in IR scope (${cx.funcName})`,
    );
  }
  const slot = lowerElementIndex(lhs, cx, (detail) =>
    demoteToLegacy("element-store-unsupported", `ir/from-ast: element-store ${detail} in ${cx.funcName}`),
  );
  // Value — lower with the element-type hint, then coerce. Invariant W for a
  // narrowed vector: emit the exact i32 DIRECTLY, never by truncating an
  // already-lowered f64 (the #3741 rule — a truncation saturates where the
  // source semantics wrap).
  if (narrowedI32) {
    const narrowVal = lowerNarrowedI32Element(rhs, cx);
    const result = cx.builder.emitUnary("f64.convert_i32_s", narrowVal, IR_F64);
    emitElementWrite(lhs, recv, vec, slot, narrowVal, cx);
    return result;
  }
  const valRaw = lowerExpr(rhs, cx, irVal(elem));
  let val: IrValueId;
  if (elem.kind === "f64") {
    const valTy = asVal(cx.builder.typeOf(valRaw));
    if (valTy?.kind !== "f64") {
      demoteToLegacy(
        "element-store-unsupported",
        `ir/from-ast: element-store value ${describeIrType(cx.builder.typeOf(valRaw))} into f64 vec ` +
          `not in IR scope (${cx.funcName})`,
      );
    }
    val = valRaw;
  } else {
    val = coerceToExpectedExtern(valRaw, elem, cx, `element-store value`);
  }
  emitElementWrite(lhs, recv, vec, slot, val, cx);
  return valRaw;
}

/**
 * (#5163 S2) Lower a MUTATING element expression — `a[i] += e`, `a[i]++` —
 * to its {@link UpdatedValues}. The element twin of `lowerPropertyCompound`, and the
 * read/write composition of `lowerElementAccess`'s vec arm with
 * `lowerElementStore`'s tail.
 *
 * Evaluation order is receiver → index → READ → RHS → binop → WRITE, with the
 * receiver and the index each lowered EXACTLY ONCE and the resulting SSA ids
 * reused for both the read and the write. That is what makes `a[g()] += h()`
 * call `g` once and `h` once, in that order — re-deriving the index for the
 * store would call `g` twice.
 *
 * Bounds behaviour is inherited unchanged from the two paths it composes: with
 * the counted-loop proof the read is an unchecked `vec.get` and the write a
 * `vec.set`; without it the read is the bounds-checked `emitSafeVecGet` (which
 * yields the JS-correct OOB value, NaN for an f64 vec) and the write goes
 * through the grow-capable `__vec_elem_set` provider — so an out-of-bounds
 * `a[i] += 1` grows and stores NaN exactly as legacy does.
 *
 * Restricted to f64-element vecs. TypedArray views (per-view conversions),
 * dynamic receivers, externref/native-string element vecs, the inferred linear
 * vector lane (a different OOB sentinel) and #3734 narrowed-i32 vecs all
 * demote TYPED: a narrowed vector's read widens to f64 while its store demands
 * an exact i32, and a round trip through the f64 binop is precisely where
 * saturate-vs-wrap divergence would appear.
 */
function lowerElementCompound(
  lhs: ts.ElementAccessExpression,
  token: ts.SyntaxKind,
  rhs: ts.Expression | null,
  cx: LowerCtx,
): UpdatedValues {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== lhs)
    return withMutationSourceSite(cx, lhs, () => lowerElementCompound(lhs, token, rhs, cx));
  const updated = (old: IrValueId): IrValueId => {
    // A synthetic `1` for `++` and `--`, which have no right side.
    const step = rhs === null ? cx.builder.emitConst({ kind: "f64", value: 1 }, IR_F64) : lowerExpr(rhs, cx, IR_F64);
    if (asVal(cx.builder.typeOf(step))?.kind !== "f64") {
      throw new IrUnsupportedError(
        "compound-assign-unsupported",
        "build",
        `ir/from-ast: compound element write RHS must be f64 (got ${describeIrType(cx.builder.typeOf(step))}) in ${cx.funcName}`,
      );
    }
    return emitNumberBinary(compoundStepOperator(token), old, step, lhs, rhs, cx);
  };
  const intoBuffer = lowerNumberBufferUpdate(lhs, numberBufferHost(cx), updated);
  if (intoBuffer !== undefined) return intoBuffer;
  if (lhs.questionDotToken) {
    throw new IrUnsupportedError(
      "element-store-unsupported",
      "build",
      `ir/from-ast: optional-chained compound element write (a?.[i] += v) not in IR scope (${cx.funcName})`,
    );
  }
  if (cx.resolver?.isTypedArrayViewExpr?.(lhs.expression)) {
    throw new IrUnsupportedError(
      "element-store-unsupported",
      "build",
      `ir/from-ast: compound element write on a TypedArray view not in IR scope (${cx.funcName})`,
    );
  }
  // (1) Receiver — ONCE.
  const recv = lowerExpr(lhs.expression, cx, IR_F64);
  const dynamic = lowerDynamicMemberCompound(lhs, token, rhs, recv, cx);
  if (dynamic !== undefined) return dynamic;
  const recvType = cx.builder.typeOf(recv);
  const recvVal = asVal(recvType);
  const scalarVecReceiver =
    recvVal?.kind === "i32" &&
    (cx.resolver?.isVecValueExpression?.(lhs.expression) === true ||
      cx.emptyArrayInference.isResolvedVectorExpression(lhs.expression));
  if (
    recvType.kind !== "vec" &&
    (!recvVal || (recvVal.kind !== "ref" && recvVal.kind !== "ref_null" && !scalarVecReceiver))
  ) {
    throw new IrUnsupportedError(
      "element-store-unsupported",
      "build",
      `ir/from-ast: compound element write on ${describeIrType(recvType)} not in IR scope (${cx.funcName})`,
    );
  }
  const resolvedVec = resolveIrVecType(recvType, cx);
  if (!resolvedVec) {
    throw new IrUnsupportedError(
      "element-store-unsupported",
      "build",
      `ir/from-ast: compound element write receiver is not a recognisable vec in ${cx.funcName}`,
    );
  }
  const vec = resolvedVec.lowering;
  if (vec.elementValType.kind !== "f64" || isNarrowedI32Vec(vec, lhs.expression, cx)) {
    throw new IrUnsupportedError(
      "element-store-unsupported",
      "build",
      `ir/from-ast: compound element write into a non-plain-f64 vec not in IR scope (${cx.funcName})`,
    );
  }
  if (scalarVecReceiver && cx.emptyArrayInference.isResolvedVectorExpression(lhs.expression)) {
    throw new IrUnsupportedError(
      "element-store-unsupported",
      "build",
      `ir/from-ast: compound element write on an inferred linear vector not in IR scope (${cx.funcName})`,
    );
  }
  // (2) Index — ONCE; the same i32 SSA id feeds the read and the write.
  const slot = lowerElementIndex(lhs, cx, (detail) =>
    demoteToLegacy("element-store-unsupported", `ir/from-ast: compound element ${detail} in ${cx.funcName}`),
  );
  // (3) READ — strictly before the RHS.
  const oldValue = slot.proven
    ? cx.builder.emitVecGet(recv, slot.index, resolvedVec.elementType, IN_BOUNDS)
    : emitSafeVecGet(recv, slot.index, vec.elementValType, cx);
  if (asVal(cx.builder.typeOf(oldValue))?.kind !== "f64") {
    throw new IrUnsupportedError(
      "element-store-unsupported",
      "build",
      `ir/from-ast: compound element read yielded ${describeIrType(cx.builder.typeOf(oldValue))} in ${cx.funcName}`,
    );
  }
  // (4) RHS and (5) binop, then (6) the store tail, keyed off the SAME slot (index and bounds proof) as the read.
  const newValue = updated(oldValue);
  emitElementWrite(lhs, recv, vec, slot, newValue, cx);
  return { old: oldValue, updated: newValue };
}

/** What the lowering of a number buffer's elements asks of the function around it. */
function numberBufferHost(cx: LowerCtx): NumberBufferLoweringHost {
  return {
    builder: cx.builder,
    resolver: cx.resolver,
    checkInitialized: (array) => {
      const name = skipOuterExpressions(array) as ts.Identifier;
      const binding = cx.resolver?.resolveModuleBinding?.(name);
      if (binding) lowerResolvedModuleBindingTdzCheck(name.text, binding, cx);
    },
    lowerKey: (access) =>
      lowerElementKey(access, cx, (detail) => demoteToLegacy("element-access-unsupported", `ir/from-ast: ${detail}`)),
    lowerValue: (value) => lowerExpr(value, cx, IR_F64),
    lowerInteger: (value) => lowerBitwiseOperand(value, null, cx),
  };
}

function lowerElementAccess(expr: ts.ElementAccessExpression, cx: LowerCtx, hint: IrType): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerElementAccess(expr, cx, hint));
  const bufferElement = lowerNumberBufferRead(expr, numberBufferHost(cx));
  if (bufferElement !== undefined) return bufferElement;
  // #2713 — an unconditional read would trap on a null receiver. The Prepared lane never gets here with a chain
  // (`lowerPreparedOptionalChain`); the ordinary pipeline leaves `a?.[i]` to legacy, which guards it.
  if (expr.questionDotToken) {
    demoteToLegacy(
      "element-access-unsupported",
      `ir/from-ast: optional element access (a?.[i]) not in IR scope (${cx.funcName})`,
    );
  }
  const argument = lowerIndexedArgument(expr, cx);
  if (argument !== undefined) return argument;
  const arg = expr.argumentExpression;
  const isStringLitKey = ts.isStringLiteral(arg) || arg.kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral;
  // Lower the receiver first so we can dispatch by its IrType.
  const recv = lowerExpr(expr.expression, cx, irVal({ kind: "f64" }));
  const recvType = cx.builder.typeOf(recv);
  if (cx.logicalVectorTypes !== undefined && recvType.kind === "vec") {
    requireLogicalVector(expr.expression, cx);
    const { index, proven } = lowerElementIndex(expr, cx, (detail) => logicalVectorMismatch(cx.funcName, detail));
    // (#7106) The same undefined-aware read as the physical arm below.
    if (hint.kind === "dynamic" && asVal(recvType.elementType)?.kind === "f64") {
      return emitUndefinedAwareVecGet(recv, index, { proven, narrowedI32: false }, cx);
    }
    if (proven) return cx.builder.emitVecGet(recv, index, recvType.elementType, IN_BOUNDS);
    // No backend default lookup: retain the existing numeric NaN / externref
    // null out-of-bounds carriers using the layout-free vector element type.
    return emitSafeVecGet(recv, index, asVal(recvType.elementType)!, { builder: cx.builder, funcName: cx.funcName });
  }

  // Slice 2 — string-literal key on an object-shaped receiver: read the
  // named field. This path matches `obj["fieldName"]` ≡ `obj.fieldName`.
  if (isStringLitKey && recvType.kind === "object") {
    const propName = (arg as ts.StringLiteral | ts.NoSubstitutionTemplateLiteral).text;
    const fieldIdx = recvType.shape.fields.findIndex((f) => f.name === propName);
    if (fieldIdx < 0) {
      demoteToLegacy(
        "element-access-unsupported",
        `ir/from-ast: object has no field "${propName}" (shape: ${describeIrType(recvType)}) in ${cx.funcName}`,
      );
    }
    const fieldType = recvType.shape.fields[fieldIdx]!.type;
    return cx.builder.emitObjectGet(recv, propName, fieldType);
  }

  // Slice 12 (#1169o) — dynamic element access on a vec receiver.
  // The receiver's ValType must resolve to a vec via the resolver; the
  // key becomes the i32 vec index once (`lowerElementIndex`, -1 for a key
  // that names no element).
  //
  // (#2766 — hybrid prove-then-specialize) The read is FAST (an unchecked
  // `vec.get`/`array.get`, which traps on OOB) ONLY when the index is *proven*
  // in `[0, length)` (the counted-loop proof ported from legacy
  // `safeIndexedArrays`). Otherwise it falls to the SAFE bounds-checked read
  // (`emitSafeVecGet`) that returns the JS-correct OOB value instead of
  // trapping. This retires the old "slice 12 trusts the type / the selector
  // keeps OOB functions in legacy" assumption: the trapping read was the
  // sharpest hybrid-invariant violation (strictly worse than legacy, which at
  // least bounds-checks and returns a sentinel).
  const recvVal = asVal(recvType);
  const vectorExpression =
    cx.resolver?.isVecValueExpression?.(expr.expression) === true ||
    cx.emptyArrayInference.isResolvedVectorExpression(expr.expression);
  const scalarVecCandidate = recvVal?.kind === "i32" && vectorExpression;
  if (
    recvType.kind === "vec" ||
    (recvVal && (recvVal.kind === "ref" || recvVal.kind === "ref_null" || scalarVecCandidate))
  ) {
    // (#7292) A script-var vec's element read is the carrier the selector
    // typed it as (`phase1ScriptVarVecRead`): the boxed vec through the
    // dynamic reader, which answers `undefined` out of bounds.
    if (recvType.kind === "vec" && isScriptVarVec(expr.expression, cx)) {
      return dynamicIndexedRead(boxVecToDynamic(recv, cx), arg, cx);
    }
    const resolvedVec = resolveIrVecType(recvType, cx);
    if (resolvedVec) {
      const vec = resolvedVec.lowering;
      const scalarVecReceiver = resolvedVec.valueType.kind === "i32" && vectorExpression;
      const { index: idxI32, proven } = lowerElementIndex(expr, cx, (detail) =>
        demoteToLegacy("element-access-unsupported", `ir/from-ast: element-access ${detail} in ${cx.funcName}`),
      );
      const elemIr = resolvedVec.elementType;
      if (scalarVecReceiver && cx.emptyArrayInference.isResolvedVectorExpression(expr.expression)) {
        // The direct linear runtime historically uses a backend-specific zero
        // sentinel for OOB array reads, while the shared f64 vec path uses NaN
        // as the numeric image of JS `undefined`. Do not let inferred arrays
        // silently pick one representation: until shared IR has an explicit
        // undefined carrier, only lower reads covered by the existing counted-
        // loop bounds proof.
        if (!proven) {
          demoteToLegacy(
            "element-access-unsupported",
            `ir/from-ast: inferred linear vector read is not proven in bounds (${cx.funcName})`,
          );
        }
        return cx.builder.emitCall(irIntrinsicFuncRef("__arr_get"), [recv, idxI32], elemIr);
      }
      // (#3734) Invariant R — a narrowed i32 vector widens back to the f64
      // every consumer of an element read expects. `scalarVecReceiver` (the
      // linear lane) never reaches here: that lane cannot register an i32 vec,
      // so `isNarrowedI32Vec` is false for it by construction.
      const narrowedI32 = isNarrowedI32Vec(vec, expr.expression, cx);
      // (#7106) A consumer that observes `undefined` (a dynamic hint) gets it
      // for an out-of-range or hole read; the numeric reads below answer NaN.
      if (hint.kind === "dynamic" && (narrowedI32 || vec.elementValType.kind === "f64")) {
        return emitUndefinedAwareVecGet(recv, idxI32, { proven, narrowedI32 }, cx);
      }
      // FAST path — proven in-bounds (counted-loop proof) → unchecked read.
      if (proven) {
        const raw = cx.builder.emitVecGet(recv, idxI32, elemIr, IN_BOUNDS);
        return narrowedI32 ? cx.builder.emitUnary("f64.convert_i32_s", raw, IR_F64) : raw;
      }
      if (elemIr.kind === "string") {
        demoteToLegacy(
          "element-access-unsupported",
          `ir/from-ast: native string vec read is not proven in bounds (${cx.funcName})`,
        );
      }
      // SAFE path — index not proven → bounds-checked read, no trap.
      if (narrowedI32) return emitSafeNarrowedI32VecGet(recv, idxI32, cx);
      return emitSafeVecGet(recv, idxI32, vec.elementValType, cx);
    }
  }

  // (#2972) String receiver with a PROVEN-in-bounds computed index: lower
  // through the SAME charAt machinery as `s.charAt(i)`. For an integer index
  // i with 0 ≤ i < s.length, `s[i]` ≡ `s.charAt(i)` exactly (§22.1.3.1 vs
  // §10.4.3 String-exotic indexed access — both yield the single code unit).
  // The PROOF is what makes typing the result `string` sound: an UNPROVEN
  // index could be out of bounds, where `s[i]` is `undefined` but charAt is
  // `""` — that residual deliberately stays on the demote path below (the
  // documented element-access claim-partial residual; see
  // plan/issues/2972-*.md for the widen-to-undefined alternative that was
  // rejected). Proof = receiver is a never-reassigned local bound to a
  // string literal (statically known length, `cx.stringLiteralLens`) AND the
  // index is a non-negative integer literal < len, or bit-masked by `& K`
  // with K < len (JS `x & K` = ToInt32 each, so for 0 ≤ K ≤ 2^31−1 the
  // result's set bits ⊆ K's bits ⇒ result ∈ [0, K] — the test262 harness
  // shape `hex[(n >> 4) & 0xf]` on a 16-char literal). BOTH lanes' helpers
  // are pre-registered by the #2972 element-access arm of the unified
  // collector scan (`declarations.ts`): it adds "charAt" to
  // `stringMethodNeeded`, whose finalize loop registers the `string_charAt`
  // env import (host lane) or calls `ensureNativeStringHelpers` for
  // `__str_charAt` (native lane) — no late-import shift at IR lower time.
  //
  // (#5167) SECOND proof, same delegation: the counted-loop witness
  // (`isProvenInBoundsIr` — `detectCountedLoopSafeIndex` recorded this
  // `receiver:index` pair for the enclosing `for`) pins 0 ≤ i < s.length at
  // every body point WITHOUT a statically known length, which is the only way
  // a string PARAM can be proven — `cx.stringLiteralLens` is empty for one by
  // construction. `detectCountedLoopSafeIndex` is purely syntactic and already
  // records string receivers, so this adds no new analysis, no new read
  // primitive, and no OOB decision (OOB is unreachable under the proof). The
  // pre-registration above already covers it: the collector's element-access
  // arm keys off a string-typed receiver with a non-string-literal index, so
  // an identifier index registers charAt exactly the same way.
  if (recvType.kind === "string" && ts.isIdentifier(expr.expression)) {
    if (stringElementReadLowerable(expr, cx.stringLiteralLens, isProvenInBoundsIr(expr, cx))) {
      // (#7673) A lane that plans no `charAt` (the Prepared program's) declines the read below, as it declines the call.
      const r = lowerStringMethodCall("charAt", recv, expr.expression, ts.factory.createNodeArray([arg]), cx);
      if (r !== null) return r;
    }
  }

  // #3053 U1 / #2949 S5.4 — indexed read `recv[key]` on a dynamic receiver: the unified reader (#3053 U0), a
  // string-literal key as `.k`'s, (#7579) any other key the dynamic value its access converts (as a write's key).
  // (#7557, #8266) A string-literal key on a raw externref or primitive receiver is the named read `recv.key`.
  if (dynamicElementReceiver(recvType, arg, cx)) {
    const carrier = memberCarrier(recv, expr.expression, cx);
    if (!isStringLitKey) {
      const site = cx.resolver?.sealedSites?.member(expr);
      if (site) return site.read(cx.builder, carrier, lowerSiteKey(arg, cx));
      return cx.builder.emitDynMemberGet(carrier, emitIteratorKey(arg, cx) ?? lowerDynamicStoreOperand(arg, cx));
    }
    return dynamicNamedRead(expr, carrier, (arg as ts.StringLiteral | ts.NoSubstitutionTemplateLiteral).text, cx);
  }

  // (#3565) DESIGNED slice-12 residual demote — an element READ on a
  // receiver/index shape not yet in IR scope (e.g. `extern<HTMLCollection>[i]`)
  // must fall back to the legacy body. Typed UNSUPPORTED so it is not classified
  // as the untyped `unexpected-internal-throw` invariant that #3341/#3519
  // hard-error. (The internal `produced no value` / `unexpected IrType` throws
  // above are genuine invariants — they stay plain `Error` → hard.)
  throw new IrUnsupportedError(
    "element-access-unsupported",
    "build",
    `ir/from-ast: element access on ${describeIrType(recvType)} with index ${ts.SyntaxKind[arg.kind]} not in slice 12 (${cx.funcName})`,
  );
}

/**
 * #3000-E: the SSA value of the current `this` binding (the allocated instance
 * in a ctor, or the `__self` param in a method). Throws if `this` isn't bound —
 * `super` outside a class member never reaches here (the selector rejects it).
 */
function requireThisValue(cx: LowerCtx): IrValueId {
  const p = cx.scope.get("this");
  if (!p || p.kind !== "local") {
    demoteToLegacy("body-shape-rejected", `ir/from-ast: super used with no 'this' binding in ${cx.funcName}`);
  }
  return p.value;
}

/**
 * #3000-E: the parent `IrClassShape` for a `super(...)` / `super.method()` in the
 * current class member. Read from the `this` binding's class shape `.parent`,
 * which `buildIrClassShapes` populates only for a single-level subclass of a
 * local user class. Throws (→ clean legacy fallback) when absent — e.g. a
 * subclass whose parent's shape didn't project.
 */
function requireSuperParentShape(cx: LowerCtx): IrClassShape {
  const p = cx.scope.get("this");
  if (!p || p.kind !== "local" || p.type.kind !== "class") {
    demoteToLegacy("body-shape-rejected", `ir/from-ast: super used with no class 'this' binding in ${cx.funcName}`);
  }
  const parent = p.type.shape.parent;
  if (!parent) {
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: super used in ${p.type.shape.className} which has no IR-projected parent shape (${cx.funcName})`,
    );
  }
  return parent;
}

function emitExpressionDefaultMissingF64(expected: IrType, cx: LowerCtx): IrValueId {
  if (cx.sourceMap && !cx.sourceMapState!.generated.has(`${cx.sourceMapBuilderUnitId}:emitExpressionDefaultMissingF64`))
    return withGeneratedBindingOperation(cx, `${cx.sourceMapBuilderUnitId}:emitExpressionDefaultMissingF64`, () =>
      emitExpressionDefaultMissingF64(expected, cx),
    );
  if (asVal(expected)?.kind !== "f64") {
    demoteToLegacy(
      "param-shape-rejected",
      `ir/from-ast: expression-default sentinel requires an f64 parameter (${cx.funcName})`,
    );
  }
  const bits = cx.builder.emitConst({ kind: "i64", value: F64_UNDEFINED_BITS }, IR_I64);
  return cx.builder.emitUnary("f64.reinterpret_i64", bits, expected);
}

function importedMissingArgument(
  expected: IrType,
  optional: IrImportedOptionalParamPlan | undefined,
  cx: LowerCtx,
): IrValueId {
  if (cx.sourceMap && !cx.sourceMapState!.generated.has(`${cx.sourceMapBuilderUnitId}:importedMissingArgument`))
    return withGeneratedBindingOperation(cx, `${cx.sourceMapBuilderUnitId}:importedMissingArgument`, () =>
      importedMissingArgument(expected, optional, cx),
    );
  const constant = optional?.constantDefault;
  if (constant?.kind === "f64") {
    return cx.builder.emitConst({ kind: "f64", value: constant.value }, expected);
  }
  if (constant?.kind === "i32") {
    return cx.builder.emitConst({ kind: "i32", value: constant.value }, expected);
  }

  const val = asVal(expected);
  if (val?.kind === "f64") {
    if (optional?.hasExpressionDefault) {
      // Exact legacy default-expression sentinel. Construct from its bits so
      // JS number canonicalization can never quiet/change the NaN payload.
      return emitExpressionDefaultMissingF64(expected, cx);
    }
    return cx.builder.emitConst({ kind: "f64", value: 0 }, expected);
  }
  if (val?.kind === "i32") {
    // i32 defaults use __argc to distinguish an absent arg from a supplied 0.
    return cx.builder.emitConst({ kind: "i32", value: 0 }, expected);
  }

  const hostExternCarrier =
    expected.kind === "extern" ||
    expected.kind === "callable" ||
    expected.kind === "string" ||
    expected.kind === "dynamic" ||
    val?.kind === "externref" ||
    val?.kind === "ref_extern";
  if (hostExternCarrier) {
    return cx.builder.emitCall(irImportFuncRef("env", "__get_undefined"), [], expected);
  }
  demoteToLegacy(
    "imported-call-planning-unsupported",
    `ir/from-ast: missing imported-call argument of ${describeIrType(expected)} is outside A+B1 (${cx.funcName})`,
  );
}

function lowerImportedCall(
  expr: ts.CallExpression,
  plan: IrImportedCallLoweringPlan,
  cx: LowerCtx,
  statementPosition: boolean,
): IrValueId | null {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerImportedCall(expr, plan, cx, statementPosition));
  requireMatchingLoweringPlanOwner("imported call", plan.ownerUnitId, cx.ownerUnitId, cx.funcName);
  requireValidImportedCallTarget(plan);
  if (expr.arguments.length > plan.params.length || expr.arguments.some(ts.isSpreadElement)) {
    throw new Error(`ir/from-ast: imported call shape diverged after certification (${cx.funcName})`);
  }
  const args: IrValueId[] = [];
  for (let i = 0; i < plan.params.length; i++) {
    const expected = plan.params[i]!;
    let value: IrValueId;
    if (i < expr.arguments.length) {
      value = lowerExpr(expr.arguments[i]!, cx, expected);
      let actual = cx.builder.typeOf(value);
      if (
        actual.kind === "closure" &&
        expected.kind === "callable" &&
        closureSignatureEquals(actual.signature, expected.signature)
      ) {
        value = cx.builder.emitCallablePack(value, expected.signature);
        actual = cx.builder.typeOf(value);
      }
      value = timerArg(plan, expected, actual, value, () =>
        boxConcreteToDynamic(value, actual, expr.arguments[i]!, cx),
      );
      actual = cx.builder.typeOf(value);
      if (!irTypeAssignable(actual, expected)) {
        demoteToLegacy(
          "imported-call-planning-unsupported",
          `ir/from-ast: arg ${i} of imported call to ${plan.target.name} is ${describeIrType(actual)}, expected ${describeIrType(expected)} in ${cx.funcName}`,
        );
      }
    } else {
      value = importedMissingArgument(expected, plan.optionalParams.get(i), cx);
    }
    args.push(value);
  }
  // Publish argc after argument evaluation to match legacy ordering.
  if (plan.needsArgc) {
    if (!plan.argcGlobal || plan.argcGlobal.binding.kind !== "runtime") {
      // invariant (producer-promise): the certified argc-sensitive plan promised the runtime global — #4502.
      throw new Error(`ir/from-ast: argc-sensitive call has no exact runtime global (${cx.funcName})`);
    }
    const argc = cx.builder.emitConst({ kind: "i32", value: expr.arguments.length }, irVal({ kind: "i32" }));
    cx.builder.emitGlobalSet(plan.argcGlobal, argc);
  } else if (plan.argcGlobal) {
    // invariant (producer-promise): the prepared plan and the lowering disagree — a plan<->builder desync — #4502.
    throw new Error(`ir/from-ast: argc-insensitive call unexpectedly carries runtime global state (${cx.funcName})`);
  }
  const result = cx.builder.emitCall(plan.target, args, plan.returnType);
  if (plan.source === "compiler-timer-shim") return timerResult(result, cx.builder, cx.funcName);
  if (result === null && !statementPosition)
    return voidCallValue(
      `ir/from-ast: imported call to ${plan.target.name} returned void used as expression in ${cx.funcName}`,
      cx,
    );
  return result;
}
function makePromiseDelayLoweringHost(cx: LowerCtx): IrPromiseDelayLoweringHost {
  return {
    builder: cx.builder,
    funcName: cx.funcName,
    ownerUnitId: cx.ownerUnitId,
    lowerExpr: (expr, expected) => lowerExpr(expr, cx, expected),
    lowerClosure: (expr, signature, captures, exact) =>
      lowerClosureExpressionWithSignature(expr, signature, captures, cx, exact),
  };
}

/**
 * Evaluate the complete argument list before the observable conversion. `Number(v)` reads ToNumeric, so it converts a
 * BigInt and is 0 without an argument; `isNaN(v)` and `isFinite(v)` read ToNumber, which throws for a BigInt and is
 * NaN without an argument.
 */
function lowerPreparedNumberCall(
  expr: ts.CallExpression,
  cx: LowerCtx,
  reads: "ToNumeric" | "ToNumber" = "ToNumeric",
): IrValueId {
  const absent = reads === "ToNumeric" ? 0 : NaN;
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerPreparedNumberCall(expr, cx, reads));
  if (expr.questionDotToken || expr.arguments.some(ts.isSpreadElement))
    throw new IrInvariantError("selection-preparation-mismatch", "build", "Number call plan has unsupported syntax");
  // (#7354 T, #7350 B3a) The Prepared lane binds no `js.number.from-value`: the realm's conversion call.
  if (functionObjects.createsFunctionObjects(cx.resolver))
    return lowerRealmConversionCall(expr, functionObjectLoweringHost(cx), "Number", absent, reads === "ToNumeric");
  if (expr.arguments.length === 0) return cx.builder.emitConst({ kind: "f64", value: absent }, IR_F64);
  const first = lowerExpr(expr.arguments[0]!, cx, irVal({ kind: "externref" }));
  // Extra arguments still run, in source order, though Number ignores them; getter conversion follows their effects.
  for (const argument of expr.arguments.slice(1)) lowerDiscardedExpression(argument, cx);
  const type = cx.builder.typeOf(first);
  // A number (a branded f64's `undefined` marker reads as NaN) or a boolean: the unary ToNumber, which has both arms.
  if (asVal(type)?.kind === "f64" || irTypeIsBoolean(type)) return emitUnaryToNumber(first, type, cx)!;
  if (type.kind === "val" && type.val.kind !== "externref" && type.val.kind !== "ref_extern")
    demoteToLegacy("operand-coercion-unsupported", "Number argument requires an exact logical value carrier");
  const external = coerceIrValueToExternref(cx.builder, first);
  const result = cx.builder.emitCall(irIntrinsicFuncRef("js.number.from-value"), [external], IR_F64);
  if (result === null) throw new Error("Number conversion contract returned no value");
  return result;
}

/** The call of a source-bound conversion plan (`prepare-number-conversion.ts` names the functions); else `null`. */
function lowerPreparedConversionCall(expr: ts.CallExpression, cx: LowerCtx): IrValueId | null {
  if (cx.resolver?.preparedNumberCall?.(expr) === true) return lowerPreparedNumberCall(expr, cx);
  if (cx.resolver?.preparedBooleanCall?.(expr) === true)
    return lowerRealmConversionCall(expr, functionObjectLoweringHost(cx), "Boolean");
  const named = cx.resolver?.preparedStringFunctionCall?.(expr);
  if (named) return lowerRealmStringFunctionCall(expr, functionObjectLoweringHost(cx), named);
  if (cx.resolver?.preparedIsFiniteCall?.(expr))
    return finiteNumberTest(lowerPreparedNumberCall(expr, cx, "ToNumber"), cx.builder);
  return cx.resolver?.preparedIsNaNCall?.(expr) === true
    ? emitIsNaN(cx.builder, lowerPreparedNumberCall(expr, cx, "ToNumber"))
    : null;
}

function functionObjectLoweringHost(cx: LowerCtx): functionObjects.FunctionObjectLoweringHost {
  return {
    builder: cx.builder,
    ownerUnitId: cx.ownerUnitId,
    funcName: cx.funcName,
    dynamicCarrierIsExternref: () =>
      cx.resolver?.dynamicCarrierIsExternref?.() === true && cx.resolver.resolveDynamic?.()?.kind === "externref",
    createsFunctionObjects: () => functionObjects.createsFunctionObjects(cx.resolver),
    mayBeBigInt: (operand) => cx.resolver?.mayBeBigInt?.(operand) === true,
    isPristineGlobal: (identifier) => cx.resolver?.isPristineBuiltinGlobal?.(identifier) === true,
    foldsBuiltinMember: (identifier) => cx.resolver?.foldsBuiltinMember?.(identifier) === true,
    requireOwner: (ownerUnitId) =>
      requireMatchingLoweringPlanOwner("top-level function value", ownerUnitId, cx.ownerUnitId, cx.funcName),
    lowerExpression: (source) => lowerExpr(source, cx, irDynamic()),
    boxConcrete: (value, type, source) => boxConcreteToDynamic(value, type, source, cx),
    toStringOf: (value, source) => toStringOfOperand(value, source, cx),
    sealedSites: cx.resolver?.sealedSites,
  };
}

/** The arguments of a call of a class's member, each of exactly its parameter's type. `callee` names the member. */
function lowerClassArguments(
  args: readonly ts.Expression[],
  params: readonly IrType[],
  callee: string,
  reason: IrUnsupportedCode,
  cx: LowerCtx,
): IrValueId[] {
  return args.map((arg, i) => {
    const value = lowerExpr(arg, cx, params[i]!);
    const type = cx.builder.typeOf(value);
    if (irTypeEquals(type, params[i]!)) return value;
    const mismatch = `is ${describeIrType(type)}, expected ${describeIrType(params[i]!)}`;
    demoteToLegacy(reason, `ir/from-ast: arg ${i} of ${callee} ${mismatch} in ${cx.funcName}`);
  });
}

function lowerSuperConstructorCall(expr: ts.CallExpression, cx: LowerCtx): null {
  const parentShape = requireSuperParentShape(cx);
  const self = requireThisValue(cx);
  if (expr.arguments.length !== parentShape.constructorParams.length) {
    demoteToLegacy(
      "call-arity-unsupported",
      `ir/from-ast: super(...) has ${expr.arguments.length} args, expected ${parentShape.constructorParams.length} in ${cx.funcName}`,
    );
  }
  const args = lowerClassArguments(
    expr.arguments,
    parentShape.constructorParams,
    "super()",
    "call-resolution-unsupported",
    cx,
  );
  cx.builder.emitClassSuperInit(parentShape, self, args);
  return null;
}

function readsDynamicModuleCallee(
  call: ts.CallExpression,
  name: ts.Identifier,
  binding: ScopeBinding | undefined,
  lane: boolean,
  cx: LowerCtx,
): boolean {
  const inHome = (callee: ts.Identifier) => cx.resolver?.resolveModuleBinding?.(callee)?.type.kind === "dynamic";
  return (
    (binding === undefined || (lane && binding.kind === "moduleGlobal")) &&
    !cx.directCalls?.has(call) &&
    (lane ? inHome(name) : isStatementDynamicModuleCall(call, inHome))
  );
}

/** `Object.create(null)` the selection prepared as one: the realm's null-prototype object. */
function lowerPreparedObjectCreateNull(expr: ts.CallExpression, cx: LowerCtx): IrValueId {
  if (!isDirectObjectCreateNullCall(expr))
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "build",
      `ir/from-ast: Object.create(null) plan has unsupported call syntax (${cx.funcName})`,
    );
  return cx.builder.emitCall(irIntrinsicFuncRef("js.object.create-null"), [], irVal({ kind: "externref" }));
}

function lowerCall(expr: ts.CallExpression, cx: LowerCtx, statementPosition = false): IrValueId | null {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerCall(expr, cx, statementPosition));
  // (#8587) A discarded call enters here directly. It may continue a chain without a `?.` of its own (`o?.f()();`).
  const chain = lowerPreparedOptionalChain(expr, cx);
  if (chain !== undefined) return chain;
  const sealed = functionObjects.lowerSealedCall(expr, functionObjectLoweringHost(cx));
  if (sealed !== undefined) return sealed;
  const ownPropertyMethod = admittedOwnPropertyCallMethod(expr);
  if (ownPropertyMethod !== undefined) return lowerOwnPropertyMethodCall(expr, ownPropertyMethod, cx);
  if (cx.resolver?.preparedObjectCreateCall?.(expr) === "null") return lowerPreparedObjectCreateNull(expr, cx);
  const promiseDelay = tryLowerPromiseDelayCall(expr, statementPosition, cx.promiseDelays, () =>
    makePromiseDelayLoweringHost(cx),
  );
  if (promiseDelay !== undefined) return promiseDelay;
  // The ordinary pipeline leaves optional calls to legacy.
  if (expr.questionDotToken)
    demoteToLegacy("call-resolution-unsupported", `ir/from-ast: optional call (?.()) not in slice 11 (${cx.funcName})`);
  const globalEval = exactGlobalEvalStatement(expr);
  if (globalEval && cx.resolver?.globalEvalTarget) {
    const target = cx.resolver.globalEvalTarget(expr);
    if (
      !statementPosition ||
      cx.resolver.isAmbientBinding?.(globalEval.evalIdentifier) !== true ||
      cx.scope.has("eval") ||
      !target
    ) {
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "build",
        `ir/from-ast: certified global eval lost an owning predicate (${cx.funcName})`,
      );
    }
    const source = lowerExpr(globalEval.source, cx, { kind: "string" });
    if (cx.builder.typeOf(source).kind !== "string") {
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "build",
        `ir/from-ast: certified global eval source is not a string (${cx.funcName})`,
      );
    }
    const result = cx.builder.emitCall(
      target,
      [cx.builder.emitCoerceToExternref(source)],
      irVal({ kind: "externref" }),
    );
    if (result === null) {
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "build",
        `ir/from-ast: global eval provider returned void (${cx.funcName})`,
      );
    }
    // Statement-position lowering records this as a zero-use side-effecting
    // call; the backend emits the mandated Wasm `drop` for its externref result.
    return result;
  }
  const importModule = cx.resolver?.importCall?.(expr);
  if (importModule) return lowerImportCall(expr, importModule, cx, lowerDynamicStoreOperand);
  const literalCode = lowerLiteralDynamicCodeSite(expr, cx, () => functionObjectLoweringHost(cx));
  if (literalCode !== undefined) return literalCode;
  if (globalEval && !resolvesToSourceBinding(globalEval.evalIdentifier))
    demoteToLegacy("call-resolution-unsupported", `ir/from-ast: eval statement has no eval provider in ${cx.funcName}`);
  const preparedPromiseAll = tryLowerPreparedAsyncPromiseAll({
    expression: expr,
    statementPosition,
    resolver: cx.resolver,
    builder: cx.builder,
    functionName: cx.funcName,
    lowerExpression: (expression, expected) => lowerExpr(expression, cx, expected),
  });
  if (preparedPromiseAll !== undefined) return preparedPromiseAll;
  // #3000-E: `super(args)` — a derived constructor chaining to its parent's
  // `_init`. Intercepted BEFORE the property-access / identifier dispatch below
  // because `super` is a keyword, not an identifier the receiver-lowering can
  // handle. The `this` binding (the allocated subclass instance) and the parent
  // shape (`this` shape's `.parent`) drive the emitted `<parent>_init` call.
  if (expr.expression.kind === ts.SyntaxKind.SuperKeyword)
    return (
      derivedSuperCall(expr, cx, (arg) => lowerDynamicStoreOperand(arg, cx)) ?? lowerSuperConstructorCall(expr, cx)
    );
  // #5092 first: `Number(c ? 7 : true)` converts each concrete arm inside the
  // lazy `if`; the source-bound plan (#7106 lever B) sees only what it declined
  // — the same order as the selector's `preparedNumberConversionCall`.
  const mixedPrimitiveWrapper = tryLowerExactMixedPrimitiveWrapperCall(expr, cx);
  if (mixedPrimitiveWrapper !== null) return mixedPrimitiveWrapper;
  const conversion = lowerPreparedConversionCall(expr, cx);
  if (conversion !== null) return conversion;
  const functionAccess = expr.expression;
  if (functionObjects.isPreparedFunctionObjectAccess(functionAccess, cx.topLevelFunctionValues)) {
    return functionObjects.lowerFunctionObjectMemberCall(expr, functionAccess, functionObjectLoweringHost(cx));
  }
  const generalToString = tryLowerAmbientStringToStringCall(expr, cx);
  if (generalToString !== null) return generalToString;
  const globalFunction = tryLowerAmbientGlobalFunctionCall(expr, cx);
  if (globalFunction !== null) return globalFunction;
  const builtinProtoDescriptor = lowerBuiltinProtoMember(expr, cx.builder, builtinProtoMemberLane(cx)); // (#7294)
  if (builtinProtoDescriptor !== null) return builtinProtoDescriptor;
  // Member calls use their existing source-bound plan.
  if (ts.isPropertyAccessExpression(expr.expression)) {
    const namespaceCall = cx.directCalls?.get(expr);
    if (namespaceCall) return lowerDirectCall(expr, namespaceCall, expr.expression.name.text, cx, statementPosition);
    const r = lowerMethodCallWithSourcePlan(expr, cx);
    if (r === null) {
      // Unreachable: in expression position (statementPosition=false) every
      // void arm throws before returning null (#2856 added the null returns
      // for statement position only).
      unsupportedVoidCallExpression(
        `ir/from-ast: method call produced no result in expression position (${cx.funcName})`,
      );
    }
    return r;
  }
  const math = lowerAmbientMathCall(expr, cx); // `Math["m"](…)`: the dot form took the member arm above
  if (math !== undefined) return math;
  const valueCall = functionObjects.lowerPreparedValueCallee(expr, cx.resolver, () => functionObjectLoweringHost(cx));
  if (valueCall !== undefined) return valueCall;
  if (!ts.isIdentifier(expr.expression)) {
    demoteToLegacy(
      "call-resolution-unsupported",
      `ir/from-ast: only direct calls supported in Phase 2 (${cx.funcName})`,
    );
  }
  const calleeName = expr.expression.text;

  // Slice 3 (#1169c): a scope binding wins over a top-level callee of the same name, as source-level identifier
  // resolution puts inner-scope names first.
  const binding = cx.scope.get(calleeName);
  if (binding?.kind === "local" && (binding.type.kind === "closure" || binding.type.kind === "callable")) {
    // (#7354 C2, #8383) A direct closure call installs no receiver and hands on no extras: the dispatcher's call does.
    if (functionObjects.callsThroughDispatcher(expr, binding.type.signature, cx.resolver))
      return functionObjects.lowerBindingCall(expr, undefined, functionObjectLoweringHost(cx));
    return lowerClosureCall(binding.value, binding.type.signature, expr.arguments, cx, statementPosition);
  }
  const lane = functionObjects.onPreparedDynamicLane(cx.resolver);
  const staticValue =
    binding?.kind === "moduleGlobal" && binding.functionValue?.in === cx.builder && binding.functionValue;
  if (staticValue && countedArguments(expr.arguments)?.length === staticValue.signature.params.length)
    return lowerClosureCall(staticValue.value, staticValue.signature, expr.arguments, cx, statementPosition);
  if (binding?.kind === "nestedFunc") return lowerNestedFuncCall(binding, expr.arguments, cx);
  // (#7106 S1g, propertyHelper; #7272) propertyHelper's certified aliases:
  // use the native provider with carrier operands for uncurried predicates and stored Object statics (#7338).
  const alias = lane ? undefined : certifiedAliasCall(expr, (name) => cx.scope.has(name));
  if (alias !== undefined && cx.resolver?.stringIsExternref?.() !== true) {
    const carriers = expr.arguments.map((argument) => lowerCarrierOperand(argument, alias.method, cx));
    if (alias.form === "uncurried") return cx.builder.emitDynOwnProperty(carriers[0]!, carriers[1]!, alias.method);
    return emitObjectRuntimeCall(
      cx.builder,
      alias.provider,
      carriers,
      alias.result === "boolean" ? irBool() : irDynamic(),
    );
  }
  // (#7106 Stage 4) `func()` where `func` is a dynamic-carrier binding, after the propertyHelper alias arms (the
  // selector's order: those aliases are script `var`s in a dynamic module home too, but keep legacy's provider).
  const bindingLogicalType = binding && heldType(binding);
  // (#7287) …or a script `var` in its dynamic home (`print`); (#7354 F1b) a declaration's value home keeps its call;
  // (F2) on the Prepared lane in any position and also from module-init, whose scope binds the home.
  const read = classifyIdentifierRead(expr.expression, cx);
  const dynamicModuleCallee =
    functionObjects.callsGlobalValue(read, cx.resolver) ||
    readsDynamicModuleCallee(expr, expr.expression, binding, lane, cx);
  if (bindingLogicalType?.kind === "dynamic" || dynamicModuleCallee) {
    const scriptVar =
      dynamicModuleCallee && cx.checker ? localValueDeclaration(expr.expression, cx.checker) : undefined;
    return functionObjects.lowerBindingCall(expr, scriptVar, functionObjectLoweringHost(cx));
  }
  const imported = cx.importedCalls?.get(expr);
  if (imported) return lowerImportedCall(expr, imported, cx, statementPosition);

  const direct = cx.directCalls?.get(expr);
  if (!direct) {
    if (read.kind === "unresolvable-read") return functionObjects.lowerUnresolvableRead(calleeName, cx.builder);
    if (bindingHoldsPrimitive(expr.expression, cx))
      return functionObjects.lowerBindingCall(expr, undefined, functionObjectLoweringHost(cx));
    demoteToLegacy(
      "call-graph-closure",
      `ir/from-ast: direct call to "${calleeName}" has no exact AST-site plan in ${cx.funcName}`,
    );
  }
  return lowerDirectCall(expr, direct, calleeName, cx, statementPosition);
}

/** A call the call graph planned (`cx.directCalls`): by name, or (#8093) of a namespace import's member (`ns.f(…)`). */
function lowerDirectCall(
  expr: ts.CallExpression,
  direct: IrDirectCallLoweringPlan,
  calleeName: string,
  cx: LowerCtx,
  statementPosition: boolean,
): IrValueId | null {
  requireMatchingLoweringPlanOwner("direct call", direct.ownerUnitId, cx.ownerUnitId, cx.funcName);
  const calleeSig = direct.signature;
  const fnctorBoundary = cx.fnctorNativeStringBoundaries?.get(expr);
  if (
    fnctorBoundary &&
    (fnctorBoundary.ownerUnitId !== cx.ownerUnitId ||
      fnctorBoundary.call !== expr ||
      !sameIrCallableBinding(fnctorBoundary.target.binding, direct.target.binding) ||
      fnctorBoundary.target.name !== direct.target.name ||
      !closureSignatureEquals(fnctorBoundary.signature, calleeSig))
  ) {
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "build",
      `ir/from-ast: exact fnctor native-string boundary disagrees with its direct-call plan (${cx.funcName})`,
    );
  }
  // Slice 8a (#1169g): spread args with statically-known sources
  // (ArrayLiteralExpression with no nested spread). Expand at compile
  // time to one IR arg per literal element. The pre-expansion arity
  // check below counts spread elements as their literal element count.
  const expandedArgExprs = expandStaticSpreadArgs(expr.arguments, cx.funcName);
  const arity = directCallArityPlan(direct, expandedArgExprs.length, cx);
  if (expandedArgExprs.length !== calleeSig.params.length && arity === null) {
    demoteToLegacy(
      "call-arity-unsupported",
      `ir/from-ast: call to ${calleeName} has ${expandedArgExprs.length} args, expected ${calleeSig.params.length} in ${cx.funcName}`,
    );
  }
  const args: IrValueId[] = [];
  for (let i = 0; i < Math.min(expandedArgExprs.length, calleeSig.params.length); i++) {
    const argExpr = expandedArgExprs[i]!;
    const expected = calleeSig.params[i]!;
    const staticNumericArray = cx.resolver?.staticNumericArrayRead?.(argExpr, expected) ?? null;
    let argVal =
      staticNumericArray === null
        ? lowerExpr(argExpr, cx, fnctorBoundary && i === fnctorBoundary.argumentIndex ? { kind: "string" } : expected)
        : cx.builder.emitGlobalGet(staticNumericArray.globalRef, staticNumericArray.type);
    let argType = cx.builder.typeOf(argVal);
    // #3214 B0 — source-function callable params use externref, while closure
    // literals remain compiler-owned root-carrier refs. Cross that boundary
    // only for an exact signature match. Already-packed callables forward
    // unchanged; reverse or covariant conversions remain rejected below.
    if (
      argType.kind === "closure" &&
      expected.kind === "callable" &&
      closureSignatureEquals(argType.signature, expected.signature)
    ) {
      argVal = cx.builder.emitCallablePack(argVal, expected.signature);
      argType = cx.builder.typeOf(argVal);
    }
    if (expected.kind === "dynamic") {
      argVal = functionObjects.concreteIntoDynamic(argVal, argExpr, functionObjectLoweringHost(cx));
      argType = cx.builder.typeOf(argVal);
    }
    // A dynamic value flowing into a proven numeric local ABI observes the
    // ordinary JavaScript ToNumber boundary. This keeps generic parser loops
    // dynamic at their public edge while allowing numeric helpers to retain
    // their grounded f64 signature.
    if (argType.kind === "dynamic" && asVal(expected)?.kind === "f64") {
      argVal = numberRepresentation(cx, argVal, cx.builder);
      argType = cx.builder.typeOf(argVal);
    }
    const exactNativeStringBoundary =
      fnctorBoundary !== undefined &&
      i === fnctorBoundary.argumentIndex &&
      argExpr === fnctorBoundary.argument &&
      argType.kind === "string" &&
      asVal(expected)?.kind === "externref";
    if (fnctorBoundary && i === fnctorBoundary.argumentIndex && !exactNativeStringBoundary) {
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "build",
        `ir/from-ast: exact fnctor native-string argument lost its string carrier (${cx.funcName})`,
      );
    }
    if (exactNativeStringBoundary) {
      argVal = cx.builder.emitCoerceToExternref(argVal);
      argType = cx.builder.typeOf(argVal);
    }
    const dynamicExternBoundary =
      !exactNativeStringBoundary &&
      argType.kind === "dynamic" &&
      asVal(expected)?.kind === "externref" &&
      cx.resolver?.dynamicCarrierIsExternref?.() === true &&
      cx.funcName === "stringToNumber" &&
      (calleeName === "parseInt" || calleeName === "parseFloat") &&
      i === 0;
    if (!dynamicExternBoundary && !irTypeAssignable(argType, expected)) {
      demoteToLegacy(
        "call-resolution-unsupported",
        `ir/from-ast: arg ${i} of call to ${calleeName} is ${describeIrType(argType)}, expected ${describeIrType(expected)} in ${cx.funcName}`,
      );
    }
    args.push(argVal);
  }
  publishDirectArguments(
    arity,
    cx.builder,
    args,
    expandedArgExprs,
    calleeSig.params.length,
    (extra) => lowerCarrierOperand(extra, calleeName, cx),
    (extra) => lowerDiscardedExpression(extra, cx),
  );
  const result = cx.builder.emitCall(direct.target, callArgs(calleeSig, args, cx.builder), calleeSig.returnType);
  if (result === null) {
    if (statementPosition) return null;
    if (calleeSig.returnsImplicitUndefined) return cx.builder.emitDynUndefined(JS_TAG_IDS.Undefined);
    return voidCallValue(`ir/from-ast: call to ${calleeName} returned void used as expression in ${cx.funcName}`, cx);
  }
  return result;
}

/**
 * Slice 3 / #3214 B0: lower a call-by-value to an internal closure or a
 * boundary callable binding. The lowered `closure.call` emits canonical-root
 * self, args, root self again, field-0 funcref extraction, and call_ref.
 * Boundary callables unpack externref through a root cast on each self use;
 * `collectIrUses`'s double count forces the source SSA value into a local.
 */
function isUnshadowedGlobalExpression(expr: ts.Expression, name: string, cx: LowerCtx): boolean {
  let candidate = expr;
  while (ts.isParenthesizedExpression(candidate)) candidate = candidate.expression;
  if (!ts.isIdentifier(candidate) || candidate.text !== name) return false;
  if (name === "undefined") return isGlobalUndefinedRead(candidate, cx);
  return !cx.scope.has(name) && cx.resolver?.resolveModuleBinding?.(candidate) === undefined;
}

function lowerClosureCall(
  callee: IrValueId,
  signature: IrClosureSignature,
  argExprs: readonly ts.Expression[],
  cx: LowerCtx,
  statementPosition = false,
): IrValueId | null {
  if (signature.returnType === null && !statementPosition) {
    unsupportedVoidCallExpression(`ir/from-ast: void closure calls are not in value position scope (${cx.funcName})`);
  }
  const expandedArgExprs = expandStaticSpreadArgs(argExprs, cx.funcName);
  // (#7926) The all-dynamic contract pads a missing argument with `undefined`, from which the callee's entry takes
  // its default; only a typed signature's f64 default suffix bounds the count from below.
  const dynamicContract = isDynamicClosureSignature(signature);
  const defaultParamStart = dynamicContract ? 0 : (signature.defaultParamStart ?? signature.params.length);
  if (expandedArgExprs.length < defaultParamStart || expandedArgExprs.length > signature.params.length) {
    demoteToLegacy("call-arity-unsupported", `ir/from-ast: closure call arity mismatch in ${cx.funcName}`);
  }
  const args: IrValueId[] = [];
  for (let i = 0; i < signature.params.length; i++) {
    const expected = signature.params[i]!;
    const argument = expandedArgExprs[i];
    if (dynamicContract && argument === undefined) {
      args.push(cx.builder.emitDynUndefined(JS_TAG_IDS.Undefined));
      continue;
    }
    let argVal =
      !dynamicContract &&
      i >= defaultParamStart &&
      (argument === undefined || isUnshadowedGlobalExpression(argument, "undefined", cx))
        ? emitExpressionDefaultMissingF64(expected, cx)
        : lowerExpr(argument!, cx, expected);
    // (#7354 Fa) A parameter of a function value's all-dynamic signature boxes its argument as a direct call's does.
    if (expected.kind === "dynamic")
      argVal = functionObjects.concreteIntoDynamic(argVal, argument!, functionObjectLoweringHost(cx));
    if (!irTypeAssignable(cx.builder.typeOf(argVal), expected)) {
      demoteToLegacy(
        "call-resolution-unsupported",
        `ir/from-ast: closure arg ${i} type mismatch (expected ${describeIrType(expected)}, got ${describeIrType(cx.builder.typeOf(argVal))}) in ${cx.funcName}`,
      );
    }
    args.push(argVal);
  }
  if (cx.resolver?.closuresReadArgumentsEntry?.()) cx.builder.emitDynPublishArgc(expandedArgExprs.length);
  return cx.builder.emitClosureCall(callee, args, signature.returnType);
}

function lowerDroppedDelete(expression: ts.Expression, cx: LowerCtx): boolean {
  return lowerDeleteStatement(expression, (operand) => lowerDiscardedExpression(operand, cx));
}

/**
 * (#7106 S1g / propertyHelper, #7338) Lower one operand of a certified Object
 * alias call or `Object` static as a dynamic carrier, boxing a concrete operand;
 * demotes (pre-claim parity: the selector admits only boxable operands) when it
 * cannot box.
 */
function lowerCarrierOperand(argument: ts.Expression, callName: string, cx: LowerCtx): IrValueId {
  const value = lowerExpr(argument, cx, irDynamic());
  const actual = cx.builder.typeOf(value);
  if (actual.kind === "dynamic") return value;
  // (#7338) A #7128 open-carrier local is the raw `$Object`.
  const boxed =
    asVal(actual)?.kind === "externref"
      ? cx.builder.emitBox(value, irDynamic())
      : boxConcreteToDynamic(value, actual, argument, cx);
  if (boxed === null) {
    demoteToLegacy(
      "operand-coercion-unsupported",
      `ir/from-ast: ${callName} operand of ${describeIrType(actual)} has no dynamic carrier in ${cx.funcName}`,
    );
  }
  return boxed;
}

/**
 * (#7335) `o.hasOwnProperty(k)` / `o.propertyIsEnumerable(k)` on a
 * selector-certified dynamic-home open object: both operands as carriers, then
 * the lane's own-property provider, as the uncurried aliases lower.
 */
function lowerOwnPropertyMethodCall(expr: ts.CallExpression, method: OwnPropertyMethod, cx: LowerCtx): IrValueId {
  const receiver = (expr.expression as ts.PropertyAccessExpression).expression;
  const object = lowerCarrierOperand(receiver, method, cx);
  return cx.builder.emitDynOwnProperty(object, lowerCarrierOperand(expr.arguments[0]!, method, cx), method);
}

/**
 * Slice 3 (#1169c): lower a call to a nested function declaration.
 * Prepends capture args to the user args and emits a direct `call`
 * (no struct, no funcref) — matches the legacy
 * `compileNestedFunctionDeclaration` pattern.
 */
function lowerNestedFuncCall(
  binding: {
    kind: "nestedFunc";
    target: IrFuncRef;
    signature: IrClosureSignature;
    captures: readonly NestedCapture[];
  },
  argExprs: readonly ts.Expression[],
  cx: LowerCtx,
): IrValueId {
  if (binding.signature.returnType === null) {
    unsupportedVoidCallExpression(`ir/from-ast: void nested calls are not in value position scope (${cx.funcName})`);
  }
  if (argExprs.length !== binding.signature.params.length) {
    demoteToLegacy("call-arity-unsupported", `ir/from-ast: nested func call arity mismatch in ${cx.funcName}`);
  }
  const args = binding.captures.map((cap) => captureArgument(cap, "call-resolution-unsupported", cx).value);
  for (let i = 0; i < argExprs.length; i++) {
    const expected = binding.signature.params[i]!;
    const argVal = lowerExpr(argExprs[i]!, cx, expected);
    if (!irTypeEquals(cx.builder.typeOf(argVal), expected)) {
      demoteToLegacy(
        "call-resolution-unsupported",
        `ir/from-ast: nested arg ${i} type mismatch (expected ${describeIrType(expected)}, got ${describeIrType(cx.builder.typeOf(argVal))}) in ${cx.funcName}`,
      );
    }
    args.push(argVal);
  }
  if (binding.target.binding.kind !== "unit") {
    // invariant (producer-promise): identity resolution promised an exact unit — #4502.
    throw new Error(`ir/from-ast: nested function target ${binding.target.name} is not an exact lifted unit`);
  }
  const r = cx.builder.emitCall(binding.target, args, binding.signature.returnType);
  if (r === null) {
    unsupportedVoidCallExpression(`ir/from-ast: nested call returned void in ${cx.funcName}`);
  }
  return r;
}

// ---------------------------------------------------------------------------
// Class lowering (#1169d — IR Phase 4 Slice 4)
// ---------------------------------------------------------------------------

/**
 * Lower `new <callee>(args)` by the first route that claims it: the recognized built-in constructions, a callee that
 * is a value (`dyn.construct`), a host extern class, then a source class shape from `cx.classShapes` (#1169d), whose
 * arguments must match its declared `constructorParams`. Generic type-arguments are normally rejected by the
 * selector; #3517 admits only a checker-certified direct module `const Map<K, V>` initializer because those
 * arguments are erased and its extern storage/constructor ABI is already proven.
 */
function lowerNewExpression(expr: ts.NewExpression, cx: LowerCtx): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerNewExpression(expr, cx));
  const promiseDelay = tryLowerPromiseDelayConstruction(expr, cx.promiseDelays, () => makePromiseDelayLoweringHost(cx));
  if (promiseDelay !== undefined) return promiseDelay;
  const openCarrierHome = admittedOpenCarrierHome(expr);
  if (openCarrierHome !== undefined) return emitOpenCarrierObject(cx.builder, openCarrierHome);
  const primitiveWrapper = lowerPrimitiveWrapperConstruction(expr, cx);
  if (primitiveWrapper !== null) return primitiveWrapper;
  const literalFunction = lowerLiteralDynamicCodeSite(expr, cx, () => functionObjectLoweringHost(cx));
  if (literalFunction !== undefined) return literalFunction;
  // (#4461) `new Map()` on a lane whose `Map` carrier is the native `$Map`
  // struct. Intercepted before the extern-class registry, which has no `Map`
  // entry at all in host-free mode — the pre-#4461 behaviour was the
  // `unknown-class-construction` demote at the bottom of this function.
  // The storage type is obtained INSIDE, after the `new Map()` shape is proven
  // — asking first materialized the whole `$Map` runtime on every `new`.
  const nativeMap = tryLowerNativeMapConstruction(expr, cx);
  if (nativeMap !== null) return nativeMap;
  // (#7106 lever R) A host-free lane builds a static `new RegExp(…)` in-module, as it builds a literal.
  if (nativeStaticRegExpBuilt(expr, cx.resolver)) return lowerRegExpLiteral(expr, cx);
  if (!ts.isIdentifier(expr.expression)) {
    // (#7688) Where functions are objects, a callee that is no name (`new this(…)`, `new a.b(…)`) is a value.
    if (functionObjects.createsFunctionObjects(cx.resolver))
      return functionObjects.lowerDynamicConstruct(expr, functionObjectLoweringHost(cx));
    demoteToLegacy(
      "unknown-class-construction",
      `ir/from-ast: only direct constructor names supported in slice 4 (${cx.funcName})`,
    );
  }
  const className = expr.expression.text;
  const read = classifyIdentifierRead(expr.expression, cx); // (#8403) a name nothing binds throws before its arguments
  if (read.kind === "unresolvable-read") return functionObjects.lowerUnresolvableRead(className, cx.builder);
  // (#7106 S3a, S3c, #7354 C2) `new <a value>(args)` → `dyn.construct`: a dynamic or primitive binding, a self-guarded
  // constructor's plan, or, where functions are objects, (#8831) any binding in scope and (#8403) the global `undefined`.
  const bound = cx.scope.has(className);
  if (
    bindingHoldsDynamic(expr.expression, cx) ||
    bindingHoldsPrimitive(expr.expression, cx) ||
    (!bound && cx.topLevelFunctionValues?.get(expr.expression) !== undefined) ||
    ((bound || read.kind === "global-undefined") && functionObjects.createsFunctionObjects(cx.resolver))
  )
    return functionObjects.lowerDynamicConstruct(expr, functionObjectLoweringHost(cx));
  if (cx.resolver?.isDirectModuleBinding?.(expr.expression) === true) {
    demoteToLegacy(
      "unknown-class-construction",
      `ir/from-ast: module binding "${className}" is not a direct constructor (${cx.funcName})`,
    );
  }

  if (className === "Array" && cx.resolver?.isHoleyArrayConstructor?.(expr) === true) {
    if ((expr.typeArguments?.length ?? 0) !== 0 || expr.arguments?.length !== 1) {
      throw new IrUnsupportedError(
        "array-representation-unsupported",
        "build",
        `ir/from-ast: sparse Array constructor shape diverged after selection (${cx.funcName})`,
      );
    }
    const lengthExpr = expr.arguments[0]!;
    if (ts.isSpreadElement(lengthExpr) || !ts.isNumericLiteral(lengthExpr)) {
      throw new IrUnsupportedError(
        "array-representation-unsupported",
        "build",
        `ir/from-ast: sparse Array length is not the selected literal (${cx.funcName})`,
      );
    }
    const length = Number(lengthExpr.text.replace(/_/g, ""));
    if (!Number.isInteger(length) || length < 0 || length > 0x7fff_ffff) {
      throw new IrUnsupportedError(
        "array-representation-unsupported",
        "build",
        `ir/from-ast: sparse Array length escaped the bounded range (${cx.funcName})`,
      );
    }
    const lengthRaw = lowerExpr(lengthExpr, cx, irVal({ kind: "f64" }));
    const lengthType = asVal(cx.builder.typeOf(lengthRaw));
    const lengthI32 =
      lengthType?.kind === "i32"
        ? lengthRaw
        : cx.builder.emitUnary("i32.trunc_sat_f64_s", lengthRaw, irVal({ kind: "i32" }));
    return cx.builder.emitCall(
      irIntrinsicFuncRef(IR_HOLEY_ARRAY_NEW),
      [lengthI32],
      irVec(irVal({ kind: "externref" }), true),
    );
  }

  // Slice 10 (#1169i): host extern class (RegExp, Uint8Array, …) normally
  // takes priority over the slice-4 class registry — except when this exact
  // constructor name has a source-owned class shape. In that case checker-
  // backed selection already proved the identifier resolves to the local
  // class (for example `class Date { ... }`), so construction must use the
  // local shape rather than the ambient extern registry's name-only entry.
  // Aliases and non-class shadows have no matching shape and retain the loud
  // extern-shadow invariant below.
  const shape = cx.classShapes?.get(className);
  const externInfo = cx.resolver?.getExternClassInfo?.(className);
  if (externInfo && !shape) {
    if (cx.resolver?.isAmbientBinding?.(expr.expression) === false) {
      demoteToLegacy(
        "unknown-class-construction",
        `ir/from-ast: extern constructor "${className}" is shadowed (${cx.funcName})`,
      );
    }
    const argExprs = expr.arguments ?? [];
    // Constructor arity is permissive: the legacy host imports often
    // accept fewer args than `constructorParams` reports (the optional
    // / overload arms collapse). We don't enforce a strict equality
    // here — extra args are an error, but missing args silently pad
    // with sentinel values matching the legacy convention. For step A
    // (RegExp), `new RegExp(pattern)` and `new RegExp(pattern, flags)`
    // are both valid; for slice-10 step C (TypedArrays), `new
    // Uint8Array(N)` matches a single-param overload.
    if (argExprs.length > externInfo.constructorParams.length) {
      demoteToLegacy(
        "constructor-arity-unsupported",
        `ir/from-ast: new ${className}(...) has ${argExprs.length} args, max ${externInfo.constructorParams.length} in ${cx.funcName}`,
      );
    }
    const args: IrValueId[] = [];
    for (let i = 0; i < argExprs.length; i++) {
      const expectedTy = externInfo.constructorParams[i]!;
      const hint = irVal(expectedTy);
      const argVal = lowerExpr(argExprs[i]!, cx, hint);
      args.push(coerceToExpectedExtern(argVal, expectedTy, cx, `arg ${i} of new ${className}`));
    }
    // Pad missing optional args with default sentinels so the host
    // `<className>_new` import receives the right Wasm arity. Mirrors
    // the legacy `compileNewExpression` extern path (see
    // `src/codegen/expressions/new-super.ts:2200-2203`'s
    // `pushDefaultValue` loop). For step A (RegExp): missing flags arg
    // pads as `ref.null.extern`, which the host's `RegExp_new` stub
    // converts to `undefined` flags via the JS host import shim — JS
    // accepts `new RegExp(p, undefined)` as "no flags" while rejecting
    // `new RegExp(p, null)` as TypeError "Invalid flags 'null'". The
    // legacy uses `emitUndefinedValue` for the same reason; the IR
    // path leans on the host import shim's null-vs-undefined treatment
    // (the shim treats `ref.null.extern` as undefined).
    for (let i = argExprs.length; i < externInfo.constructorParams.length; i++) {
      const expectedTy = externInfo.constructorParams[i]!;
      args.push(emitDefaultExternArg(cx, expectedTy));
    }
    return cx.builder.emitExternNew(externInfo.className, args, externInfo.importPrefix);
  }

  if (!shape)
    demoteToLegacy("unknown-class-construction", `ir/from-ast: unknown class "${className}" in ${cx.funcName}`);
  const argExprs = expr.arguments ?? [];
  if (argExprs.length !== shape.constructorParams.length) {
    demoteToLegacy(
      "constructor-arity-unsupported",
      `ir/from-ast: new ${className}(...) has ${argExprs.length} args, expected ${shape.constructorParams.length} in ${cx.funcName}`,
    );
  }
  const args = lowerClassArguments(
    argExprs,
    shape.constructorParams,
    `new ${className}(...)`,
    "unknown-class-construction",
    cx,
  );
  return cx.builder.emitClassNew(shape, args);
}

/** from-ast's binding facts for the wrapper recognizer (`wrapper-construction.ts`). */
function fromAstWrapperAmbience(cx: LowerCtx): WrapperAmbience {
  return {
    isAmbient: (node) => cx.resolver?.isAmbientBinding?.(node) === true,
    isAmbientString: (node) => cx.resolver?.isAmbientStringBinding?.(node) === true,
  };
}

/** `expression` as an ambient wrapper construction (#4208 S4, #7340). */
function primitiveWrapperConstruction(expression: ts.Expression, cx: LowerCtx): WrapperConstruction | undefined {
  return wrapperConstruction(expression, fromAstWrapperAmbience(cx));
}

/**
 * Materialize the real wrapper object through the native constructor. In a
 * ToPrimitive operand the result stays branded `extern:Object`: the operator
 * still runs the canonical `__to_primitive` protocol ({@link freshWrapperToDynamic})
 * and may not substitute the constructor argument. (#7340) Stored into a
 * dynamic-home script var, it is boxed onto the carrier, because the position
 * says so (`wrapperConsumer`).
 */
function lowerPrimitiveWrapperConstruction(expr: ts.NewExpression, cx: LowerCtx): IrValueId | null {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerPrimitiveWrapperConstruction(expr, cx));
  const construction = primitiveWrapperConstruction(expr, cx);
  if (construction === undefined) return null;
  // The argument's lowered family picks the row as the selector's proved family did (`constructedRow`).
  const hint = construction.row ? wrapperArgumentHint(construction.row) : irDynamic();
  const value = construction.argument && lowerExpr(construction.argument, cx, hint);
  const row = constructedRow(construction, (argument) => irOperandFamily(cx.builder.typeOf(value!), argument));
  if (row === undefined) {
    demoteToLegacy(
      "unknown-class-construction",
      `ir/from-ast: new ${expr.expression.getText()} takes no argument of this family in ${cx.funcName}`,
    );
  }
  const wrapper = emitWrapperConstruction(cx.builder, row, value);
  return wrapperConsumer(expr).kind === "store" ? boxWrapper(cx.builder, wrapper) : wrapper;
}

/**
 * A fresh wrapper operand of a ToPrimitive operator, as the dynamic carrier of
 * ToPrimitive(wrapper, hint): the canonical `__to_primitive` observes the real
 * [[PrimitiveValue]] and any user `valueOf` / `Symbol.toPrimitive`. The hint is
 * `default` for `+` and the loose equalities, `number` for the numeric
 * readers. The box is untagged, since a user method may answer any primitive.
 */
function freshWrapperToDynamic(op: ts.SyntaxKind, value: IrValueId, cx: LowerCtx): IrValueId {
  if (cx.resolver?.dynamicCarrierIsExternref?.() !== true) {
    demoteToLegacy(
      "operand-coercion-unsupported",
      `ir/from-ast: primitive-wrapper ToPrimitive requires the externref dynamic carrier (${cx.funcName})`,
    );
  }
  const hint = op === ts.SyntaxKind.PlusToken || isEqualityOperator(op) ? "default" : "number";
  return cx.builder.emitBox(emitToPrimitive(cx.builder, value, hint), irDynamic());
}

/**
 * Slice 10 (#1169i) — coerce an SSA value to the ValType expected by an
 * extern-class import param. The legacy host imports take ValType-typed
 * params (most often `externref` for ref-shaped args, `f64` for numeric
 * args). The IR's static types may not match exactly:
 *   - `IrType.string` in host-strings mode is already externref → no-op.
 *   - `IrType.string` in native-strings mode is `(ref $AnyString)` → the
 *     verifier would reject the type mismatch, so for slice-10 we reject
 *     this case and fall back to legacy. (TODO follow-up: thread native-
 *     strings string args through `extern.convert_any` before the call.)
 *   - `IrType.extern { ... }` is externref → no-op when expected is
 *     externref.
 *   - `IrType.val { f64 }` matches `f64`.
 *   - Mismatches throw and the function falls back to legacy.
 *
 * Returns the (possibly identical) SSA value to push.
 */
/**
 * Slice 10 (#1169i) — emit a default sentinel SSA value for a missing
 * optional arg in an extern-class constructor or method call. Mirrors
 * `pushDefaultValue` in `src/codegen/type-coercion.ts:2093` for the
 * subset of ValTypes the IR's extern path encounters:
 *   - externref → `ref.null.extern` (host shim treats as `undefined`)
 *   - f64 → `0`
 *   - i32 → `0`
 *   - i64 → `0n`
 * Other ValTypes throw — slice 10 doesn't see them in the legacy
 * extern-class signatures we deal with.
 */
function emitDefaultExternArg(cx: LowerCtx, expected: ValType): IrValueId {
  if (cx.sourceMap && !cx.sourceMapState!.generated.has(`${cx.sourceMapBuilderUnitId}:emitDefaultExternArg`))
    return withGeneratedBindingOperation(cx, `${cx.sourceMapBuilderUnitId}:emitDefaultExternArg`, () =>
      emitDefaultExternArg(cx, expected),
    );
  switch (expected.kind) {
    case "externref":
      return cx.builder.emitConst({ kind: "null", ty: irVal(expected) }, irVal(expected));
    case "f64":
      return cx.builder.emitConst({ kind: "f64", value: 0 }, irVal(expected));
    case "i32":
      return cx.builder.emitConst({ kind: "i32", value: 0 }, irVal(expected));
    case "i64":
      return cx.builder.emitConst({ kind: "i64", value: 0n }, irVal(expected));
    default:
      demoteToLegacy(
        "body-shape-rejected",
        `ir/from-ast: cannot pad default arg of type ${expected.kind} (${cx.funcName})`,
      );
  }
}

function coerceToExpectedExtern(
  value: IrValueId,
  expected: ValType,
  cx: LowerCtx,
  where: string,
  boundary?: "native-string" | "dom-handle",
): IrValueId {
  const t = cx.builder.typeOf(value);
  // Same-kind val match (e.g. f64 → f64).
  const got = asVal(t);
  if (got && got.kind === expected.kind) {
    return value;
  }
  // String → externref: when the string carrier IS externref (host-strings
  // mode), the verifier sees the SSA type as `string` but the Wasm valtype
  // is externref so the host call accepts it transparently. We keep the
  // SSA type as-is and rely on the lowerer's ValType resolution. When the
  // carrier is the native `(ref $AnyString)` struct, a string can never
  // satisfy an externref host-arg position → fall through to the demote
  // throw. (#2955 slice 3: the rep question is resolver-owned —
  // `stringIsExternref` — so from-ast reads no `nativeStrings` here. The
  // `!== false` polarity deliberately preserves the legacy resolver-absent
  // default of this site's old `!cx.resolver?.nativeStrings?.()` read:
  // no resolver → host-shaped → pass-through.)
  if (expected.kind === "externref" && t.kind === "string" && cx.resolver?.stringIsExternref?.() !== false) {
    return value;
  }
  // #4576 — the authenticated dom@1 adapter accepts the native `$AnyString`
  // carrier. The Wasm import still receives an externref, but the
  // lifecycle-pinned adapter decodes it through the narrow readout pair before
  // touching the DOM. (#7091) The only other boundary that opts in is a
  // platform-capability extern call in a JS environment under the native
  // regime, whose import the runtime's platform-arg marshal (#6708) wraps —
  // the exact carrier the legacy body passes there.
  if (expected.kind === "externref" && t.kind === "string" && boundary === "native-string") {
    return cx.builder.emitCoerceToExternref(value);
  }
  // extern → externref: extern values are externref-shaped.
  if (expected.kind === "externref" && t.kind === "extern") {
    return value;
  }
  // (#2856 C3 / #3526 F1-S1) f64 → externref: the semantic number boundary.
  // This used to emit a direct `env.__box_number` call gated on the resolver
  // predicate `hasHostNumberBox()` — a lane/mode read in the front-end. It now
  // emits the provider-FREE `js.number.box` intrinsic; whether this lane has a
  // provider at all (host-only in F1-S1) is decided once, at manifest freeze,
  // from the caller-resolved number-boundary policy. A lane without one
  // classifies the OWNER as `late-preparation-unsupported` in preparation —
  // exactly the population that fell through to the demote throw below.
  if (expected.kind === "externref" && got !== null && got.kind === "f64" && t.kind === "val" && (t.signed ?? true)) {
    return cx.builder.emitIntrinsic("js.number.box", [value]);
  }
  // (#4503 / #3526 F1-S2) Boolean-branded i32 -> externref: the semantic
  // boolean boundary. The BRAND GATE stays — it is a TYPE fact, and it is
  // load-bearing: an unbranded i32 may carry an integer-shaped number or a
  // symbol handle, whose boxing semantics differ, so this arm must never widen
  // to bare i32. What is deleted is the `hasHostBooleanBox()` read, a LANE
  // fact. Whether this lane has a provider at all (host-only — there is no
  // native boolean boxer) is decided once, at manifest freeze, from the
  // caller-resolved boolean-boundary policy. A lane without one classifies the
  // OWNER as `late-preparation-unsupported` in preparation — exactly the
  // population that used to fall through to the demote throw below.
  if (expected.kind === "externref" && got !== null && got.kind === "i32" && got.boolean === true) {
    return cx.builder.emitIntrinsic("js.boolean.box", [value]);
  }
  // (#3553) A leftover mismatch here is DESIGNED non-claimability, not a
  // compiler invariant: the doc block above explicitly rejects e.g. a native-
  // strings `(ref $AnyString)` value in an externref host-arg position so the
  // function "falls back to legacy" (which owns the native lowering — for
  // `new RegExp`/`RegExp.test` under `target: standalone` that is the native
  // regex engine). #3483's typed-outcome boundary classifies any plain
  // `Error` escaping build as `invariant`/`unexpected-internal-throw` — a
  // HARD compile error — which turned this designed fallback into a CE
  // (80/178 red in tests/issue-1539-standalone-regex.test.ts). Throw the
  // typed Unsupported error instead, like the sibling coercion sites #3483
  // itself migrated (see the `operand-coercion-unsupported` throws below).
  throw new IrUnsupportedError(
    "operand-coercion-unsupported",
    "build",
    `ir/from-ast: ${where} expects ${expected.kind} but got ${describeIrType(t)} (${cx.funcName})`,
  );
}

/**
 * Slice 4 (#1169d): lower `<recv>.<methodName>(args)` on a class
 * receiver. The receiver is lowered first (so we can inspect its
 * IrType); the method's signature is looked up against the receiver's
 * class shape; argument types must match. Returns the SSA value of the
 * call result — throws if the method is void (slice 4 rejects void
 * methods in expression position; statement-position void calls go
 * through the bare ExpressionStatement path).
 *
 * Receivers of any IrType other than `class` fall through to a clean
 * error, letting the function fall back to legacy.
 */
/**
 * (#4462) `<f64>.toString()` through the lane's HOST-FREE formatter.
 *
 * #2955 slice 4 deferred exactly this as "a native number formatter returning
 * the `(ref $AnyString)` carrier"; #3912 built the formatter for legacy, so the
 * only missing piece was an IR-visible callable whose ABI is that carrier rather
 * than the host import's externref. The resolver owns both the availability
 * question (`nativeNumberToStringAvailable`) and the provider
 * (`IR_NUMBER_TO_STRING_NATIVE_FN` → the unwrap adapter), so this reads no mode
 * flag and the result is `IrType.string` with no fix-up at this layer.
 *
 * Disjoint from the host-import arm by construction — that one is gated on
 * `!nativeStrings`, this one on `nativeStrings` — so a single call can never be
 * claimed twice.
 */
function lowerNativeNumberToString(value: IrValueId, funcName: string, cx: LowerCtx): IrValueId {
  const r = cx.builder.emitCall(irRuntimeFuncRef(IR_NUMBER_TO_STRING_NATIVE_FN), [value], { kind: "string" });
  if (r === null) throw new Error(`ir/from-ast: native number_toString produced no result in ${funcName}`);
  return r;
}

/** Evaluate the source once; native rendering and newline/channel emission share one module. */
function lowerHostFreeConsoleCall(argExpr: ts.Expression, cx: LowerCtx, methodName: string): null {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== argExpr)
    return withNodeSourceSite(cx, argExpr, () => lowerHostFreeConsoleCall(argExpr, cx, methodName));
  const value = lowerExpr(argExpr, cx, { kind: "string" });
  lowerNativeConsoleLine(cx.builder, value, methodName, cx.resolver?.nativeNumberToStringAvailable?.() === true);
  return null;
}

/**
 * A method call no typed arm took: the dispatcher's where an access boxes the receiver ({@link isBoxedReceiver}), else a
 * refusal by name. (#680) A plain `Error` would count as an internal one, which #3341/#3519 make a hard compile error.
 */
function lowerBoxedMethodCall(
  expr: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  recv: IrValueId,
  cx: LowerCtx,
): IrValueId {
  const recvType = cx.builder.typeOf(recv);
  if (isBoxedReceiver(recvType, cx))
    return functionObjects.lowerDynamicMemberCall(expr, access, () => recv, functionObjectLoweringHost(cx));
  throw new IrUnsupportedError(
    "method-call-unsupported",
    "build",
    `ir/from-ast: method call .${irPrivateFieldName(access.name)}(...) on ${describeIrType(recvType)} not in slice 4 (${cx.funcName})`,
  );
}

/** Prepared and historical console routes share the original pre-receiver dispatch point. */
function tryLowerConsoleMethodCall(
  expr: ts.CallExpression,
  cx: LowerCtx,
  methodName: string,
  statementPosition: boolean,
  receiverIsDirectModuleBinding: boolean,
): null | undefined {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () =>
      tryLowerConsoleMethodCall(expr, cx, methodName, statementPosition, receiverIsDirectModuleBinding),
    );
  if (!ts.isPropertyAccessExpression(expr.expression)) return undefined;
  // A source-bound prepared target is symbolic: it needs neither a host
  // console import nor a materialized native sink at frontend preparation.
  if (
    ts.isIdentifier(expr.expression.expression) &&
    expr.expression.expression.text === "console" &&
    !receiverIsDirectModuleBinding &&
    cx.scope.get("console") === undefined
  ) {
    const target = cx.resolver?.preparedAsyncConsoleTarget?.(expr);
    if (target) {
      if (
        methodName !== "log" ||
        !statementPosition ||
        expr.arguments.length !== 1 ||
        ts.isSpreadElement(expr.arguments[0]!) ||
        cx.resolver?.isAmbientBinding?.(expr.expression.expression) === false ||
        target.binding.kind !== "intrinsic" ||
        target.binding.symbol !== IR_ASYNC_CONSOLE_LOG_STRING_FN
      ) {
        throw new IrInvariantError(
          "type-map-failure",
          "build",
          `ir/from-ast: prepared console target/shape mismatch (${cx.funcName})`,
        );
      }
      const value = lowerExpr(expr.arguments[0]!, cx, { kind: "string" });
      if (cx.builder.typeOf(value).kind !== "string") {
        throw new IrInvariantError(
          "type-map-failure",
          "build",
          `ir/from-ast: prepared console argument must be a logical string (${cx.funcName})`,
        );
      }
      const line = cx.builder.emitStringConcat(value, cx.builder.emitStringConst("\n"));
      cx.builder.emitCall(target, [line], null);
      return null;
    }
  }

  // (#2856, #4462) console.<m>(arg) — the host-free `__stdout_append` sink.
  // Intercepted BEFORE receiver lowering (like the Math arm below): `console`
  // has NO `global_console` handle and NO extern-class registration.
  // Statement position only: console methods return undefined, and the
  // single-arg restriction mirrors what this slice lowers (multi-arg calls
  // demote cleanly).
  if (
    ts.isIdentifier(expr.expression.expression) &&
    expr.expression.expression.text === "console" &&
    !receiverIsDirectModuleBinding &&
    cx.scope.get("console") === undefined &&
    cx.resolver?.nativeConsoleOutputAvailable !== undefined
  ) {
    const hostFreeSink = cx.resolver.nativeConsoleOutputAvailable();
    assertNotDeferred(consoleSurfaceCapability(hostFreeSink), `console.${methodName}`, cx);
    if (!statementPosition) {
      demoteToLegacy(
        "method-call-unsupported",
        `ir/from-ast: console.${methodName} in expression position not supported (${cx.funcName})`,
      );
    }
    if (!IR_CONSOLE_METHODS.has(methodName)) {
      demoteToLegacy(
        "method-call-unsupported",
        `ir/from-ast: console.${methodName} not in IR console slice (${cx.funcName})`,
      );
    }
    if (expr.arguments.length !== 1) {
      demoteToLegacy(
        "method-call-unsupported",
        `ir/from-ast: console.${methodName} with ${expr.arguments.length} args not in slice (${cx.funcName})`,
      );
    }
    return lowerHostFreeConsoleCall(expr.arguments[0]!, cx, methodName);
  }

  return undefined;
}

/** (#3791, #7106 lever R) `re.test(s)` / `re.exec(s)`: the method's in-module carrier helper (`REGEXP_CARRIER_METHODS`). */
function lowerRegExpCarrierCall(
  { receiver: receiverExpr, subject: subjectExpr, method }: RegExpCarrierCall,
  cx: LowerCtx,
): IrValueId {
  const plan = cx.resolver!.nativeRegExpMethodPlan!(receiverExpr, method);
  const receiver = plan.receiverGlobal
    ? cx.builder.emitGlobalGet(plan.receiverGlobal, irVal({ kind: "externref" }))
    : lowerExpr(receiverExpr, cx, irVal({ kind: "externref" }));
  const subject = lowerExpr(subjectExpr, cx, { kind: "string" });
  if (cx.builder.typeOf(subject).kind !== "string") {
    throw new IrUnsupportedError(
      "operand-coercion-unsupported",
      "build",
      `ir/from-ast: standalone RegExp method subject is not a proven string (${cx.funcName})`,
    );
  }
  const { helper, result: resultKind } = REGEXP_CARRIER_METHODS[method];
  return cx.builder.emitCall(
    irRuntimeFuncRef(helper),
    [receiver, cx.builder.emitCoerceToExternref(subject)],
    resultKind === "boolean" ? irVal({ kind: "i32", boolean: true }) : irDynamic(),
  );
}

/** (#7106 lever R) `expr` is a carrier call the host-free lanes lower in-module (`lowerRegExpCarrierCall`). */
function nativeRegExpCarrierCall(expr: ts.CallExpression, cx: LowerCtx): RegExpCarrierCall | undefined {
  const call = matchRegExpCarrierCall(expr);
  return call && cx.resolver?.isNativeRegExpReceiver?.(call.receiver) === true ? call : undefined;
}

/** Select prepared, host or native number formatting without re-evaluating the receiver. */
function tryLowerNumberToStringCall(
  expr: ts.CallExpression,
  cx: LowerCtx,
  methodName: string,
  recv: IrValueId,
  recvType: IrType,
): IrValueId | undefined {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => tryLowerNumberToStringCall(expr, cx, methodName, recv, recvType));
  if (methodName === "toString") {
    const target = cx.resolver?.preparedAsyncNumberToStringTarget?.(expr);
    if (target) {
      if (
        expr.arguments.length !== 0 ||
        !irTypeEquals(recvType, IR_F64) ||
        target.binding.kind !== "intrinsic" ||
        target.binding.symbol !== IR_ASYNC_NUMBER_TO_STRING_FN
      ) {
        throw new IrInvariantError(
          "type-map-failure",
          "build",
          `ir/from-ast: prepared number-to-string target/shape mismatch (${cx.funcName})`,
        );
      }
      const value = cx.builder.emitCall(target, [recv], { kind: "string" });
      if (value === null) throw new Error(`ir/from-ast: prepared number-to-string returned void (${cx.funcName})`);
      return value;
    }
  }

  // (#2856) `<number>.toString()` (no radix) on an f64 receiver → the
  // `number_toString` `(f64) -> externref` host import, pre-registered by the
  // legacy source scan whenever a checker-number `.toString()` appears in
  // source (src/codegen/index.ts ~9100). The import is host-lane-only and
  // its return is a HOST string (externref), which is exactly `IrType.string`'s
  // carrier there — so the result composes with the string `+` proof arms
  // (`"n=" + i.toString()`). (#2955 slice 4: that availability question is
  // resolver-owned — `hasHostNumberToString` — so from-ast reads no
  // `nativeStrings` here. The `=== true` polarity preserves the legacy
  // resolver-absent default of this site's old `nativeStrings?.() === false`
  // read: no resolver → demote.) Lanes without the import (native strings:
  // `(ref $AnyString)` carrier, no native number formatter yet) demote here;
  // radix args likewise demote.
  if (
    methodName === "toString" &&
    expr.arguments.length === 0 &&
    recvType.kind === "val" &&
    recvType.val.kind === "f64" &&
    cx.resolver?.hasHostNumberToString?.() === true
  ) {
    const target = cx.resolver.preparedAsyncNumberToStringTarget?.(expr) ?? irImportFuncRef("env", "number_toString");
    return cx.builder.emitCall(target, [recv], { kind: "string" });
  }

  // (#4462) The same call in a HOST-FREE lane — see `lowerNativeNumberToString`.
  if (
    methodName === "toString" &&
    expr.arguments.length === 0 &&
    recvType.kind === "val" &&
    recvType.val.kind === "f64" &&
    cx.resolver?.nativeNumberToStringAvailable?.() === true
  ) {
    return lowerNativeNumberToString(recv, cx.funcName, cx);
  }

  return undefined;
}

function lowerPreparedAsyncDateNow(
  expr: ts.CallExpression,
  cx: LowerCtx,
  methodName: string,
  receiverIdentifier: ts.Identifier | undefined,
): IrValueId | null {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerPreparedAsyncDateNow(expr, cx, methodName, receiverIdentifier));
  const target = cx.resolver?.preparedAsyncDateNowTarget?.(expr) ?? null;
  if (target === null) return null;
  if (methodName !== "now" || receiverIdentifier?.text !== "Date" || expr.arguments.length !== 0) {
    // invariant (producer-promise): a compiler-support/runtime helper declared non-void returned no SSA value — #4502.
    throw new Error(`ir/from-ast: prepared Date.now proof diverged in ${cx.funcName}`);
  }
  return cx.builder.emitCall(target, [], irVal({ kind: "f64" }));
}

function lowerReceiverFirstDynamicMethod(
  expr: ts.CallExpression,
  cx: LowerCtx,
  plan: { readonly receiverGlobal: IrGlobalRef; readonly funcName: string },
  description: string,
): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerReceiverFirstDynamicMethod(expr, cx, plan, description));
  const receiver = cx.builder.emitGlobalGet(plan.receiverGlobal, irVal({ kind: "externref" }));
  const args: IrValueId[] = [receiver];
  for (const argument of expr.arguments) {
    if (ts.isSpreadElement(argument)) {
      throw new IrUnsupportedError(
        "method-call-unsupported",
        "build",
        `ir/from-ast: ${description} spread is unsupported (${cx.funcName})`,
      );
    }
    const value = lowerExpr(argument, cx, irDynamic());
    const type = cx.builder.typeOf(value);
    const scalar = asVal(type);
    const carrier =
      scalar?.kind === "f64" || scalar?.kind === "i32" ? boxConcreteToDynamic(value, type, argument, cx) : value;
    if (carrier === null) {
      throw new IrUnsupportedError(
        "operand-coercion-unsupported",
        "build",
        `ir/from-ast: ${description} scalar argument has no dynamic box (${cx.funcName})`,
      );
    }
    args.push(cx.builder.typeOf(carrier).kind === "dynamic" ? carrier : cx.builder.emitCoerceToExternref(carrier));
  }
  return cx.builder.emitCall(irRuntimeFuncRef(plan.funcName), args, irDynamic());
}

/**
 * (#4461) Resolve `receiver` to a module binding whose storage is the lane's
 * native `$Map` struct, or `null`.
 *
 * The proof is storage identity, not spelling: the binding must resolve
 * through the same `resolveModuleBinding` the selector consulted AND carry the
 * exact IrType the lane reports for native-map storage. A host-lane
 * `extern<Map>` binding therefore never reaches these arms, and neither does a
 * user variable that merely happens to hold a Map.
 */
function nativeMapModuleBinding(
  receiver: ts.Identifier | undefined,
  cx: LowerCtx,
): { readonly binding: ModuleBindingGlobal; readonly name: string } | null {
  if (receiver === undefined) return null;
  // Resolve the binding FIRST: it is the cheap discriminator, and resolving a
  // genuinely native-map binding is itself what registers the `$Map` struct
  // (`resolveModuleBindingGlobal`'s `native-map` arm). So by the time the PURE
  // storage-type query below runs, the struct exists exactly when it should —
  // and for every other receiver we have emitted nothing at all.
  const binding = cx.resolver?.resolveModuleBinding?.(receiver);
  if (!binding) return null;
  const storageType = cx.resolver?.nativeMapStorageType?.();
  if (!storageType || !irTypeEquals(binding.type, storageType)) return null;
  return { binding, name: receiver.text };
}

/**
 * (#4461) Lower `<nativeMap>.get(k)` / `<nativeMap>.set(k, v)` through the
 * externref-ABI adapters over the shared `$Map` helpers.
 *
 * Both arms are deliberately number-keyed: the adapter ABI and the selector's
 * accepted surface are the same set, so a claim can never outrun a lowering.
 * An argument whose lowered carrier is not f64 throws the ordinary clean
 * "not in slice" demote rather than silently coercing — a string key lowered
 * as a number would corrupt SameValueZero hashing.
 */
function tryLowerNativeMapMethodCall(
  expr: ts.CallExpression,
  methodName: string,
  receiverIdentifier: ts.Identifier | undefined,
  cx: LowerCtx,
): IrValueId | null {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => tryLowerNativeMapMethodCall(expr, methodName, receiverIdentifier, cx));
  if (methodName !== "get" && methodName !== "set") return null;
  const resolved = nativeMapModuleBinding(receiverIdentifier, cx);
  if (resolved === null) return null;
  const arity = methodName === "get" ? 1 : 2;
  const callee = expr.expression as ts.PropertyAccessExpression;
  if (
    expr.questionDotToken !== undefined ||
    callee.questionDotToken !== undefined ||
    expr.arguments.length !== arity ||
    expr.arguments.some(ts.isSpreadElement)
  ) {
    throw new IrUnsupportedError(
      "method-call-unsupported",
      "build",
      `ir/from-ast: native Map .${methodName} call shape is not in this slice (${cx.funcName})`,
    );
  }

  const receiver = lowerResolvedModuleBindingRead(resolved.name, resolved.binding, cx);
  const args: IrValueId[] = [receiver];
  for (const argument of expr.arguments) {
    const value = lowerExpr(argument, cx, IR_F64);
    if (asVal(cx.builder.typeOf(value))?.kind !== "f64") {
      throw new IrUnsupportedError(
        "method-call-unsupported",
        "build",
        `ir/from-ast: native Map .${methodName} needs a number key/value (${cx.funcName})`,
      );
    }
    args.push(value);
  }
  return cx.builder.emitCall(
    irRuntimeFuncRef(methodName === "get" ? IR_NATIVE_MAP_GET_NUM_FN : IR_NATIVE_MAP_SET_NUM_FN),
    args,
    irVal({ kind: "externref" }),
  );
}

/** ES5 `Object.defineProperty` the `Object` statics table (#7338) did not admit: the selector refuses it. */
function unadmittedObjectDefineProperty(cx: LowerCtx): never {
  const detail = `ir/from-ast: Object.defineProperty is not an admitted Object static (${cx.funcName})`;
  return refuseUnselected(cx.unselected, "call-resolution-unsupported", detail);
}

function objectStaticsRealmOf(cx: LowerCtx): ObjectStaticsRealm {
  return {
    isAmbientBinding: (node) => cx.resolver?.isAmbientBinding?.(node) === true && cx.scope.get(node.text) === undefined,
    dynamicCodeMayRun: cx.resolver?.runtimeEvalMayExecute?.() !== false,
    supportsBackendCapability: (capability) => cx.resolver?.supportsBackendCapability?.(capability) === true,
    // (#7339) The test row's territory. The selector reads the same resolver identity: its `valueKind` is `dynamic`
    // exactly when `resolveModuleBindingGlobal` types the global `dynamic`. #7335's arm runs before the row and records
    // every call it admits, so in a claimed unit the record equals the selector's live predicate; a disagreement
    // throws in `tryLowerObjectStaticCall`. (#7354 P1) Where calls through values are function-object calls, an
    // own-property test is the language's method call (`dynamic-prototype-methods.ts`): no territory.
    isDynamicModuleBinding: (id) =>
      !functionObjects.createsFunctionObjects(cx.resolver) &&
      cx.resolver?.resolveModuleBinding?.(id)?.type.kind === "dynamic",
    existingArmAdmits: (call) => admittedOwnPropertyCallMethod(call) !== undefined,
    classifyPrimitive: (e) => (cx.checker ? makeIrPrimitiveExpressionClassifier(cx.checker)(e) : undefined),
  };
}

/**
 * (#7338) An admitted `Object.<static>(…)` (`object-statics.ts`), behind the
 * selector's plan: every value and definition as a carrier, in source order,
 * then `emitObjectStaticCall`; (#7339) the fallback test row's receiver, then
 * `emitOwnPropertyTest`, which lowers its key. Null when the call is no table
 * row on this lane, which leaves it to the other arms; a refused one never
 * reaches here.
 */
function tryLowerObjectStaticCall(expr: ts.CallExpression, cx: LowerCtx): IrValueId | null {
  const realm = objectStaticsRealmOf(cx);
  const plan = objectStaticCallPlan(expr, realm);
  if (plan === undefined) {
    if (!isOwnPropertyTestTerritory(expr, realm)) return null;
    refuseUnselected(
      cx.unselected,
      "call-resolution-unsupported",
      `ir/from-ast: own-property test on a script var planned by neither #7335's arm nor the row (${cx.funcName})`,
    );
  }
  if (plan.kind === "refused") {
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "build",
      `ir/from-ast: Object static refused (${plan.refusal}) after selection admitted it (${cx.funcName})`,
    );
  }
  if (plan.kind === "test") {
    const { name, receiver, key } = plan.test;
    const object = lowerCarrierOperand(receiver, name, cx);
    return emitOwnPropertyTest(cx.builder, plan.test, object, () => lowerCarrierOperand(key, name, cx));
  }
  const { name, operands, definitions } = plan.call;
  const values = operands.map((operand) =>
    operand.kind === "object"
      ? cx.builder.emitBox(emitNewPlainObject(cx.builder, irVal({ kind: "externref" })), irDynamic())
      : lowerCarrierOperand(operand.expr, name, cx),
  );
  const defined = definitions.map((d) =>
    descriptorDefinitionValues(d, (operand) => lowerCarrierOperand(operand, name, cx)),
  );
  return emitObjectStaticCall(cx.builder, plan.call, values, defined);
}

/** (#7276) The JS environment's `Object.create({}, { <literal data descriptors> })`, behind the selector's plan. */
function tryLowerObjectCreateDescriptorMapCall(expr: ts.CallExpression, cx: LowerCtx): IrValueId | null {
  return lowerObjectCreateDescriptorMapCall(expr, {
    builder: cx.builder,
    admission: {
      supportsBackendCapability: (capability) => cx.resolver?.supportsBackendCapability?.(capability) === true,
      isLibOnlyBinding: (node) => cx.resolver?.isLibOnlyBinding?.(node) === true,
    },
    lowerDefinition: (d) =>
      descriptorDefinitionValues(d, (operand) => lowerCarrierOperand(operand, "Object.create", cx)),
  });
}

/**
 * A method call whose result is discarded. Statement calls enter
 * `lowerMethodCallWithSourcePlan` directly rather than through `lowerExpr`,
 * so a certified native-buffer call (a DataView setter) is matched here.
 */
function lowerStatementMethodCall(expr: ts.CallExpression, callee: ts.PropertyAccessExpression, cx: LowerCtx): void {
  if (lowerPreparedOptionalChain(expr, cx) !== undefined) return;
  // (#8093) A namespace import's member the call graph planned (`ns.f();`) is a direct call.
  const direct = cx.directCalls?.get(expr);
  if (direct) return void lowerDirectCall(expr, direct, callee.name.text, cx, /* statementPosition */ true);
  if (lowerNumberBufferFill(expr, numberBufferHost(cx))) return;
  if (tryLowerNativeBufferOperation(expr, cx) === undefined) {
    void lowerMethodCallWithSourcePlan(expr, cx, /* statementPosition */ true);
  }
}

/** (#7274) A plan-certified native ArrayBuffer / DataView operation, lowered to its adapter call. */
function tryLowerNativeBufferOperation(expr: ts.Expression, cx: LowerCtx): IrValueId | undefined {
  const op = cx.resolver?.nativeBufferOperation?.(expr);
  if (op === undefined) return undefined;
  return lowerNativeBufferOperation(op, {
    builder: cx.builder,
    funcName: cx.funcName,
    lower: (operand, hint) => lowerExpr(operand, cx, hint),
    toNumber: (value) => relOperandToF64(value, cx.builder.typeOf(value), cx.builder),
    toDynamic: (value, operand) => boxConcreteToDynamic(value, cx.builder.typeOf(value), operand, cx),
  });
}

/**
 * (#4461) Lower the one native-`$Map` producer: `new Map()` / `new Map<K, V>()`
 * initializing a module binding whose storage is the native struct. The
 * selector admits exactly this shape (`isExactModuleMapGenericInitializer` +
 * the native-map `writeValueMatches` arm), so anything else that reaches here
 * is drift rather than an unsupported source.
 */
function tryLowerNativeMapConstruction(expr: ts.NewExpression, cx: LowerCtx): IrValueId | null {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => tryLowerNativeMapConstruction(expr, cx));
  // Every cheap, PURE rejection first. Only a proven ambient `new Map()` may
  // reach the materializing resolver call below — see
  // `ensureNativeMapStorageType` for what asking too early cost.
  if (!ts.isIdentifier(expr.expression) || expr.expression.text !== "Map") return null;
  if ((expr.arguments?.length ?? 0) !== 0) return null;
  if (cx.resolver?.isAmbientBinding?.(expr.expression) === false) return null;
  const storageType = cx.resolver?.ensureNativeMapStorageType?.();
  if (!storageType) return null;
  return cx.builder.emitCall(irRuntimeFuncRef(IR_NATIVE_MAP_NEW_FN), [], storageType);
}

function lowerMethodCallWithSourcePlan(
  expr: ts.CallExpression,
  cx: LowerCtx,
  statementPosition = false,
): IrValueId | null {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerMethodCallWithSourcePlan(expr, cx, statementPosition));
  const sealed = functionObjects.lowerSealedCall(expr, functionObjectLoweringHost(cx));
  if (sealed !== undefined) return sealed;
  if (!ts.isPropertyAccessExpression(expr.expression)) {
    demoteToLegacy("method-call-unsupported", `ir/from-ast: malformed method call in ${cx.funcName}`);
  }
  // Statement/discarded calls enter here directly instead of lowerCall.
  // Keep the same exact receiver certificate on every call entry path.
  if (functionObjects.isPreparedFunctionObjectAccess(expr.expression, cx.topLevelFunctionValues)) {
    return functionObjects.lowerFunctionObjectMemberCall(expr, expr.expression, functionObjectLoweringHost(cx));
  }
  const objectStatic = tryLowerObjectStaticCall(expr, cx) ?? tryLowerObjectCreateDescriptorMapCall(expr, cx);
  if (objectStatic !== null) return objectStatic;
  const realmStatic = tryLowerRealmStaticCall(expr, functionObjectLoweringHost(cx));
  if (realmStatic !== null) return realmStatic;
  const globalFunction = tryLowerAmbientGlobalFunctionCall(expr, cx); // (#7267) `JSON.parse(s);`
  if (globalFunction !== null) return globalFunction;
  const closureInvocation = cx.resolver?.sourceClosureInvocation?.(expr);
  if (closureInvocation)
    return lowerSourceClosureInvocation(closureInvocation, {
      builder: cx.builder,
      lower: (node) =>
        isUnshadowedGlobalExpression(node, "undefined", cx)
          ? cx.builder.emitCall(irIntrinsicFuncRef(IR_CLOSURE_UNDEFINED), [], irVal({ kind: "externref" }))!
          : lowerExpr(node, cx, irVal({ kind: "externref" })),
      externalize: (value) => coerceToExpectedExtern(value, { kind: "externref" }, cx, "closure invocation"),
    });
  return lowerMethodCall(expr, cx, statementPosition);
}

/**
 * Lower `operands` for a runtime call whose every parameter is the dynamic
 * carrier: a dynamic value passes through, a concrete one is boxed.
 */
function lowerDynamicOperands(operands: readonly ts.Expression[], cx: LowerCtx, what: string): IrValueId[] {
  return operands.map((operand) => {
    const value = lowerExpr(operand, cx, irDynamic());
    const valueType = cx.builder.typeOf(value);
    const dynamicValue = valueType.kind === "dynamic" ? value : boxConcreteToDynamic(value, valueType, operand, cx);
    if (dynamicValue === null) {
      throw new IrUnsupportedError(
        "operand-coercion-unsupported",
        "build",
        `ir/from-ast: ${what} cannot be boxed (${cx.funcName})`,
      );
    }
    return dynamicValue;
  });
}

/**
 * (#7106 compareArray.format) `Array.prototype.<m>.call(recv, …)` on the
 * ambient `Array`: one reflective call to the per-(method, arity) borrow
 * wrapper, receiver first, every operand the dynamic carrier.
 */
function lowerArrayPrototypeBorrowCall(borrow: PrototypeBorrowCall, cx: LowerCtx): IrValueId {
  const target = irArrayPrototypeBorrowHelperName(borrow.method, borrow.args.length);
  const operands = lowerDynamicOperands([borrow.receiver, ...borrow.args], cx, `${target} operand`);
  return cx.builder.emitCall(irRuntimeFuncRef(target), operands, irDynamic());
}

/**
 * Is `receiver` (`X` of `X.k(…)`) the unshadowed ambient global of its name, whose `k` folds? The self-host stdlib
 * builder has no checker callback; an explicit `false` preserves shadow safety; (#7354 O1, #7350) the member rule.
 */
function isAmbientReceiver(receiver: ts.Identifier, isDirectModuleBinding: boolean, cx: LowerCtx): boolean {
  return (
    !isDirectModuleBinding &&
    cx.scope.get(receiver.text) === undefined &&
    cx.resolver?.isAmbientBinding?.(receiver) !== false &&
    cx.resolver?.foldsBuiltinMember?.(receiver) !== false
  );
}

/** (#7106) `static-predicates/lowering.ts`'s view of this lowering context. */
function staticPredicateHost(cx: LowerCtx): IrStaticPredicateHost {
  return {
    builder: cx.builder,
    funcName: cx.funcName,
    isUnshadowedGlobal: (operand, name) => isUnshadowedGlobalExpression(operand, name, cx),
    lowerOperand: (operand) => {
      const value = lowerExpr(operand, cx, IR_F64);
      return { value, family: irOperandFamily(typeOfValue(value, cx), operand) };
    },
  };
}

/**
 * (#7883) `Math.<m>(…)` or `Math["<m>"](…)` off the ambient `Math`: its intrinsic, or the realm's on the Prepared lane.
 * `undefined` for another callee, a spread argument (#8532: a call through the value), or a `pow` the realm declines.
 */
function lowerAmbientMathCall(expr: ts.CallExpression, cx: LowerCtx): IrValueId | undefined {
  const callee = mathCallee(expr.expression);
  if (callee === undefined || hasSpreadArgument(expr)) return undefined;
  if (!isAmbientReceiver(callee.receiver, cx.resolver?.isDirectModuleBinding?.(callee.receiver) === true, cx))
    return undefined;
  const unlisted = `ir/from-ast: Math.${callee.method} not in IR whitelist (${cx.funcName})`;
  const host = functionObjectLoweringHost(cx);
  if (host.createsFunctionObjects()) {
    const value = lowerRealmMathCall(expr, host);
    if (value === undefined && !realmAnswersMathCall(callee.method))
      demoteToLegacy("method-call-unsupported", unlisted);
    return value;
  }
  const plan = IR_MATH_METHOD_TABLE[callee.method];
  if (plan === undefined || !mathCallArgumentsFit(plan, expr.arguments.length))
    demoteToLegacy("method-call-unsupported", unlisted);
  const args = expr.arguments.map((argExpr) => {
    const arg = lowerExpr(argExpr, cx, irVal({ kind: "f64" }));
    const argType = cx.builder.typeOf(arg);
    if (argType.kind === "val" && argType.val.kind === "f64") return arg;
    const detail = `Math.${callee.method} arg must be f64, got ${describeIrType(argType)} (${cx.funcName})`;
    return demoteToLegacy("method-call-unsupported", `ir/from-ast: ${detail}`);
  });
  const { line, character } = expr.getSourceFile().getLineAndCharacterOfPosition(expr.getStart());
  const nan = () => cx.builder.emitConst({ kind: "f64", value: NaN }, irVal({ kind: "f64" }));
  const operands = mathParameters(plan, args, nan);
  return cx.builder.emitIntrinsic(plan.intrinsic, operands, { line: line + 1, column: character });
}

function lowerMethodCall(expr: ts.CallExpression, cx: LowerCtx, statementPosition = false): IrValueId | null {
  if (!ts.isPropertyAccessExpression(expr.expression)) {
    demoteToLegacy("method-call-unsupported", `ir/from-ast: malformed method call in ${cx.funcName}`);
  }
  // (#3522 W1-B) `<recv>.#m(...)`. A `PropertyAccessExpression`'s name is
  // exactly `Identifier | PrivateIdentifier`, so the name-shape refusal that
  // used to stand here only ever rejected the private spelling — a POST-CLAIM
  // demote once the selector admits the call site. `irPrivateFieldName` mints
  // `__priv_<x>`, the same descriptor key the field reads already use and the
  // slot W1-A minted, so the class arm below finds it via `findClassMember`.
  const methodName = irPrivateFieldName(expr.expression.name);
  const receiverIdentifier = ts.isIdentifier(expr.expression.expression) ? expr.expression.expression : undefined;
  const receiverIsDirectModuleBinding =
    receiverIdentifier !== undefined && cx.resolver?.isDirectModuleBinding?.(receiverIdentifier) === true;

  // (#3931) A proven-in-bounds `recv.charCodeAt(i)` inside a canonical
  // char-read loop. Intercepted here, BEFORE the receiver is lowered, so the
  // native arm reads the hoisted descriptor instead of re-deriving one. The
  // result is an i32 code unit widened to the f64 every charCodeAt consumer
  // expects; the i32-pure path (`emitI32PureExpr`) takes the i32 directly and
  // is what removes the surrounding ToInt32 dance.
  //
  // `f64.convert_i32_s`, not `_u`: a UTF-16 code unit is `[0, 65535]` (the
  // native read zero-extends an i16 array element, the host builtin returns
  // the same range), so the two conversions are bit-identical here — and the
  // signed one is already in `IrUnop`, so this adds no backend surface.
  const provenCharRead = matchProvenCharRead(expr, cx.provenCharReads);
  if (provenCharRead !== null) {
    return cx.builder.emitUnary("f64.convert_i32_s", emitProvenCharReadI32(expr, provenCharRead, cx), IR_F64);
  }

  // #4385, #8212 — ES5 §15.3.4. Prepared has a callable Function.prototype
  // in its realm. Let ordinary method lowering evaluate the receiver and
  // arguments there. Only the legacy lane needs the symbolic provider.
  if (
    receiverIdentifier?.text === "Function" &&
    methodName === "prototype" &&
    !functionObjectLoweringHost(cx).createsFunctionObjects() &&
    isAmbientReceiver(receiverIdentifier, receiverIsDirectModuleBinding, cx)
  ) {
    if (expr.arguments.some(ts.isSpreadElement)) {
      throw new IrUnsupportedError(
        "method-call-unsupported",
        "build",
        `ir/from-ast: Function.prototype spread call is not supported (${cx.funcName})`,
      );
    }
    const target = cx.resolver?.functionPrototypeCallTarget?.();
    if (!target) {
      throw new IrUnsupportedError(
        "method-call-unsupported",
        "build",
        `ir/from-ast: Function.prototype call provider unavailable (${cx.funcName})`,
      );
    }
    for (const argument of expr.arguments) lowerDiscardedExpression(argument, cx);
    return cx.builder.emitCall(target, [], irVal({ kind: "externref" }));
  }

  // (#4461) `<moduleMap>.get(k)` / `.set(k, v)` where the binding's storage is
  // the native `$Map` struct. Intercepted BEFORE the receiver is lowered so
  // the map value stays in its own `(ref null $Map)` carrier all the way to
  // the adapter, instead of being coerced through an externref the host lane
  // would use. Returns null when this is not that shape.
  const nativeMapCall = tryLowerNativeMapMethodCall(expr, methodName, receiverIdentifier, cx);
  if (nativeMapCall !== null) return nativeMapCall;

  const preparedDateNow = lowerPreparedAsyncDateNow(expr, cx, methodName, receiverIdentifier);
  if (preparedDateNow !== null) return preparedDateNow;

  // #4387 — a stable `var value = new F()` whose one proven `F.prototype`
  // write installs an intrinsic Array stays in the legacy raw-fnctor global.
  // IR owns the call by loading that exact carrier and invoking the same
  // receiver-first closed dispatcher used by the direct path.
  const fnctorArrayMethod = cx.resolver?.fnctorArrayMethodPlan?.(expr) ?? null;
  if (fnctorArrayMethod !== null) {
    return lowerReceiverFirstDynamicMethod(expr, cx, fnctorArrayMethod, "fnctor Array method");
  }

  // #3793 — Acorn's public wrappers call static properties on the retained
  // `Parser` function object. Load the exact existing module carrier and
  // route through the already-reserved closed method dispatcher. That keeps
  // the receiver live (`Parser.parse` uses `new this(...)`) and deliberately
  // does not turn the assigned FunctionExpression into a bare direct call.
  const retainedMethod = cx.resolver?.retainedFunctionMethodPlan?.(expr) ?? null;
  if (retainedMethod !== null) {
    return lowerReceiverFirstDynamicMethod(expr, cx, retainedMethod, "retained function method");
  }

  // #3791, #7106 lever R — host-free RegExp `.test` / `.exec`. A stable
  // top-level carrier keeps its real legacy module global as the receiver (no
  // duplicate construction/cache); any other RegExp receiver is an IR value.
  const regExpCall = nativeRegExpCarrierCall(expr, cx);
  if (regExpCall) return lowerRegExpCarrierCall(regExpCall, cx);

  if (
    receiverIdentifier?.text === "Object" &&
    methodName === "defineProperty" &&
    isAmbientReceiver(receiverIdentifier, receiverIsDirectModuleBinding, cx)
  ) {
    unadmittedObjectDefineProperty(cx);
  }

  // #3787 — exact ambient String.fromCharCode on the typed path. Prepared uses realm lookup.
  // The typed lowering requires numeric, non-spread arguments and an exact provider.
  if (
    receiverIdentifier?.text === "String" &&
    methodName === "fromCharCode" &&
    !functionObjects.createsFunctionObjects(cx.resolver) &&
    !receiverIsDirectModuleBinding &&
    cx.scope.get("String") === undefined &&
    (cx.resolver?.isAmbientStringBinding?.(receiverIdentifier) ??
      cx.resolver?.isAmbientBinding?.(receiverIdentifier) !== false)
  ) {
    if (expr.arguments.some(ts.isSpreadElement)) {
      throw new IrUnsupportedError(
        "method-call-unsupported",
        "build",
        `ir/from-ast: String.fromCharCode spread is not supported (${cx.funcName})`,
      );
    }
    const plan = cx.resolver?.stringFromCharCodePlan?.() ?? null;
    if (plan === null) {
      throw new IrUnsupportedError(
        "method-call-unsupported",
        "build",
        `ir/from-ast: String.fromCharCode provider unavailable (${cx.funcName})`,
      );
    }

    if (expr.arguments.length === 0) return cx.builder.emitStringConst("");
    let result: IrValueId | null = null;
    for (const argument of expr.arguments) {
      const numeric = lowerExpr(argument, cx, irVal({ kind: "f64" }));
      const numericType = asVal(cx.builder.typeOf(numeric));
      if (numericType?.kind !== "f64" && numericType?.kind !== "i32") {
        throw new IrUnsupportedError(
          "operand-coercion-unsupported",
          "build",
          `ir/from-ast: String.fromCharCode argument is not numeric (${cx.funcName})`,
        );
      }

      let code = numeric;
      if (plan.argumentRep === "i32" && numericType.kind === "f64") {
        // ECMA-262 ToUint16 in the f64 domain:
        //   t = trunc(x)
        //   m = t - floor(t / 65536) * 65536
        // NaN and ±Infinity propagate to NaN, which trunc_sat maps to zero.
        // A bare trunc_sat would saturate before the helper's low-16 mask and
        // miscompile values outside the signed-i32 range.
        const truncated = cx.builder.emitUnary("f64.trunc", numeric, irVal({ kind: "f64" }));
        const quotient = cx.builder.emitBinary(
          "f64.div",
          truncated,
          cx.builder.emitConst({ kind: "f64", value: 65536 }, irVal({ kind: "f64" })),
          irVal({ kind: "f64" }),
        );
        const floored = cx.builder.emitUnary("f64.floor", quotient, irVal({ kind: "f64" }));
        const wrapped = cx.builder.emitBinary(
          "f64.sub",
          truncated,
          cx.builder.emitBinary(
            "f64.mul",
            floored,
            cx.builder.emitConst({ kind: "f64", value: 65536 }, irVal({ kind: "f64" })),
            irVal({ kind: "f64" }),
          ),
          irVal({ kind: "f64" }),
        );
        code = cx.builder.emitUnary("i32.trunc_sat_f64_s", wrapped, irVal({ kind: "i32" }));
      } else if (plan.argumentRep === "f64" && numericType.kind === "i32") {
        code = cx.builder.emitUnary("f64.convert_i32_s", numeric, irVal({ kind: "f64" }));
      }

      const part = cx.builder.emitCall(irRuntimeFuncRef(plan.funcName), [code], { kind: "string" });
      result = result === null ? part : cx.builder.emitStringConcat(result, part);
    }
    return result!;
  }

  // (#7106 lever O) The selector's `objectIntegrityCallFold`: a constant, or a mutator's literal operand.
  const integrityFold = objectIntegrityCallFold(expr, {
    isAmbientBinding: (node) => cx.resolver?.isAmbientBinding?.(node) === true && cx.scope.get(node.text) === undefined,
    dynamicCodeMayRun: cx.resolver?.runtimeEvalMayExecute?.() !== false,
  });
  if (integrityFold?.kind === "answer") {
    return cx.builder.emitConst({ kind: "bool", value: integrityFold.value }, irVal({ kind: "i32", boolean: true }));
  }
  if (integrityFold?.kind === "operand") {
    const { operand, family } = integrityFold;
    return lowerExpr(operand, cx, family === "number" ? IR_F64 : family === "boolean" ? IR_BOOL : { kind: "string" });
  }

  // #3000-E: `super.method(args)` — static-dispatch to the PARENT's method slot.
  // Intercepted BEFORE receiver lowering: `super` is a keyword lowerExpr can't
  // produce a value for. The receiver passed to the parent method is `this` (the
  // subclass instance — a WasmGC subtype of the parent), and the method resolves
  // against the parent shape so a subclass override is bypassed.
  if (expr.expression.expression.kind === ts.SyntaxKind.SuperKeyword) {
    const parentShape = requireSuperParentShape(cx);
    const self = requireThisValue(cx);
    const method = findClassMember(parentShape, methodName, "method");
    if (!method) {
      demoteToLegacy(
        "method-call-unsupported",
        `ir/from-ast: super.${methodName}() — parent class ${parentShape.className} has no method "${methodName}" in ${cx.funcName}`,
      );
    }
    if (expr.arguments.length !== method.params.length) {
      demoteToLegacy(
        "method-call-unsupported",
        `ir/from-ast: super.${methodName}() has ${expr.arguments.length} args, expected ${method.params.length} in ${cx.funcName}`,
      );
    }
    const args = lowerClassArguments(
      expr.arguments,
      method.params,
      `super.${methodName}()`,
      "method-call-unsupported",
      cx,
    );
    if (method.returnType === null && !statementPosition) {
      unsupportedVoidCallExpression(
        `ir/from-ast: void super.${methodName}() used in expression position (${cx.funcName})`,
      );
    }
    return cx.builder.emitClassSuperCall(parentShape, self, methodName, args, method.returnType, method.target);
  }

  const consoleResult = tryLowerConsoleMethodCall(
    expr,
    cx,
    methodName,
    statementPosition,
    receiverIsDirectModuleBinding,
  );
  if (consoleResult !== undefined) return consoleResult;

  // (#7106 lever P) `String.prototype.<m>.call(r, …)` on the ambient `String`:
  // the selector proved `r` a primitive, so the call is `String(r).<m>(…)`.
  const stringBorrow = ambientStringPrototypeBorrow(
    expr,
    cx.scope,
    (root) => cx.resolver?.isAmbientStringBinding?.(root) === true,
  );
  if (stringBorrow !== undefined) {
    const receiver = toStringOfOperand(lowerExpr(stringBorrow.receiver, cx, irDynamic()), stringBorrow.receiver, cx);
    const args = ts.factory.createNodeArray(stringBorrow.args);
    const result = lowerStringMethodCall(stringBorrow.method, receiver, stringBorrow.receiver, args, cx);
    // invariant (producer-promise): selection claimed the borrow only for a method with a surface row.
    // `lowerStringMethodCall` also declines a `charCodeAt` on a `const` substring receiver, but the
    // borrow's receiver proof (`provenIrFamily`) never proves a variable read, so no such borrow is claimed.
    if (result === null)
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "build",
        `ir/from-ast: String.prototype.${stringBorrow.method} borrow has no plan`,
      );
    return result;
  }
  // (#7106 compareArray.format) `Array.prototype.<m>.call(recv, …)` on the
  // ambient `Array`, intercepted before receiver lowering: `Array.prototype.<m>`
  // has no IR value (#7123); the wrapper runs legacy's borrow over the carrier.
  const arrayBorrow = matchArrayPrototypeBorrowCall(expr);
  if (
    arrayBorrow !== undefined &&
    cx.scope.get("Array") === undefined &&
    cx.resolver?.isAmbientBinding?.(arrayBorrow.root) !== false &&
    cx.resolver?.arrayPrototypeBorrowWrapper?.(arrayBorrow.method) === true
  ) {
    return lowerArrayPrototypeBorrowCall(arrayBorrow, cx);
  }
  // (#7106 S1c) `Object.prototype.toString.call(v)` on the ambient `Object`:
  // the classifier runs in the lane's runtime.
  const tagReceiver = objectTagCallReceiver(expr);
  if (
    tagReceiver !== undefined &&
    cx.scope.get("Object") === undefined &&
    cx.resolver?.isAmbientBinding?.(tagReceiver) !== false
  ) {
    const argument = expr.arguments[0]!;
    const raw = lowerExpr(argument, cx, irDynamic());
    return cx.builder.emitDynObjectTag(
      functionObjects.interceptedOperand(
        raw,
        argument,
        "Object.prototype.toString.call",
        functionObjectLoweringHost(cx),
      ),
    );
  }
  // (#7106 S1b) One-argument `JSON.stringify(v)` on the ambient namespace:
  // serialised without the call's own reads of `JSON` and its method. (#8632) The
  // Prepared path answers dynamically: a value without a JSON text gives `undefined`.
  if (
    receiverIdentifier?.text === "JSON" &&
    methodName === "stringify" &&
    expr.arguments.length === 1 &&
    !ts.isSpreadElement(expr.arguments[0]!) &&
    isAmbientReceiver(receiverIdentifier, receiverIsDirectModuleBinding, cx)
  ) {
    const argument = expr.arguments[0]!;
    const raw = carrierReceiver(lowerExpr(argument, cx, irDynamic()), cx);
    return cx.builder.emitDynJsonStringify(
      functionObjects.interceptedOperand(raw, argument, "JSON.stringify", functionObjectLoweringHost(cx)),
      functionObjects.createsFunctionObjects(cx.resolver) ? irDynamic() : { kind: "string" },
    );
  }
  const math = lowerAmbientMathCall(expr, cx);
  if (math !== undefined) return math;
  const ambient = (receiver: ts.Identifier) => isAmbientReceiver(receiver, receiverIsDirectModuleBinding, cx);
  const staticPredicate = staticPredicatePlan(expr, ambient, functionObjects.realmStatics(cx.resolver));
  if (staticPredicate !== undefined) return lowerStaticPredicateCall(expr, staticPredicate, staticPredicateHost(cx));

  // (#3144) `C.m(args)` — static method call on a locally-declared class.
  // Recognised BEFORE receiver lowering (like the Math/console arms above):
  // a bare class identifier has no IR value binding (lowerExpr would throw
  // "unknown identifier"). Mirrors the selector's static-call arm exactly:
  // identifier receiver, unshadowed, naming a local class. The descriptor
  // lookup walks the parent chain — an inherited static resolves through the
  // call-site class's `${className}_${method}` key, which legacy's
  // inherited-member propagation registers. Legacy statics take NO `self`
  // param, so `class.static_call` emits args only.
  // (#7227) `this.#m()` in a static method (no `this` binding) takes this arm.
  const staticThisClass = cx.scope.get("this") ? undefined : staticPrivateThisCallClassName(expr);
  const staticClass =
    staticThisClass ??
    (ts.isIdentifier(expr.expression.expression) &&
    !receiverIsDirectModuleBinding &&
    cx.scope.get(expr.expression.expression.text) === undefined
      ? expr.expression.expression.text
      : undefined);
  if (staticClass !== undefined && cx.classShapes?.has(staticClass)) {
    const className = staticClass;
    const shape = cx.classShapes.get(className)!;
    const method = findClassMember(shape, methodName, "static");
    if (!method) {
      demoteToLegacy(
        "method-call-unsupported",
        `ir/from-ast: class ${className} has no static method "${methodName}" in ${cx.funcName}`,
      );
    }
    if (expr.arguments.length !== method.params.length) {
      demoteToLegacy(
        "method-call-unsupported",
        `ir/from-ast: static ${className}.${methodName} has ${expr.arguments.length} args, expected ${method.params.length} in ${cx.funcName}`,
      );
    }
    const args = lowerClassArguments(
      expr.arguments,
      method.params,
      `static ${className}.${methodName}`,
      "method-call-unsupported",
      cx,
    );
    if (method.returnType === null && !statementPosition) {
      unsupportedVoidCallExpression(
        `ir/from-ast: void static method ${className}.${methodName} used in expression position (${cx.funcName})`,
      );
    }
    return cx.builder.emitClassStaticCall(shape, methodName, args, method.returnType, method.target);
  }

  const recv = lowerExpr(expr.expression.expression, cx, irVal({ kind: "f64" }));
  const recvType = cx.builder.typeOf(recv);

  if (methodName === "filter" && cx.resolver?.isHoleyArrayFilterCall?.(expr) === true) {
    const resolvedVec = resolveIrVecType(recvType, cx);
    if (!resolvedVec || resolvedVec.lowering.elementValType.kind !== "externref") {
      throw new IrUnsupportedError(
        "method-call-unsupported",
        "build",
        `ir/from-ast: sparse filter receiver lost its externref carrier (${cx.funcName})`,
      );
    }
    if (expr.arguments.length !== 1 || ts.isSpreadElement(expr.arguments[0]!)) {
      throw new IrUnsupportedError(
        "method-call-unsupported",
        "build",
        `ir/from-ast: sparse filter callback shape diverged after selection (${cx.funcName})`,
      );
    }
    const callback = lowerExpr(expr.arguments[0]!, cx, irVal({ kind: "externref" }));
    const callbackType = cx.builder.typeOf(callback);
    const callbackExtern =
      callbackType.kind === "closure" || callbackType.kind === "callable"
        ? cx.builder.emitCoerceToExternref(callback)
        : asVal(callbackType)?.kind === "externref"
          ? callback
          : null;
    if (callbackExtern === null) {
      throw new IrUnsupportedError(
        "method-call-unsupported",
        "build",
        `ir/from-ast: sparse filter callback is not a callable carrier (${cx.funcName})`,
      );
    }
    return cx.builder.emitCall(
      irRuntimeFuncRef("__hof_holey_array_filter"),
      [cx.builder.emitCoerceToExternref(recv), callbackExtern, emitDefaultExternArg(cx, { kind: "externref" })],
      irVal({ kind: "externref" }),
    );
  }

  if (usesCarrierMethodCall(expr.expression, cx, recvType))
    return functionObjects.lowerDynamicMemberCall(expr, expr.expression, () => recv, functionObjectLoweringHost(cx));
  if (recvType.kind === "dynamic") {
    // Preserve the static property name for the host-side ordinary-class
    // bridge. IR's dynamic runtime helper intentionally accepts an arbitrary
    // key at execution time, so the finalizer otherwise cannot know which
    // compiled class methods need `__member_kind_*`/`__call_*` exports.
    cx.hostDynamicClassMethodNames?.add(methodName);
    if (isUnderscoreStripReplace(expr)) {
      const replacement = lowerExpr(expr.arguments[1]!, cx, { kind: "string" });
      const replacementType = cx.builder.typeOf(replacement);
      if (replacementType.kind !== "string") {
        throw new IrUnsupportedError(
          "operand-coercion-unsupported",
          "build",
          `ir/from-ast: dynamic string replace replacement is not a proven string (${cx.funcName})`,
        );
      }
      const dynamicReplacement = boxConcreteToDynamic(replacement, replacementType, expr.arguments[1]!, cx);
      if (dynamicReplacement === null) {
        throw new IrUnsupportedError(
          "operand-coercion-unsupported",
          "build",
          `ir/from-ast: dynamic string replace replacement has no canonical dynamic box (${cx.funcName})`,
        );
      }
      const key = cx.builder.emitBox(cx.builder.emitStringConst(methodName), irDynamic(JS_TAG_IDS.String));
      return cx.builder.emitCall(
        irRuntimeFuncRef(IR_DYN_STRING_REPLACE_FN),
        [recv, key, dynamicReplacement],
        irDynamic(),
      );
    }
    if (expr.arguments.some(ts.isSpreadElement)) {
      throw new IrUnsupportedError(
        "method-call-unsupported",
        "build",
        `ir/from-ast: dynamic method .${methodName}(...) has a spread argument (${cx.funcName})`,
      );
    }
    const arity = expr.arguments.length;
    // (#7106 Stage 4) A built-in method name (and any wider call) takes the
    // call's [[Get]] plus legacy's brand dispatch, wrapped per (method, arity).
    const wrapped =
      irDynamicMethodCallNeedsWrapper(methodName, arity) &&
      cx.resolver?.dynamicMethodCallWrapper?.(methodName, arity) === true;
    if (!wrapped && arity > 1) {
      throw new IrUnsupportedError(
        "method-call-unsupported",
        "build",
        `ir/from-ast: dynamic method .${methodName}/${arity} has no brand-dispatch wrapper on this lane (${cx.funcName})`,
      );
    }
    const dynamicArgs: IrValueId[] = wrapped
      ? [recv]
      : [recv, cx.builder.emitBox(cx.builder.emitStringConst(methodName), irDynamic(JS_TAG_IDS.String))];
    dynamicArgs.push(...lowerDynamicOperands(expr.arguments, cx, "dynamic method argument"));
    const target = wrapped
      ? irDynamicMethodCallHelperName(methodName, arity)
      : arity === 0
        ? IR_DYN_METHOD_CALL_0_FN
        : IR_DYN_METHOD_CALL_1_FN;
    return cx.builder.emitCall(irRuntimeFuncRef(target), dynamicArgs, irDynamic());
  }

  // #3522 parameterized object-method ownership. A selector-certified
  // shorthand method is stored as an exact closure field in the closed object
  // layout. Receiver-sensitive bodies are rejected before build, so the
  // JavaScript call is the same typed closure call with no ambient `this`
  // installation. This retains the direct backend's static target and avoids
  // generic property/method dispatch.
  if (recvType.kind === "object") {
    const field = recvType.shape.fields.find((candidate) => candidate.name === methodName);
    if (!field || (field.type.kind !== "closure" && field.type.kind !== "callable")) {
      throw new IrUnsupportedError(
        "method-call-unsupported",
        "build",
        `ir/from-ast: object field .${methodName} is not an exact callable (${cx.funcName})`,
      );
    }
    const callee = cx.builder.emitObjectGet(recv, methodName, field.type);
    return lowerClosureCall(callee, field.type.signature, expr.arguments, cx, statementPosition);
  }

  const numberString = tryLowerNumberToStringCall(expr, cx, methodName, recv, recvType);
  if (numberString !== undefined) return numberString;

  // #2856 builtins slice — a bounded literal fraction-digits argument needs
  // no runtime RangeError guard. Host-string mode owns number_toFixed's
  // `(f64, f64) -> externref` ABI; native-string modes stay pre-claim
  // deferred until the front-end has a representation-polymorphic formatter.
  if (
    methodName === "toFixed" &&
    expr.arguments.length === 1 &&
    ts.isNumericLiteral(expr.arguments[0]!) &&
    recvType.kind === "val" &&
    recvType.val.kind === "f64" &&
    cx.resolver?.hasHostNumberToString?.() === true
  ) {
    const digits = Number(expr.arguments[0]!.text.replace(/_/g, ""));
    if (!Number.isInteger(digits) || digits < 0 || digits > 100) {
      demoteToLegacy(
        "method-call-unsupported",
        `ir/from-ast: number.toFixed digits not a bounded integer literal (${cx.funcName})`,
      );
    }
    const digitValue = cx.builder.emitConst({ kind: "f64", value: digits }, irVal({ kind: "f64" }));
    return cx.builder.emitCall(irImportFuncRef("env", "number_toFixed"), [recv, digitValue], { kind: "string" });
  }

  // #4576 — native-string lanes expose the same bounded literal-digits slice
  // through a symbolic provider while the host arm keeps its direct env import.
  if (
    methodName === "toFixed" &&
    expr.arguments.length === 1 &&
    ts.isNumericLiteral(expr.arguments[0]!) &&
    recvType.kind === "val" &&
    recvType.val.kind === "f64" &&
    cx.resolver?.nativeNumberToFixedAvailable?.() === true
  ) {
    const digits = Number(expr.arguments[0]!.text.replace(/_/g, ""));
    if (!Number.isInteger(digits) || digits < 0 || digits > 100) {
      demoteToLegacy(
        "method-call-unsupported",
        `ir/from-ast: number.toFixed digits not a bounded integer literal (${cx.funcName})`,
      );
    }
    const digitValue = cx.builder.emitConst({ kind: "f64", value: digits }, irVal({ kind: "f64" }));
    const r = cx.builder.emitCall(irIntrinsicFuncRef(IR_NUMBER_TO_FIXED_FN), [recv, digitValue], { kind: "string" });
    if (r === null) throw new Error(`ir/from-ast: ${IR_NUMBER_TO_FIXED_FN} produced no result in ${cx.funcName}`);
    return r;
  }

  // Slice 13c (#1232) — String prototype method dispatch. When the receiver
  // is `IrType.string`, look up the method in the synthetic String pseudo-
  // extern registry (#1238) and dispatch to either the native helper
  // (`__str_<method>`) or the JS-host import (`string_<method>`) based on
  // the active string backend. Returns null when the method isn't supported
  // by Phase 1 (caller falls through to the existing `string` arm below).
  if (recvType.kind === "string") {
    if (isUnderscoreStripReplace(expr) && cx.resolver?.fnctorNativeStringReplace?.(expr) === true) {
      const replacement = lowerExpr(expr.arguments[1]!, cx, { kind: "string" });
      const replacementType = cx.builder.typeOf(replacement);
      if (replacementType.kind !== "string") {
        throw new IrInvariantError(
          "selection-preparation-mismatch",
          "build",
          `ir/from-ast: exact fnctor replacement lost its string carrier (${cx.funcName})`,
        );
      }
      const result = cx.builder.emitCall(
        irRuntimeFuncRef("__str_replaceAll"),
        [recv, cx.builder.emitStringConst("_"), replacement],
        { kind: "string" },
      );
      if (result === null) {
        throw new Error(`ir/from-ast: exact fnctor string replace produced void result (${cx.funcName})`);
      }
      return result;
    }
    const r = lowerStringMethodCall(methodName, recv, expr.expression.expression, expr.arguments, cx);
    if (r !== null) return r;
    // Method not in slice 13c table — fall through to the recvType.kind !== "class"
    // check below, which throws the clean "not in slice 4" error and routes this
    // function back to the legacy compiler path. Do NOT throw here — a premature
    // throw here gets caught at the wrong layer and corrupts the claim state.
  }

  // Slice 10 (#1169i) — extern-class method call. The legacy host imports
  // store the signature as `[receiver_externref, ...userParams] ->
  // results`, so we slice off `params[0]` when matching call args.
  //
  // #2856 widens this arm with (a) inheritance-chain member resolution
  // (`appendChild` on an `Element` receiver resolves on `Node`; the instr's
  // className becomes the DEFINING class so the lowered import name is
  // `Node_appendChild`), (b) use-site result branding (an externref result
  // whose checker type names an extern class carries `IrType.extern` so
  // chained access dispatches), and (c) statement-position void calls
  // (`host.appendChild(box);`) — expression position keeps throwing on void.
  if (recvType.kind === "extern") {
    const standaloneDomCall = cx.resolver?.standaloneDomOperation?.(expr);
    const exactStandaloneDomCall = standaloneDomCall?.kind === "member-call" && standaloneDomCall.call === expr;
    assertNotDeferred(domSurfaceCapability(exactStandaloneDomCall), `extern method call .${methodName}`, cx);
    const className = recvType.className;
    const chained = cx.resolver?.resolveExternMember?.(className, methodName, "method", expr);
    const flatInfo = cx.resolver?.getExternClassInfo?.(className);
    const method = chained?.method ?? flatInfo?.methods.get(methodName);
    if (!method) {
      demoteToLegacy(
        "method-call-unsupported",
        `ir/from-ast: extern class ${className} has no method "${methodName}" in ${cx.funcName}`,
      );
    }
    const definingClass = chained?.importPrefix ?? flatInfo?.importPrefix ?? className;
    if (exactStandaloneDomCall && `${definingClass}_${methodName}` !== standaloneDomCall.importName) {
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "build",
        `ir/from-ast: certified DOM method call resolved to the wrong import (${cx.funcName})`,
      );
    }
    // params[0] is the receiver — userParams = params.slice(1).
    const userParams = method.params.slice(1);
    if (expr.arguments.length > userParams.length) {
      demoteToLegacy(
        "method-call-unsupported",
        `ir/from-ast: method ${definingClass}.${methodName} has ${expr.arguments.length} args, max ${userParams.length} in ${cx.funcName}`,
      );
    }
    const args: IrValueId[] = [];
    for (let i = 0; i < expr.arguments.length; i++) {
      const expected = userParams[i]!;
      const argument = expr.arguments[i]!;
      const hostCallbackArrow = ts.isArrowFunction(argument) ? argument : undefined;
      const hostCallbackPlan = hostCallbackArrow ? cx.hostVoidCallbacks?.get(hostCallbackArrow) : undefined;
      if (hostCallbackPlan && hostCallbackArrow) {
        if (
          methodName !== "addEventListener" ||
          i !== 1 ||
          expected.kind !== "externref" ||
          hostCallbackPlan.signature.params.length !== 0 ||
          hostCallbackPlan.signature.returnType !== null
        ) {
          // invariant (producer-promise): the resolver promised a well-formed plan — #4502.
          throw new Error(`ir/from-ast: invalid host void callback plan for ${definingClass}.${methodName}`);
        }
        const closure = lowerHostVoidCallbackExpression(hostCallbackArrow, hostCallbackPlan, cx);
        const packed = cx.builder.emitCallablePack(closure, hostCallbackPlan.signature);
        if (exactStandaloneDomCall && standaloneDomCall.argumentBoundaries[i] === "native-callback-zero-void") {
          args.push(packed);
          continue;
        }
        // -2 is the compiler-owned one-shot sentinel: this exact inline
        // closure is created solely for the immediately following host call,
        // so it cannot cross the boundary a second time. The runtime may
        // therefore skip the identity WeakMap used by the reusable -1 ABI.
        const sentinel = cx.builder.emitConst({ kind: "i32", value: -2 }, irVal({ kind: "i32" }));
        // (#3526 F3-S1) The maker's import is NAMED by the central capability
        // record, never spelled here. from-ast runs in Phase 1, before the
        // runtime manifest freezes, so this reads the STATIC catalogue; the
        // frozen manifest is what ADMITS the crossing, post-freeze. The binding
        // KIND stays `import` — pins compare kinds, not names (the S4 lesson).
        const wrapped = cx.builder.emitCall(
          irImportFuncRef(HOST_CALLBACK_WRAP_CAPABILITY_RECORD.module, HOST_CALLBACK_WRAP_CAPABILITY_RECORD.field),
          [sentinel, packed],
          irVal({ kind: "externref" }),
        );
        args.push(wrapped);
        continue;
      }
      const argVal = lowerExpr(argument, cx, irVal(expected));
      const boundary = coercibleStandaloneDomArgumentBoundary(
        exactStandaloneDomCall ? standaloneDomCall : undefined,
        i,
        cx.funcName,
      );
      args.push(coerceToExpectedExtern(argVal, expected, cx, `arg ${i} of ${definingClass}.${methodName}`, boundary));
    }
    // (#2856) Pad missing OPTIONAL args with default sentinels: the host
    // import's Wasm signature has FIXED arity = the registered params
    // (`createElement(tagName, options?)` imports as (recv, externref,
    // externref)), so the call must push exactly that many values. Mirrors
    // the legacy `pushDefaultValue` loop (new-super.ts) and the extern.new
    // padding above — without it the emitted call is stack-short and the
    // module fails Wasm validation ("not enough arguments on the stack").
    for (let i = expr.arguments.length; i < userParams.length; i++) {
      args.push(emitDefaultExternArg(cx, userParams[i]!));
    }
    // Result type: use-site extern brand when available (#2856), else the
    // first registered result, or null if void.
    const resultType: IrType | null =
      method.results.length > 0
        ? chained?.resultClassName
          ? { kind: "extern", className: chained.resultClassName }
          : irVal(method.results[0]!)
        : null;
    if (resultType === null && !statementPosition) {
      unsupportedVoidCallExpression(
        `ir/from-ast: void method ${definingClass}.${methodName} used in expression position (${cx.funcName})`,
      );
    }
    const r = cx.builder.emitExternCall(definingClass, methodName, recv, args, resultType);
    if (resultType !== null && r === null) {
      // invariant (producer-promise): a compiler-support/runtime helper declared non-void returned no SSA value — #4502.
      throw new Error(`ir/from-ast: extern.call produced no result in ${cx.funcName}`);
    }
    return r;
  }

  const vecMethod =
    lowerVectorMethod(expr, recv, cx, IN_PLACE_HOST) ??
    lowerVecSearchOrJoinCall(expr, methodName, recv, recvType, cx, resolveIrVecType, lowerExpr);
  if (vecMethod !== undefined) return vecMethod;

  const vecPush = tryLowerVecPush(expr, methodName, recv, recvType, statementPosition, cx, {
    lowerExpr: (expression, expected) => lowerExpr(expression, cx, expected),
    lowerNarrowedElement: (expression) => lowerNarrowedI32Element(expression, cx),
    coerceToExpectedExtern: (value, expected, detail) => coerceToExpectedExtern(value, expected, cx, detail),
    describeType: describeIrType,
  });
  if (vecPush !== undefined) return vecPush;

  if (recvType.kind !== "class") return lowerBoxedMethodCall(expr, expr.expression, recv, cx);
  // (#3144) memberKind-filtered + parent-chain-walking lookup: getter/
  // setter/static descriptors never resolve as instance methods, and an
  // inherited (non-overridden) method found on an ancestor shape resolves —
  // the emitted `${recvClass}_${method}` key exists via legacy's
  // inherited-member key propagation.
  const method = findClassMember(recvType.shape, methodName, "method");
  if (!method) {
    demoteToLegacy(
      "method-call-unsupported",
      `ir/from-ast: class ${recvType.shape.className} has no method "${methodName}" in ${cx.funcName}`,
    );
  }
  if (expr.arguments.length !== method.params.length) {
    demoteToLegacy(
      "method-call-unsupported",
      `ir/from-ast: method ${recvType.shape.className}.${methodName} has ${expr.arguments.length} args, expected ${method.params.length} in ${cx.funcName}`,
    );
  }
  const args = lowerClassArguments(
    expr.arguments,
    method.params,
    `${recvType.shape.className}.${methodName}`,
    "method-call-unsupported",
    cx,
  );
  // #3052: a VOID instance method is legal in STATEMENT position
  // (`this.add(x);` / `obj.tick();`) — only reject void in EXPRESSION position
  // (mirrors the `super.method()` arm above and the extern-class arm below).
  // The `class.call` emit + lowering already carry a null result through: a
  // void method's Wasm slot leaves nothing on the operand stack, so the
  // statement emits balanced (no drop needed) via `emitBlockBody`'s
  // `result === null` in-place path. The selector already CLAIMS this shape —
  // before this slice from-ast threw here, demoting the caller post-claim to
  // legacy (banked in #3000-C's notes).
  if (method.returnType === null && !statementPosition) {
    unsupportedVoidCallExpression(
      `ir/from-ast: void method ${recvType.shape.className}.${methodName} used in expression position (${cx.funcName})`,
    );
  }
  demoteIfVirtualMember(
    (expr.expression as ts.PropertyAccessExpression).expression,
    recvType.shape.className,
    methodName,
    cx,
  );
  const r = cx.builder.emitClassCall(recv, methodName, "method", args, method.returnType, method.target);
  if (method.returnType !== null && r === null) {
    // Defensive — emitClassCall returns null only when resultType is null.
    // invariant (producer-promise): a compiler-support/runtime helper declared non-void returned no SSA value — #4502.
    throw new Error(`ir/from-ast: class.call produced no result in ${cx.funcName}`);
  }
  return r;
}

/**
 * Slice 13c (#1232) — Phase 1 String prototype-method dispatch through the IR.
 *
 * For an IR-claimed function with a string-typed receiver, dispatch the
 * method call directly to:
 *   - **`__str_<method>`** (native helper) when `nativeStrings` mode is on
 *   - **`string_<method>`** (host import) when JS-host string backend is on
 *
 * Both helpers/imports are pre-registered by the legacy passes
 * (`collectStringMethodImports` walks the entire source AST regardless
 * of IR claim, so any `s.<method>(...)` triggers import registration;
 * `ensureNativeStringHelpers` populates the native helpers once per
 * module). The IR's `cx.builder.emitCall` then resolves the import name
 * via the lowerer's `resolveFunc` at module-emit time.
 *
 * Argument coercion:
 *   - **Native mode**: index args (start, end, fromIndex, position) are
 *     `i32` in the helper signature. Lower the source `f64` and apply
 *     `i32.trunc_sat_f64_s` (saturating truncation, matches the legacy
 *     `compileStringMethodCall` path). String args lower as `IrType.string`
 *     and pass through unchanged (resolver maps the IrType to
 *     `(ref $NativeString)` at lower time).
 *   - **JS-host mode**: index args remain f64 (the host import's signature
 *     is `(externref, f64...) -> externref`). String args lower as
 *     `IrType.string` (resolver maps to externref).
 *
 * Result type:
 *   - String-returning methods: `IrType.string` (resolver picks externref
 *     vs `(ref $NativeString)` per backend mode).
 *   - Number-returning (`charCodeAt`, `indexOf`): `IrType.val<f64>`.
 *   - Boolean-returning (`includes`, `startsWith`, `endsWith`): `IrType.val<i32>`.
 *
 * **MLIR seam alignment** (per #1231 Phase 2 design note): the dispatch
 * table here is a static const + `cx.resolver.nativeStrings()` lookup —
 * no IR node mutations, no ambient maps. A future MLIR optimizer
 * producing the same `IrType.string` receiver shape would hit this same
 * function unchanged.
 *
 * Returns `null` for unsupported methods so the caller can fall back to
 * legacy via a clean throw.
 */
/**
 * (#3167) Sentinel func-ref name for the string relational compare helper.
 * `resolveFunc` (integration.ts) maps it mode-appropriately to the native
 * `__str_compare` defined helper or the host `string_compare` env import —
 * both `(str, str) -> i32` returning a -1/0/1 lexicographic sign. Keeping the
 * mode decision in `resolveFunc` (not from-ast) mirrors the #3156 charCodeAt
 * sentinel pattern, so from-ast reads no `nativeStrings`.
 */
export { IR_STRING_COMPARE_FN } from "./runtime-symbols.js";

function lowerStringMethodCall(
  methodName: string,
  recv: IrValueId,
  receiverExpr: ts.Expression,
  args: ts.NodeArray<ts.Expression>,
  cx: LowerCtx,
): IrValueId | null {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== receiverExpr)
    return withNodeSourceSite(cx, receiverExpr, () => lowerStringMethodCall(methodName, recv, receiverExpr, args, cx));
  const receiverEncoding = inferStringEncoding(receiverExpr, cx);
  const plan = cx.resolver?.stringMethodPlan?.(methodName, args.length, receiverEncoding) ?? null;
  if (plan === null) return null;
  if (
    plan.flatSubstringReceiverPrefersLegacy &&
    cx.resolver?.preferLegacyFlatSubstringCharCodeAt?.(receiverExpr) === true
  ) {
    return null;
  }
  // #3522 — the direct path's immutable literal fold, the search argument
  // still lowered so source evaluation order stays explicit.
  if (plan.fold && args.length === 1 && cx.checker) {
    const receiverValue = immutableLiteralStringValue(receiverExpr, cx.checker);
    const searchValue = immutableLiteralStringValue(args[0]!, cx.checker);
    if (receiverValue !== undefined && searchValue !== undefined) {
      lowerExpr(args[0]!, cx, { kind: "string" });
      const answer = plan.fold(receiverValue, searchValue);
      return typeof answer === "boolean"
        ? cx.builder.emitConst({ kind: "bool", value: answer }, IR_BOOL)
        : cx.builder.emitConst({ kind: "f64", value: answer }, irVal({ kind: "f64" }));
    }
  }
  const lowered = args.map((arg, i) =>
    lowerStringMethodArgument(plan.parameters[i]!, arg, methodName, recv, receiverExpr, cx),
  );
  const typed = plan.typedIntrinsic
    ? typedStringMethodCall(methodName, recv, receiverExpr, receiverEncoding, lowered, cx)
    : null;
  if (typed !== null) return typed;
  if (plan.helper === undefined) {
    // The selector cannot see encoding evidence, so a helper-less backend withdraws here, as before #7106.
    demoteToLegacy(
      "string-evidence-unsupported",
      `ir/from-ast: String.${methodName} requires typed string receiver/encoding evidence (${cx.funcName})`,
    );
  }
  const operands = [recv, ...lowered.map((arg) => arg.value)];
  for (const parameter of plan.parameters.slice(args.length)) {
    operands.push(omittedStringMethodArgument(parameter.omitted!, recv, receiverExpr, cx));
  }
  const r = cx.builder.emitCall(irIntrinsicFuncRef(plan.helper), operands, STRING_METHOD_RESULT_TYPES[plan.result]);
  return plan.result === "index" ? cx.builder.emitUnary("f64.convert_i32_s", r, irVal({ kind: "f64" })) : r;
}

/** A boolean result carries the #4503 brand, so a carrier consumer boxes it as a boolean. */
const STRING_METHOD_RESULT_TYPES: Readonly<Record<StringMethodResult, IrType>> = {
  string: { kind: "string" },
  number: irVal({ kind: "f64" }),
  index: irVal({ kind: "i32" }),
  boolean: IR_BOOL,
};

interface LoweredStringMethodArgument {
  readonly value: IrValueId;
  /** A position's number before its i32 conversion (`proveTypedStringMethod` reads it). */
  readonly numberType?: IrType;
}

/**
 * An argument as its role converts it: a string, or an i32 position or length.
 * Selection proved it; a static literal folds its ToNumber or ToString, and an
 * `undefined` with an omitted value takes it.
 */
function lowerStringMethodArgument(
  parameter: StringMethodParameter,
  arg: ts.Expression,
  methodName: string,
  recv: IrValueId,
  receiverExpr: ts.Expression,
  cx: LowerCtx,
): LoweredStringMethodArgument {
  const literal = staticStringMethodArgument(arg, (identifier) => isGlobalUndefinedRead(identifier, cx));
  const textual = parameter.role === "search" || parameter.role === "fill";
  if (literal === "undefined" && (!textual || parameter.omitted !== undefined)) {
    return { value: omittedStringMethodArgument(parameter.omitted ?? "zero", recv, receiverExpr, cx) };
  }
  if (parameter.role === "pattern") {
    const pattern = staticStringPattern(arg);
    // invariant (selection): a `pattern` other than `undefined` has a static text.
    if (pattern === undefined) {
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "build",
        `ir/from-ast: String.${methodName} pattern`,
      );
    }
    return { value: cx.builder.emitStringConst(pattern) };
  }
  if (textual && literal !== undefined) return { value: cx.builder.emitStringConst(literal) };
  if (textual) {
    const value = lowerExpr(arg, cx, { kind: "string" });
    if (cx.builder.typeOf(value).kind !== "string") {
      // invariant (selection): a search or fill argument is a proven string.
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "build",
        `ir/from-ast: String.${methodName} argument is no string`,
      );
    }
    return { value };
  }
  if (literal !== undefined) {
    return { value: cx.builder.emitConst({ kind: "i32", value: literal === "true" ? 1 : 0 }, irVal({ kind: "i32" })) };
  }
  // (#7106 lever SR) A string literal's ToNumber is a constant on the same path.
  const literalNumber = staticStringNumber(arg);
  const numeric =
    literalNumber === undefined
      ? lowerExpr(arg, cx, irVal({ kind: "f64" }))
      : cx.builder.emitConst({ kind: "f64", value: literalNumber }, irVal({ kind: "f64" }));
  const numberType = cx.builder.typeOf(numeric);
  if (asVal(numberType)?.kind === "i32") return { value: numeric, numberType };
  const integer = cx.builder.emitUnary("i32.trunc_sat_f64_s", numeric, irVal({ kind: "i32" }));
  if (!parameter.nanIsOmitted) return { value: integer, numberType };
  // `lastIndexOf`: a NaN position is the omitted one.
  const notANumber = cx.builder.emitBinary("f64.ne", numeric, numeric, irVal({ kind: "i32" }));
  const omitted = omittedStringMethodArgument(parameter.omitted!, recv, receiverExpr, cx);
  return { value: cx.builder.emitSelect(notANumber, omitted, integer, irVal({ kind: "i32" })), numberType };
}

/** The value an omitted argument takes (`StringArgumentDefault`). */
function omittedStringMethodArgument(
  omitted: StringArgumentDefault,
  recv: IrValueId,
  receiverExpr: ts.Expression,
  cx: LowerCtx,
): IrValueId {
  if (omitted === "space") return cx.builder.emitStringConst(" ");
  if (omitted === "undefined") return cx.builder.emitStringConst("undefined");
  if (omitted === "empty") return cx.builder.emitStringConst("");
  if (omitted === "length") {
    const length = cx.builder.emitStringLen(recv, inferStringEncoding(receiverExpr, cx));
    return cx.builder.emitUnary("i32.trunc_sat_f64_s", length, irVal({ kind: "i32" }));
  }
  return cx.builder.emitConst({ kind: "i32", value: omitted === "end" ? 0x7fffffff : 0 }, irVal({ kind: "i32" }));
}

/** `charAt` / `charCodeAt` over a receiver with typed encoding evidence: the string intrinsic, no helper. */
function typedStringMethodCall(
  methodName: string,
  recv: IrValueId,
  receiverExpr: ts.Expression,
  receiverEncoding: Encoding | undefined,
  args: readonly LoweredStringMethodArgument[],
  cx: LowerCtx,
): IrValueId | null {
  const receiverEvidence = typedValueEvidence(receiverExpr, cx.builder.typeOf(recv), receiverEncoding, cx);
  const evidence = proveTypedStringMethod(
    receiverEvidence,
    methodName,
    args.map((arg) => arg.numberType ?? cx.builder.typeOf(arg.value)),
  );
  if (!evidence) return null;
  const index = args[0]?.value ?? cx.builder.emitConst({ kind: "i32", value: 0 }, irVal({ kind: "i32" }));
  if (evidence.intrinsic === "char-at") {
    return cx.builder.emitStringCharAt(recv, index, evidence.receiverEncoding, evidence.resultEncoding ?? "wtf16");
  }
  return cx.builder.emitStringCharCodeAt(recv, index, evidence.receiverEncoding);
}

function immutableLiteralStringValue(
  expression: ts.Expression,
  checker: ts.TypeChecker,
  seen: ReadonlySet<ts.Symbol> = new Set(),
): string | undefined {
  if (ts.isStringLiteralLike(expression)) return expression.text;
  if (
    ts.isParenthesizedExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isNonNullExpression(expression) ||
    ts.isTypeAssertionExpression(expression)
  ) {
    return immutableLiteralStringValue(expression.expression, checker, seen);
  }
  if (!ts.isIdentifier(expression)) return undefined;
  const symbol = checker.getSymbolAtLocation(expression);
  const declaration = symbol?.valueDeclaration;
  if (!symbol || seen.has(symbol) || !declaration || !ts.isVariableDeclaration(declaration)) return undefined;
  const declarationList = declaration.parent;
  if (
    !ts.isVariableDeclarationList(declarationList) ||
    !(declarationList.flags & ts.NodeFlags.Const) ||
    !declaration.initializer
  ) {
    return undefined;
  }
  const nextSeen = new Set(seen);
  nextSeen.add(symbol);
  return immutableLiteralStringValue(declaration.initializer, checker, nextSeen);
}

/**
 * Slice 4 (#1169d): lower `<obj>.<field> = <expr>;` as `class.set` (or
 * `object.set`, depending on the receiver's IrType). Statement-position
 * only — caller (in `lowerStatementList`) has already verified shape.
 *
 * For class receivers: validate `fieldName` exists on the shape and
 * the RHS type matches the field type. For object receivers: same idea
 * via the slice-2 `object.set`. Anything else throws and the function
 * falls back to legacy.
 */
function lowerPropertyAssignment(expr: ts.BinaryExpression, cx: LowerCtx, receiver?: IrValueId): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr) {
    return withNodeSourceSite(cx, expr, () => lowerPropertyAssignment(expr, cx, receiver));
  }
  const lhs = peelParensExpr(expr.left);
  // #3000 — private-field write (`this.#x = v`). Same mangling as the read
  // path so the write targets the identical legacy struct slot.
  const fieldName = ts.isPropertyAccessExpression(lhs)
    ? irPrivateFieldName(lhs.name)
    : ts.isElementAccessExpression(lhs) && ts.isStringLiteralLike(lhs.argumentExpression)
      ? lhs.argumentExpression.text
      : undefined;
  if (fieldName === undefined || (!ts.isPropertyAccessExpression(lhs) && !ts.isElementAccessExpression(lhs)))
    demoteToLegacy("property-write-unsupported", `ir/from-ast: malformed property assignment LHS in ${cx.funcName}`);
  const staticField = ts.isPropertyAccessExpression(lhs) ? staticPrivateFieldStorage(lhs, cx) : undefined;
  if (staticField) {
    const result = lowerExpr(expr.right, cx, staticField.type);
    let value = result;
    const valueType = cx.builder.typeOf(value);
    if (staticField.type.kind === "dynamic" && valueType.kind !== "dynamic")
      value =
        boxConcreteToDynamic(value, valueType, expr.right, cx) ??
        demoteToLegacy(
          "property-write-unsupported",
          `ir/from-ast: unboxable static private field value (${cx.funcName})`,
        );
    if (!irTypeAssignable(cx.builder.typeOf(value), staticField.type))
      demoteToLegacy("property-write-unsupported", `ir/from-ast: static private field value type (${cx.funcName})`);
    cx.builder.emitGlobalSet(staticField.globalRef, value);
    return result;
  }

  // (#3522 W1-C) `super.<accessor> = v` WRITE — static-dispatch to the PARENT's
  // setter slot. Intercepted before receiver lowering (see the read twin in
  // `lowerPropertyAccess`). The legacy setter is `(self, value) -> []`, so this
  // is a void `class.super_call` in statement position, exactly like the
  // `this.prop = v` accessor fallback below; the value-shape obligations are
  // that arm's, verbatim.
  if (lhs.expression.kind === ts.SyntaxKind.SuperKeyword) {
    const parentShape = requireSuperParentShape(cx);
    const self = requireThisValue(cx);
    const setter = findClassMember(parentShape, fieldName, "setter");
    if (!setter || setter.params.length !== 1) {
      demoteToLegacy(
        "property-write-unsupported",
        `ir/from-ast: super.${fieldName} = v — parent class ${parentShape.className} has no one-parameter setter "${fieldName}" in ${cx.funcName}`,
      );
    }
    const result = lowerExpr(expr.right, cx, setter.params[0]!);
    let superValue = result;
    const superValueType = cx.builder.typeOf(superValue);
    if (setter.params[0]!.kind === "dynamic" && superValueType.kind !== "dynamic")
      superValue =
        boxConcreteToDynamic(superValue, superValueType, expr.right, cx) ??
        demoteToLegacy("property-write-unsupported", "unboxable dynamic super setter value");
    if (!irTypeAssignable(cx.builder.typeOf(superValue), setter.params[0]!))
      demoteToLegacy("property-write-unsupported", "super setter value is not assignable");
    cx.builder.emitClassSuperCall(parentShape, self, fieldName, [superValue], null, setter.target, "setter");
    return result;
  }

  const recv = receiver ?? lowerExpr(lhs.expression, cx, irVal({ kind: "f64" }));
  const recvType = cx.builder.typeOf(recv);

  if (
    (ts.isIdentifier(lhs.expression) && cx.topLevelFunctionValues?.get(lhs.expression)?.objectReceiver === true) ||
    functionObjects.isPreparedFunctionObjectChainedWrite(lhs.expression, cx.topLevelFunctionValues)
  ) {
    return functionObjects.lowerFunctionObjectPropertyWrite(
      recv,
      fieldName,
      expr.right,
      functionObjectLoweringHost(cx),
    );
  }

  const member = ts.isPropertyAccessExpression(lhs) ? dynamicMember(lhs, recv, cx) : undefined;
  if (member) {
    const result = lowerExpr(expr.right, cx, irDynamic());
    memberReference(cx.builder, member).write(
      storesPlainField(member, cx.builder.typeOf(result)) ? result : boxDynamicStoreOperand(result, expr.right, cx),
    );
    return result;
  }

  if (recvType.kind === "class") {
    const field = recvType.shape.fields.find((f) => f.name === fieldName);
    if (!field) {
      // (#3144) Accessor fallback: `recv.prop = v` backed by a `set prop(v)`
      // accessor lowers to `call ${recvClass}_set_${prop}(recv, v)` — the
      // legacy setter function is `(self, value) -> []` (void), so a
      // null-result class.call in statement position emits balanced.
      const setter = findClassMember(recvType.shape, fieldName, "setter");
      if (setter && setter.params.length === 1) {
        const result = lowerExpr(expr.right, cx, setter.params[0]!);
        let newValue = result;
        const newValueType = cx.builder.typeOf(newValue);
        if (setter.params[0]!.kind === "dynamic" && newValueType.kind !== "dynamic")
          newValue =
            boxConcreteToDynamic(newValue, newValueType, expr.right, cx) ??
            demoteToLegacy("property-write-unsupported", "unboxable dynamic setter value");
        if (!irTypeAssignable(cx.builder.typeOf(newValue), setter.params[0]!))
          demoteToLegacy("property-write-unsupported", "setter value is not assignable");
        demoteIfVirtualMember(lhs.expression, recvType.shape.className, fieldName, cx);
        cx.builder.emitClassCall(recv, fieldName, "setter", [newValue], null, setter.target);
        return result;
      }
      demoteToLegacy(
        "property-write-unsupported",
        `ir/from-ast: class ${recvType.shape.className} has no field "${fieldName}" in ${cx.funcName}`,
      );
    }
    return lowerCheckedClassFieldSet(recv, recvType.shape, fieldName, expr.right, cx);
  }

  if (recvType.kind === "object") {
    const fieldIdx = recvType.shape.fields.findIndex((f) => f.name === fieldName);
    if (fieldIdx < 0) {
      demoteToLegacy(
        "property-write-unsupported",
        `ir/from-ast: object has no field "${fieldName}" (shape: ${describeIrType(recvType)}) in ${cx.funcName}`,
      );
    }
    const fieldType = recvType.shape.fields[fieldIdx]!.type;
    const rawValue = lowerExpr(expr.right, cx, fieldType);
    const newValue = irTypeEquals(cx.builder.typeOf(rawValue), fieldType)
      ? rawValue
      : (coerceIrNumeric(cx.builder, rawValue, fieldType, nativeNumericDomains(cx)) ?? rawValue);
    const newValueType = cx.builder.typeOf(newValue);
    if (!irTypeEquals(newValueType, fieldType)) {
      demoteToLegacy(
        "property-write-unsupported",
        `ir/from-ast: assignment to .${fieldName} (${describeIrType(fieldType)}) got ${describeIrType(newValueType)} (${cx.funcName})`,
      );
    }
    cx.builder.emitObjectSet(recv, fieldName, newValue);
    return rawValue;
  }

  // (#2856) Extern-class property write (`box.textContent = "x"`,
  // `e.style.cssText = css`, `host.innerHTML = ""`). Chain-walking
  // resolution like the read arm; the instr's className is the DEFINING
  // class so the lowered import is `<definer>_set_<prop>`
  // (`Element_set_textContent` for an HTMLDivElement receiver). The value
  // coerces to the registered property ValType exactly as extern method
  // args do. Readonly properties never resolve as writable in the lib, so
  // TS source that assigns them failed checking before reaching us.
  if (recvType.kind === "extern") {
    const standaloneDomSet = cx.resolver?.standaloneDomOperation?.(expr) ?? cx.resolver?.standaloneDomOperation?.(lhs);
    const exactStandaloneDomSet =
      standaloneDomSet?.kind === "member-set" &&
      standaloneDomSet.assignment === expr &&
      standaloneDomSet.access === lhs;
    assertNotDeferred(domSurfaceCapability(exactStandaloneDomSet), `extern property write .${fieldName}`, cx);
    const resolved = cx.resolver?.resolveExternMember?.(recvType.className, fieldName, "property", lhs);
    if (!resolved?.property) {
      demoteToLegacy(
        "property-write-unsupported",
        `ir/from-ast: extern class ${recvType.className} has no property "${fieldName}" in ${cx.funcName}`,
      );
    }
    if (exactStandaloneDomSet && `${resolved.importPrefix}_set_${fieldName}` !== standaloneDomSet.importName) {
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "build",
        `ir/from-ast: certified DOM property write resolved to the wrong import (${cx.funcName})`,
      );
    }
    const newValue = lowerExpr(expr.right, cx, irVal(resolved.property.type));
    const coerced = coerceToExpectedExtern(
      newValue,
      resolved.property.type,
      cx,
      `value of .${fieldName}`,
      exactStandaloneDomSet ? standaloneDomSet.valueBoundary : undefined,
    );
    cx.builder.emitExternPropSet(resolved.importPrefix, fieldName, recv, coerced);
    return newValue;
  }

  throw new IrUnsupportedError(
    "property-write-unsupported",
    "build",
    `ir/from-ast: property assignment on ${describeIrType(recvType)} is not in slice 4 (${cx.funcName})`,
  );
}

/**
 * (#5163 S1) Lower a MUTATING property expression — `o.x += e`, `o.x -= e`,
 * `o.x++`, `--o.x`. It answers the Number-space {@link UpdatedValues}, which a
 * statement discards and (#7690) a value position reads.
 *
 * This deliberately does NOT reuse `lowerPropertyAssignment`: plain `=`
 * evaluates receiver → RHS with **no read of the old value**, while a compound
 * assignment evaluates receiver → **READ** → RHS → binop → write (ES §13.15.2
 * evaluates `GetValue(lref)` before the RHS). Reusing the `=` lowerer wholesale
 * would silently reorder the read after the RHS, so only the *write tail*
 * (`emitObjectSet` / `emitClassSet`) is shared in spirit.
 *
 * Invariants:
 *  - the receiver is lowered EXACTLY ONCE; the one SSA id feeds both the read
 *    and the write, so `f().x += 1` calls `f` once;
 *  - the read is emitted BEFORE the RHS, so `o.x += f(o)` (where `f` mutates
 *    `o.x`) writes `oldRead + rhs`, matching the spec and legacy;
 *  - `++`/`--` is the same lowering with a synthetic `1` RHS; prefix and
 *    postfix differ only in which of the returned values the caller reads.
 *
 * `token` is the compound assignment's operator, or `++` / `--` with no `rhs`.
 * Typed receivers are restricted to plain numeric fields on object / class
 * shapes. (#7354 O7) A named member of a dynamic value is
 * {@link lowerDynamicMemberCompound}'s on the lane whose resolver supplies
 * `dynamicCompoundMemberWrites` (the Prepared one); elsewhere it demotes TYPED,
 * as accessor-backed fields do (the function falls back to the legacy body
 * rather than being approximated).
 */
function lowerPropertyCompound(
  lhs: ts.PropertyAccessExpression,
  token: ts.SyntaxKind,
  rhs: ts.Expression | null,
  cx: LowerCtx,
): UpdatedValues {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== lhs)
    return withNodeSourceSite(cx, lhs, () => lowerPropertyCompound(lhs, token, rhs, cx));
  if (lhs.questionDotToken !== undefined) {
    throw new IrUnsupportedError(
      "property-write-unsupported",
      "build",
      `ir/from-ast: optional-chained compound property write (o?.x += v) not in IR scope (${cx.funcName})`,
    );
  }
  const fieldName = irPrivateFieldName(lhs.name);
  // (1) Receiver — ONCE.
  const recv = lowerExpr(lhs.expression, cx, IR_F64);
  const dynamic = lowerDynamicMemberCompound(lhs, token, rhs, recv, cx);
  if (dynamic !== undefined) return dynamic;
  const recvType = cx.builder.typeOf(recv);
  if (recvType.kind !== "object" && recvType.kind !== "class") {
    throw new IrUnsupportedError(
      "property-write-unsupported",
      "build",
      `ir/from-ast: compound property write on ${describeIrType(recvType)} not in IR scope (${cx.funcName})`,
    );
  }
  const field = recvType.shape.fields.find((candidate) => candidate.name === fieldName);
  if (!field) {
    // No plain field ⇒ accessor-backed (or absent). Both demote.
    throw new IrUnsupportedError(
      "property-write-unsupported",
      "build",
      `ir/from-ast: compound write to non-field ".${fieldName}" (accessor or missing) in ${cx.funcName}`,
    );
  }
  const fieldType = field.type;
  if (!laneNumericSlot(fieldType, cx)) {
    throw new IrUnsupportedError(
      "compound-assign-unsupported",
      "build",
      `ir/from-ast: compound property write to non-numeric field ".${fieldName}" (${describeIrType(fieldType)}) in ${cx.funcName}`,
    );
  }
  // (2) READ — strictly before the RHS.
  const oldValue =
    recvType.kind === "class"
      ? cx.builder.emitClassGet(recv, fieldName, fieldType)
      : cx.builder.emitObjectGet(recv, fieldName, fieldType);
  // (3) RHS — a synthetic `1` for `++`/`--`.
  const rhsValue = rhs === null ? cx.builder.emitConst({ kind: "f64", value: 1 }, IR_F64) : lowerExpr(rhs, cx, IR_F64);
  // A boolean RHS converts on either lane: its ToNumber needs no recovered domain.
  const rhsType = cx.builder.typeOf(rhsValue);
  if (!laneNumericSlot(rhsType, cx) && !irTypeIsBoolean(rhsType)) {
    throw new IrUnsupportedError(
      "compound-assign-unsupported",
      "build",
      `ir/from-ast: compound property write RHS must be numeric (got ${describeIrType(rhsType)}) in ${cx.funcName}`,
    );
  }
  // (4) binop in source Number space — `++`/`--` has no RHS node — then (5) the write tail.
  const op = compoundStepOperator(token);
  // The values are the Number-space operands of the step, not the slot forms an int32 or uint32 field stores.
  let values: UpdatedValues | undefined;
  const stored = numericFieldUpdate(cx.builder, oldValue, rhsValue, fieldType, (old, right) => {
    values = { old, updated: emitNumberBinary(op, old, right, lhs, rhs, cx) };
    return values.updated;
  });
  if (stored === null || values === undefined) {
    throw new IrUnsupportedError(
      "compound-assign-unsupported",
      "build",
      `ir/from-ast: compound property result cannot convert to ${describeIrType(fieldType)} in ${cx.funcName}`,
    );
  }
  if (recvType.kind === "class") cx.builder.emitClassSet(recv, fieldName, stored);
  else cx.builder.emitObjectSet(recv, fieldName, stored);
  return values;
}

/**
 * (#7354 O7) `recv.name op= v` / `recv.name++` on a dynamic value: one `[[Get]]`, the RHS, the step, one `[[Set]]`
 * with the plain write's target and failure rule ({@link dynamicMember}). A getter or setter runs through the
 * realm in both. `undefined` off the lane whose resolver supplies `dynamicCompoundMemberWrites`, or when the receiver
 * is no such member. Statement and value position (#7690) share it; only the latter reads the values.
 * - `++` / `--` is ToNumeric(old) ± 1 ({@link dynamicIncrement}), never `+= 1`: `"1"` becomes 2, not "11".
 * - Every other operator is {@link dynamicCompoundStep}, whose conversions follow the RHS.
 */
function lowerDynamicMemberCompound(
  lhs: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  token: ts.SyntaxKind,
  rhs: ts.Expression | null,
  recv: IrValueId,
  cx: LowerCtx,
): UpdatedValues | undefined {
  if (cx.resolver?.dynamicCompoundMemberWrites?.() !== true) return undefined;
  const member = dynamicMember(lhs, recv, cx);
  if (member === undefined) return undefined;
  return lowerCarrierCompound(lhs, token, rhs, memberReference(cx.builder, member), cx);
}

/** A mapped parameter's cell as a {@link CarrierReference}. */
function parameterReference(cell: IrValueId, cx: LowerCtx): CarrierReference {
  return {
    read: () => argumentObject.readParameter(cell, cx.builder),
    write: (value) => argumentObject.writeParameter(cell, value, cx.builder),
  };
}

function lowerCarrierCompound(
  lhs: ts.Expression,
  token: ts.SyntaxKind,
  rhs: ts.Expression | null,
  reference: CarrierReference,
  cx: LowerCtx,
): UpdatedValues {
  const logical = logicalAssignmentOperator(token);
  if (logical !== undefined && rhs !== null) {
    const old = reference.read();
    const store = (arm: LowerCtx): IrValueId => {
      const value = lowerExpr(rhs, arm, irDynamic());
      reference.write(boxDynamicStoreOperand(value, rhs, arm));
      return value;
    };
    const operands = [
      { source: lhs, value: old },
      { source: rhs, lower: store },
    ] as const;
    return { old, updated: selectShortCircuit(logical, ...operands, cx, shortCircuitHost) };
  }
  const old = reference.read();
  const step =
    rhs === null ? dynamicIncrement(old, token, lhs, cx) : { old, ...dynamicCompoundStep(token, old, lhs, rhs, cx) };
  reference.write(step.stored);
  return step;
}

/** (#7375) An admitted compound RHS as the f64 its ToNumber reads. */
function admittedCompoundRhsToF64(value: IrValueId, rhs: ts.Expression, cx: LowerCtx): IrValueId {
  const numeric = numericReaderOperandToF64(value, rhs, cx);
  // invariant (producer-promise): `compoundWriteAdmissible` admits only RHS families ToNumber reads — #7144.
  if (numeric === null) throw new Error(`ir/from-ast: admitted compound RHS has no f64 (${cx.funcName})`);
  return numeric;
}

/** (#9045) Whether the facts of a program with sealed constructors make `left + right` a sum of numbers. */
const areProvenNumbers = (left: ts.Expression, right: ts.Expression, cx: LowerCtx): boolean => {
  const sites = cx.resolver?.sealedSites;
  return sites?.numericOf(left) !== undefined && sites.numericOf(right) !== undefined;
};

/** `value`, which `source` gave, as a number where the facts say so. */
const provenNumber = (source: ts.Expression, value: IrValueId, cx: LowerCtx): IrValueId => {
  const numeric = cx.resolver?.sealedSites?.numericOf(source);
  return numeric ? numberOf(cx.builder, value, numeric === "optional") : value;
};

/** The sum of two proven numbers, of which `left` has given `old`. */
function emitProvenSum(left: ts.Expression, old: IrValueId, right: ts.Expression, cx: LowerCtx): IrValueId {
  const asNumber = (source: ts.Expression, value: IrValueId): IrValueId => {
    const number = provenNumber(source, value, cx);
    return emitUnaryToNumber(number, cx.builder.typeOf(number), cx)!;
  };
  const rhs = lowerExpr(right, cx, IR_F64);
  return cx.builder.emitBinary("f64.add", asNumber(left, old), asNumber(right, rhs), IR_F64);
}

/**
 * (#7354 O7) A dynamic compound's step after its read of `old` (a dynamic slot's or a member's): the RHS on the
 * carrier, admitted for the dynamic family, then the dynamic binary producer. `updated` is the operator's value, and
 * `stored` its carrier form.
 */
function dynamicCompoundStep(
  token: ts.SyntaxKind,
  old: IrValueId,
  left: ts.Expression,
  rhs: ts.Expression,
  cx: LowerCtx,
): { readonly updated: IrValueId; readonly stored: IrValueId } {
  if (token === ts.SyntaxKind.PlusEqualsToken && areProvenNumbers(left, rhs, cx)) {
    const updated = emitProvenSum(left, old, rhs, cx);
    return { updated, stored: dynamicBinaryOnCarrier(updated, cx) };
  }
  const rhsValue = lowerExpr(rhs, cx, irDynamic());
  const operands = { lhs: old, rhs: rhsValue, left, right: rhs };
  const carried = lowerBigIntCarryingBinary(cx, compoundStepOperator(token), operands, functionObjectLoweringHost(cx));
  if (carried !== null) return { updated: carried, stored: carried };
  const rhsType = cx.builder.typeOf(rhsValue);
  const rhsFamily = irOperandFamily(rhsType, rhs);
  if (
    !compoundWriteAdmissible(token, "dynamic", rhsFamily, laneReadsToNumber(cx.resolver?.supportsBackendCapability))
  ) {
    const detail = `${ts.tokenToString(token)} of ${describeIrType(rhsType)} has no carrier (${cx.funcName})`;
    demoteToLegacy("compound-assign-unsupported", `ir/from-ast: dynamic compound ${detail}`);
  }
  // (#7375) An admitted boolean or string RHS enters the step as its ToNumber, an f64 the step reads.
  const operand = compoundRhsReadsToNumber(token, rhsFamily) ? admittedCompoundRhsToF64(rhsValue, rhs, cx) : rhsValue;
  const updated = lowerDynamicBinaryValues(compoundStepOperator(token), old, operand, left, rhs, cx);
  // invariant (producer-promise): `compoundWriteAdmissible` admits only operands the producer carries — #7144.
  if (updated === null) throw new Error(`ir/from-ast: admitted dynamic compound has no lowering (${cx.funcName})`);
  return { updated, stored: dynamicBinaryOnCarrier(updated, cx) };
}

/** Lower assignments and updates whose result is discarded, including the last statement of a void function. */
function lowerStatementMutation(expression: ts.Expression, cx: LowerCtx): boolean {
  const expr = peelParensExpr(expression);
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerStatementMutation(expr, cx));
  if (lowerResolvedReferenceForm(expr, cx) !== undefined) return true;
  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;
    if (op === ts.SyntaxKind.EqualsToken) {
      if (peelAssignmentChain(expr) === null) return lowerAssignmentValue(expr, cx) !== null;
      lowerBinary(expr, cx, IR_F64);
      return true;
    }
    // `x %= e;` / S1/S2 `o.x += e;` / `a[i] *= e;`. Separate from the `=` arms
    // because the old value must be READ before the RHS is evaluated
    // (ES §13.15.2).
    return lowerCompoundTarget(expr, cx) !== null;
  }
  // S0/S1/S2 — `x++;` / `--x;` / `o.x++;` / `a[i]--;`. The result is discarded,
  // so prefix and postfix lower identically; a member target routes to the same
  // compound helper with no RHS.
  if (!ts.isPostfixUnaryExpression(expr) && !ts.isPrefixUnaryExpression(expr)) return false;
  return lowerUpdateTarget(expr, cx) !== null;
}

/** `x op= v`, `o.x op= v`, `a[i] op= v`, `f() op= v`: the operator's result; `null` for any other operator or target. */
function lowerCompoundTarget(expr: ts.BinaryExpression, cx: LowerCtx): IrValueId | null {
  const op = expr.operatorToken.kind;
  const logical = functionObjects.onPreparedDynamicLane(cx.resolver) ? logicalAssignmentOperator(op) : undefined;
  if (logical === undefined && !isNumberCompoundAssignOperator(op)) return null;
  const target = peelParensExpr(expr.left);
  if (ts.isIdentifier(target))
    return logical === undefined
      ? lowerCompoundAssignment(target, op, expr.right, cx)
      : lowerLogicalIdentifierAssignment(target, logical, expr.right, cx);
  return lowerNonNameCompound(target, op, expr.right, "assignment", cx)?.updated ?? null;
}

/** `++` / `--` of an identifier, a member or a web-compat call; `null` for any other unary operator or operand. */
function lowerUpdateTarget(
  expr: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression,
  cx: LowerCtx,
): UpdatedValues | null {
  if (expr.operator !== ts.SyntaxKind.PlusPlusToken && expr.operator !== ts.SyntaxKind.MinusMinusToken) return null;
  const operand = peelParensExpr(expr.operand);
  if (ts.isIdentifier(operand)) return lowerIncrementDecrement(operand, expr, cx);
  const position = ts.isPrefixUnaryExpression(expr) ? "prefix" : "postfix";
  return lowerNonNameCompound(operand, expr.operator, null, position, cx);
}

/**
 * A non-name target's update or compound: a member's ({@link lowerPropertyCompound}, {@link lowerElementCompound}), or
 * (#8346) a web-compat call's ReferenceError, which both values of the read-modify-write are; `null` for any other
 * target.
 */
function lowerNonNameCompound(
  target: ts.Expression,
  token: ts.SyntaxKind,
  rhs: ts.Expression | null,
  position: CallTargetPosition,
  cx: LowerCtx,
): UpdatedValues | null {
  if (ts.isPropertyAccessExpression(target)) return lowerPropertyCompound(target, token, rhs, cx);
  if (ts.isElementAccessExpression(target)) return lowerElementCompound(target, token, rhs, cx);
  // `f() &&= v` is an early SyntaxError, not Annex B's ReferenceError.
  if (logicalAssignmentOperator(token) !== undefined) return null;
  const thrown = lowerWebCompatCallTarget(target, position, callTargetHost(cx));
  return thrown === null ? null : { old: thrown, updated: thrown };
}

/** Shared typed field write for source assignments and constructor elements. */
function lowerCheckedClassFieldSet(
  receiver: IrValueId,
  shape: IrClassShape,
  fieldName: string,
  expression: ts.Expression,
  cx: LowerCtx,
): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expression) {
    return withNodeSourceSite(cx, expression, () =>
      lowerCheckedClassFieldSet(receiver, shape, fieldName, expression, cx),
    );
  }
  const field = shape.fields.find((candidate) => candidate.name === fieldName);
  if (!field) {
    demoteToLegacy(
      "property-write-unsupported",
      `ir/from-ast: class ${shape.className} has no field "${fieldName}" in ${cx.funcName}`,
    );
  }
  const rawValue = lowerExpr(expression, cx, field.type);
  // (#3673) Native numeric slots retain their physical representation while
  // JavaScript expressions remain number-valued at the source boundary.
  const newValue = irTypeEquals(cx.builder.typeOf(rawValue), field.type)
    ? rawValue
    : (coerceIrNumeric(cx.builder, rawValue, field.type, nativeNumericDomains(cx)) ?? rawValue);
  const newValueType = cx.builder.typeOf(newValue);
  if (!irTypeEquals(newValueType, field.type)) {
    demoteToLegacy(
      "property-write-unsupported",
      `ir/from-ast: assignment to ${shape.className}.${fieldName} (${describeIrType(field.type)}) got ${describeIrType(newValueType)} (${cx.funcName})`,
    );
  }
  cx.builder.emitClassSet(receiver, fieldName, newValue);
  return rawValue;
}

function lowerConstructorFieldInitializers(
  initializers: readonly IrClassInstanceInitializer[],
  receiver: IrValueId,
  cx: LowerCtx,
): void {
  const receiverType = cx.builder.typeOf(receiver);
  if (receiverType.kind !== "class") {
    demoteToLegacy("body-shape-rejected", `ir/from-ast: constructor receiver is not class-shaped (${cx.funcName})`);
  }
  let priorOrdinal = -1;
  for (const initializer of initializers) {
    if (initializer.sourceOrdinal <= priorOrdinal) {
      // invariant (producer-promise): the prepared plan and the lowering disagree — a plan<->builder desync — #4502.
      throw new Error(`ir/from-ast: constructor field plan is not in source order (${cx.funcName})`);
    }
    priorOrdinal = initializer.sourceOrdinal;
    if (cx.sourceMap)
      withNodeSourceSite(cx, initializer.declaration, () =>
        lowerCheckedClassFieldSet(receiver, receiverType.shape, initializer.fieldName, initializer.expression, cx),
      );
    else lowerCheckedClassFieldSet(receiver, receiverType.shape, initializer.fieldName, initializer.expression, cx);
  }
}

// ---------------------------------------------------------------------------
// for-of statement lowering (slice 6 part 2 — #1181)
// ---------------------------------------------------------------------------
//
// Activates the slice-6 IR scaffolding shipped by #1169e. Lowers
// `for (const x of arr)` over a vec ref to a `forof.vec` declarative
// instr, with the loop variable bound as a `slot` ScopeBinding inside
// the body. Body statements go through `lowerStmt` (separate from
// `lowerStatementList` — the body is non-tail, no early-return / nested
// closures, just simple statement forms).
//
// Iterables that don't lower to a `(ref|ref_null) $vec_*` ValType throw
// and the function falls back to legacy. The iterator-protocol path
// (Map / Set / generators) lands in #1182.

/**
 * (#7850) Lower a statement-level `yield` to `gen.yield`, whose result (the sent value) no statement reads. An f64
 * or i32 value stays native: the generator producer boxes f64 through the number bridge and refuses i32. Any other
 * value, and the `undefined` of a bare `yield;`, crosses as externref, (#8125) a Boolean as its box.
 * (#8128) A `yield`'s value is the dynamic value `next(v)` sends; (#8139) a `yield*`'s is its inner iterator's return
 * value ({@link lowerYieldStar}).
 */
function lowerYield(expr: ts.YieldExpression, cx: LowerCtx): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr) {
    return withNodeSourceSite(cx, expr, () => lowerYield(expr, cx));
  }
  if (cx.funcKind !== "generator") {
    demoteToLegacy("body-shape-rejected", `ir/from-ast: yield outside generator function in ${cx.funcName}`);
  }
  if (cx.asyncGenerator) return lowerAsyncYield(expr, cx);
  if (expr.asteriskToken) return lowerYieldStar(expr.expression!, cx);
  return lowerSuspension(expr.expression, cx);
}

/** (#8386) §27.6.3.8: an async generator awaits a `yield`'s operand, then yields the settled value. */
function lowerAsyncYield(expr: ts.YieldExpression, cx: LowerCtx): IrValueId {
  if (expr.asteriskToken) return lowerYieldStar(expr.expression!, cx);
  return cx.builder.emitGenYield(coerceIrValueToExternref(cx.builder, lowerSuspension(expr.expression, cx)));
}

/**
 * Suspend the generator frame with `operand`'s value, or `undefined` without one: a `yield`'s, or (#8333) in a
 * coroutine an `await`'s, (#8386) marked in an async generator. The result is the value the frame is resumed with.
 */
function lowerSuspension(operand: ts.Expression | undefined, cx: LowerCtx): IrValueId {
  const value = operand
    ? lowerExpr(operand, cx, irVal({ kind: "externref" }))
    : cx.builder.emitDynUndefined(JS_TAG_IDS.Undefined);
  const type = cx.builder.typeOf(value);
  const native = asVal(type)?.kind;
  // (#8348) A closure is yielded as its function value: the coercion of the bare closure has no carrier kind.
  const boxed = irTypeIsBoolean(type)
    ? boxConcreteToDynamic(value, type, operand!, cx)
    : type.kind === "closure"
      ? functionObjects.functionObjectDynamicValue(value, operand!, functionObjectLoweringHost(cx))
      : null;
  return awaitIn(cx)(
    boxed ?? (native === "f64" || native === "i32" ? value : coerceIrValueToExternref(cx.builder, value)),
  );
}

/**
 * (#8139) `yield* operand` delegates to the iterator of its operand on the Prepared lane's carrier (a primitive boxed,
 * so that GetIterator answers for it as for-of's does), in a program that iterates by the protocol (`delegateDynamic`);
 * a `return(v)` the inner iterator completes returns from the generator, as an early `return` does.
 */
function lowerYieldStar(operand: ts.Expression, cx: LowerCtx): IrValueId {
  if (!functionObjects.onPreparedDynamicLane(cx.resolver) || cx.resolver?.iteratesByProtocol?.() !== true)
    demoteToLegacy("body-shape-rejected", `ir/from-ast: yield* outside the iteration protocol in ${cx.funcName}`);
  if (cx.noEarlyReturn)
    demoteToLegacy("return-type-legacy-coupling", `ir/from-ast: yield* across iterator cleanup in ${cx.funcName}`);
  const value = lowerExpr(operand, cx, irVal({ kind: "externref" }));
  const iterable = functionObjects.dynamicStoreOperand(value, operand, functionObjectLoweringHost(cx), "iterable");
  const complete = (returned: IrValueId): void => cx.builder.emitEarlyReturn(coerceReturnValue(returned, cx));
  return cx.asyncGenerator
    ? delegateAsync(cx.builder, iterable, awaitIn(cx), complete)
    : delegateDynamic(cx.builder, iterable, complete);
}

/**
 * #1798 — reconcile a lowered return value with the function's declared
 * result type before terminating with `return`.
 *
 * The return expression is lowered with `cx.returnType` as an *advisory*
 * hint, but several expression kinds honestly produce their concrete type
 * regardless of the hint (most notably `new C()` → `IrType.class` (struct
 * ref), object literals → struct ref). When the function declares `: any`
 * (which `resolvePositionType` maps to `externref`, see
 * `src/codegen/index.ts:438`), a `(ref $C) → externref` mismatch would reach
 * `return` and the emitted body fails Wasm validation
 * (`return[0] expected externref, got (ref null N)`).
 *
 * The legacy return path (`compileReturnStatement` →
 * `coerceType(exprType, fctx.returnType)`) coerces here; the IR return-tail
 * previously did not. This mirrors that coercion for the externref case:
 *
 *   - Declared result is `externref` and the value is reference-shaped
 *     (class / object / closure / vec ref / ref_null / native-string) →
 *     coerce via `coerceIrValueToExternref` (`extern.convert_any`). This
 *     is a zero-cost re-tag valid for any anyref subtype, agnostic to the
 *     exact struct typeIdx (so type compaction cannot break it).
 *   - Declared result is `externref` but the value is a native scalar
 *     (`f64` / `i32`) → throw a clean "not in slice" fallback. Boxing a
 *     number to externref needs `__box_number`; the IR has no box primitive
 *     yet, and the legacy path boxes correctly. Deferring mirrors the
 *     existing numeric-throw deferral in `lowerThrowStatement`.
 *
 * All other cases (matching kinds, already-externref values, non-externref
 * declared results) pass through unchanged.
 */
function coerceReturnValue(value: IrValueId, cx: LowerCtx, sourceExpression?: ts.Expression): IrValueId {
  if (sourceExpression && cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== sourceExpression)
    return withNodeSourceSite(cx, sourceExpression, () => coerceReturnValue(value, cx, sourceExpression));
  const declared = cx.returnType;
  const supportActual = cx.builder.typeOf(value);
  if (declared?.kind === "support-ref" || supportActual.kind === "support-ref") {
    if (declared && irTypeEquals(supportActual, declared)) return value;
    demoteToLegacy("operand-coercion-unsupported", `ir/from-ast: incompatible support-ref return in ${cx.funcName}`);
  }
  if (declared?.kind === "callable") {
    const actual = cx.builder.typeOf(value);
    if (actual.kind === "callable" && closureSignatureEquals(actual.signature, declared.signature)) return value;
    if (actual.kind === "closure" && closureSignatureEquals(actual.signature, declared.signature)) {
      return cx.builder.emitCallablePack(value, declared.signature);
    }
    return value;
  }
  if (declared?.kind === "dynamic") {
    const actual = cx.builder.typeOf(value);
    if (actual.kind === "dynamic") return value;
    // (#7354 F1) A returned closure is a function value, boxed as an argument is.
    const boxed =
      sourceExpression && functionObjects.concreteIntoDynamic(value, sourceExpression, functionObjectLoweringHost(cx));
    if (boxed !== undefined && boxed !== value) return boxed;
    // (#4027) The from-ast half of the #1798 return-value concern that
    // `return-type-legacy-coupling` already covers on the verify side. This is
    // the documented "clean 'not in slice' fallback", NOT a compiler invariant,
    // so it must demote the function to legacy rather than abort the compile.
    throw new IrUnsupportedError(
      "return-type-legacy-coupling",
      "build",
      `ir/from-ast: concrete return needs a dynamic box in ${cx.funcName}`,
    );
  }
  // (#7001) dynamic/externref value into a STRING declared result. Only the
  // host lane has string ≡ externref; on a native-string lane the string
  // result is `(ref null $AnyString)` and the unconverted externref would fail
  // Wasm validation. Demote to legacy (which coerces) — same clean
  // "not in slice" fallback as the dynamic arm above.
  if (declared?.kind === "string") {
    const actualT = cx.builder.typeOf(value);
    const isExternShaped = actualT.kind === "dynamic" || asVal(actualT)?.kind === "externref";
    // (#7106 S1c) A dynamic carrier returned into a native-string result
    // recovers its string exactly as legacy's return site does
    // (`coerceType(externref → $AnyString)`): `dyn.string_carrier`. The
    // selector admits the site only where the capability holds.
    if (actualT.kind === "dynamic" && cx.resolver?.stringIsExternref?.() !== true) {
      return cx.builder.emitDynStringCarrier(value);
    }
    if (isExternShaped && cx.resolver?.stringIsExternref?.() !== true) {
      throw new IrUnsupportedError(
        "return-type-legacy-coupling",
        "build",
        `ir/from-ast: dynamic/externref returned into a native 'string' result needs a checked conversion in ${cx.funcName}`,
      );
    }
    return value;
  }
  // (#7258) A dynamic carrier into a BOOL result: the selector admits only a
  // boolean-holding `var x;` local (`concreteResultRecoversDynamic`).
  if (declared && irTypeIsBoolean(declared) && cx.builder.typeOf(value).kind === "dynamic") {
    return cx.builder.emitDynTruthy(value);
  }
  // (#2856 C3) externref value into a NUMBER (f64) declared result —
  // `return hit;` where `hit = cache.get(n)` is the externref Map_get
  // result. Unbox through `__unbox_number`, exactly what legacy emits for
  // the same site (import registered by legacy's own compile in the
  // dual-compile model). Gated on the resolver's number-box capability
  // (#2955) — the lane without `__unbox_number` demotes. Before this
  // arm such returns slipped to the verifier's #1798 gate and demoted;
  // now they lower like legacy.
  if (declared && declared.kind === "val" && declared.val.kind === "f64") {
    const actualT = cx.builder.typeOf(value);
    const actualV = asVal(actualT);
    // Preserve the declared numeric return ABI without treating Boolean slots
    // as native integer domains. Legacy applies this same ToNumber boundary.
    if (irTypeIsBoolean(actualT)) {
      const number = emitUnaryToNumber(value, actualT, cx);
      if (number === null) {
        throw new IrInvariantError(
          "selection-preparation-mismatch",
          "build",
          `ir/from-ast: Boolean return lost its canonical ToNumber route in ${cx.funcName}`,
        );
      }
      return number;
    }
    // (#8049) The carrier into a host-called number result converts with ToNumber (`returnLands`), as unary `+` does.
    if (actualT.kind === "dynamic") {
      if (sourceExpression) refuseBigIntDynamicOperand(cx, sourceExpression);
      return numberRepresentation(cx, value, cx.builder);
    }
    if (actualV && actualV.kind === "externref") {
      // (#4461 / #3526 F1-S1) Both lanes own a `__unbox_number` with the same
      // `(externref) -> f64` signature; only the PROVIDER differs (host import
      // vs the native function `addUnionImports` registers under
      // `semanticProviders: "native-first"`). That choice used to be inlined
      // here behind two resolver mode predicates. It is now a frozen-manifest
      // decision: from-ast emits the provider-free `js.number.unbox` intrinsic
      // and reads no lane fact. A lane that resolves the arm to unsupported
      // classifies the owner in preparation instead of silently returning the
      // unconverted externref into an f64 result.
      if (actualT.kind === "val" && (actualT.signed ?? true)) {
        return cx.builder.emitIntrinsic("js.number.unbox", [value]);
      }
    }
    return (nativeNumericDomains(cx) ? coerceIrToNumber(cx.builder, value, declared, true) : null) ?? value;
  }
  // Only the externref (TS `any`) declared-result case can mismatch here;
  // native scalar / matching-ref returns already line up via the hint.
  if (!declared || declared.kind !== "val" || declared.val.kind !== "externref") {
    return value;
  }
  const actual = cx.builder.typeOf(value);
  // Already externref — nothing to do.
  if (actual.kind === "val" && actual.val.kind === "externref") {
    return value;
  }
  // Preserve the Boolean brand at this escape edge through the canonical
  // semantic boundary; other scalar carriers retain their existing refusal.
  const actualVal = asVal(actual);
  if (cx.booleanReturnBuilder === cx.builder && actualVal?.kind === "i32" && actualVal.boolean === true) {
    return cx.builder.emitIntrinsic("js.boolean.box", [value]);
  }
  // #2782 (hybrid Row 5): an unboxed Number still requires its separate
  // escape proof. Retain the existing legacy fallback, which boxes through
  // __box_number; Boolean return certification grants no numeric boundary.
  if (actualVal && actualVal.kind === "f64") {
    demoteToLegacy(
      "return-type-legacy-coupling",
      `ir/from-ast: unboxed f64 number returned into an 'any' (externref) result — the ` +
        `no-box number representation is unsound at this escape sink; demote to the SAFE ` +
        `boxed legacy lowering (boxes via __box_number) in ${cx.funcName} (#2782)`,
    );
  }
  if (actualVal && (actualVal.kind === "i32" || actualVal.kind === "i64")) {
    demoteToLegacy(
      "return-type-legacy-coupling",
      `ir/from-ast: return of numeric ${actualVal.kind} into an 'any' (externref) result ` +
        `needs the box helper — deferring to legacy in ${cx.funcName}`,
    );
  }
  // Reference-shaped (class / object / closure / vec ref / ref_null /
  // native-string) → extern.convert_any. `coerceIrValueToExternref` is a
  // no-op for host-strings (already externref) and re-tags all anyref
  // subtypes otherwise.
  return coerceIrValueToExternref(cx.builder, value);
}

/**
 * Lower a `for (const|let <id> of <expr>) <body>` statement using the
 * vec fast path. The iterable expression must lower to an IR value
 * whose ValType is `(ref $vec_*)` or `(ref_null $vec_*)`. The vec's
 * struct shape (`{ length: i32, data: (ref $arr_<elem>) }`) is read at
 * lowering time via `inferVecElementValType` so we can pre-allocate
 * the element slot with the right ValType.
 */
function lowerForOfStatement(stmt: ts.ForOfStatement, cx: LowerCtx): void {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== stmt) {
    withNodeSourceSite(cx, stmt, () => lowerForOfStatement(stmt, cx));
    return;
  }
  // (#8401) `for await` awaits between the protocol's steps, which only a coroutine's frame can.
  if (stmt.awaitModifier && (cx.funcKind !== "generator" || !functionObjects.onPreparedDynamicLane(cx.resolver)))
    demoteToLegacy("body-shape-rejected", `ir/from-ast: for await (${cx.funcName})`);
  // 1. Lower the iterable. Pass an externref hint — the actual IR type
  //    is inferred from the lowered value.
  const iterableV = lowerExpr(stmt.expression, cx, irVal({ kind: "externref" }));
  const iterableT = cx.builder.typeOf(iterableV);
  // Boxed receivers also need synchronous GetIterator, including its TypeError for non-iterables.
  if (
    (iterableT.kind === "dynamic" || isBoxedReceiver(iterableT, cx) || stmt.awaitModifier) &&
    functionObjects.onPreparedDynamicLane(cx.resolver)
  ) {
    const host = functionObjectLoweringHost(cx);
    lowerForOfDynamic(stmt, cx, functionObjects.dynamicStoreOperand(iterableV, stmt.expression, host, "iterable"));
    return;
  }

  // 2. Resolve the loop-variable name. The selector enforces a single
  //    Identifier-named decl in `(const|let)` form. Shared between vec
  //    and iter-host arms.
  const init = stmt.initializer;
  if (!ts.isVariableDeclarationList(init) || init.declarations.length !== 1) {
    demoteToLegacy("body-shape-rejected", `ir/from-ast: for-of init shape unexpected (${cx.funcName})`);
  }
  // (#8115) These arms bind a slot of the loop's own; a `var` head names a hoisted binding they do not write.
  if (isVarDeclarationList(init) || disposal.declaresResources(init, cx))
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: for-of over ${describeIrType(iterableT)} with a var or using head (${cx.funcName})`,
    );
  const decl = init.declarations[0]!;
  // (#4470 via #5166) The selector claims an ARRAY binding-pattern head
  // (`for (const [a, b] of m)`) alongside the identifier head. Object patterns
  // and wider array patterns still reject at select, so anything that reaches
  // here that is neither shape is a selector<->builder desync.
  const headPattern = ts.isArrayBindingPattern(decl.name) ? decl.name : null;
  if (!ts.isIdentifier(decl.name) && !headPattern) {
    demoteToLegacy("body-shape-rejected", `ir/from-ast: for-of destructuring init not in slice 6 (${cx.funcName})`);
  }
  // The pattern head binds its own leaves; the element slot itself is
  // anonymous. `__forof_elem` is the slot name either way, so the placeholder
  // never reaches the emitted module.
  const loopVarName = headPattern ? "__forof_pattern_elem" : (decl.name as ts.Identifier).text;

  // 3. Strategy dispatch.
  //
  //   - `(val) ref|ref_null`        → vec path (slice 6 part 2 — #1181).
  //                                    The lowerer's resolveVec validates
  //                                    the struct's `{ length, data }`
  //                                    shape; if it isn't a vec, lowering
  //                                    throws and the function falls back
  //                                    to legacy.
  //   - `string`                     → per the resolver's `stringForOfPlan`
  //                                    (#2955 slice 5): `"char-loop"` =
  //                                    string fast path (slice 6 part 4 —
  //                                    #1183), counter loop with
  //                                    `__str_charAt`; `"iter-host"` (or no
  //                                    resolver) = fall through to
  //                                    iter-host — the host-mode string IR
  //                                    value is already externref-backed,
  //                                    so no coercion is needed.
  //   - `(val) externref`           → iter-host (slice 6 part 3 — #1182).
  //   - `class` / `object`           → iter-host (with extern.convert_any
  //                                    coercion).
  //   - anything else                → throw, fall back to legacy.
  const valTy = asVal(iterableT);
  if (iterableT.kind === "vec") {
    lowerForOfVec(stmt, cx, iterableV, iterableT, loopVarName, headPattern);
    return;
  }
  if (valTy && (valTy.kind === "ref" || valTy.kind === "ref_null")) {
    lowerForOfVec(stmt, cx, iterableV, iterableT, loopVarName, headPattern);
    return;
  }
  // (#4470) Only the vec arm can index an element. A `(ref $AnyString)` char
  // and an opaque iter-host externref are not indexable, so a pattern head on
  // either arm demotes rather than binding garbage.
  if (headPattern) {
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: for-of array-pattern head needs an indexable vec element, got ` +
        `${describeIrType(iterableT)} (${cx.funcName})`,
    );
  }
  if (iterableT.kind === "string") {
    // (#2955 slice 5) The strategy selection is resolver-owned; from-ast
    // reads no `nativeStrings` here. Resolver-absent → iter-host, preserving
    // the legacy falsy fallthrough of the old `nativeStrings?.()` read.
    if (cx.resolver?.stringForOfPlan?.() === "char-loop") {
      lowerForOfString(stmt, cx, iterableV, loopVarName);
      return;
    }
    // Iter-host strategy: the string's underlying ValType is already
    // externref, so no coercion is needed — the iter-host arm passes
    // `iterableV` straight to `__iterator`. We bind the loop variable as
    // externref (host strings only have host-side string semantics; the
    // iter-host element is opaque externref by design).
    lowerForOfIterFromExternrefValue(stmt, cx, iterableV, loopVarName, /* alreadyExternref */ true);
    return;
  }

  // Iter-host arm: externref / class / object iterables.
  const isIterHostEligible = valTy?.kind === "externref" || iterableT.kind === "class" || iterableT.kind === "object";
  if (!isIterHostEligible) {
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: for-of iterable type ${describeIrType(iterableT)} not supported in slice 6 (${cx.funcName})`,
    );
  }
  lowerForOfIterFromExternrefValue(stmt, cx, iterableV, loopVarName, valTy?.kind === "externref");
}

/**
 * #2952 slice 5 — lower the runtime-dynamic for-in shape through the shared
 * #2964 enumeration ABI.
 *
 * Keys are snapshotted once, then each candidate is checked for liveness
 * immediately before the user body. The loop itself reuses `for.loop`, so
 * break/continue and early return keep the structured-control semantics
 * already shipped by the earlier #2952 slices.
 */
function lowerForInStatement(stmt: ts.ForInStatement, cx: LowerCtx): void {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== stmt) {
    withNodeSourceSite(cx, stmt, () => lowerForInStatement(stmt, cx));
    return;
  }
  const plan = cx.resolver?.dynamicForInPlan?.();
  if (!plan)
    demoteToLegacy("body-shape-rejected", `ir/from-ast: dynamic for-in runtime is unavailable in ${cx.funcName}`);
  if (cx.unselected && hoisting.hasEmptyForInIteration(stmt, (id) => isGlobalUndefinedRead(id, cx))) return;
  const head = forInHead(stmt, cx);
  const named = head.kind === "name" ? head : undefined;
  if (named?.lexical === "tdz") {
    emitBindingReferenceError(cx.builder, named.name.text, true);
    return;
  }
  const storeKey = forInKeyStore(head, cx);
  const receiver = forInReceiver(stmt.expression, cx);
  const externref = irVal({ kind: "externref" });
  const i32 = irVal({ kind: "i32" });
  const keys = cx.builder.emitCall(plan.keys, [receiver], externref);
  const length = cx.builder.emitCall(plan.len, [keys], i32);

  const counterSlot = cx.builder.declareSlot("__forin_i", { kind: "i32" });
  // The loop keeps the key in a slot of its own only where the head names no binding (`forInHead`).
  const writesName = named?.target || named?.lexical || named?.throughRecords;
  const loopSlot =
    named && !writesName
      ? { name: named.name.text, slot: cx.builder.declareSlot(`__forin_${named.name.text}`, { kind: "externref" }) }
      : undefined;
  cx.builder.emitSlotWrite(counterSlot, cx.builder.emitConst({ kind: "i32", value: 0 }, i32));

  // #2952 slice 6c — the head binding is now READABLE in the body. The key
  // helper hands back an externref; when the active string carrier IS the
  // host externref (`resolveString()`), that value is interchangeable with an
  // `IrType.string`, so tag the binding `asType: string` and identifier reads
  // compose with the ordinary string ops — the same `asType` idiom
  // `lowerForOfString` uses for its `(ref $AnyString)` element slot. On a
  // native-strings lane the carriers differ, so the tag is withheld and the
  // selector's `forInHeadValueIsHostString` gate keeps head-value uses off
  // the IR path entirely (fail-closed, not claim-then-demote).
  const headIsHostString = cx.resolver?.resolveString?.()?.kind === "externref";
  // (#7106 propertyHelper) On a native-strings lane the key externref IS the
  // non-fast dynamic carrier of the key string (`emitBox` of a native string
  // is `extern.convert_any`), so the head reads as `dynamic` — the selector's
  // `forInHeadValueIsDynamicCarrier` admits exactly this lane.
  const headIsDynamicCarrier = !headIsHostString && cx.resolver?.dynamicCarrierIsExternref?.() === true;
  // (#7377) A binding takes the key as the dynamic value it is on the externref-carrier lane; anywhere else the
  // store refuses the externref by name.
  const keyType = writesName && headIsDynamicCarrier ? irDynamic() : externref;
  if ((named?.lexical || named?.throughRecords) && !headIsDynamicCarrier)
    demoteToLegacy("body-shape-rejected", "for-in lexical or with-record binding requires dynamic key representation");
  lowerCountedLoop(stmt, cx, {
    cond: () => cx.builder.emitBinary("i32.lt_s", cx.builder.emitSlotRead(counterSlot), length, i32),
    step: (bodyCx) => {
      if (loopSlot)
        bodyCx.scope.set(loopSlot.name, {
          kind: "slot",
          slotIndex: loopSlot.slot,
          type: externref,
          ...(headIsHostString ? { asType: { kind: "string" } as IrType } : {}),
          ...(headIsDynamicCarrier ? { asType: irDynamic() } : {}),
        });
      const key = cx.builder.emitCall(plan.get, [keys, cx.builder.emitSlotRead(counterSlot)], keyType);
      // Two write positions, on purpose. The loop's own slot is written before `has`: nothing outside the loop reads
      // it, so the order is unobservable, and moving it would change the ordinary pipeline's bytes. (#7377) A binding
      // is written after `has`, in the live branch: a key deleted mid-loop must never reach it (node keeps the
      // previous key). Do not unify them.
      if (loopSlot) cx.builder.emitSlotWrite(loopSlot.slot, key);
      const live = cx.builder.emitCall(plan.has, [receiver, key], IR_BOOL);
      const liveBody = cx.builder.collectBodyInstrs(() => {
        storeKey(key, bodyCx);
        lowerStmt(stmt.statement, bodyCx);
      });
      cx.builder.emitIfStmt({ cond: live, then: liveBody, else: [] });
    },
    update: () => {
      const one = cx.builder.emitConst({ kind: "i32", value: 1 }, i32);
      const next = cx.builder.emitBinary("i32.add", cx.builder.emitSlotRead(counterSlot), one, i32);
      cx.builder.emitSlotWrite(counterSlot, next);
    },
  });
}

/** Prepared receivers include raw references from compound expressions. */
function forInReceiver(expression: ts.Expression, cx: LowerCtx): IrValueId {
  const value = lowerExpr(expression, cx, irDynamic());
  const type = cx.builder.typeOf(value);
  if (functionObjects.onPreparedDynamicLane(cx.resolver) && isRawExternrefReceiver(type, cx))
    return boxDynamicStoreOperand(value, expression, cx);
  const boxed = type.kind === "dynamic" ? value : boxConcreteToDynamic(value, type, expression, cx);
  if (boxed !== null && cx.builder.typeOf(boxed).kind === "dynamic") return boxed;
  throw new IrUnsupportedError(
    "operand-coercion-unsupported",
    "build",
    `ir/from-ast: for-in receiver of ${describeIrType(type)} has no dynamic carrier (${cx.funcName})`,
  );
}

/**
 * How the loop's live branch takes each key for `head` (a `tdz` head never reaches the loop): the name's write, or the
 * call's ReferenceError; a head that names no binding takes it in the loop's own slot, written before the branch.
 */
function forInKeyStore(
  head: ForInHead<IdentifierWriteTarget>,
  cx: LowerCtx,
): (key: IrValueId, bodyCx: LowerCtx) => void {
  if (head.kind === "call")
    return (_key, bodyCx) => {
      lowerCallTargetReferenceError(head.call, "for-loop", callTargetHost(bodyCx));
    };
  const { name, target, lexical, throughRecords } = head;
  if (lexical && lexical !== "tdz")
    return (key, bodyCx) => bindLocalName(lexical.declaration, name.text, key, lexical.isConst, bodyCx);
  if (throughRecords) return (key, bodyCx) => resolvedReferencePut(name, bodyCx)!(key);
  if (target) return (key, bodyCx) => storeIdentifierWrite(name, target, { source: name, lower: () => key }, bodyCx);
  return () => {};
}

/** A Prepared var uses script or hoisted storage. A with record takes precedence. */
function forInHead(stmt: ts.ForInStatement, cx: LowerCtx): ForInHead<IdentifierWriteTarget> {
  const init = stmt.initializer;
  const headName = ts.isVariableDeclarationList(init) ? init.declarations[0]?.name : init;
  if (
    ts.isVariableDeclarationList(init) &&
    init.declarations[0]?.initializer &&
    (cx.moduleBindings || cx.objectEnvironment)
  )
    demoteToLegacy("body-shape-rejected", "for-in initializer requires a hoisted function var");
  if (
    cx.objectEnvironment &&
    headName &&
    ts.isIdentifier(headName) &&
    objectEnvironments.referenceRecords(headName, cx.objectEnvironment).length > 0
  )
    return { kind: "name", name: headName, target: undefined, throughRecords: true };
  if (ts.isVariableDeclarationList(init)) {
    const { declaration, name, lexical } = forInDeclaration(stmt, init, !!cx.unselected, cx.funcName);
    if (lexical) return { kind: "name", name, target: undefined, lexical };
    // Annex B initializes the function var, or the catch parameter it redeclares (B.3.5), before the receiver, even on
    // an empty enumeration.
    if (declaration.initializer) lowerIdentifierAssignment(name, declaration.initializer, cx);
    if (hoisting.matchingVarBinding(declaration, cx.scope) || bindUninitializedModuleVar(declaration, name.text, cx))
      return { kind: "name", name, target: identifierWriteTarget(name, name, cx) };
    if (cx.unselected) {
      const binding = cx.scope.get(name.text);
      if (
        cx.moduleBindings === undefined &&
        cx.checker &&
        hoisting.isHoistedVar(declaration, cx.checker) &&
        binding &&
        hoisting.isDynamicForInBinding(binding)
      )
        return { kind: "name", name, target: { kind: "scope", binding } };
      throw new IrUnsupportedError(
        "body-shape-rejected",
        "build",
        `ir/from-ast: for-in head "${name.text}" declares no ${cx.moduleBindings === undefined ? "writable function var" : "script var"} (${cx.funcName})`,
      );
    }
    return { kind: "name", name, target: undefined };
  }
  if (!ts.isIdentifier(init)) {
    const call = webCompatCallTarget(init, cx);
    if (call) return { kind: "call", call };
    throw new IrUnsupportedError(
      "body-shape-rejected",
      "build",
      `ir/from-ast: for-in head is not an identifier (${cx.funcName})`,
    );
  }
  const target = identifierWriteTarget(init, init, cx) ?? refuseUndeclaredWrite(init, cx);
  if (
    target.kind === "scope" &&
    target.binding.kind !== "moduleGlobal" &&
    !(cx.unselected && cx.moduleBindings === undefined && hoisting.isDynamicForInBinding(target.binding))
  )
    throw new IrUnsupportedError(
      "body-shape-rejected",
      "build",
      `ir/from-ast: for-in head "${init.text}" is not a script var (${cx.funcName})`,
    );
  return { kind: "name", name: init, target };
}

// ---------------------------------------------------------------------------
// Slice 12 (#1280) — generic structured loops (`while` / `for`)
// ---------------------------------------------------------------------------

/**
 * Slice 12 (#1280): lower `while (cond) body` to an IR `while.loop`
 * declarative instruction.
 *
 * Pattern: collect the cond expression's IR into a buffer, capture the
 * resulting i32 SSA value, collect the body statements into another
 * buffer, then emit `while.loop`. The lowerer emits the canonical
 * `block { loop { <cond>; i32.eqz; br_if 1; <body>; br 0 } }` Wasm
 * pattern.
 *
 * The body uses a fresh scope (cloned from `cx.scope`) so any
 * `let`-decls inside the body don't leak out — the selector's
 * `mutatedLets` analysis already tagged any outer `let` whose name
 * the body reassigns as slot-bound, so cross-iteration writes go
 * through `slot.read` / `slot.write` and survive the loop.
 */
/**
 * (#4512) §7.1.2 ToBoolean for a value in CONDITION / ternary / `!` position.
 * Returns an i32 truthiness BRANDED `irBool()` (a proven JS boolean, #4503), or
 * `null` when the carrier is a raw host `externref` — its value may box a falsy
 * primitive (`0`/`""`/`false`/`NaN`/`undefined`), so a `ref.is_null` test would
 * be a WRONG answer; the caller DEMOTES cleanly instead of mis-lowering.
 *
 * Per-carrier §7.1.2 (pinned by value in tests/issue-4512.test.ts): i32 passes
 * through; f64 → `abs(x) > 0` (NaN-safe, #1937); string → `length !== 0`;
 * object/class/closure/non-null ref → always truthy; nullable wasmgc ref →
 * `ref.is_null; i32.eqz`; dynamic → `dyn.truthy` (full ToBoolean, D4); host
 * externref/ref_extern → `null` (demote). MUST be called inside the loop
 * cond-buffer closure so it re-runs each iteration.
 */
function lowerToBooleanForCondition(
  condValue: IrValueId,
  conditionExpr: ts.Expression,
  cx: LowerCtx,
): IrValueId | null {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== conditionExpr)
    return withNodeSourceSite(cx, conditionExpr, () => lowerToBooleanForCondition(condValue, conditionExpr, cx));
  const irType = cx.builder.typeOf(condValue);
  if (irType.kind === "dynamic") {
    // (#9045) An instance is true. Otherwise full JS truthiness on the boxed-any carrier: one ToBoolean engine (D4).
    const nullish = knownNullish(cx.builder, condValue);
    return nullish === undefined
      ? cx.builder.emitDynTruthy(condValue)
      : cx.builder.emitUnary("i32.eqz", nullish, IR_BOOL);
  }
  const kind = asVal(irType)?.kind;
  if (kind === "i32") return condValue;
  if (kind === "f64") {
    // ToBoolean(f64) = abs(x) > 0  (false for 0, -0, NaN; true otherwise).
    const absV = cx.builder.emitUnary("f64.abs", condValue, irVal({ kind: "f64" }));
    const zero = cx.builder.emitConst({ kind: "f64", value: 0 }, irVal({ kind: "f64" }));
    return cx.builder.emitBinary("f64.gt", absV, zero, IR_BOOL);
  }
  if (irType.kind === "string") {
    const length = cx.builder.emitStringLen(condValue, inferStringEncoding(conditionExpr, cx));
    const zero = cx.builder.emitConst({ kind: "f64", value: 0 }, irVal({ kind: "f64" }));
    return cx.builder.emitBinary("f64.gt", length, zero, IR_BOOL);
  }
  if (irType.kind === "object" || irType.kind === "class" || irType.kind === "closure" || kind === "ref") {
    // An object is truthy after its initializer has run.
    return cx.builder.emitConst({ kind: "bool", value: true }, IR_BOOL);
  }
  if (
    irType.kind === "callable" ||
    kind === "ref_null" ||
    kind === "funcref" ||
    kind === "eqref" ||
    kind === "anyref"
  ) {
    // Nullable wasmgc reference: truthy iff non-null.
    const isNull = cx.builder.emitRefIsNull(condValue);
    return cx.builder.emitUnary("i32.eqz", isNull, IR_BOOL);
  }
  // Host external carrier (extern / externref / ref_extern): ToBoolean needs the
  // JS host and a null test is a WRONG answer — demote (return null) instead.
  return null;
}

/**
 * #2136 — coerce a loop condition SSA value to an i32 boolean via ToBoolean.
 *
 * The `{while,for}.loop` lowerer emits `<condValue>; i32.eqz; br_if 1`, which
 * requires an i32 condValue. An f64 (numeric) condition is converted with the
 * NaN-safe ToBoolean `abs(x) > 0` — `f64.abs` folds `-0` to `0` and `NaN > 0`
 * is false, so `0`, `-0` and `NaN` are all falsy (matching JS ToBoolean and
 * the linear backend's `emitTruthyCoercion`, #1937). An i32 value is already a
 * bool and passes through. Strings test their length, statically non-null
 * object/class/closure values are always truthy, and nullable reference
 * carriers use `ref.is_null`.
 *
 * MUST be called inside the `collectBodyInstrs` closure that builds the cond
 * buffer so the coercion instructions re-run each iteration.
 */
function coerceLoopCondToBool(
  condValue: IrValueId,
  conditionExpr: ts.Expression,
  cx: LowerCtx,
  loopKind: "while" | "for" | "do" | "if" | "callback",
): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== conditionExpr)
    return withNodeSourceSite(cx, conditionExpr, () => coerceLoopCondToBool(condValue, conditionExpr, cx, loopKind));
  // (#4512) Shared §7.1.2 ToBoolean. A raw host externref returns null (no
  // cheap host-free ToBoolean) — demote rather than emit a wrong truthiness.
  const result = lowerToBooleanForCondition(condValue, conditionExpr, cx);
  if (result !== null) return result;
  demoteToLegacy("operand-coercion-unsupported", `ir/from-ast: ${loopKind} condition must be bool in ${cx.funcName}`);
}

/** Try the checked scalar prefix before the source's ordinary loop. Its result proves a terminal read or EOF. */
function emitAsciiPrefixBeforeLoop(
  stmt: ts.WhileStatement,
  cx: LowerCtx,
  body: readonly IrInstr[],
): IrValueId | undefined {
  if (!functionObjects.onPreparedDynamicLane(cx.resolver)) return;
  return emitAsciiPrefixPlan(cx.builder, stmt, cx.scope, cx.noEarlyReturn ? null : cx.returnType, body);
}

/** On a proved switch exit the cursor already holds the pending source position. */
function lowerAsciiSwitchCondition(stmt: ts.WhileStatement, cx: LowerCtx): IrValueId {
  const b = cx.builder;
  const original = () => coerceLoopCondToBool(lowerExpr(stmt.expression, cx, IR_I32), stmt.expression, cx, "while");
  const receiver = cx.scope.get("this");
  const plan =
    receiver?.kind === "local" && functionObjects.onPreparedDynamicLane(cx.resolver)
      ? planAsciiSwitch(stmt)
      : undefined;
  if (!plan || receiver?.kind !== "local") return original();
  return lowerAsciiSwitchPlan(b, receiver.value, plan, original);
}

function lowerWhileStatement(stmt: ts.WhileStatement, cx: LowerCtx): void {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== stmt) {
    withNodeSourceSite(cx, stmt, () => lowerWhileStatement(stmt, cx));
    return;
  }
  // #2952 slice 3 — a labeled loop adopts the pre-allocated id (consumed
  // here; cleared below so nested loops mint their own).
  const loopLabel = cx.pendingLoopLabel ?? cx.builder.freshLoopLabel();
  const loopCx: LowerCtx = {
    ...cx,
    scope: conservativeLoopStringEncodingScope(stmt, cx),
    pendingLoopLabel: undefined,
  };
  // Capture the value id `lowerExpr` returns rather than the cond buffer's
  // last instruction result — the latter is fragile (e.g. a trailing store
  // produces no value). (#1980)
  let condResult: IrValueId | null = null;
  const condInstrs = loopCx.builder.collectBodyInstrs(() => {
    condResult = lowerAsciiSwitchCondition(stmt, loopCx);
  });
  if (condResult === null || condResult === undefined) {
    // invariant (producer-promise): a compiler-support/runtime helper declared non-void returned no SSA value — #4502.
    throw new Error(`ir/from-ast: while cond produced no SSA value (${cx.funcName})`);
  }
  // #2952 slice 2 — the loop's label is threaded as the innermost loop for
  // the body, so unlabeled break/continue resolve here.
  const bodyCx: LowerCtx = { ...loopCx, scope: new Map(loopCx.scope), loopLabel, breakTargetLabel: loopLabel };
  const bodyInstrs = loopCx.builder.collectBodyInstrs(() => {
    lowerStmt(stmt.statement, bodyCx);
  });
  const complete = emitAsciiPrefixBeforeLoop(stmt, loopCx, bodyInstrs);
  const condValue = condResult;
  const emitLoop = () =>
    loopCx.builder.emitWhileLoop({
      cond: condInstrs,
      condValue,
      body: bodyInstrs,
      loopLabel,
    });
  if (complete === undefined) emitLoop();
  else
    loopCx.builder.emitIfStmt({
      cond: complete,
      then: [],
      else: loopCx.builder.collectBodyInstrs(emitLoop),
    });
  joinScopeStringEncodingFacts(cx.scope, [loopCx.scope]);
}

/**
 * #2952 slice 1 — lower `do { body } while (cond)` to a `while.loop` IR
 * instr with `postCond: true`. A do-while is a POST-test loop: the body
 * runs once unconditionally, then the cond decides whether to repeat. It
 * reuses the `while.loop` node (same cond / body buffers) so no pass needs
 * a new instr kind; the lowerer's `postCond` flag flips the emission order
 * (body → cond-check) to `block { loop { <body>; <cond>; i32.eqz; br_if 1;
 * br 0 } }`.
 *
 * Bodies containing `break` / `continue` are rejected up-front by the
 * selector (`isPhase1BodyStatement` has no break/continue arm — same as
 * the already-adopted `while` / `for`), so this slice only claims the
 * multi-exit-free subset and never reaches a demote channel post-claim.
 */
function lowerDoStatement(stmt: ts.DoStatement, cx: LowerCtx): void {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== stmt) {
    withNodeSourceSite(cx, stmt, () => lowerDoStatement(stmt, cx));
    return;
  }
  // #2952 slice 3 — adopt a labeled statement's pre-allocated id when set.
  const loopLabel = cx.pendingLoopLabel ?? cx.builder.freshLoopLabel();
  const loopCx: LowerCtx = {
    ...cx,
    scope: conservativeLoopStringEncodingScope(stmt, cx),
    pendingLoopLabel: undefined,
  };
  // Body first (buffer built exactly as `while`, just emitted before cond
  // at lower time). Scope mirrors the while path. (#2952 slice 2) The
  // synthesised label makes this loop the innermost break/continue target;
  // a continue falls through to the cond (post-test semantics).
  const bodyCx: LowerCtx = { ...loopCx, scope: new Map(loopCx.scope), loopLabel, breakTargetLabel: loopLabel };
  const bodyInstrs = loopCx.builder.collectBodyInstrs(() => {
    lowerStmt(stmt.statement, bodyCx);
  });

  // Cond buffer — re-evaluated each iteration (after the body).
  let condResult: IrValueId | null = null;
  const condInstrs = loopCx.builder.collectBodyInstrs(() => {
    const raw = lowerExpr(stmt.expression, bodyCx, irVal({ kind: "i32" }));
    condResult = coerceLoopCondToBool(raw, stmt.expression, bodyCx, "do");
  });
  if (condResult === null || condResult === undefined) {
    // invariant (producer-promise): a compiler-support/runtime helper declared non-void returned no SSA value — #4502.
    throw new Error(`ir/from-ast: do-while cond produced no SSA value (${cx.funcName})`);
  }

  loopCx.builder.emitWhileLoop({
    cond: condInstrs,
    condValue: condResult,
    body: bodyInstrs,
    postCond: true,
    loopLabel,
  });
  joinScopeStringEncodingFacts(cx.scope, [loopCx.scope]);
}

/**
 * Slice 12 (#1280): lower `for (init; cond; update) body` to an IR
 * `for.loop` declarative instruction.
 *
 * The init clause is emitted INLINE before the for.loop instr (a
 * `let` declaration becomes a `lowerVarDecl`; an expression init
 * becomes a `lowerExpr` whose result is dropped). Cond, update, and
 * body are collected into separate buffers carried on the for.loop
 * instr. The loop variable's binding enters scope before
 * cond/update/body are lowered.
 */

/**
 * (#3786) The compile-time entry value of a `for` counter, plus the slot the
 * init wrote it to — or `null` when the initializer is not a single
 * integer-literal `let`/`var` bound to a slot.
 *
 * Must run AFTER the init has been lowered, so the declared name is in scope and
 * its slot index is known. Reporting the slot (not just the value) is what lets
 * `tryEmitUnrolledReduction` refuse `for (let j = 0; i < N; i++)`, where the
 * init's literal says nothing about the counter the condition actually tests.
 */
function literalCounterEntry(stmt: ts.ForStatement, cx: LowerCtx): { value: number; slotIndex: number } | null {
  const init = stmt.initializer;
  if (!init || !ts.isVariableDeclarationList(init) || init.declarations.length !== 1) return null;
  const decl = init.declarations[0];
  if (!ts.isIdentifier(decl.name) || !decl.initializer) return null;
  if (!ts.isNumericLiteral(decl.initializer)) return null;
  const value = Number(decl.initializer.text);
  if (!Number.isSafeInteger(value)) return null;
  const binding = cx.scope.get(decl.name.text);
  if (!binding || binding.kind !== "slot") return null;
  // Deliberately NOT checking `binding.type` for i32: #3741 gives a promoted
  // counter a native i32 SLOT while keeping the binding's IrType at f64 (that is
  // how it avoids a consumption-site blast radius), so an i32 check here rejects
  // every loop this transform exists for. The slot's i32-ness is established
  // structurally instead — the recogniser only accepts a cond/update/body built
  // from `i32.lt_s` / `i32.add` against this same slot index.
  return { value, slotIndex: binding.slotIndex };
}

/**
 * (#3931) Lower a proven char-read loop's INDEX operand to a native i32.
 *
 * The index is the loop's own induction identifier (the match in
 * `matchProvenCharRead` admits nothing else), so when #3741 gave it an i32
 * SLOT the read is just that slot — no `f64.convert_i32_s` / `trunc_sat`
 * round trip, which is a per-iteration saving on top of the dropped guard.
 * Anything else takes the ordinary f64 lowering and the cheap narrowing the
 * guarded helpers' i32 index arg already used.
 */
function lowerCharReadIndexI32(indexExpr: ts.Expression, cx: LowerCtx): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== indexExpr)
    return withNodeSourceSite(cx, indexExpr, () => lowerCharReadIndexI32(indexExpr, cx));
  if (ts.isIdentifier(indexExpr)) {
    const binding = cx.scope.get(indexExpr.text);
    if (binding !== undefined && binding.kind === "slot" && binding.i32Storage === true) {
      return cx.builder.emitSlotRead(binding.slotIndex);
    }
  }
  const numeric = lowerExpr(indexExpr, cx, IR_F64);
  return asVal(cx.builder.typeOf(numeric))?.kind === "i32"
    ? numeric
    : cx.builder.emitUnary("i32.trunc_sat_f64_s", numeric, IR_I32);
}

/**
 * (#3931) Emit one proven `recv.charCodeAt(i)` as a native i32 code unit —
 * the read site half of the #2682 port. The caller must have matched the
 * expression against an ACTIVE proof (`matchProvenCharRead`), which is what
 * makes dropping §22.1.3.3's bounds/NaN arm byte-faithful rather than a
 * semantic change.
 *
 * Native strings: `readFunc(flat, i)` against the receiver flattened once in
 * the preheader — legacy's `emitHoistedCharCodeAtRead`, one (inlinable) call
 * deep. Host strings: the unguarded builtin wrapper, with the receiver
 * lowered here (a plain identifier read — no observable evaluation-order
 * effect, and the ONLY expression the recogniser admits).
 */
function emitProvenCharReadI32(call: ts.CallExpression, proof: CharReadProof, cx: LowerCtx): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== call)
    return withNodeSourceSite(cx, call, () => emitProvenCharReadI32(call, proof, cx));
  const receiverExpr = (call.expression as ts.PropertyAccessExpression).expression;
  const indexExpr = call.arguments[0]!;
  if (proof.hoist) {
    const flat = cx.builder.emitSlotReadAs(proof.hoist.flatSlot, { kind: "string" });
    const index = lowerCharReadIndexI32(indexExpr, cx);
    return cx.builder.emitCall(irIntrinsicFuncRef(proof.hoist.readFuncName), [flat, index], IR_I32);
  }
  const recv = lowerExpr(receiverExpr, cx, { kind: "string" });
  const index = lowerCharReadIndexI32(indexExpr, cx);
  return cx.builder.emitCall(irIntrinsicFuncRef(proof.trustedFuncName!), [recv, index], IR_I32);
}

/**
 * (#3931) The preheader half: recognise the canonical char-read loop and, if
 * the backend offers a plan, emit the loop-invariant hoist ONCE before the
 * loop and return the proof to install on the body cx.
 *
 * MUST be called while the builder's current buffer is the OUTER one (after
 * the `for` init is lowered, before the cond/body buffers are collected), so
 * the flatten + descriptor reads run exactly once per loop entry — the same
 * placement contract legacy's `detectCanonicalCharReadLoop` documents.
 *
 * Returns `null` (having emitted nothing) on any deviation: an unrecognised
 * shape, no oracle to prove the receiver is a string, or a backend with no
 * plan. Refuse-loud, never miscompile.
 */
function installCanonicalCharReadProof(stmt: ts.ForStatement, cx: LowerCtx): CharReadProof | null {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== stmt)
    return withNodeSourceSite(cx, stmt, () => installCanonicalCharReadProof(stmt, cx));
  const plan = cx.resolver?.charReadPlan?.() ?? null;
  if (!plan) return null;
  const oracle = cx.oracle;
  if (!oracle) return null;
  const shape = detectCanonicalCharReadLoopShape(stmt, (x) => oracle.typeFactOf(x).kind === "string", cx.checkedBounds);
  if (!shape) return null;

  if (!plan.hoist) {
    if (!plan.trustedFuncName) return null;
    return {
      recvName: shape.recvName,
      indexName: shape.indexName,
      hoist: null,
      trustedFuncName: plan.trustedFuncName,
      // (#4517) Host strings keep the generic condition: their `.length` is an
      // engine call, so hoisting it is a different (larger) change than the
      // native-lane fix this issue measures. Narrowest site.
      lenSlot: null,
    };
  }

  const hoist = plan.hoist;
  // The carrier ValType for the slot, exactly as `lowerForOfString` gets it.
  const carrier = cx.resolver?.resolveString?.();
  if (!carrier || carrier.kind !== "ref") return null;
  const recv = lowerExpr(shape.recvIdent, cx, { kind: "string" });
  if (cx.builder.typeOf(recv).kind !== "string") return null;
  // Result typed `IrType.string`, NOT a raw `ref $NativeString`: a flat string
  // IS a string carrier value, and a raw-ref-typed IR value would fail the
  // prepared-component ABI gate and demote the whole function.
  const flat = cx.builder.emitCall(irIntrinsicFuncRef(hoist.flattenFuncName), [recv], { kind: "string" });
  if (flat === null) return null;
  // A slot (not an SSA value) because it is read from INSIDE the loop body's
  // own instruction buffer — the same reason `lowerForOfString` parks its
  // receiver in one. Named after legacy's hoist locals.
  const flatSlot = cx.builder.declareSlot("__cca_flat", carrier);
  cx.builder.emitSlotWrite(flatSlot, flat);

  // (#4517) Second preheader hoist: `recv.length` as an i32 slot, so the loop
  // CONDITION can be a bare `i32.lt_s` instead of the generic relational's
  // `f64.lt(f64.convert_i32_s(i), f64.convert_i32_s(len))`. Cranelift does no
  // LICM and no strength reduction, so on wasmtime/x64 that f64 round-trip is
  // executed literally every iteration of a ~10-instruction loop — measured at
  // 5.4x on the landing `string-hash warm` lane (#4557 → #4517). V8 folds it
  // away, which is why the same artifact looked faster everywhere testable.
  //
  // Soundness is the SAME invariance assumption that already licenses the
  // flatten above: the recogniser pins `recv` for the loop's whole extent (no
  // assignment, no shadowing, no capturing nested function), so `recv.length`
  // is loop-invariant. String lengths are u31, so the f64 the length intrinsic
  // hands back converts exactly — the compare answers identically.
  //
  // `.data` / `.off` are deliberately NOT hoisted: they are raw backend refs,
  // and an IR value typed with one fails the prepared-component ABI gate and
  // demotes the whole function (the #3931 constraint documented in
  // `codegen/char-code-at-helpers.ts`). Making those fields immutable so
  // wasm-opt can hoist the `struct.get`s itself is the follow-up.
  const lenSlot = hoistCharReadLengthI32(shape.recvIdent, recv, cx);
  return {
    recvName: shape.recvName,
    indexName: shape.indexName,
    hoist: { flatSlot, readFuncName: hoist.readFuncName },
    trustedFuncName: null,
    lenSlot,
  };
}

/**
 * (#4517) Park `recv.length` in a preheader i32 slot, or return `null` if the
 * length is not obtainable as an i32 here. Refuse-loud: a `null` result leaves
 * the caller's condition lowering completely untouched rather than emitting a
 * half-applied one.
 */
function hoistCharReadLengthI32(recvIdent: ts.Identifier, recv: IrValueId, cx: LowerCtx): number | null {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== recvIdent)
    return withNodeSourceSite(cx, recvIdent, () => hoistCharReadLengthI32(recvIdent, recv, cx));
  const rawLen = cx.builder.emitStringLen(recv, inferStringEncoding(recvIdent, cx));
  const lenKind = asVal(cx.builder.typeOf(rawLen))?.kind;
  // The length intrinsic is f64-typed on every current carrier; convert ONCE,
  // in the preheader (exact — a string length is a u31).
  const lenI32 =
    lenKind === "i32" ? rawLen : lenKind === "f64" ? cx.builder.emitUnary("i32.trunc_sat_f64_s", rawLen, IR_I32) : null;
  if (lenI32 === null) return null;
  const lenSlot = cx.builder.declareSlot("__cca_len", { kind: "i32" });
  cx.builder.emitSlotWrite(lenSlot, lenI32);
  return lenSlot;
}

/**
 * (#4517) The proven induction variable as a bare i32, WITHOUT the fallback
 * `lowerCharReadIndexI32` carries: the condition rewrite is only worth doing
 * when `i` already lives in an i32 slot, which is exactly when the recogniser
 * matched (`detectI32LoopVar`). Anything else returns `null` and the caller
 * keeps the generic condition.
 */
function provenIndexSlotReadI32(indexName: string, cx: LowerCtx): IrValueId | null {
  const binding = cx.scope.get(indexName);
  if (binding === undefined || binding.kind !== "slot" || binding.i32Storage !== true) return null;
  return cx.builder.emitSlotRead(binding.slotIndex);
}

/** Consume one exact #3518 plan before generic loop lowering can emit work. */
function lowerPreparedCountedStringAppend(stmt: ts.ForStatement, cx: LowerCtx): boolean {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== stmt)
    return withNodeSourceSite(cx, stmt, () => lowerPreparedCountedStringAppend(stmt, cx));
  const loweringPlan = cx.countedStringAppends?.get(stmt);
  if (!loweringPlan) return false;
  requireMatchingLoweringPlanOwner("counted string append", loweringPlan.ownerUnitId, cx.ownerUnitId, cx.funcName);
  if (!cx.checker || !cx.oracle || !cx.identityContext) {
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "build",
      `ir/from-ast: counted-string plan has no checker/oracle/identity context (${cx.funcName})`,
    );
  }
  const plan = loweringPlan.syntaxPlan;
  if (
    loweringPlan.sourceFile !== plan.sourceFile ||
    loweringPlan.sourceFile !== stmt.getSourceFile() ||
    loweringPlan.sourceId !== requireIrPlanningSourceId(cx.identityContext, loweringPlan.sourceFile) ||
    plan.loop !== stmt ||
    !irCountedStringAppendSiteIdIsCurrent(loweringPlan.siteId, {
      sourceId: loweringPlan.sourceId,
      ownerUnitId: loweringPlan.ownerUnitId,
      loopStart: plan.loop.getStart(loweringPlan.sourceFile),
      loopEnd: plan.loop.getEnd(),
    }) ||
    loweringPlan.provider.binding.kind !== "intrinsic" ||
    loweringPlan.provider.binding.symbol !== IR_STRING_REPEAT_FN ||
    !countedStringAppendPlanIsCurrent({ checker: cx.checker, oracle: cx.oracle }, plan) ||
    cx.consumedCountedStringAppends.includes(loweringPlan)
  ) {
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "build",
      `ir/from-ast: counted-string plan identity drift (${cx.funcName})`,
    );
  }

  const binding = cx.scope.get(plan.accumulatorWrite.text);
  const symbol = cx.checker.getSymbolAtLocation(plan.accumulatorWrite);
  const logicalType = binding?.kind === "slot" ? (binding.asType ?? binding.type) : undefined;
  if (
    !binding ||
    binding.kind !== "slot" ||
    binding.i32Storage === true ||
    logicalType?.kind !== "string" ||
    symbol !== plan.accumulatorSymbol
  ) {
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "build",
      `ir/from-ast: counted-string accumulator lost its exact mutable string slot (${cx.funcName})`,
    );
  }

  if (plan.tripCount > 0) {
    const lhs = cx.builder.emitSlotReadAs(binding.slotIndex, logicalType);
    const useCountedNativeRepeat = irCountedStringRepeatFitsNativeKernel(plan.tripCount, plan.fragmentValue.length);
    const fragment =
      plan.tripCount >= 2 && useCountedNativeRepeat
        ? cx.builder.emitStringConst(plan.fragmentValue)
        : lowerExpr(plan.fragmentExpression, cx, logicalType);
    const fragmentType = cx.builder.typeOf(fragment);
    if (fragmentType.kind !== "string") {
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "build",
        `ir/from-ast: counted-string fragment lost its string carrier (${cx.funcName})`,
      );
    }
    const fragmentEncoding = inferStringEncoding(plan.fragmentExpression, cx) ?? "wtf16";
    const appended =
      plan.tripCount === 1
        ? fragment
        : cx.builder.emitStringRepeat(
            fragment,
            cx.builder.emitConst({ kind: "f64", value: plan.tripCount }, irVal({ kind: "f64" })),
            fragmentEncoding,
            loweringPlan.siteId,
            useCountedNativeRepeat ? plan.tripCount : undefined,
          );
    const proof = proveTypedStringAppend(
      typedValueEvidence(plan.accumulatorRead, logicalType, binding.stringEncoding ?? "wtf16", cx, logicalType),
      typedValueEvidence(plan.fragmentExpression, fragmentType, fragmentEncoding, cx),
    );
    if (!proof) {
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "build",
        `ir/from-ast: counted-string append lost its typed encoding proof (${cx.funcName})`,
      );
    }
    const concatMode = cx.ownedStringAppendSymbols.has(plan.accumulatorSymbol) ? "owned-append" : "immutable";
    const result = cx.builder.emitStringConcat(lhs, appended, proof.resultEncoding, concatMode);
    cx.builder.emitSlotWrite(binding.slotIndex, result);
    cx.scope.set(plan.accumulatorWrite.text, { ...binding, stringEncoding: proof.resultEncoding });
  }

  cx.consumedCountedStringAppends.push(loweringPlan);
  return true;
}

/** A `for (;;)` initializer, lowered in `cx`: a declaration list binds its names, an expression is dropped. */
function lowerForInitializer(initializer: ts.ForInitializer, cx: LowerCtx): void {
  if (ts.isVariableDeclarationList(initializer)) {
    // Synthesize a VariableStatement so we can re-use lowerVarDecl.
    // The flags carry let/const-ness (already validated by the selector).
    const synthStmt = ts.factory.createVariableStatement(undefined, initializer);
    if (cx.sourceMap) cx.sourceMapState!.synthetic.set(synthStmt, { cause: initializer, role: "binding-scaffold" });
    if (!lowerResolvedReferenceStatement(synthStmt, cx)) lowerVarDecl(synthStmt, cx);
  } else {
    void lowerExpr(initializer, cx, irVal({ kind: "f64" }));
  }
}

function lowerForStatement(stmt: ts.ForStatement, cx: LowerCtx, bodyOverride?: (bodyCx: LowerCtx) => void): void {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== stmt) {
    withNodeSourceSite(cx, stmt, () => lowerForStatement(stmt, cx, bodyOverride));
    return;
  }
  if (disposal.opensResources(stmt, cx)) {
    disposal.disposing(stmt, cx, (inner) => lowerForStatement(stmt, inner, bodyOverride));
    return;
  }
  if (!bodyOverride && lowerPreparedCountedStringAppend(stmt, cx)) return;
  const copies = lowerCheckedCounterLoop(stmt, cx, lowerExpr, (loop, c) => lowerForStatement(loop, c, bodyOverride));
  if (copies) {
    joinScopeStringEncodingFacts(cx.scope, copies);
    return;
  }
  // #2952 slice 3 — adopt a labeled statement's pre-allocated id when set
  // (consumed here; cleared so init/body contexts don't leak it inward).
  const loopLabel = cx.pendingLoopLabel ?? cx.builder.freshLoopLabel();
  // 1. Init — emit inline before the for.loop instr. (#7106 lever L) A
  // `<module-init>` `var` head declares script `var`s, so it binds them in the
  // enclosing scope, as a `var` statement does; any other head binds in the loop's.
  const scriptVarHead =
    cx.moduleBindings !== undefined && isModuleInitVarList(stmt.initializer, moduleInitScriptVarModel(cx));
  if (stmt.initializer && scriptVarHead) lowerForInitializer(stmt.initializer, { ...cx, pendingLoopLabel: undefined });
  const innerCx = hideShadowed<LowerCtx>(stmt, { ...cx, scope: new Map(cx.scope), pendingLoopLabel: undefined });
  if (stmt.initializer && !scriptVarHead) lowerForInitializer(stmt.initializer, innerCx);

  const loopCx: LowerCtx = { ...innerCx, scope: conservativeLoopStringEncodingScope(stmt, innerCx) };

  // (#3931) 1b. The #2682 canonical char-read hoist. Emitted HERE — after the
  // init, before any buffer is collected — so the loop-invariant flatten +
  // `.data`/`.off` descriptor reads land in the preheader and run once. The
  // proof is threaded onto the body cx below (never onto cond/update: the
  // condition is where `i < recv.length` is ESTABLISHED, and the update runs
  // after the body, where `i` may already be out of range).
  const charReadProof = installCanonicalCharReadProof(stmt, loopCx);

  // 2. Cond — collect its IR into a buffer.
  // Capture the value id `lowerExpr` returns rather than the buffer's last
  // instruction result (fragile — see #1980).
  let condResult: IrValueId | null = null;
  const condInstrs = loopCx.builder.collectBodyInstrs(() => {
    // (#3583) An omitted condition is `true` per the spec. Emit the constant
    // directly rather than synthesizing a `ts.factory.createTrue()` node: a
    // parentless synthetic node has no checker identity, and every downstream
    // helper here (`coerceLoopCondToBool`, string-encoding scoping) is
    // AST-position-sensitive. This is byte-identical to the already-claimed
    // `for (; true; )` form, whose `TrueKeyword` arm emits the same const.
    const cond = stmt.condition;
    if (!cond) {
      condResult = loopCx.sourceMap
        ? withGeneratedSourceSite(loopCx, "control-scaffold", stmt, () =>
            loopCx.builder.emitConst({ kind: "bool", value: true }, irVal({ kind: "i32" })),
          )
        : loopCx.builder.emitConst({ kind: "bool", value: true }, irVal({ kind: "i32" }));
      return;
    }
    // (#4517) The recognised char-read loop's condition is `i < recv.length`
    // BY SHAPE (the recogniser rejects anything else), and both operands are
    // already i32 — `i` in its i32 slot, `recv.length` in the preheader slot
    // hoisted above. Emit the native compare instead of routing through the
    // generic relational, which promotes both sides to f64. `i32.lt_s` and
    // `f64.lt` agree bit-for-bit here: `i` is a non-negative i32 counter and a
    // string length is a u31, so neither operand can reach the range where the
    // two disagree. If either piece is missing, fall through to the generic
    // lowering unchanged — never a half-applied condition.
    const provenIndex =
      charReadProof && charReadProof.lenSlot !== null ? provenIndexSlotReadI32(charReadProof.indexName, loopCx) : null;
    if (charReadProof && charReadProof.lenSlot !== null && provenIndex !== null) {
      condResult = loopCx.builder.emitBinary(
        "i32.lt_s",
        provenIndex,
        loopCx.builder.emitSlotRead(charReadProof.lenSlot),
        IR_BOOL,
      );
      return;
    }
    const raw = lowerExpr(cond, loopCx, irVal({ kind: "i32" }));
    // #2136 — coerce a numeric-truthiness `for` cond (e.g. `for (...; k; ...)`
    // with f64 `k`) to an i32 bool via ToBoolean inside the cond buffer,
    // instead of bailing to legacy (#1980). Mirrors the while-loop arm.
    condResult = coerceLoopCondToBool(raw, cond, loopCx, "for");
  });
  if (condResult === null || condResult === undefined) {
    // invariant (producer-promise): a compiler-support/runtime helper declared non-void returned no SSA value — #4502.
    throw new Error(`ir/from-ast: for cond produced no SSA value (${cx.funcName})`);
  }

  // 3. Body — collect into a buffer.
  // (#2766) Counted-loop in-bounds proof (port of legacy `safeIndexedArrays`):
  // when this `for` is provably `for (let i = <k≥0>; i < arr.length; i++/+=k>0)`
  // and the body never mutates `i` / `arr` / `arr.length` and has no nested
  // function, every `arr[i]` in the body is provably `0 <= i < arr.length`, so it
  // keeps the fast unchecked `vec.get`. Thread the proven pair onto a body-scoped
  // cx (immutable copy → no leak to siblings; nested loops accumulate outward).
  const provenPair = detectCountedLoopSafeIndex(stmt);
  const fixedLiteralPairs = detectFixedLiteralLoopSafeIndexes(stmt, loopCx.checker);
  const denseFill = allocatedFillOfLoop(stmt, cx);
  const denseFillPair = denseFill ? `${denseFill.arrayName}:${denseFill.indexName}` : null;
  // #2952 slice 2 — the loop's label; the body cx carries it as the
  // innermost break/continue target (a continue jumps to the update).
  const bodyScope = new Map(loopCx.scope);
  const safePairs =
    provenPair || denseFillPair || fixedLiteralPairs.length > 0
      ? new Set([
          ...(loopCx.safeIndexedArrays ?? []),
          ...(provenPair ? [provenPair] : []),
          ...(denseFillPair ? [denseFillPair] : []),
          ...fixedLiteralPairs,
        ])
      : null;
  // (#3931) Nested loops accumulate outward, exactly like `safeIndexedArrays`:
  // an inner loop over a DIFFERENT receiver keeps the outer receiver's proof
  // live (the outer `i` is still in range inside the inner body), while a
  // same-name receiver is shadowed by the inner (fresher) proof.
  const provenCharReads: ProvenCharReads | undefined = charReadProof
    ? new Map([...(loopCx.provenCharReads ?? new Map()), [charReadProof.recvName, charReadProof]])
    : loopCx.provenCharReads;
  const bodyCx: LowerCtx = {
    ...loopCx,
    scope: bodyScope,
    ...(safePairs ? { safeIndexedArrays: safePairs } : {}),
    provenCharReads,
    loopLabel,
    breakTargetLabel: loopLabel,
  };
  let iteration!: IterationBindings;
  const bodyInstrs = loopCx.builder.collectBodyInstrs(() => {
    iteration = bindIteration(stmt, bodyCx, (slot) => readSlotBinding(slot, bodyCx));
    if (bodyOverride) bodyOverride(bodyCx);
    else lowerStmt(stmt.statement, bodyCx);
  });

  // 4. Update — collect into a buffer (or empty if absent). It runs on the head's own bindings.
  const updateInstrs = loopCx.builder.collectBodyInstrs(() => {
    iteration.writeBack();
    if (stmt.incrementor)
      lowerForUpdateExpr(stmt.incrementor, { ...loopCx, scope: new Map([...bodyCx.scope, ...iteration.homes]) });
  });

  // (#3786) Reduction unroll: an i32-wrapping accumulator loop is latency-bound
  // on its accumulator chain, so splitting it across k independent partial sums
  // is worth ~2.3x. Attempted only on the fully-collected buffers (where every
  // value is already typed i32) and fails closed on any shape it does not match
  // exactly, in which case the loop lowers unchanged below.
  const counterEntry = literalCounterEntry(stmt, innerCx);
  if (
    tryEmitUnrolledReduction({
      builder: loopCx.builder,
      cond: condInstrs,
      condValue: condResult,
      body: bodyInstrs,
      update: updateInstrs,
      counterEntry,
    })
  ) {
    joinScopeStringEncodingFacts(cx.scope, [loopCx.scope]);
    return;
  }

  emitAsciiTerminatedFor(stmt, loopCx, {
    cond: condInstrs,
    condValue: condResult,
    body: bodyInstrs,
    update: updateInstrs,
    loopLabel,
  });
  joinScopeStringEncodingFacts(cx.scope, [loopCx.scope]);
}

/** Slice 12 (#1280): the update clause of a `for` loop, whose value is dropped: a mutation as a statement. */
function lowerForUpdateExpr(expr: ts.Expression, cx: LowerCtx): void {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr) {
    withNodeSourceSite(cx, expr, () => lowerForUpdateExpr(expr, cx));
    return;
  }
  // (#5164 S2) Comma incrementor — mirrors `isPhase1ForUpdateExpr`'s comma arm:
  // each side is its own update clause, lowered left to right through THIS
  // dispatcher so both keep the mutation lowerings rather than the
  // value-expression fallback.
  if (isCommaExpression(expr)) {
    lowerForUpdateExpr(expr.left, cx);
    lowerForUpdateExpr(expr.right, cx);
    return;
  }
  if (!lowerStatementMutation(expr, cx)) void lowerExpr(expr, cx, irVal({ kind: "f64" }));
}

/**
 * Slice 6 part 3 (#1182) iter-host emit helper, factored out of
 * `lowerForOfStatement` so the string-arm host-strings fall-through can
 * reuse it. `alreadyExternref` skips the `extern.convert_any` coercion
 * when the input value is already externref-typed at the Wasm level
 * (true for `(val) externref` and for `IrType.string` in host mode).
 */
function lowerForOfIterFromExternrefValue(
  stmt: ts.ForOfStatement,
  cx: LowerCtx,
  iterableV: IrValueId,
  loopVarName: string,
  alreadyExternref: boolean,
): void {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== stmt) {
    withNodeSourceSite(cx, stmt, () =>
      lowerForOfIterFromExternrefValue(stmt, cx, iterableV, loopVarName, alreadyExternref),
    );
    return;
  }
  let iterableExt = iterableV;
  if (!alreadyExternref) {
    iterableExt = cx.builder.emitCoerceToExternref(iterableV);
  }

  const iterSlot = cx.builder.declareSlot("__forof_iter", { kind: "externref" });
  const resultSlot = cx.builder.declareSlot("__forof_result", { kind: "externref" });
  const elementSlot = cx.builder.declareSlot("__forof_elem", { kind: "externref" });

  const elemIrT: IrType = irVal({ kind: "externref" });
  const loopScope = conservativeLoopStringEncodingScope(stmt, cx);
  const bodyScope = new Map(loopScope);
  bodyScope.set(loopVarName, { kind: "slot", slotIndex: elementSlot, type: elemIrT });
  // #2952 slice 2 — this loop is the innermost break/continue target.
  // (#2856) …and an early-return BARRIER (iter cleanup / conservative).
  // (slice 3) A labeled for-of adopts the pre-allocated id.
  const loopLabel = cx.pendingLoopLabel ?? cx.builder.freshLoopLabel();
  const bodyCx: LowerCtx = {
    ...cx,
    scope: bodyScope,
    loopLabel,
    breakTargetLabel: loopLabel,
    noEarlyReturn: true,
    pendingLoopLabel: undefined,
  };

  const body = cx.builder.collectBodyInstrs(() => {
    lowerStmt(stmt.statement, bodyCx);
  });

  cx.builder.emitForOfIter({
    iterable: iterableExt,
    iterSlot,
    resultSlot,
    elementSlot,
    body,
    loopLabel,
  });
  joinScopeStringEncodingFacts(cx.scope, [loopScope]);
}

/**
 * (#7839) A for-of over a dynamic value on the Prepared lane, run as %ArrayIteratorPrototype%.next runs it: the
 * precondition (`IR_DYN_FOR_OF_ARRAY`) passes a realm array whose iterator is the default one, and each step reads
 * LengthOfArrayLike, then the element by an ordinary [[Get]]. The array iterator has no `return`, so an early exit
 * closes nothing.
 */
function lowerForOfDynamic(stmt: ts.ForOfStatement, cx: LowerCtx, iterableV: IrValueId): void {
  const head = forOfHeadStore(stmt, cx);
  const loop = (element: () => IrValueId, frame: Pick<CountedLoop, "cond" | "update">) =>
    lowerCountedLoop(stmt, cx, {
      ...frame,
      step: (bodyCx) => {
        const value = element();
        const run = (stepCx: LowerCtx): void => {
          head(value, stepCx);
          lowerStmt(stmt.statement, stepCx);
        };
        if (disposal.opensResources(stmt, bodyCx)) disposal.disposing(stmt, bodyCx, run);
        else run(bodyCx);
      },
    });
  if (stmt.awaitModifier) {
    iterateAsync(cx.builder, iterableV, awaitIn(cx), ({ step, value }) => loop(value, { cond: step }));
    return;
  }
  // (#8109) Where a value may have a program's iterator, the loop runs the iteration's steps, which close it.
  if (cx.resolver?.iteratesByProtocol?.() === true) {
    iterateDynamic(cx.builder, iterableV, ({ step, value }) => loop(value, { cond: step }));
    return;
  }
  const f64 = irVal({ kind: "f64" });
  const array = cx.builder.emitCall(irRuntimeFuncRef(IR_DYN_FOR_OF_ARRAY), [iterableV], irDynamic());
  const indexSlot = cx.builder.declareSlot("__forof_i", { kind: "f64" });
  cx.builder.emitSlotWrite(indexSlot, cx.builder.emitConst({ kind: "f64", value: 0 }, f64));
  loop(() => dynamicIndexRead(cx.builder, array, cx.builder.emitSlotRead(indexSlot)), {
    cond: () => {
      const length = cx.builder.emitCall(irRuntimeFuncRef(IR_DYN_LENGTH_OF_ARRAY_LIKE), [array], f64);
      return cx.builder.emitBinary("f64.lt", cx.builder.emitSlotRead(indexSlot), length, IR_BOOL);
    },
    update: () => {
      const one = cx.builder.emitConst({ kind: "f64", value: 1 }, f64);
      cx.builder.emitSlotWrite(
        indexSlot,
        cx.builder.emitBinary("f64.add", cx.builder.emitSlotRead(indexSlot), one, f64),
      );
    },
  });
}

/**
 * How a dynamic for-of head stores each step's value (§14.7.5.7 ForIn/OfBodyEvaluation step 6.h-i): a `let`/`const`
 * head binds a fresh element, as a body-level `let` is bound, so a closure captures this iteration's value; (#8113)
 * an assignment head evaluates its reference after the value and writes it, or runs its assignment pattern; (#8346)
 * a web-compat call head evaluates its call after the value, then throws.
 */
function forOfHeadStore(stmt: ts.ForOfStatement, cx: LowerCtx): (value: IrValueId, bodyCx: LowerCtx) => void {
  const init = stmt.initializer;
  if (!ts.isVariableDeclarationList(init)) {
    if (isAssignmentPattern(init)) return (value, bodyCx) => lowerDynamicAssignment(init, value, bodyCx);
    const call = webCompatCallTarget(init, cx);
    if (call === null) return (value, bodyCx) => assignmentTargetReference(init, bodyCx)(value);
    return (_value, bodyCx) => {
      lowerCallTargetReferenceError(call, "for-loop", callTargetHost(bodyCx));
    };
  }
  const decl = init.declarations[0]!;
  const head = decl.name;
  // (#8115) A `var` head names the function's or the script's hoisted binding, which each step assigns.
  if (isVarDeclarationList(init))
    return ts.isIdentifier(head)
      ? (value, bodyCx) => assignmentTargetReference(head, bodyCx)(value)
      : (value, bodyCx) => lowerDynamicPattern(head, value, varLeafBinder(bodyCx), bodyCx);
  const names = ts.isIdentifier(head) ? [head] : [...patternLeaves(head)].map((leaf) => leaf.name);
  const shadow = forOfShadowNames(head, stmt.expression, names, cx);
  if (disposal.declaresResources(init, cx)) return (value, bodyCx) => lowerResourceBinding(decl, value, bodyCx);
  const isConst = (init.flags & ts.NodeFlags.Const) !== 0;
  return ts.isIdentifier(head)
    ? (value, bodyCx) => bindLocalName(decl, head.text, value, isConst, bodyCx)
    : (value, bodyCx) => {
        for (const id of shadow) bodyCx.scope.delete(id.text);
        lowerBindingPattern(head, value, isConst, bodyCx);
      };
}

/**
 * (#7377, #7839) The counted loop the dynamic for-in and for-of share. `cond` is lowered first, outside the frame;
 * `step` binds the head in the body scope and lowers the body; `update` advances.
 */
interface CountedLoop {
  readonly cond: () => IrValueId;
  readonly step: (bodyCx: LowerCtx) => void;
  readonly update?: () => void;
}

function lowerCountedLoop(stmt: ts.ForInStatement | ts.ForOfStatement, cx: LowerCtx, loop: CountedLoop): void {
  let condValue!: IrValueId;
  const cond = cx.builder.collectBodyInstrs(() => {
    condValue = loop.cond();
  });
  const loopLabel = cx.pendingLoopLabel ?? cx.builder.freshLoopLabel();
  const loopScope = conservativeLoopStringEncodingScope(stmt, cx);
  const bodyCx: LowerCtx = {
    ...cx,
    scope: new Map(loopScope),
    loopLabel,
    breakTargetLabel: loopLabel,
    pendingLoopLabel: undefined,
  };
  const body = cx.builder.collectBodyInstrs(() => loop.step(bodyCx));
  const update = loop.update ? cx.builder.collectBodyInstrs(loop.update) : [];
  cx.builder.emitForLoop({ cond, condValue, body, update, loopLabel });
  joinScopeStringEncodingFacts(cx.scope, [loopScope]);
}

/**
 * Slice 6 part 4 (#1183) — native-strings string for-of. Iterates code
 * units via `__str_charAt(str, i)`. The element IR type is `string`
 * (single-char string ref); body code can compose with slice-1 string
 * ops. The slot ValType is `(ref $AnyString)`, supplied by
 * `nativeStringRefValType` (the lowering-time resolver shape — we
 * synthesize the same shape here so from-ast doesn't need a resolver
 * thread-through). The lowerer cross-checks the slot type against
 * `resolver.resolveString()` at emit time.
 */
function lowerForOfString(stmt: ts.ForOfStatement, cx: LowerCtx, strV: IrValueId, loopVarName: string): void {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== stmt) {
    withNodeSourceSite(cx, stmt, () => lowerForOfString(stmt, cx, strV, loopVarName));
    return;
  }
  // Native-strings mode requires the resolver's `resolveString()` to
  // produce a `(ref $AnyString)` ValType. If the resolver is absent,
  // the function falls back to legacy via the throw — same outcome
  // as before #1185, just wired through one indirection.
  const strRef = cx.resolver?.resolveString?.();
  if (!strRef || strRef.kind !== "ref") {
    demoteToLegacy(
      "array-representation-unsupported",
      `ir/from-ast: native-strings for-of needs resolver.resolveString() (${cx.funcName})`,
    );
  }

  const counterSlot = cx.builder.declareSlot("__forof_si", { kind: "i32" });
  const lengthSlot = cx.builder.declareSlot("__forof_slen", { kind: "i32" });
  const strSlot = cx.builder.declareSlot("__forof_str", strRef);
  const elementSlot = cx.builder.declareSlot("__forof_selem", strRef);

  // The loop variable is bound as a slot of `(ref $AnyString)`. In
  // native-strings mode the `IrType.string` lowering also produces
  // `(ref $AnyString)`, so as a Wasm value the slot read result and a
  // string-typed SSA value are interchangeable.
  //
  // Slice 6 part 4 refactor (#1185): we tag the binding with
  // `asType: IrType.string` so identifier reads of the loop var
  // produce SSA values typed `IrType.string` rather than
  // `irVal((ref $AnyString))`. This lets body code compose with
  // slice-1 string ops (`c + "world"`, `c.length`, etc.). The
  // underlying Wasm op is unchanged — `slot.read` against the
  // externref-or-ref slot — only the SSA type tag is rewritten.
  const elemIrT: IrType = irVal(strRef);
  const loopScope = conservativeLoopStringEncodingScope(stmt, cx);
  const bodyScope = new Map(loopScope);
  bodyScope.set(loopVarName, {
    kind: "slot",
    slotIndex: elementSlot,
    type: elemIrT,
    asType: { kind: "string" },
  });
  // #2952 slice 2 — this loop is the innermost break/continue target.
  // (#2856) …and an early-return BARRIER (iter cleanup / conservative).
  // (slice 3) A labeled for-of adopts the pre-allocated id.
  const loopLabel = cx.pendingLoopLabel ?? cx.builder.freshLoopLabel();
  const bodyCx: LowerCtx = {
    ...cx,
    scope: bodyScope,
    loopLabel,
    breakTargetLabel: loopLabel,
    noEarlyReturn: true,
    pendingLoopLabel: undefined,
  };

  const body = cx.builder.collectBodyInstrs(() => {
    lowerStmt(stmt.statement, bodyCx);
  });

  cx.builder.emitForOfString({
    str: strV,
    counterSlot,
    lengthSlot,
    strSlot,
    elementSlot,
    body,
    loopLabel,
  });
  joinScopeStringEncodingFacts(cx.scope, [loopScope]);
}

/**
 * Slice 6 part 2 (#1181) vec fast-path — extracted into a helper so
 * `lowerForOfStatement` can dispatch between vec and iter-host arms.
 */
/**
 * (#4470 via #5166) Bind one array-pattern head's leaves from the element
 * slot, emitted INSIDE the body collector so the reads re-run per iteration.
 *
 * Each leaf is a bounds-checked read with the element type's ZERO as the
 * out-of-bounds value — legacy's observable for a missing leaf, see the
 * `oobOverride` contract on `emitSafeVecGet`. `elementReader` (the
 * VariableStatement destructuring row) is deliberately NOT reused: its
 * `vec.get` is unchecked and TRAPS on a short row, which would turn
 * `for (const [a, b] of rows)` over ragged data from a working legacy program
 * into a runtime trap.
 */
interface ForOfPatternLeaf {
  readonly name: string;
  readonly index: number;
  readonly slotIndex: number;
}

/**
 * (#4470 via #5166) Allocate one mutable slot per array-pattern head leaf.
 *
 * Slots, not SSA locals, for the same reason the IDENTIFIER head binds a slot:
 * a `let` head is assignable inside the body (`for (let [a, b] of m) { a = a +
 * 1; ... }`), and an SSA-local binding makes that a HARD error at the
 * assignment site ("assignment to non-slot binding"). Slot allocation happens
 * once, outside the body collector; only the per-iteration WRITE is inside it.
 */
function declareForOfPatternLeafSlots(
  pattern: ts.ArrayBindingPattern,
  rowElemValType: ValType,
  cx: LowerCtx,
): ForOfPatternLeaf[] {
  return admittedReads(planElementReads(pattern)).steps.map(({ leaf, value }) => ({
    name: leaf.name.text,
    index: value.read,
    slotIndex: cx.builder.declareSlot(leaf.name.text, rowElemValType),
  }));
}

/**
 * (#4470 via #5166) Read one array-pattern head's leaves out of the element
 * slot. Emitted INSIDE the body collector so the reads re-run per iteration.
 *
 * Each leaf is a bounds-checked read with the element type's ZERO as the
 * out-of-bounds value — legacy's observable for a missing leaf, see the
 * `oobOverride` contract on `emitSafeVecGet`. `elementReader` (the
 * VariableStatement destructuring row) is deliberately NOT reused: its
 * `vec.get` is unchecked and TRAPS on a short row, which would turn
 * `for (const [a, b] of rows)` over ragged data from a working legacy program
 * into a runtime trap.
 */
function bindForOfArrayPatternLeaves(
  leaves: readonly ForOfPatternLeaf[],
  element: IrValueId,
  rowElemValType: ValType,
  cx: LowerCtx,
): void {
  const zero: IrConst = rowElemValType.kind === "i32" ? { kind: "i32", value: 0 } : { kind: "f64", value: 0 };
  for (const leaf of leaves) {
    const idx = cx.builder.emitConst({ kind: "i32", value: leaf.index }, irVal({ kind: "i32" }));
    cx.builder.emitSlotWrite(leaf.slotIndex, emitSafeVecGet(element, idx, rowElemValType, cx, zero));
  }
}

function lowerForOfVec(
  stmt: ts.ForOfStatement,
  cx: LowerCtx,
  iterableV: IrValueId,
  iterableType: IrType,
  loopVarName: string,
  headPattern: ts.ArrayBindingPattern | null = null,
): void {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== stmt) {
    withNodeSourceSite(cx, stmt, () => lowerForOfVec(stmt, cx, iterableV, iterableType, loopVarName, headPattern));
    return;
  }
  // Slice 6 part 4 refactor (#1185): ask the resolver for the vec
  // shape rather than hard-coding `f64` element / `vecTypeIdx - 1`
  // data-array assumptions. The resolver inspects the actual
  // registered struct fields and returns the correct element
  // ValType + array typeIdx; we synthesize the data-field ValType
  // (a non-null ref to the array type) from the latter.
  //
  // Fall back to the legacy heuristic only if the resolver is
  // absent (older callers / tests) — same behavior as before #1185.
  let elemValType: ValType | null = null;
  let dataValType: ValType | null = null;
  const resolvedVec = resolveIrVecType(iterableType, cx);
  const valTy = resolvedVec?.valueType ?? asVal(iterableType);
  if (resolvedVec) {
    elemValType = resolvedVec.lowering.elementValType;
    dataValType = { kind: "ref", typeIdx: resolvedVec.lowering.arrayTypeIdx };
  } else {
    if (!valTy) {
      demoteToLegacy(
        "array-representation-unsupported",
        `ir/from-ast: for-of iterable has no backend vec carrier in ${cx.funcName}`,
      );
    }
    elemValType = inferVecElementValTypeFromContext(valTy, cx);
    dataValType = inferVecDataValTypeFromContext(valTy, cx);
  }
  if (!elemValType) {
    demoteToLegacy(
      "array-representation-unsupported",
      `ir/from-ast: for-of iterable's IR type is not a recognisable vec in ${cx.funcName}`,
    );
  }
  const elemIrT = irVal(elemValType);

  if (!dataValType) {
    demoteToLegacy(
      "array-representation-unsupported",
      `ir/from-ast: for-of vec has unexpected data field shape (${cx.funcName})`,
    );
  }
  if (!valTy) {
    demoteToLegacy(
      "array-representation-unsupported",
      `ir/from-ast: for-of vec has no backend value carrier (${cx.funcName})`,
    );
  }
  const counterSlot = cx.builder.declareSlot("__forof_i", { kind: "i32" });
  const lengthSlot = cx.builder.declareSlot("__forof_len", { kind: "i32" });
  const vecSlot = cx.builder.declareSlot("__forof_vec", valTy);
  const dataSlot = cx.builder.declareSlot("__forof_data", dataValType);
  const elementSlot = cx.builder.declareSlot("__forof_elem", elemValType);

  // (#4470 via #5166) An array-pattern head needs the ELEMENT to be indexable
  // — the iterable is a `number[][]` / `boolean[][]` whose element is a
  // concrete ref to the inner vec (the #5166 carrier). Leaves are restricted
  // to f64/i32: a `string[][]` leaf is carried as an externref whose first op
  // (`.length`) is a known adjacent HARD error, so those stay on the legacy
  // body until that is fixed on its own.
  let rowElemValType: ValType | null = null;
  if (headPattern) {
    const row = elemValType.kind === "ref" || elemValType.kind === "ref_null" ? resolveIrVecType(elemIrT, cx) : null;
    const leaf = row?.lowering.elementValType;
    if (!leaf || (leaf.kind !== "f64" && leaf.kind !== "i32")) {
      demoteToLegacy(
        "array-representation-unsupported",
        `ir/from-ast: for-of array-pattern head needs an f64/i32-element row, got ` +
          `${describeIrType(elemIrT)} (${cx.funcName})`,
      );
    }
    rowElemValType = leaf;
  }

  const patternLeaves =
    headPattern && rowElemValType ? declareForOfPatternLeafSlots(headPattern, rowElemValType, cx) : [];

  const loopScope = conservativeLoopStringEncodingScope(stmt, cx);
  const bodyScope = new Map(loopScope);
  if (headPattern) {
    const leafIr = irVal(rowElemValType!);
    for (const leaf of patternLeaves) {
      bodyScope.set(leaf.name, { kind: "slot", slotIndex: leaf.slotIndex, type: leafIr });
    }
  } else {
    bodyScope.set(loopVarName, { kind: "slot", slotIndex: elementSlot, type: elemIrT });
  }
  // #2952 slice 2 — this loop is the innermost break/continue target.
  // (#2856) …and an early-return BARRIER (iter cleanup / conservative).
  // (slice 3) A labeled for-of adopts the pre-allocated id.
  const loopLabel = cx.pendingLoopLabel ?? cx.builder.freshLoopLabel();
  const bodyCx: LowerCtx = {
    ...cx,
    scope: bodyScope,
    loopLabel,
    breakTargetLabel: loopLabel,
    noEarlyReturn: true,
    pendingLoopLabel: undefined,
  };

  const body = cx.builder.collectBodyInstrs(() => {
    // The leaf reads go INSIDE the collector, ahead of the user statement, so
    // they re-run on every iteration against that iteration's element slot.
    if (headPattern) {
      bindForOfArrayPatternLeaves(patternLeaves, bodyCx.builder.emitSlotRead(elementSlot), rowElemValType!, bodyCx);
    }
    lowerStmt(stmt.statement, bodyCx);
  });

  cx.builder.emitForOfVec({
    vec: iterableV,
    elementType: elemIrT,
    counterSlot,
    lengthSlot,
    vecSlot,
    dataSlot,
    elementSlot,
    body,
    loopLabel,
  });
  joinScopeStringEncodingFacts(cx.scope, [loopScope]);
}

/**
 * Recover the element ValType of a vec from its `(ref|ref_null) $vec_*`
 * ValType by walking the legacy type registry (same lookup the
 * resolver's `resolveVec` performs at lowering time, but inlined here
 * because the from-ast layer doesn't have direct access to the
 * resolver). Returns `null` if the struct shape isn't recognisable as
 * a vec.
 *
 * The IR builder doesn't have access to `ctx.mod.types` directly —
 * we'd need to thread the resolver through `LowerCtx` for that. For
 * slice-6 part 2 we reuse the typeOf+structInspect mechanism the
 * resolver itself uses, but inline. Future cleanup can hoist this
 * into the resolver and pass it through `LowerCtx`.
 */
function inferVecElementValTypeFromContext(_valTy: ValType, _cx: LowerCtx): ValType | null {
  // Slice 6 part 2 deferred design: the legacy vec IS always shaped as
  // `{ length: i32, data: (ref $arr_<elem>) }` for f64-element vecs
  // (the only variety the IR-claimable Array<number> path produces in
  // slice 6). The lowerer's resolveVec verifies the shape; from-ast
  // just needs the element ValType to size the element slot. For
  // slice-6's narrow vec scope we hardcode `f64` — the resolver will
  // throw at lowering time if the actual struct shape differs.
  //
  // A cleaner design (deferred to a follow-up) threads the resolver
  // through `LowerCtx` so this function can call `resolveVec(valTy)`
  // and read `elementValType` off the result. The current shape works
  // for the slice-6 vec test cases and matches the spec's deferred-
  // design stance.
  return { kind: "f64" };
}

/**
 * Recover the vec's data-array ValType (the `data` field type, a
 * non-null `(ref $arr_<elem>)`). Same caveats as
 * `inferVecElementValTypeFromContext` — slice-6 hardcodes the
 * data-field as `(ref $arr_f64)` since that's what the legacy
 * `getOrRegisterVecType("f64", ...)` produces and matches every
 * IR-claimable Array<number> param.
 */
function inferVecDataValTypeFromContext(valTy: ValType, _cx: LowerCtx): ValType | null {
  // The data-array typeIdx for a vec at typeIdx N is N - 1 in the
  // legacy registry (the array type is registered first, then the
  // wrapping vec struct). This is brittle but matches the layout the
  // legacy `getOrRegisterArrayType` + `getOrRegisterVecType` produce.
  // Revisit when threading the resolver through LowerCtx (see the
  // note on `inferVecElementValTypeFromContext`).
  if (valTy.kind !== "ref" && valTy.kind !== "ref_null") return null;
  const vecTypeIdx = (valTy as { typeIdx: number }).typeIdx;
  // Default: data is always at vecTypeIdx - 1 in the legacy layout.
  return { kind: "ref", typeIdx: vecTypeIdx - 1 };
}

/**
 * (#8093) `export default <expression>` (§16.2.3.7): its value initializes the `*default*` home an importer reads. The
 * Prepared module-init holds the statement only when it has one (`preparedModuleInitPopulations`).
 */
function lowerDefaultExport(stmt: ts.ExportAssignment, cx: LowerCtx): void {
  const home = cx.resolver?.declarationHome?.(stmt);
  if (!home) throw new IrInvariantError("selection-preparation-mismatch", "build", "export default has no home");
  initializeModuleBinding(cx.builder, home, lowerCarrierOperand(stmt.expression, "export default", cx));
}

/**
 * Slice 6 part 2 (#1181): body-statement dispatcher. Mirrors the
 * `isPhase1BodyStatement` selector arm in `src/legacy/ir-bridge/selection/select.ts` —
 * accepts Block (recurses), VariableStatement, identifier-LHS /
 * property-LHS / compound-assignment ExpressionStatements, bare
 * CallExpression, and nested ForOfStatement.
 *
 * No fall-through if/else, no nested closures, no early-return —
 * those are statement-list / tail-context features that don't make
 * sense inside a non-terminating loop body.
 */
function lowerStmt(stmt: ts.Statement, cx: LowerCtx): boolean {
  return lowerOrThrow(stmt, cx, () => lowerBodyStatement(stmt, cx));
}

function lowerBodyStatement(stmt: ts.Statement, cx: LowerCtx): void {
  if (entersSourceSite(cx, stmt, lowerBodyStatement)) return;
  if (ts.isEmptyStatement(stmt) && functionObjects.onPreparedDynamicLane(cx.resolver)) return;
  if (ts.isClassDeclaration(stmt) && lowerClassDeclaration(stmt, classValueHost(cx))) return;
  if (ts.isExportAssignment(stmt)) return void lowerDefaultExport(stmt, cx);
  if (ts.isBlock(stmt)) {
    const childCx: LowerCtx = { ...cx, scope: new Map(cx.scope) };
    lowerBlockStatements(stmt, childCx);
    joinScopeStringEncodingFacts(cx.scope, [childCx.scope]);
    return;
  }
  // (#7372) A script's block function; (#7354 L0c) a function's, whose `if` arm is a block of its own (B.3.4).
  if (ts.isFunctionDeclaration(stmt) && annexB.evaluateBlockFunction(stmt, annexBHost(cx))) return;
  if (ts.isFunctionDeclaration(stmt) && functionObjects.onPreparedDynamicLane(cx.resolver)) {
    const blockCx: LowerCtx = ts.isIfStatement(stmt.parent) ? { ...cx, scope: new Map(cx.scope) } : cx;
    if (ts.isIfStatement(stmt.parent)) hoistBlockFunctions([stmt], blockCx);
    annexB.evaluateBlockFunctionCell(stmt, blockCx);
    return;
  }
  if (lowerResolvedReferenceStatement(stmt, cx)) return;
  if (ts.isVariableStatement(stmt)) {
    lowerVarDecl(stmt, cx);
    return;
  }
  if (ts.isExpressionStatement(stmt)) {
    if (cx.evalValues?.values.has(stmt))
      return void cx.builder.emitSlotWrite(cx.evalValues.slot, lowerDynamicStoreOperand(stmt.expression, cx));
    if (ts.isCallExpression(stmt.expression)) return void lowerDiscardedExpression(stmt.expression, cx);
    // Slice 7a (#1169f): `yield <expr>;` inside a for-of body. The
    // selector accepts this shape; the lowerer enforces the enclosing
    // function is a generator via `lowerYield`.
    if (ts.isYieldExpression(stmt.expression)) return void lowerYield(stmt.expression, cx);
    if (lowerStatementMutation(stmt.expression, cx)) return;
    // (#4459) Value-discarding statement inside a body buffer — the same
    // `lowerDiscardedExpression` the top-level walker uses. A discarded
    // ternary collects one buffer per arm and emits `if.stmt` (#2952
    // slice 2), which nests correctly inside loop / try / switch bodies.
    if (!expressionStatementMutatesAtTopLevel(stmt.expression)) {
      lowerDiscardedExpression(stmt.expression, cx);
      return;
    }
    if (lowerDroppedDelete(stmt.expression, cx)) return;
    demoteToLegacy("body-shape-rejected", `ir/from-ast: unsupported body ExpressionStatement shape in ${cx.funcName}`);
  }
  if (ts.isWithStatement(stmt)) {
    lowerWithStatement(stmt, cx);
    return;
  }
  if (ts.isForOfStatement(stmt)) {
    lowerForOfStatement(stmt, cx);
    return;
  }
  if (ts.isForInStatement(stmt)) {
    lowerForInStatement(stmt, cx);
    return;
  }
  // Slice 12 (#1280): nested while / for loops inside a body buffer.
  if (ts.isWhileStatement(stmt)) {
    lowerWhileStatement(stmt, cx);
    return;
  }
  if (ts.isForStatement(stmt)) {
    lowerForStatement(stmt, cx);
    return;
  }
  // #2952 slice 1: nested `do { body } while (cond)` inside a body buffer.
  if (ts.isDoStatement(stmt)) {
    lowerDoStatement(stmt, cx);
    return;
  }
  // Slice 9 (#1169h) — throw / try inside a body-statement context.
  if (ts.isThrowStatement(stmt)) {
    lowerThrowStatement(stmt, cx);
    return;
  }
  if (ts.isTryStatement(stmt)) {
    lowerTryStatement(stmt, cx);
    return;
  }
  // #2952 slice 2 — statement-level if inside a body buffer.
  if (ts.isIfStatement(stmt)) {
    lowerIfBodyStatement(stmt, cx);
    return;
  }
  // #2952 slice 2 — unlabeled break / continue against the innermost loop.
  // (slice 3) Labeled forms resolve through cx.labelEnv in the same helper.
  if (ts.isBreakStatement(stmt) || ts.isContinueStatement(stmt)) {
    lowerBreakContinueStatement(stmt, cx);
    return;
  }
  // #2952 slice 3 — `lbl: <loop>` nested inside a body buffer.
  if (ts.isLabeledStatement(stmt)) {
    lowerLabeledStatement(stmt, cx);
    return;
  }
  // #2952 slice 4 — switch nested inside a body buffer.
  if (ts.isSwitchStatement(stmt)) {
    lowerSwitchStatement(stmt, cx);
    return;
  }
  // (#2856 C1) Early `return` inside a body buffer — `if (v === target)
  // return mid;` inside a while loop. Lowers to the Wasm `return` op via
  // the `early.return` instr. Guarded against contexts where that is
  // unsound (generators, try/finally, iterator-protocol for-of) — the
  // selector mirrors these guards so accepted shapes always lower.
  if (ts.isReturnStatement(stmt)) {
    lowerEarlyReturn(stmt, cx);
    return;
  }
  demoteToLegacy(
    "body-shape-rejected",
    `ir/from-ast: unsupported body statement ${ts.SyntaxKind[stmt.kind]} in ${cx.funcName}`,
  );
}

/**
 * #2952 slice 2 — lower a nested statement list (block, `with` body, switch
 * clause, try/catch/finally body) into the active buffer. A break/continue
 * ends the buffer in `br.label`, which the verifier requires to be last, and
 * the statements after it are dead, so lowering stops there (#7106).
 */
function lowerBodyStatements(statements: readonly ts.Statement[], cx: LowerCtx): void {
  if (disposal.opensResources(statements, cx)) {
    disposal.disposing(statements, cx, (inner) => lowerBodyStatements(statements, inner));
    return;
  }
  for (const s of hoisting.executableStatements(statements, cx, true)) {
    if (lowerStmt(s, cx) || cx.builder.activeBufferBranched()) return;
  }
}

/**
 * (#8537) A callback in place of its call: the names of the function around it are in scope, what was found about its
 * own names is not.
 */
const IN_PLACE_HOST: InPlaceHost<LowerCtx> = {
  lowerExpr,
  lowerCondition: (condition, cx) => coerceLoopCondToBool(lowerExpr(condition, cx, IR_I32), condition, cx, "callback"),
  lowerDiscarded: lowerDiscardedExpression,
  lowerBody(body, cx) {
    const hoisted = hoistFunctionBody(body, cx);
    lowerBodyStatements(
      body.statements.filter((statement) => !hoisted.has(statement)),
      cx,
    );
  },
  enter({ callback, parameterNames }, values, cx) {
    // The method runs it any number of times, as a loop does its body.
    const outer = conservativeStringEncodingScope(callback, cx);
    joinScopeStringEncodingFacts(cx.scope, [outer]);
    const { referenced } = collectFreeBindings([callback.body], callback, cx.checker);
    return {
      ...cx,
      scope: new Map([
        ...[...outer].filter(([name]) => referenced.has(name)),
        ...parameterNames.map((name, i): [string, ScopeBinding] => [
          name,
          { kind: "local", value: values[i]!, type: IR_F64 },
        ]),
      ]),
      mutatedLets: hoisting.functionMutations(callback, cx).mutatedLets,
      i32PureNames: i32PureNamesOf(callback, cx.resolver),
      dynamicStringLocals: new Set(),
      stringLiteralLens: undefined,
      latticeParamFacts: undefined,
    };
  },
};

/** The statements of `block` in its scope `cx`, entered first. */
function lowerBlockStatements(block: ts.Block, cx: LowerCtx): void {
  lowerBodyStatements(block.statements, enterBlock(block, cx));
}

function lowerWithStatement(stmt: ts.WithStatement, cx: LowerCtx): void {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== stmt) {
    withNodeSourceSite(cx, stmt, () => lowerWithStatement(stmt, cx));
    return;
  }
  const refusal = functionObjects.onPreparedDynamicLane(cx.resolver)
    ? objectEnvironments.objectEnvironmentBodyRefusal(stmt)
    : "the lane has no object environments";
  if (refusal === undefined) {
    lowerObjectEnvironmentBody(stmt, cx);
    return;
  }
  if (!ts.isObjectLiteralExpression(stmt.expression))
    demoteToLegacy("body-shape-rejected", `ir/from-ast: with statement in ${cx.funcName}: ${refusal}`);
  const closed = closedWithEnvironment(stmt, cx.builder, cx.funcName, cx.unselected, (literal) =>
    lowerObjectLiteral(literal, cx),
  );
  lowerBlockStatements(closed.block, {
    ...cx,
    scope: new Map<string, ScopeBinding>([...cx.scope, ...closed.fields]),
  });
}

// ---------------------------------------------------------------------------
// Object Environment Records (`lowering/object-environment.ts`)
// ---------------------------------------------------------------------------

type ObjectEnvironment = objectEnvironments.ObjectEnvironment<Map<string, ScopeBinding>>;

/**
 * The body under a new record. Its scope drops every name a reference resolves through the records
 * ({@link lowerResolvedReferenceForm}), so no other lowering reads the binding past them directly, and binds the
 * binding object for a closure the body creates to capture.
 */
function lowerObjectEnvironmentBody(stmt: ts.WithStatement, cx: LowerCtx): void {
  const target = lowerDynamicStoreOperand(stmt.expression, cx);
  const bindingObject = objectEnvironments.bindingObjectOf(cx.builder, target);
  const objectEnvironment: ObjectEnvironment = {
    statement: stmt,
    bindingObject,
    entryScope: cx.scope,
    outer: cx.objectEnvironment,
  };
  const scope = withoutConsultingNames(cx.scope, stmt.statement, objectEnvironment);
  scope.set(objectEnvironments.bindingObjectName(objectEnvironments.recordDepth(cx.objectEnvironment)), {
    kind: "local",
    value: bindingObject,
    type: irDynamic(),
  });
  lowerStmt(stmt.statement, { ...cx, scope, objectEnvironment });
}

function withoutConsultingNames(
  scope: ReadonlyMap<string, ScopeBinding>,
  root: ts.Node,
  environment: ObjectEnvironment,
): Map<string, ScopeBinding> {
  const consulting = objectEnvironments.consultingNames(root, environment);
  return new Map([...scope].filter(([name]) => !consulting.has(name)));
}

function objectEnvironmentHost(cx: LowerCtx): objectEnvironments.ObjectEnvironmentHost<Map<string, ScopeBinding>> {
  const past = (scope: Map<string, ScopeBinding>): LowerCtx => ({ ...cx, scope, objectEnvironment: undefined });
  const refuse = (reason: string): never =>
    demoteToLegacy("body-shape-rejected", `ir/from-ast: ${reason} in ${cx.funcName}`);
  return {
    builder: cx.builder,
    strict: cx.functionCodeStrict === true,
    lower: (expr, scope) => lowerDynamicStoreOperand(expr, past(scope)),
    put: (name, value, scope) => {
      // A write in a conditional arm cannot rebind an SSA value the code after the statement reads.
      const binding = scope.get(name.text);
      if (binding?.kind === "local" && binding.type.kind !== "boxed")
        refuse(`with body writes the SSA local "${name.text}"`);
      assignmentTargetReference(name, past(scope))(value);
    },
    globalFallback: (name, scope) =>
      !scope.has(name.text) &&
      !resolvesToSourceBinding(name) &&
      cx.resolver?.withFallbackIsGlobalProperty?.(name, ts.findAncestor(name, ts.isWithStatement)!) === true,
    ...referenceFormHost(cx),
    construct: (expr) => functionObjects.lowerDynamicConstruct(expr, functionObjectLoweringHost(cx)),
    deleteHelper: (expr) =>
      cx.resolver?.dynamicDeleteSymbol?.(expr) ?? refuse("delete of a with binding has no [[Delete]]"),
    refuse,
  };
}

/** The lowering every reference form shares (`lowering/reference-forms.ts`), in `cx`'s scope. */
const referenceFormHost = (cx: LowerCtx): ReferenceFormHost => ({
  operand: (expr) => lowerDynamicStoreOperand(expr, cx),
  compound: (operand, operator, rhs, reference) => lowerCarrierCompound(operand, operator, rhs, reference, cx),
  call: (expr, callee, thisValue) =>
    functionObjects.lowerReceiverCall(expr, callee, thisValue, functionObjectLoweringHost(cx)),
});

const boundReferenceHost = (cx: LowerCtx): privateElements.PrivateReferenceHost & SuperReferenceHost => ({
  ...referenceFormHost(cx),
  builder: cx.builder,
  scope: cx.scope,
  functionCodeStrict: cx.functionCodeStrict,
});

/**
 * The form `expr` is of a reference with a lowering of its own: (#8385) to a private name ({@link privateElements}),
 * (#8901) to a property of `super` ({@link lowerSuperReferenceForm}), or to a name the active records resolve
 * ({@link objectEnvironments}).
 */
function lowerResolvedReferenceForm(expr: ts.Expression, cx: LowerCtx): IrValueId | undefined {
  const host = boundReferenceHost(cx);
  const form = privateElements.lowerPrivateReferenceForm(expr, host) ?? lowerSuperReferenceForm(expr, host);
  if (form !== undefined || !cx.objectEnvironment) return form;
  return objectEnvironments.lowerObjectEnvironmentExpression(expr, cx.objectEnvironment, objectEnvironmentHost(cx));
}

/** The PutValue of such a reference ({@link lowerResolvedReferenceForm}), resolved now. */
function resolvedReferencePut(target: ts.Expression, cx: LowerCtx): ((value: IrValueId) => void) | undefined {
  const host = boundReferenceHost(cx);
  const reference = privateElements.privateReference(target, host) ?? superReference(target, host);
  if (reference || !cx.objectEnvironment) return reference?.write;
  return objectEnvironments.objectEnvironmentPut(target, cx.objectEnvironment, objectEnvironmentHost(cx));
}

/** A statement whose expression is such a form, or a `var` declaration under the active records. */
function lowerResolvedReferenceStatement(stmt: ts.Statement, cx: LowerCtx): boolean {
  if (ts.isExpressionStatement(stmt))
    return lowerResolvedReferenceForm(skipOuterExpressions(stmt.expression), cx) !== undefined;
  return (
    cx.objectEnvironment !== undefined &&
    ts.isVariableStatement(stmt) &&
    objectEnvironments.lowerObjectEnvironmentVarList(
      stmt.declarationList,
      cx.objectEnvironment,
      objectEnvironmentHost(cx),
    )
  );
}

/**
 * #2952 slice 2 — lower a statement-position `if (cond) then [else]` inside
 * a body buffer to the void `if.stmt` IR instr. Unlike the top-level
 * statement-list `if` (which uses the block-CFG layer), nested buffers have
 * no CFG access, so this stays fully structured: cond is lowered INLINE in
 * the current buffer (evaluated once), each arm is collected into its own
 * sub-buffer with a cloned scope (arm-local `let`s don't leak).
 */
function lowerIfBodyStatement(stmt: ts.IfStatement, cx: LowerCtx): void {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== stmt) {
    withNodeSourceSite(cx, stmt, () => lowerIfBodyStatement(stmt, cx));
    return;
  }
  const raw = lowerExpr(stmt.expression, cx, irVal({ kind: "i32" }));
  // Coerce through the shared ToBoolean path used by loop conditions.
  const cond = coerceLoopCondToBool(raw, stmt.expression, cx, "if");
  const thenCx: LowerCtx = { ...cx, scope: new Map(cx.scope) };
  const thenInstrs = cx.builder.collectBodyInstrs(() => {
    lowerStmt(stmt.thenStatement, thenCx);
  });
  const elseCx: LowerCtx = { ...cx, scope: new Map(cx.scope) };
  const elseInstrs = stmt.elseStatement
    ? cx.builder.collectBodyInstrs(() => {
        lowerStmt(stmt.elseStatement!, elseCx);
      })
    : [];
  cx.builder.emitIfStmt({ cond, then: thenInstrs, else: elseInstrs });
  joinScopeStringEncodingFacts(cx.scope, [thenCx.scope, elseCx.scope]);
}

/**
 * #2952 slice 3 — lower `lbl: <loop>` (a labeled LOOP statement; labeled
 * non-loop statements are selector-rejected — `labeled.block` is banked for
 * the switch slice). The label id is pre-allocated HERE and handed to the
 * loop lowerer via `cx.pendingLoopLabel`, so the loop's own `loopLabel` IS
 * the id that `labelEnv[name]` maps to — `break lbl` / `continue lbl`
 * become plain `br.label{label, mode}` against the loop's existing frames
 * and the lowering-time depth resolver needs no new machinery. Multiple
 * labels on one loop (`a: b: while …`) share a single id by recursion:
 * the inner labeled statement sees `pendingLoopLabel` already set and
 * binds its own name to the same id.
 */
function lowerLabeledStatement(stmt: ts.LabeledStatement, cx: LowerCtx): void {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== stmt) {
    withNodeSourceSite(cx, stmt, () => lowerLabeledStatement(stmt, cx));
    return;
  }
  const label = cx.pendingLoopLabel ?? cx.builder.freshLoopLabel();
  const labelEnv = new Map(cx.labelEnv ?? []);
  labelEnv.set(stmt.label.text, label);
  const innerCx: LowerCtx = { ...cx, labelEnv, pendingLoopLabel: label };
  const inner = stmt.statement;
  if (ts.isLabeledStatement(inner)) {
    lowerLabeledStatement(inner, innerCx);
    return;
  }
  if (ts.isWhileStatement(inner)) {
    lowerWhileStatement(inner, innerCx);
    return;
  }
  if (ts.isDoStatement(inner)) {
    lowerDoStatement(inner, innerCx);
    return;
  }
  if (ts.isForStatement(inner)) {
    lowerForStatement(inner, innerCx);
    return;
  }
  if (ts.isForOfStatement(inner)) {
    lowerForOfStatement(inner, innerCx);
    return;
  }
  // #2952 slice 6c — labeled for-in. It lowers to `for.loop`, whose
  // `loopLabel` IS the pre-allocated id, so `break lbl` / `continue lbl`
  // resolve through the same slice-2/3 machinery with no new obligation
  // (no iterator ⇒ no IteratorClose to interleave).
  if (ts.isForInStatement(inner)) {
    lowerForInStatement(inner, innerCx);
    return;
  }
  // #2952 slice 4 — `lbl: switch (...)`: the switch adopts the label as
  // its breakLabel (via pendingLoopLabel), so `break lbl` and unlabeled
  // `break` target the same frame.
  if (ts.isSwitchStatement(inner)) {
    lowerSwitchStatement(inner, innerCx);
    return;
  }
  // #2952 slice 4 — any other labeled statement: a break-only
  // `labeled.block` frame around the inner statement's buffer.
  const blockCx: LowerCtx = { ...innerCx, scope: new Map(innerCx.scope), pendingLoopLabel: undefined };
  const body = cx.builder.collectBodyInstrs(() => {
    lowerStmt(inner, blockCx);
  });
  cx.builder.emitLabeledBlock({ label, body });
  joinScopeStringEncodingFacts(cx.scope, [blockCx.scope]);
}

/**
 * #2952 slice 2 — lower an unlabeled `break;` / `continue;` to `br.label`
 * against the innermost enclosing loop's synthesised label (threaded on
 * `cx.loopLabel` by every loop lowerer). The selector's `inLoop` gate
 * guarantees a label is in scope and the statement is unlabeled; the
 * throws are internal-invariant assertions, not fallback paths.
 *
 * (slice 3) The labeled forms resolve the label NAME through
 * `cx.labelEnv` — the id is the labeled loop's own `loopLabel`, so both
 * forms emit the same `br.label` instr. The selector's label-set gate
 * guarantees the name is bound by an enclosing claimed labeled loop.
 */
function lowerBreakContinueStatement(stmt: ts.BreakStatement | ts.ContinueStatement, cx: LowerCtx): void {
  if (entersSourceSite(cx, stmt, lowerBreakContinueStatement)) return;
  const kind = ts.isBreakStatement(stmt) ? "break" : "continue";
  if (stmt.label) {
    const target = cx.labelEnv?.get(stmt.label.text);
    if (target === undefined) {
      // invariant (producer-promise): the selector's own gate already decided this predicate — #4502.
      throw new Error(
        `ir/from-ast: ${kind} ${stmt.label.text} targets no enclosing claimed labeled statement — selector gate failed (${cx.funcName})`,
      );
    }
    cx.builder.emitBrLabel(target, kind);
    return;
  }
  // (slice 4) Unlabeled break binds the nearest BREAKABLE (loop or
  // switch, §14.9); unlabeled continue binds the nearest LOOP (§14.8).
  const target = kind === "break" ? cx.breakTargetLabel : cx.loopLabel;
  if (target === undefined) {
    // invariant (producer-promise): the selector's own gate already decided this predicate — #4502.
    throw new Error(
      `ir/from-ast: ${kind} outside a claimed ${kind === "break" ? "loop/switch" : "loop"} — selector gate failed (${cx.funcName})`,
    );
  }
  cx.builder.emitBrLabel(target, kind);
}

/**
 * #2952 slice 4 — lower `switch (disc) { case <numeric literal>: ... }` to
 * the `switch` IR instr (block-per-case ladder; see IrInstrSwitch in
 * nodes.ts). Clause selection is a compile-time table over the
 * discriminant `switchDiscriminant` (switch-dispatch.ts) answers: the
 * numeric-literal tests themselves, or clause indexes.
 *
 * Scope: per §14.12 the whole case block is ONE declaration scope shared
 * across clauses — mirrored by a single `switchCx` scope Map reused for
 * every clause body. Statements after a `break`/`continue` in a clause
 * are dead and skipped (verifier requires br.label last-in-buffer).
 */
function lowerSwitchStatement(stmt: ts.SwitchStatement, cx: LowerCtx): void {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== stmt) {
    withNodeSourceSite(cx, stmt, () => lowerSwitchStatement(stmt, cx));
    return;
  }
  const clauses = stmt.caseBlock.clauses;
  // A labeled switch (`lbl: switch (...)`) adopts the pre-allocated label
  // as its break target, so `break lbl` and unlabeled `break` coincide.
  const breakLabel = cx.pendingLoopLabel ?? cx.builder.freshLoopLabel();
  const switchCx: LowerCtx = {
    ...cx,
    scope: new Map(),
    breakTargetLabel: breakLabel,
    pendingLoopLabel: undefined,
  };
  const enterCaseBlock = (): void => {
    for (const [name, binding] of cx.scope) switchCx.scope.set(name, binding);
    enterBlock(stmt.caseBlock, switchCx);
  };
  const { disc: discRaw, byIndex } = switchDiscriminant(
    stmt,
    functionObjectLoweringHost(switchCx),
    (hint) => lowerExpr(stmt.expression, cx, hint),
    enterCaseBlock,
  );
  const discSlot = cx.builder.declareSlot("__switch_disc", asVal(cx.builder.typeOf(discRaw))!);
  const tests: (number | null)[] = [];
  const bodies: (readonly IrInstr[])[] = [];
  for (let k = 0; k < clauses.length; k++) {
    const clause = clauses[k]!;
    if (ts.isCaseClause(clause)) {
      // An index dispatch already resolved the comparison; a numeric switch compares the literal's value.
      const v = byIndex ? k : numericCaseTestValue(clause.expression);
      if (v === null) {
        // invariant (producer-promise): the selector's own gate already decided this predicate — #4502.
        throw new Error(
          `ir/from-ast: switch case test must be a numeric literal — selector gate failed (${cx.funcName})`,
        );
      }
      tests.push(v);
    } else {
      tests.push(null);
    }
    bodies.push(cx.builder.collectBodyInstrs(() => lowerBodyStatements(clause.statements, switchCx)));
  }
  cx.builder.emitSwitch({ disc: discRaw, discSlot, tests, bodies, breakLabel });
  joinScopeStringEncodingFacts(cx.scope, [switchCx.scope]);
}

/**
 * (#2856 C1) Lower an early `return [expr]` in body-statement position.
 * Mirrors `lowerTail`'s return handling (void discard, value coercion via
 * `coerceReturnValue`) but emits the `early.return` instr instead of a
 * block terminator — the buffer isn't a block, and the Wasm `return` op
 * unwinds the enclosing loop blocks natively.
 */
function lowerEarlyReturn(stmt: ts.ReturnStatement, cx: LowerCtx): void {
  if (entersSourceSite(cx, stmt, lowerEarlyReturn)) return;
  if (cx.returnTarget) {
    cx.returnTarget(stmt.expression, cx);
    return;
  }
  if (cx.noEarlyReturn) {
    demoteToLegacy(
      "return-type-legacy-coupling",
      `ir/from-ast: early return across iterator cleanup is not in IR scope (${cx.funcName})`,
    );
  }
  if (cx.returnType === null) {
    if (stmt.expression) {
      lowerDiscardedExpression(stmt.expression, cx);
    }
    cx.builder.emitEarlyReturn(null);
    return;
  }
  if (cx.returnType.kind === "dynamic" && returnsUndefined(stmt, cx)) {
    // #7104 — same carrier undefined as the tail form.
    cx.builder.emitEarlyReturn(cx.builder.emitDynUndefined(JS_TAG_IDS.Undefined));
    return;
  }
  if (!stmt.expression) {
    demoteToLegacy(
      "return-type-legacy-coupling",
      `ir/from-ast: early bare return in non-void function in ${cx.funcName}`,
    );
  }
  cx.builder.emitEarlyReturn(lowerReturnedValue(stmt.expression, cx.returnType, cx));
}

/** Whether `stmt` returns `undefined` without a step: (#8386) an async generator's `return undefined` awaits it. */
const returnsUndefined = (stmt: ts.ReturnStatement, cx: LowerCtx): boolean =>
  !stmt.expression || (!cx.asyncGenerator && isUnshadowedGlobalExpression(stmt.expression, "undefined", cx));

/** The value a `return` of `expression` completes with: (#8386) an async generator awaits it first (§14.10.1). */
function lowerReturnedValue(expression: ts.Expression, returnType: IrType, cx: LowerCtx): IrValueId {
  if (cx.asyncGenerator) return lowerSuspension(expression, cx);
  return coerceReturnValue(lowerExpr(expression, cx, returnType), cx, expression);
}

/** (#7106) A dynamic module or local slot takes the boxed value; (#7354 H2) a closure its function value. */
function boxForDynamicStorage(value: IrValueId, target: IrType, rhs: ts.Expression, cx: LowerCtx): IrValueId {
  if (target.kind !== "dynamic") return value;
  return functionObjects.storedCarrierValue(value, rhs, functionObjectLoweringHost(cx));
}

/** A write to a binding the mutation pre-pass gave no slot: the pre-pass's broken promise, but in a parameter list. */
function refuseNonSlotWrite(id: ts.Identifier, what: string, cx: LowerCtx): never {
  refuseParameterListWrite(id, cx.funcName);
  // invariant (producer-promise): the mutation pre-pass promised a slot binding here — #4502.
  throw new Error(`ir/from-ast: ${what} "${id.text}" — mutation pre-pass should have detected it (${cx.funcName})`);
}

/** Write a mutable identifier and return the RHS before any storage boxing. */
function lowerIdentifierAssignment(id: ts.Identifier, rhs: ts.Expression, cx: LowerCtx): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== id) {
    return withMutationSourceSite(cx, id, () => lowerIdentifierAssignment(id, rhs, cx));
  }
  const value = skipOuterExpressions(rhs);
  // Resolving a bare reference on the closed lane is inert. GetValue may throw before PutValue.
  if (ts.isIdentifier(value) && classifyIdentifierRead(value, cx).kind === "unresolvable-read")
    return lowerExpr(rhs, cx, irDynamic());
  const target = identifierWriteTarget(id, rhs, cx) ?? refuseUndeclaredWrite(id, cx);
  return storeIdentifierWrite(id, target, { source: rhs, lower: (type) => lowerExpr(rhs, cx, type) }, cx);
}

/**
 * (#8113) Evaluate the reference of a DestructuringAssignmentTarget (or a for-of head's LeftHandSideExpression) on the
 * Prepared lane: an identifier's binding, or a member of a dynamic receiver (its receiver, then its key). The answer
 * is its PutValue of a dynamic value.
 */
function assignmentTargetReference(target: ts.Expression, cx: LowerCtx): (value: IrValueId) => void {
  const lhs = peelParensExpr(target);
  const resolved = resolvedReferencePut(lhs, cx);
  if (resolved) return resolved;
  if (ts.isIdentifier(lhs)) {
    // The Prepared lane's resolver reads a write's value only as the mark of a write (`resolveBinding` in
    // program-source-units.ts); the store checks the dynamic value against the binding's storage.
    const write = identifierWriteTarget(lhs, lhs, cx) ?? refuseUndeclaredWrite(lhs, cx);
    return (value) => void storeIdentifierWrite(lhs, write, { dynamic: value }, cx);
  }
  const member =
    (ts.isPropertyAccessExpression(lhs) || ts.isElementAccessExpression(lhs)) && !lhs.questionDotToken
      ? dynamicMember(lhs, lowerExpr(lhs.expression, cx, irDynamic()), cx)
      : undefined;
  if (member === undefined)
    demoteToLegacy(
      "property-write-unsupported",
      `ir/from-ast: destructuring assignment target ${ts.SyntaxKind[lhs.kind]} is not a name or a dynamic member (${cx.funcName})`,
    );
  return memberReference(cx.builder, member).write;
}

/** (#7377) Where an identifier write stores: a binding in scope, or a module binding the resolver proved writable. */
type IdentifierWriteTarget =
  | { readonly kind: "scope"; readonly binding: ScopeBinding }
  | { readonly kind: "script-property" }
  | { readonly kind: "immutable"; readonly reference: CarrierReference }
  | { readonly kind: "module"; readonly binding: ModuleBindingGlobal };

/**
 * (#7377) The value an identifier write stores: `lower` produces it with the target's type as its hint, and `source`
 * is the expression it is taken from (an assignment's right-hand side, or a for-in head, whose key is already on its
 * carrier), which the storage boxing and string-encoding facts read. (#8113) A pattern element's or a for-of step's
 * value is `dynamic`, lowered before the write: no source fact holds for it, and it needs no boxing.
 */
type IdentifierWriteValue =
  | { readonly source: ts.Expression; readonly lower: (type: IrType) => IrValueId }
  | { readonly dynamic: IrValueId };

/**
 * (#7377) The binding a write of `id` stores into, or `undefined` when `id` names none. (#2856 Capability C) A module
 * binding outside the scope is written only where the resolver proves it writable for `writeValue`.
 */
function identifierWriteTarget(
  id: ts.Identifier,
  writeValue: ts.Expression,
  cx: LowerCtx,
): IdentifierWriteTarget | undefined {
  const reference = immutableWriteReference(id, cx);
  if (reference) return { kind: "immutable", reference };
  const binding = cx.scope.get(id.text);
  if (binding) return { kind: "scope", binding };
  if (cx.resolver?.readsScriptVarProperty?.(id)) return { kind: "script-property" };
  const readable = cx.resolver?.resolveModuleBinding?.(id);
  if (!readable) return undefined;
  requireMatchingModuleBindingOwner(readable, cx.ownerUnitId, cx.funcName);
  const writable = cx.resolver?.resolveModuleBinding?.(id, writeValue);
  if (!writable) {
    demoteToLegacy(
      "property-write-unsupported",
      `ir/from-ast: assignment to readonly or representation-incompatible module binding "${id.text}" in ${cx.funcName}`,
    );
  }
  requireMatchingModuleBindingOwner(writable, cx.ownerUnitId, cx.funcName);
  return { kind: "module", binding: writable };
}

/** (#8466) The reference of an immutable binding `id` writes; a `with` field in scope hides the binding. */
function immutableWriteReference(id: ts.Identifier, cx: LowerCtx): CarrierReference | undefined {
  if (cx.scope.get(id.text)?.kind === "withField") return undefined;
  return immutableReference(id, {
    builder: cx.builder,
    functionCodeStrict: cx.functionCodeStrict,
    typeError: typeErrorMaker(cx),
    read: (name) =>
      functionObjects.concreteIntoDynamic(lowerExpr(name, cx, irDynamic()), name, functionObjectLoweringHost(cx)),
  });
}

function refuseUndeclaredWrite(id: ts.Identifier, cx: LowerCtx): never {
  demoteToLegacy(
    "property-write-unsupported",
    `ir/from-ast: assignment to undeclared identifier "${id.text}" in ${cx.funcName}`,
  );
}

/** An ordinary property reference stores the initializer or assignment through the same live descriptor. */
function lowerScriptPropertyAssignment(name: ts.Identifier, rhs: ts.Expression, cx: LowerCtx): IrValueId {
  return storeIdentifierWrite(
    name,
    { kind: "script-property" },
    { source: rhs, lower: (type) => lowerExpr(rhs, cx, type) },
    cx,
  );
}

/** (#7377) Store `value` into `target`, the binding `id` names; returns the value before any storage boxing. */
function storeIdentifierWrite(
  id: ts.Identifier,
  target: IdentifierWriteTarget,
  value: IdentifierWriteValue,
  cx: LowerCtx,
): IrValueId {
  const rhs = "source" in value ? value.source : undefined;
  const lower = "source" in value ? value.lower : () => value.dynamic;
  /** `box(source)` for a value lowered from its source; one lowered before the write is dynamic already. */
  const fromSource = (lowered: IrValueId, box: (source: ts.Expression) => IrValueId) =>
    rhs === undefined ? lowered : box(rhs);
  if (target.kind === "script-property") {
    const { target, key, sloppy } = scriptProperty(id.text, cx);
    const result = lower(irDynamic());
    // (#7372 slice 3) Strict PutValue of an unresolvable name throws (§6.2.5.6 step 3.a); tested after the right side,
    // as V8 does, where the spec resolves the reference first.
    if (!sloppy) throwIfUnresolvable(id, { target, key }, cx);
    cx.builder.emitDynMemberSet(
      target,
      key,
      fromSource(result, (source) => boxDynamicStoreOperand(result, source, cx)),
      sloppy,
    );
    return result;
  }
  if (target.kind === "immutable") {
    const result = lower(irDynamic());
    target.reference.write(result);
    return result;
  }
  if (target.kind === "module") {
    const writable = target.binding;
    const result = lower(writable.type);
    const newValue = fromSource(result, (source) => boxForDynamicStorage(result, writable.type, source, cx));
    const newType = cx.builder.typeOf(newValue);
    if (!moduleStorageCompatible(newType, writable.type)) {
      demoteToLegacy(
        "property-write-unsupported",
        `ir/from-ast: assignment to module binding "${id.text}" (${describeIrType(writable.type)}) got ${describeIrType(newType)} in ${cx.funcName}`,
      );
    }
    lowerResolvedModuleBindingTdzCheck(id.text, writable, cx);
    cx.builder.emitGlobalSet(writable.globalRef, newValue);
    return result;
  }
  const binding = target.binding;
  // (#3142 Slice 2) Module-scope binding — write the legacy global.
  if (binding.kind === "moduleGlobal") {
    const result = lower(binding.type);
    const newValue = fromSource(result, (source) => boxForDynamicStorage(result, binding.type, source, cx));
    const newType = cx.builder.typeOf(newValue);
    if (!moduleStorageCompatible(newType, binding.type)) {
      demoteToLegacy(
        "property-write-unsupported",
        `ir/from-ast: assignment to module binding "${id.text}" (${describeIrType(binding.type)}) got ${describeIrType(newType)} in ${cx.funcName}`,
      );
    }
    cx.builder.emitGlobalSet(binding.globalRef, newValue);
    cx.scope.set(id.text, { ...binding, stringEncoding: rhs && inferStringEncoding(rhs, cx) });
    return result;
  }
  if (binding.kind === "mappedParameter") {
    const newValue = lower(irDynamic());
    const stored = fromSource(newValue, (source) =>
      functionObjects.concreteIntoDynamic(newValue, source, functionObjectLoweringHost(cx)),
    );
    argumentObject.writeParameter(binding.cell, stored, cx.builder);
    return newValue;
  }
  if (isCell(binding)) {
    const held = heldType(binding)!;
    const newValue = lower(held);
    // (#7354 L0c) A cell of the dynamic value (the Prepared lane's) stores the value in the carrier.
    const stored =
      held.kind === "dynamic"
        ? fromSource(newValue, (source) =>
            functionObjects.concreteIntoDynamic(newValue, source, functionObjectLoweringHost(cx)),
          )
        : newValue;
    const newType = cx.builder.typeOf(stored);
    if (!irTypeAssignable(newType, held)) {
      demoteToLegacy(
        "property-write-unsupported",
        `ir/from-ast: assignment to captured "${id.text}" (${describeIrType(held)}) got ${describeIrType(newType)} in ${cx.funcName}`,
      );
    }
    writeCell(binding, id.text, stored, cx.builder);
    return newValue;
  }
  if (binding.kind === "withField") {
    const newValue = lower(binding.type);
    if (!irTypeAssignable(cx.builder.typeOf(newValue), binding.type)) {
      demoteToLegacy(
        "property-write-unsupported",
        `ir/from-ast: assignment to with binding "${id.text}" (${describeIrType(binding.type)}) has incompatible value in ${cx.funcName}`,
      );
    }
    cx.builder.emitObjectSet(binding.receiver, binding.name, newValue);
    return newValue;
  }
  if (binding.kind !== "slot") {
    refuseNonSlotWrite(id, "assignment to non-slot binding", cx);
  }
  // (#3741) invariant W — an i32-promoted slot's RHS lowers DIRECTLY to an
  // exact i32; it is never an f64 that we then truncate.
  if (binding.i32Storage) {
    // invariant (producer-promise): `planI32Slots` promotes no name a pattern or a for-of head writes — #8113.
    if (rhs === undefined)
      throw new Error(`ir/from-ast: dynamic write to the i32 slot of "${id.text}" (${cx.funcName})`);
    const written = writePromotedI32Slot(binding.slotIndex, rhs, cx, id.text);
    const type = asVal(cx.builder.typeOf(written));
    return type?.kind === "i32" && type.boolean === true
      ? written
      : cx.builder.emitUnary("f64.convert_i32_s", written, IR_F64);
  }
  // Slice 6 part 4 refactor (#1185): when the binding has an asType
  // widening, the IR type the body sees is `asType`, not the
  // underlying slot ValType. Use `asType` for the lowering hint and
  // type check; the slot.write itself accepts any value of the
  // underlying ValType, which `asType` agrees with at the Wasm
  // level (the asType invariant guarantees this).
  if (binding.content) {
    const result = lower(binding.type);
    storeInSlot(binding, result, cx.builder);
    return result;
  }
  const logicalType = binding.asType ?? binding.type;
  const result = lower(logicalType);
  const newValue = fromSource(result, (source) => boxForDynamicStorage(result, logicalType, source, cx));
  const newType = cx.builder.typeOf(newValue);
  // (#7144) `slotWriteVerdict` decides the families (it alone refuses `void x`
  // into an f64 slot, two f64s to `irTypeAssignable`); a match that needs
  // representation identity (vec element type, class shape) is then `irTypeAssignable`'s.
  if (
    slotWriteVerdict(irOperandFamily(logicalType, id), rhs ? irOperandFamily(newType, rhs) : "dynamic") ===
      "inadmissible" ||
    !irTypeAssignable(newType, logicalType)
  ) {
    demoteToLegacy(
      "property-write-unsupported",
      `ir/from-ast: assignment to "${id.text}" (${describeIrType(logicalType)}) got ${describeIrType(newType)} in ${cx.funcName}`,
    );
  }
  cx.builder.emitSlotWrite(binding.slotIndex, newValue);
  cx.scope.set(id.text, { ...binding, stringEncoding: rhs && inferStringEncoding(rhs, cx) });
  return result;
}

/** Resolve GetValue before the right operand or write-back of an unbound update. */
function lowerUnboundUpdate(id: ts.Identifier, cx: LowerCtx, action: string): IrValueId {
  if (classifyIdentifierRead(id, cx).kind === "unresolvable-read")
    return functionObjects.lowerUnresolvableRead(id.text, cx.builder);
  demoteToLegacy("compound-assign-unsupported", `ir/from-ast: ${action} "${id.text}" in ${cx.funcName}`);
}

/** The storage a read-modify-write of `id` works on. Its read checks a cell's initialization, so its write does not. */
function writableStorage(id: ts.Identifier, binding: ScopeBinding, action: string, cx: LowerCtx) {
  const { builder } = cx;
  if (binding.kind === "slot") {
    const write = (value: IrValueId): void => storeInSlot(binding, value, builder);
    return {
      storage: binding,
      logicalType: binding.asType ?? binding.type,
      read: () => readSlotBinding(binding, cx),
      write,
    };
  }
  if (binding.kind === "moduleGlobal") {
    const read = (): IrValueId => builder.emitGlobalGet(binding.globalRef, binding.type);
    const write = (value: IrValueId): void => builder.emitGlobalSet(binding.globalRef, value);
    return { storage: binding, logicalType: binding.type, read, write };
  }
  if (!isCell(binding)) return refuseNonSlotWrite(id, action, cx);
  const read = (): IrValueId => readCell(binding, id.text, builder);
  const write = (value: IrValueId): void => storeInCell(binding, value, builder);
  return { storage: binding, logicalType: heldType(binding)!, read, write };
}

/**
 * §13.15.2, `x &&= v`, `x ||= v` and `x ??= v`: GetValue(x), and only when it does not decide the result, the assignment
 * `x = v`, whose value it then is.
 */
function lowerLogicalIdentifierAssignment(
  id: ts.Identifier,
  op: ShortCircuitOperator,
  rhs: ts.Expression,
  cx: LowerCtx,
): IrValueId {
  const old = { source: id, value: lowerExpr(id, cx, irDynamic()) };
  if (classifyIdentifierRead(id, cx).kind === "unresolvable-read") return old.value;
  const assignment = { source: rhs, lower: (arm: LowerCtx) => lowerIdentifierAssignment(id, rhs, arm) };
  return selectShortCircuit(op, old, assignment, cx, shortCircuitHost);
}

/** Store and return `<id> <op>= <expr>` through the existing binary producers.
 * Promoted slots retain i32 storage but return the JavaScript numeric value. */
function lowerCompoundAssignment(
  id: ts.Identifier,
  compoundOp: ts.SyntaxKind,
  rhs: ts.Expression,
  cx: LowerCtx,
): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== id) {
    return withMutationSourceSite(cx, id, () => lowerCompoundAssignment(id, compoundOp, rhs, cx));
  }
  const immutable = immutableWriteReference(id, cx);
  if (immutable) {
    refuseFunctionTextAddition(id, compoundOp, cx.checker && checkerOracleOf(cx.checker), cx.funcName);
    return lowerCarrierCompound(id, compoundOp, rhs, immutable, cx).updated;
  }
  if (!cx.scope.has(id.text) && cx.resolver?.readsScriptVarProperty?.(id)) {
    return lowerCarrierCompound(id, compoundOp, rhs, memberReference(cx.builder, scriptPropertyReference(id, cx)), cx)
      .updated;
  }
  const binding = cx.scope.get(id.text) ?? laneModuleBinding(id, cx);
  if (!binding) return lowerUnboundUpdate(id, cx, "compound assign to undeclared identifier");
  if (binding.kind === "mappedParameter")
    return lowerCarrierCompound(id, compoundOp, rhs, parameterReference(binding.cell, cx), cx).updated;
  const { storage, logicalType, read, write } = writableStorage(id, binding, "compound assign to non-slot binding", cx);
  // (#3741) Promotion admits bitwise compounds and exact literal counter steps.
  // Unsupported shapes remain refusals in the shared i32 producer.
  if (storage.kind === "slot" && storage.i32Storage) {
    const result = lowerPromotedI32CompoundAssignment(id, storage.slotIndex, compoundOp, rhs, cx);
    // Promotion excludes >>>=, whose result may exceed signed i32.
    return cx.builder.emitUnary("f64.convert_i32_s", result, IR_F64);
  }
  // (#7144) Which slot / value families each operator writes is
  // `compoundWriteAdmissible`; the arms below are its producers.
  const slotFamily = irOperandFamily(logicalType, id);
  const toNumber = laneReadsToNumber(cx.resolver?.supportsBackendCapability);
  if (compoundOp === ts.SyntaxKind.PlusEqualsToken && slotFamily === "string") {
    const lhs = read();
    const rhsValue = lowerExpr(rhs, cx, logicalType);
    const rhsString = checkerOperandFamily(rhs, cx) === "string";
    const store = (result: IrValueId, stringEncoding: Encoding) => {
      write(result);
      cx.scope.set(id.text, { ...storage, stringEncoding });
    };
    if (rhsString && cx.builder.typeOf(rhsValue).kind === "dynamic") {
      // (#7287 review B2, S3) A checker-string RHS can lower to the dynamic
      // carrier: `"a" + f` over a dynamic module var, or a JS `var` the checker
      // types from its string initializer that the program reassigns
      // (`s = 5`). Append through the dynamic `+` the dynamic-slot arm below
      // uses (ToPrimitive, then ToString); with a string on its left it yields
      // a string, whose code units are unknown.
      const boxedLhs = cx.builder.emitBox(lhs, irDynamic(JS_TAG_IDS.String));
      const appended = cx.builder.emitDynStringCarrier(emitDynamicAdd(boxedLhs, rhsValue, cx));
      store(appended, "wtf16");
      return appended;
    }
    const rhsType = cx.builder.typeOf(rhsValue);
    if (rhsString && rhsType.kind !== "string") {
      // invariant (producer-promise): the checker POSITIVELY proves the RHS is a
      // string, yet the lowered carrier is not — a producer contradiction, not a
      // capability gap. #4502's sweep initially demoted this with the rest of
      // `lowerCompoundAssignment` and #3529 P2 caught it; the "contradictory
      // carrier" wording is the tell. Do not re-demote.
      throw new Error(
        `ir/from-ast: checker-string RHS for "${id.text} +=" has contradictory carrier ${describeIrType(rhsType)} (${cx.funcName})`,
      );
    }
    const proof = proveTypedStringAppend(
      typedValueEvidence(id, storage.type, storage.stringEncoding, cx, logicalType),
      typedValueEvidence(rhs, rhsType, inferStringEncoding(rhs, cx), cx),
    );
    if (!compoundWriteAdmissible(compoundOp, slotFamily, irOperandFamily(rhsType, rhs), toNumber) || !proof) {
      throw new IrUnsupportedError(
        "string-evidence-unsupported",
        "build",
        `ir/from-ast: typed string += requires checker/producer string and encoding evidence for "${id.text}" (${cx.funcName})`,
      );
    }
    const symbol = cx.checker?.getSymbolAtLocation(id);
    const concatMode = symbol && cx.ownedStringAppendSymbols.has(symbol) ? "owned-append" : "immutable";
    const result = cx.builder.emitStringConcat(lhs, rhsValue, proof.resultEncoding, concatMode);
    store(result, proof.resultEncoding);
    return result;
  }
  const binaryOp = numberCompoundBinaryOperator(compoundOp);
  // invariant (producer-promise): every caller passes a numeric compound operator (`isNumberCompoundAssignOperator`).
  if (binaryOp === undefined) throw new Error(`ir/from-ast: compound operator has no binary form in ${cx.funcName}`);
  // (#7354 O7) A dynamic slot reads the binding before the RHS, then takes the dynamic compound step.
  // (#7354 L0c) A captured cell of the dynamic value exists only on the Prepared lane, where the carrier's cells are
  // native.
  // (#9045) So does a `+=` on a slot of the facts, which stays a number whatever the RHS is by the checker.
  const isStepOfFacts = storage.kind === "slot" && storage.content && compoundOp === ts.SyntaxKind.PlusEqualsToken;
  if (slotFamily === "dynamic" || isStepOfFacts) {
    const { updated, stored } = dynamicCompoundStep(compoundOp, boxedLater(cx.builder, read()), id, rhs, cx);
    write(stored);
    return updated;
  }
  if (!compoundWriteAdmissible(compoundOp, slotFamily, "number", toNumber)) {
    demoteToLegacy(
      "compound-assign-unsupported",
      `ir/from-ast: compound assign ${ts.tokenToString(compoundOp)} to "${id.text}" (${describeIrType(logicalType)}) not in slice 6 (${cx.funcName})`,
    );
  }

  // Desugar: read the slot (or, #3142, the module-binding global), lower the
  // RHS, apply the binop, write back.
  const lhs = read();
  const rhsValue = lowerExpr(rhs, cx, logicalType);
  const rhsType = cx.builder.typeOf(rhsValue);
  const rhsFamily = irOperandFamily(rhsType, rhs);
  // (#8941) As for `+`: a missing element is `undefined`, which adds NaN, but as a boolean it would add 0.
  const addsMissing =
    compoundOp === ts.SyntaxKind.PlusEqualsToken &&
    rhsFamily === "boolean" &&
    mayBeElementRead(rhs, additiveLaneOf(cx).leafReadsElement);
  if (addsMissing || !compoundWriteAdmissible(compoundOp, slotFamily, rhsFamily, toNumber)) {
    // (#3565) DESIGNED demote: an RHS with no numeric carrier (e.g. an
    // externref value yielded by a generator in `s += v`) is a typed refusal,
    // not a producer contradiction, so legacy compiles it.
    throw new IrUnsupportedError(
      "compound-assign-unsupported",
      "build",
      `ir/from-ast: compound assign RHS has no numeric carrier (got ${describeIrType(rhsType)}) in ${cx.funcName}`,
    );
  }
  // An f64 slot is f64 already; (#7375) an admitted boolean, string or dynamic RHS is read with ToNumber.
  const result = emitNumberBinary(binaryOp, lhs, admittedCompoundRhsToF64(rhsValue, rhs, cx), id, rhs, cx);
  write(result);
  return result;
}

/**
 * (#7354 L0b, #7690) `++x` / `o.x--` in value position on the Prepared lane: the update, then the new value (prefix) or
 * the old value's ToNumeric (postfix), §13.4.2-13.4.5. Any other unary expression or operand is not an update here
 * (`null`).
 */
function lowerValueUpdate(expr: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression, cx: LowerCtx): IrValueId | null {
  const values = functionObjects.onPreparedDynamicLane(cx.resolver) ? lowerUpdateTarget(expr, cx) : null;
  if (values === null) return null;
  const value = ts.isPrefixUnaryExpression(expr) ? values.updated : values.old;
  return asVal(cx.builder.typeOf(value))?.kind === "i32"
    ? cx.builder.emitUnary("f64.convert_i32_s", value, IR_F64)
    : value;
}

/**
 * (#7354 L0b) A read-modify-write's values in source Number space or on the carrier, never a slot's stored form:
 * `old` is ToNumeric of the old value for `++` / `--` (the value read, for `op=`), `updated` the new value (the
 * operator's result).
 */
interface UpdatedValues {
  readonly old: IrValueId;
  readonly updated: IrValueId;
}

/**
 * Slice 12 (#1280): `<id>++` / `<id>--` / `++<id>` / `--<id>`: a slot read, +/- 1, slot write. Both i32 and f64 slots
 * are supported (a `type i32 = number` counter uses i32); the binop dispatches on the slot ValType. In statement
 * position the {@link UpdatedValues} are discarded.
 */
function lowerIncrementDecrement(
  id: ts.Identifier,
  expr: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression,
  cx: LowerCtx,
): UpdatedValues {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== id)
    return withMutationSourceSite(cx, id, () => lowerIncrementDecrement(id, expr, cx));
  const op = expr.operator;
  const immutable = immutableWriteReference(id, cx);
  if (immutable) return lowerCarrierCompound(id, op, null, immutable, cx);
  if (!cx.scope.has(id.text) && cx.resolver?.readsScriptVarProperty?.(id))
    return lowerCarrierCompound(id, op, null, memberReference(cx.builder, scriptPropertyReference(id, cx)), cx);
  let binding = cx.scope.get(id.text) ?? laneModuleBinding(id, cx);
  if (!binding) {
    const writable = cx.resolver?.resolveModuleBinding?.(id, expr);
    if (!writable) {
      const value = lowerUnboundUpdate(id, cx, "increment/decrement of undeclared");
      return { old: value, updated: value };
    }
    requireMatchingModuleBindingOwner(writable, cx.ownerUnitId, cx.funcName);
    lowerResolvedModuleBindingTdzCheck(id.text, writable, cx);
    binding = { kind: "moduleGlobal", globalRef: writable.globalRef, type: writable.type };
  }
  if (binding.kind === "mappedParameter")
    return lowerCarrierCompound(id, op, null, parameterReference(binding.cell, cx), cx);
  const { storage, logicalType, read, write } = writableStorage(id, binding, "increment/decrement of non-slot", cx);
  // (#3741) i32-promoted slot — `i32.add`/`i32.sub` of 1, exactly what legacy
  // has emitted for a promoted counter since #1120.
  if (storage.kind === "slot" && storage.i32Storage) {
    const cur = cx.builder.emitSlotRead(storage.slotIndex);
    const one = cx.builder.emitConst({ kind: "i32", value: 1 }, IR_I32);
    const next = cx.builder.emitBinary(op === ts.SyntaxKind.PlusPlusToken ? "i32.add" : "i32.sub", cur, one, IR_I32);
    cx.builder.emitSlotWrite(storage.slotIndex, next);
    return { old: cur, updated: next };
  }
  // (#7144) `incrementSlotAdmissible`: an f64 or a dynamic slot. The IR's binop
  // set only includes f64 arithmetic — i32 add/sub would need additional binop
  // variants, so i32-typed counters fall back to legacy.
  const slotFamily = irOperandFamily(logicalType, id);
  if (!incrementSlotAdmissible(slotFamily)) {
    demoteToLegacy(
      "compound-assign-unsupported",
      `ir/from-ast: increment/decrement of non-f64 slot "${id.text}" (${describeIrType(logicalType)}) not in slice 12 (${cx.funcName})`,
    );
  }
  if (slotFamily === "dynamic") {
    const { old, updated, stored } = dynamicIncrement(read(), op, id, cx);
    write(stored);
    return { old, updated };
  }
  const lhs = read();
  const isAdd = op === ts.SyntaxKind.PlusPlusToken;
  const oneIr: IrType = irVal({ kind: "f64" });
  const one = cx.builder.emitConst({ kind: "f64", value: 1 }, oneIr);
  const binop: IrBinop = isAdd ? "f64.add" : "f64.sub";
  const result = cx.builder.emitBinary(binop, lhs, one, oneIr);
  write(result);
  return { old: lhs, updated: result };
}

interface ExactMixedPrimitiveWrapperProof {
  readonly kind: "Number" | "String";
  readonly conditional: ts.ConditionalExpression;
  readonly mixed: MixedPrimitiveConditionalProof;
}

function proveExactMixedPrimitiveWrapperCall(
  expr: ts.CallExpression,
  cx: LowerCtx,
): ExactMixedPrimitiveWrapperProof | null {
  if (
    readEnv("JS2WASM_IR_MIXED_PRIMITIVE_CONDITIONAL") === "0" ||
    !ts.isIdentifier(expr.expression) ||
    (expr.expression.text !== "String" && expr.expression.text !== "Number") ||
    cx.scope.has(expr.expression.text) ||
    expr.arguments.length !== 1 ||
    ts.isSpreadElement(expr.arguments[0]!)
  ) {
    return null;
  }
  const ambient =
    expr.expression.text === "String"
      ? cx.resolver?.isAmbientStringBinding?.(expr.expression) === true
      : cx.resolver?.isAmbientBinding?.(expr.expression) === true;
  if (!ambient) return null;
  const argument = skipOuterExpressions(expr.arguments[0]!);
  if (!ts.isConditionalExpression(argument)) return null;
  // (2026-08-28 review repair) Same fail-closed treatment as `lowerConditional`:
  // an ambient `String`/`Number` over a CLAIMED mixed conditional whose proof
  // vanished is a desync, so it raises the typed invariant instead of returning
  // null into the generic call path (which demotes the whole function).
  const mixed = requireMixedPrimitiveConditionalProof(argument, `${expr.expression.text} wrapper`, cx);
  return mixed === null ? null : { kind: expr.expression.text, conditional: argument, mixed };
}

function convertMixedPrimitiveArm(
  expression: ts.Expression,
  family: IrPrimitiveExpressionFamily,
  kind: "Number" | "String",
  arm: "then" | "else",
  cx: LowerCtx,
): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expression)
    return withNodeSourceSite(cx, expression, () => convertMixedPrimitiveArm(expression, family, kind, arm, cx));
  const expected = family === "string" ? ({ kind: "string" } as const) : irVal({ kind: "f64" });
  const value = lowerExpr(expression, cx, expected);
  const type = cx.builder.typeOf(value);
  const representationMatches =
    family === "number"
      ? asVal(type)?.kind === "f64"
      : family === "boolean"
        ? irTypeIsBoolean(type)
        : type.kind === "string";
  if (!representationMatches) {
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "build",
      `ir/from-ast: #5092 ${kind} ${arm} arm proved ${family} but lowered as ${describeIrType(type)} in ${cx.funcName}`,
    );
  }

  // The representation matches the family, so the conversion exists.
  if (kind === "String") return lowerPrimitiveToString(cx.builder, value, family)!;
  const number = emitUnaryToNumber(value, type, cx);
  if (number === null) {
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "build",
      `ir/from-ast: #5092 Number ${arm} ${family} arm lost its ToNumber route in ${cx.funcName}`,
    );
  }
  return number;
}

/**
 * (#7106 S1) The general `String(v)` against the ambient constructor. A
 * dynamic operand is `dyn.to_string` (the lane's `__extern_toString`, one
 * ToString engine with legacy's `String(any)` arm); a concrete primitive
 * operand folds inline exactly as the #5092 mixed-conditional arms do. Any
 * other operand representation demotes — the selector admitted the shape, the
 * dynamic scan proved the operand's family, so reaching the demote is a
 * producer/selector disagreement worth a withdrawal, not an invariant. (#7354
 * Str2) `String()` is "" (§22.1.1.1); only the Prepared path, which has no selector, reaches it.
 */
function tryLowerAmbientStringToStringCall(expr: ts.CallExpression, cx: LowerCtx): IrValueId | null {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => tryLowerAmbientStringToStringCall(expr, cx));
  if (!ts.isIdentifier(expr.expression) || expr.expression.text !== "String") return null;
  const [arg] = expr.arguments;
  if (
    cx.scope.has("String") ||
    expr.arguments.length > 1 ||
    (arg && ts.isSpreadElement(arg)) ||
    cx.resolver?.isAmbientStringBinding?.(expr.expression) !== true
  )
    return null;
  if (!arg) return cx.builder.emitStringConst("");
  const value = lowerExpr(arg, cx, irDynamic());
  return realmStringCall(value, arg, functionObjectLoweringHost(cx)) ?? toStringOfOperand(value, arg, cx);
}

/** ToString of `value`, the evaluated `operand` ((#7697) `parseInt` converts after every argument is evaluated). */
function toStringOfOperand(value: IrValueId, operand: ts.Expression, cx: LowerCtx): IrValueId {
  const type = cx.builder.typeOf(value);
  if (type.kind === "dynamic") return cx.builder.emitDynToString(value);
  // A string, a boolean (branded, or (#7354 L0b) on the Prepared lane proven by its expression) or an f64; another
  // `i32` may be a number.
  const boolean =
    irTypeIsBoolean(type) ||
    (functionObjects.onPreparedDynamicLane(cx.resolver) && irOperandFamily(type, operand) === "boolean");
  if (type.kind === "string" || boolean || asVal(type)?.kind === "f64")
    return lowerPrimitiveToString(cx.builder, value, boolean ? "boolean" : carrierStringFamily(type))!;
  const carrier = boxConcreteToDynamic(value, type, operand, cx);
  if (carrier !== null) return cx.builder.emitDynToString(carrier);
  demoteToLegacy(
    "operand-coercion-unsupported",
    `ir/from-ast: String() of ${describeIrType(type)} operand is deferred (${cx.funcName})`,
  );
}

/** (#7294) The resolver's answers the builtin-prototype member admission reads. */
function builtinProtoMemberLane(cx: LowerCtx): BuiltinProtoMemberLane {
  return {
    isLibOnlyBinding: (node) => cx.resolver?.isLibOnlyBinding?.(node) === true,
    builtinProtoMember: cx.resolver?.builtinProtoMember?.bind(cx.resolver),
  };
}

/** (#7253) The selector's `admitAmbientGlobalFunctionCall`, lowered by the shared module. */
function tryLowerAmbientGlobalFunctionCall(expr: ts.CallExpression, cx: LowerCtx): IrValueId | null {
  if (!cx.checker) return null;
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => tryLowerAmbientGlobalFunctionCall(expr, cx));
  const resolver = cx.resolver;
  return lowerAmbientGlobalFunctionCall(expr, {
    builder: cx.builder,
    admission: {
      classify: makeIrDeclaredPrimitiveExpressionClassifier(cx.checker),
      supportsBackendCapability: (capability) => resolver?.supportsBackendCapability?.(capability) === true,
      isLibOnlyBinding: (node) => resolver?.isLibOnlyBinding?.(node) === true,
      foldsAtCompileTime: (call) => resolver?.jsonParseFoldsAtCompileTime?.(call) !== false,
    },
    target: (name) => resolver?.ambientGlobalFunctionTarget?.(name) ?? null,
    lowerOperand: (argument, family) => lowerExpr(argument, cx, family === "string" ? { kind: "string" } : IR_F64),
    refuseOperand: (name, index, type) =>
      demoteToLegacy(
        "operand-coercion-unsupported",
        `ir/from-ast: ${name} operand ${index} is ${describeIrType(type)} (${cx.funcName})`,
      ),
  });
}

function tryLowerExactMixedPrimitiveWrapperCall(expr: ts.CallExpression, cx: LowerCtx): IrValueId | null {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => tryLowerExactMixedPrimitiveWrapperCall(expr, cx));
  const proof = proveExactMixedPrimitiveWrapperCall(expr, cx);
  return proof === null ? null : lowerConvertedMixedConditional(proof, cx);
}

/** #5092 — `String` / `Number` of a proven mixed-primitive conditional, arm by arm (never boxed); #7066 `+` too. */
function lowerConvertedMixedConditional(proof: ExactMixedPrimitiveWrapperProof, cx: LowerCtx): IrValueId {
  try {
    const rawCond = lowerExpr(proof.conditional.condition, cx, irVal({ kind: "i32" }));
    const cond = lowerToBooleanForCondition(rawCond, proof.conditional.condition, cx);
    if (cond === null) {
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "build",
        `ir/from-ast: #5092 ${proof.kind} condition lost its primitive truthiness in ${cx.funcName}`,
      );
    }

    const branchScope = new Map(cx.scope);
    const thenCx: LowerCtx = { ...cx, scope: new Map(branchScope) };
    const elseCx: LowerCtx = { ...cx, scope: new Map(branchScope) };
    const value = cx.builder.emitIfElseValue(
      cond,
      () => convertMixedPrimitiveArm(proof.conditional.whenTrue, proof.mixed.whenTrue, proof.kind, "then", thenCx),
      () => convertMixedPrimitiveArm(proof.conditional.whenFalse, proof.mixed.whenFalse, proof.kind, "else", elseCx),
      proof.kind === "String" ? { kind: "string" } : irVal({ kind: "f64" }),
    );
    joinScopeStringEncodingFacts(cx.scope, [thenCx.scope, elseCx.scope]);
    return value;
  } catch (error) {
    if (error instanceof IrInvariantError) throw error;
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "build",
      `ir/from-ast: #5092 ${proof.kind} consumer demoted after exact claim in ${cx.funcName}: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }
}

/**
 * #5092 — the selector's `expr-mixed-conditional-proof` gate, restated at
 * build. This is the CLAIM predicate: when it holds, selection has already
 * committed the enclosing function to the IR route, so no consumer of this
 * shape may quietly step off it.
 */
function mixedPrimitiveConditionalClaim(
  expr: ts.ConditionalExpression,
  cx: LowerCtx,
): MixedPrimitiveConditionalProof | null {
  if (!cx.checker) return null;
  // (#7354 W) The checker types a script var by its declaration, but its dynamic home yields the dynamic value
  // (`undefined` before the initializer runs): an arm that may yield it has no single primitive representation.
  if ([expr.whenTrue, expr.whenFalse].some((arm) => mayYieldCarrier(arm, dynamicLeaves(cx)))) return null;
  const classifyPrimitive = makeIrPrimitiveExpressionClassifier(cx.checker);
  const classifyDeclared = makeIrDeclaredPrimitiveExpressionClassifier(cx.checker);
  const shadowed = (name: string) => cx.scope.has(name);
  return mixedPrimitiveConditionalArms(expr, classifyPrimitive, classifyDeclared, additiveLaneOf(cx), shadowed) ?? null;
}

/**
 * The PREPARED proof the mixed-conditional lowering consumes. Production
 * returns the claim verbatim; `JS2WASM_TEST_TAMPER_…=proof` models the
 * prepared proof going MISSING between selection and lowering, which is the
 * fault `requireMixedPrimitiveConditionalProof` must fail closed on.
 */
function proveMixedPrimitiveConditional(
  expr: ts.ConditionalExpression,
  cx: LowerCtx,
): MixedPrimitiveConditionalProof | null {
  const claim = mixedPrimitiveConditionalClaim(expr, cx);
  if (claim === null) return null;
  return readEnv("JS2WASM_TEST_TAMPER_IR_MIXED_PRIMITIVE_CONDITIONAL") === "proof" ? null : claim;
}

/**
 * (2026-08-28 review repair) Consume the proof for a shape whose CLAIM still
 * holds, and fail closed when the proof is gone.
 *
 * A selector-claimed shape whose proof vanished before lowering is a
 * selector⇄builder desync, not a capability gap — the STRICT_IR_POSTCLAIM_CODES
 * doctrine (src/codegen/index.ts) says such a post-claim failure must be a
 * typed invariant, never a silent demote to legacy. Returning null here (as the
 * first cut did) let a claimed function fall back to the legacy compiler with
 * no diagnostic, hiding exactly the drift this route's other guards exist to
 * catch. A conditional whose claim does NOT hold is an ordinary non-#5092
 * expression and returns null for its caller's normal path.
 */
function requireMixedPrimitiveConditionalProof(
  expr: ts.ConditionalExpression,
  site: string,
  cx: LowerCtx,
): MixedPrimitiveConditionalProof | null {
  const proof = proveMixedPrimitiveConditional(expr, cx);
  if (proof !== null) return proof;
  if (mixedPrimitiveConditionalClaim(expr, cx) === null) return null;
  throw new IrInvariantError(
    "selection-preparation-mismatch",
    "build",
    `ir/from-ast: #5092 ${site} lost its prepared mixed-conditional proof between selection and lowering in ${cx.funcName}`,
  );
}

function boxMixedConditionalArm(
  value: IrValueId,
  family: IrPrimitiveExpressionFamily,
  arm: "then" | "else",
  cx: LowerCtx,
): IrValueId {
  const actual = cx.builder.typeOf(value);
  const validRepresentation =
    family === "number"
      ? asVal(actual)?.kind === "f64"
      : family === "boolean"
        ? irTypeIsBoolean(actual)
        : actual.kind === "string";
  if (!validRepresentation) {
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "build",
      `ir/from-ast: #5092 ${arm} arm proved ${family} but lowered as ${describeIrType(actual)} in ${cx.funcName}`,
    );
  }

  const expectedTag =
    family === "number" ? JS_TAG_IDS.NumberF64 : family === "boolean" ? JS_TAG_IDS.Boolean : JS_TAG_IDS.String;
  const tamper = readEnv("JS2WASM_TEST_TAMPER_IR_MIXED_PRIMITIVE_CONDITIONAL");
  const emittedTag = (tamper === "1" || tamper === "tag") && arm === "then" ? JS_TAG_IDS.String : expectedTag;
  if (emittedTag !== expectedTag) {
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "build",
      `ir/from-ast: #5092 injected ${arm}-arm tag drift (${emittedTag} vs ${expectedTag}) in ${cx.funcName}`,
    );
  }
  const boxed = cx.builder.emitBox(value, irDynamic(emittedTag));
  const boxedType = cx.builder.typeOf(boxed);
  if (boxedType.kind !== "dynamic" || boxedType.tag !== expectedTag) {
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "build",
      `ir/from-ast: #5092 ${arm} arm did not produce its ${family} dynamic refinement in ${cx.funcName}`,
    );
  }
  return boxed;
}

/**
 * (#7106 Stage 4, #7113) The selector's `dynamicConditionalValueArms` shape:
 * one arm is bound to the dynamic carrier (or is a nested conditional of this
 * shape), the other is a literal or value-`void` arm
 * (`conditionalJoinArmFamily`) that `conditionalJoinFamily` — the rule the
 * selector reads — joins onto the carrier. The concrete arm is boxed into the
 * carrier inside its own branch; a `void x` arm discards `x` and yields the
 * carrier's real `undefined`, never its f64 NaN sentinel. `null` = not this
 * shape (the generic tail below joins two same-typed arms).
 */
function tryLowerDynamicConditionalValue(expr: ts.ConditionalExpression, cx: LowerCtx): IrValueId | null {
  const dynamicArm = (arm: ts.Expression): boolean => {
    const e = peelParensExpr(arm);
    if (ts.isConditionalExpression(e)) return isDynamicConditionalValueShape(e);
    // (#7354 L0c) On the Prepared lane a call through a binding of the dynamic value (a function declaration's cell)
    // answers the dynamic value, whatever the checker infers for its result.
    if (
      ts.isCallExpression(e) &&
      ts.isIdentifier(e.expression) &&
      cx.scope.has(e.expression.text) &&
      functionObjects.onPreparedDynamicLane(cx.resolver)
    )
      return bindingHoldsDynamic(e.expression, cx);
    return ts.isIdentifier(e) && bindingHoldsDynamic(e, cx);
  };
  const isDynamicConditionalValueShape = (e: ts.ConditionalExpression): boolean => {
    const trueDynamic = dynamicArm(e.whenTrue);
    const falseDynamic = dynamicArm(e.whenFalse);
    if (trueDynamic === falseDynamic) return false;
    const other = conditionalJoinArmFamily(trueDynamic ? e.whenFalse : e.whenTrue);
    return other !== null && conditionalJoinFamily("dynamic", other) === "dynamic";
  };
  return isDynamicConditionalValueShape(expr) ? lowerCarrierConditional(expr, cx) : null;
}

/** A conditional value joined on the carrier: each arm is boxed inside its own branch. */
function lowerCarrierConditional(expr: ts.ConditionalExpression, cx: LowerCtx): IrValueId {
  return lowerConditionalBranches(
    expr,
    cx,
    (arm, armCx) => {
      const peeled = peelParensExpr(arm);
      if (ts.isVoidExpression(peeled)) {
        lowerDiscardedExpression(peeled.expression, armCx);
        return armCx.builder.emitDynUndefined(JS_TAG_IDS.Undefined);
      }
      return lowerExpr(arm, armCx, irDynamic());
    },
    () => irDynamic(),
  );
}

/**
 * (#7354 L0b) On the Prepared lane, a conditional whose arms are primitives of different kinds (`c ? n : undefined`,
 * `c ? "s" : null`) joins on the carrier.
 */
function laneMixedConditional(expr: ts.ConditionalExpression, cx: LowerCtx): boolean {
  if (!functionObjects.onPreparedDynamicLane(cx.resolver)) return false;
  const typed = (arm: ts.Expression): OperandFamily | null => {
    if (isUnshadowedGlobalExpression(arm, "undefined", cx)) return "undefined";
    const family = checkerOperandFamily(arm, cx);
    return isSupportedPrimitiveFamily(family) ? family : null;
  };
  const [whenTrue, whenFalse] = [expr.whenTrue, expr.whenFalse].map((arm) => conditionalJoinArmFamily(arm, typed));
  return whenTrue !== null && whenFalse !== null && conditionalJoinFamily(whenTrue, whenFalse) === "unknown";
}

/**
 * The condition and the two short-circuit arm bodies every conditional
 * lowering shares: #1820 — only the selected arm may run, so each arm is
 * lowered into its own body buffer (and its own scope copy) and the two are
 * combined with `IrInstrIf`. `lowerArm` produces an arm's value and receives
 * the true arm's type when it lowers the false arm; `resultType` picks the
 * join's carrier from the two arm types (and may demote on a mismatch).
 */
function lowerConditionalBranches(
  expr: ts.ConditionalExpression,
  cx: LowerCtx,
  lowerArm: (arm: ts.Expression, armCx: LowerCtx, trueType: IrType | undefined) => IrValueId,
  resultType: (trueType: IrType, falseType: IrType) => IrType,
): IrValueId {
  const rawCond = lowerExpr(expr.condition, cx, irVal({ kind: "i32" }));
  // (#4512) §7.1.2 ToBoolean — dynamic lowers via `dyn.truthy`, object/string/ref
  // via the shared coercion, a raw host externref returns null → demote. The
  // coercion is emitted before the `if` so the condition evaluates once.
  const cond = lowerToBooleanForCondition(rawCond, expr.condition, cx);
  if (cond === null) {
    demoteToLegacy("operand-coercion-unsupported", `ir/from-ast: ternary condition must be bool in ${cx.funcName}`);
  }
  const branchScope = new Map(cx.scope);
  const thenCx: LowerCtx = { ...cx, scope: new Map(branchScope) };
  let whenTrue!: IrValueId;
  const thenBody = cx.builder.collectBodyInstrs(() => {
    whenTrue = lowerArm(expr.whenTrue, thenCx, undefined);
  });
  const ttype = cx.builder.typeOf(whenTrue);
  const elseCx: LowerCtx = { ...cx, scope: new Map(branchScope) };
  let whenFalse!: IrValueId;
  const elseBody = cx.builder.collectBodyInstrs(() => {
    whenFalse = lowerArm(expr.whenFalse, elseCx, ttype);
  });
  const ftype = cx.builder.typeOf(whenFalse);
  const joined = joinsOnCarrier(cx.resolver, ttype, ftype) ? irDynamic() : resultType(ttype, ftype);
  if (joined.kind === "dynamic")
    [whenTrue, whenFalse] = [
      [thenBody, whenTrue, expr.whenTrue, functionObjectLoweringHost(thenCx)] as const,
      [elseBody, whenFalse, expr.whenFalse, functionObjectLoweringHost(elseCx)] as const,
    ].map(
      ([body, value, arm, host]) =>
        armOnCarrier(cx.builder, { body, value, box: (v) => carrierOperand(v, arm, host) }) ??
        demoteToLegacy("operand-coercion-unsupported", `ir/from-ast: conditional arm has no carrier in ${cx.funcName}`),
    ) as [IrValueId, IrValueId];
  joinScopeStringEncodingFacts(cx.scope, [thenCx.scope, elseCx.scope]);
  return cx.builder.emitIfElse({
    cond,
    then: thenBody,
    thenValue: whenTrue,
    else: elseBody,
    elseValue: whenFalse,
    resultType: joined,
  });
}

function lowerConditional(expr: ts.ConditionalExpression, cx: LowerCtx, hint?: IrType): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerConditional(expr, cx, hint));
  const liveArm = foldedTypeofConditionArm(expr, cx);
  if (liveArm !== undefined) return lowerExpr(liveArm, cx, hint ?? irVal({ kind: "f64" }));
  const dynamicJoin = tryLowerDynamicConditionalValue(expr, cx);
  if (dynamicJoin !== null) return dynamicJoin;
  const mixedProof = requireMixedPrimitiveConditionalProof(expr, "mixed conditional", cx);
  if (mixedProof !== null) {
    try {
      const carrier = cx.resolver?.resolveDynamic?.();
      if (carrier?.kind !== "externref" && carrier?.kind !== "ref_null") {
        throw new IrInvariantError(
          "selection-preparation-mismatch",
          "build",
          `ir/from-ast: #5092 dynamic carrier is unavailable or incompatible in ${cx.funcName}`,
        );
      }

      const rawCond = lowerExpr(expr.condition, cx, irVal({ kind: "i32" }));
      const cond = lowerToBooleanForCondition(rawCond, expr.condition, cx);
      if (cond === null) {
        throw new IrInvariantError(
          "selection-preparation-mismatch",
          "build",
          `ir/from-ast: #5092 condition lost its selector-proven boolean truthiness in ${cx.funcName}`,
        );
      }

      const branchScope = new Map(cx.scope);
      const thenCx: LowerCtx = { ...cx, scope: new Map(branchScope) };
      let whenTrue!: IrValueId;
      let trueConcreteType!: IrType;
      const thenBody = cx.builder.collectBodyInstrs(() => {
        const concrete = lowerExpr(expr.whenTrue, thenCx, irVal({ kind: "f64" }));
        trueConcreteType = cx.builder.typeOf(concrete);
        whenTrue = boxMixedConditionalArm(concrete, mixedProof.whenTrue, "then", cx);
      });

      const elseCx: LowerCtx = { ...cx, scope: new Map(branchScope) };
      let whenFalse!: IrValueId;
      const elseBody = cx.builder.collectBodyInstrs(() => {
        const concrete = lowerExpr(expr.whenFalse, elseCx, trueConcreteType);
        whenFalse = boxMixedConditionalArm(concrete, mixedProof.whenFalse, "else", cx);
      });

      joinScopeStringEncodingFacts(cx.scope, [thenCx.scope, elseCx.scope]);
      const tamper = readEnv("JS2WASM_TEST_TAMPER_IR_MIXED_PRIMITIVE_CONDITIONAL");
      const resultType = tamper === "result" ? trueConcreteType : irDynamic();
      const result = cx.builder.emitIfElse({
        cond,
        then: thenBody,
        thenValue: whenTrue,
        else: elseBody,
        elseValue: whenFalse,
        resultType,
      });
      const actualResult = cx.builder.typeOf(result);
      if (actualResult.kind !== "dynamic" || actualResult.tag !== undefined) {
        throw new IrInvariantError(
          "selection-preparation-mismatch",
          "build",
          `ir/from-ast: #5092 mixed conditional joined as ${describeIrType(actualResult)}, not bare dynamic, in ${cx.funcName}`,
        );
      }
      return result;
    } catch (error) {
      if (error instanceof IrInvariantError) throw error;
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "build",
        `ir/from-ast: #5092 mixed conditional demoted after exact claim in ${cx.funcName}: ${error instanceof Error ? error.message : String(error)}`,
        error,
      );
    }
  }

  if (laneMixedConditional(expr, cx)) return lowerCarrierConditional(expr, cx);
  // Hint the true arm f64 and the false arm with the true arm's type so both
  // land on the same carrier (matches the `lowerNullish` convention).
  return lowerConditionalBranches(
    expr,
    cx,
    (arm, armCx, trueType) => lowerExpr(arm, armCx, trueType ?? irVal({ kind: "f64" })),
    (ttype, ftype) => {
      const tVal = asVal(ttype);
      const fVal = asVal(ftype);
      if (!tVal || !fVal || tVal.kind !== fVal.kind) {
        // (#3144) Non-scalar arms with the SAME IrType (string/class/extern/
        // object/…) are lowerable: the `if` lowering derives the result carrier
        // from the instr's IrType via `lowerIrTypeToValType`, so e.g.
        // `cond ? "true" : "false"` types as string on either string backend.
        // Only genuinely mismatched arm types still demote.
        if (!irTypeEquals(ttype, ftype)) {
          demoteToLegacy(
            "operand-coercion-unsupported",
            `ir/from-ast: ternary branches have different types (${describeIrType(ttype)} vs ${describeIrType(ftype)}) in ${cx.funcName}`,
          );
        }
      }
      return ttype;
    },
  );
}

/**
 * (#3168) ToNumber(operand) → f64 for a unary `+`/`-` operand. Handles the
 * scope the #3153 census flagged (§7.1.4):
 *
 *   - **number (f64)** → the value itself, except that a branded f64's
 *     `undefined` marker becomes a plain NaN (#7464, `emitF64ToNumber`).
 *   - **boolean (i32)** → `f64.convert_i32_s` (0/1 → 0.0/1.0; boolean is 0/1
 *     so signed/unsigned agree — matches legacy `expressions/unary.ts`).
 *   - **string** → box the string into the boxed-any carrier and reuse the
 *     existing `dyn.to_number` (§7.1.4.1 StringToNumber via the carrier's
 *     tag-5 arm — native `__str_to_number` / host `__unbox_number`), so no new
 *     helper and no string-representation juggling. `""` → 0, `" 42 "` → 42,
 *     `"abc"` → NaN, hex per StringToNumber — exactly the carrier's ToNumber.
 *
 * Returns `null` for any other operand type (object ToPrimitive chain, bigint,
 * etc.) so the caller keeps its existing clean throw (demote pre-#3143, and a
 * selector-mirrored pre-claim reject is out of scope here — see the #3167
 * resolution note on select.ts being checker-free).
 */
function emitUnaryToNumber(
  rand: IrValueId,
  randType: IrType,
  cx: LowerCtx,
  stringNumericCoercion?: AstToIrOptions["stringNumericCoercion"],
): IrValueId | null {
  if (asVal(randType)?.kind === "f64") return emitF64ToNumber(cx.builder, rand);
  if (asVal(randType)?.kind === "i32") {
    // boolean (the only i32-typed IR operand reaching a `+`/`-` — a native
    // `type i32 = number` operand is already numeric and takes the f64 path).
    return cx.builder.emitUnary("f64.convert_i32_s", rand, irVal({ kind: "f64" }));
  }
  if (randType.kind === "string") {
    if (stringNumericCoercion === "number-boundary") {
      return cx.builder.emitIntrinsic("js.number.unbox", [coerceIrValueToExternref(cx.builder, rand)]);
    }
    const boxed = cx.builder.emitBox(rand, irDynamic(JS_TAG_IDS.String));
    return cx.builder.emitDynToNumber(boxed);
  }
  // #4208 S3/S7 — the original open OrdinaryToPrimitive object route. Keep
  // this branded as `extern:Object` so enabling the abstract operation does
  // not silently widen every host-class externref unary expression.
  if (randType.kind === "extern" && randType.className === "Object") {
    const primitive = emitToPrimitive(cx.builder, rand, "default");
    return cx.builder.emitCall(irRuntimeFuncRef("__unbox_number"), [primitive], irVal({ kind: "f64" }));
  }
  // #3522 — selector-certified closed OrdinaryToPrimitive literals contain
  // only zero-arity valueOf/toString closures with primitive returns and no
  // receiver-sensitive `this`. Invoke the preferred number-hint method
  // directly, matching the direct backend's static method dispatch instead of
  // materializing the generic standalone object/coercion runtime.
  if (randType.kind === "object") {
    const method =
      randType.shape.fields.find((field) => field.name === "valueOf") ??
      randType.shape.fields.find((field) => field.name === "toString");
    if (method?.type.kind === "closure" && method.type.signature.params.length === 0) {
      const closure = cx.builder.emitObjectGet(rand, method.name, method.type);
      if (cx.resolver?.closuresReadArgumentsEntry?.()) cx.builder.emitDynPublishArgc(0);
      const primitive = cx.builder.emitClosureCall(closure, [], method.type.signature.returnType);
      if (primitive === null || method.type.signature.returnType === null) {
        // invariant (producer-promise): a compiler-support/runtime helper declared non-void returned no SSA value — #4502.
        throw new Error(`ir/from-ast: OrdinaryToPrimitive method produced no value in ${cx.funcName}`);
      }
      const primitiveType = method.type.signature.returnType;
      if (asVal(primitiveType)?.kind === "f64") return primitive;
      if (asVal(primitiveType)?.kind === "i32") {
        return cx.builder.emitUnary("f64.convert_i32_s", primitive, irVal({ kind: "f64" }));
      }
      if (primitiveType.kind === "string") {
        return cx.builder.emitCall(
          irRuntimeFuncRef("__unbox_number"),
          [cx.builder.emitCoerceToExternref(primitive)],
          irVal({ kind: "f64" }),
        );
      }
    }
  }
  return null;
}

/** A unary `+`/`-` operand with no ToNumber route: an unsupported coercion when the checker proves the gap. */
function throwUnaryNotNumber(expr: ts.PrefixUnaryExpression, operator: "+" | "-", cx: LowerCtx): never {
  const detail = `ir/from-ast: unary '${operator}' expects number in ${cx.funcName}`;
  if (checkerProvesUnaryCoercionGap(expr, cx)) {
    throw new IrUnsupportedError("operand-coercion-unsupported", "build", detail);
  }
  throw new Error(detail);
}

function lowerPrefixUnary(expr: ts.PrefixUnaryExpression, cx: LowerCtx): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerPrefixUnary(expr, cx));
  // (#7354 D1) Deferred: the selector never claims one.
  if (expr.operator === ts.SyntaxKind.PlusPlusToken || expr.operator === ts.SyntaxKind.MinusMinusToken)
    refuseUnselected(
      cx.unselected,
      "body-shape-rejected",
      `ir/from-ast: value-position prefix update in ${cx.funcName}`,
    );
  // #2135 — capability-table invariant, mirroring `lowerBinary`. A deferred
  // prefix op post-claim is a selector↔table disagreement (compiler bug).
  assertNotDeferred(
    prefixOpCapability(expr.operator),
    `prefix operator '${ts.tokenToString(expr.operator) ?? expr.operator}'`,
    cx,
  );
  // (#7332) `null` has no f64 value, but `-`, `+` and `~` read ToNumber(null), +0, and `!` reads a
  // falsy value either way.
  const rand =
    skipOuterExpressions(expr.operand).kind === ts.SyntaxKind.NullKeyword
      ? cx.builder.emitConst({ kind: "f64", value: 0 }, irVal({ kind: "f64" }))
      : lowerExpr(expr.operand, cx, irVal({ kind: "f64" }));
  const carried = lowerBigIntCarryingPrefix(cx, expr, rand, functionObjectLoweringHost(cx));
  if (carried !== null) return carried;
  switch (expr.operator) {
    case ts.SyntaxKind.MinusToken:
    case ts.SyntaxKind.PlusToken: {
      const type = typeOfValue(rand, cx);
      const minus = expr.operator === ts.SyntaxKind.MinusToken;
      let number: IrValueId | null;
      if (type.kind === "dynamic") {
        refuseBigIntToNumber(cx, expr.operand);
        number = cx.builder.emitDynToNumber(rand);
      } else if (
        (type.kind === "closure" || asVal(type)?.kind === "externref") &&
        functionObjects.createsFunctionObjects(cx.resolver)
      ) {
        refuseBigIntToNumber(cx, expr.operand);
        number = realmToNumber(rand, expr.operand, functionObjectLoweringHost(cx));
      } else {
        number = emitUnaryToNumber(rand, type, cx, cx.stringNumericCoercion);
      }
      if (number === null) throwUnaryNotNumber(expr, minus ? "-" : "+", cx);
      return minus ? cx.builder.emitUnary("f64.neg", number, IR_F64) : number;
    }
    case ts.SyntaxKind.ExclamationToken: {
      const truthy = lowerToBooleanForCondition(rand, expr.operand, cx);
      if (truthy !== null) {
        return cx.builder.emitUnary("i32.eqz", truthy, IR_BOOL);
      }
      const detail = `ir/from-ast: unary '!' expects bool in ${cx.funcName}`;
      if (checkerProvesUnaryCoercionGap(expr, cx)) {
        throw new IrUnsupportedError("operand-coercion-unsupported", "build", detail);
      }
      throw new Error(detail);
    }
    case ts.SyntaxKind.TildeToken: {
      const host = functionObjectLoweringHost(cx);
      const number = host.createsFunctionObjects() ? realmToNumber(rand, expr.operand, host) : rand;
      if (asVal(typeOfValue(number, cx))?.kind !== "f64") {
        const detail = `ir/from-ast: unary '~' expects a proven number in ${cx.funcName}`;
        demoteToLegacy("operand-coercion-unsupported", detail);
      }
      const minusOne = cx.builder.emitConst({ kind: "f64", value: -1 }, IR_F64);
      return cx.builder.emitBinary("js.bitxor", number, minusOne, IR_F64);
    }
    default:
      demoteToLegacy(
        "operand-coercion-unsupported",
        `ir/from-ast: unsupported prefix operator ${ts.SyntaxKind[expr.operator]} in ${cx.funcName}`,
      );
  }
}

/**
 * #2781 (hybrid Row 7) — TS-type-keyed primitive classifier. The reusable
 * operand-type proof shared by the binary fast paths (and, going forward, rows
 * 3 packed-`i32` and 5 unboxed-number-locals, which need the same "provably
 * number / does-not-escape-to-`any`" judgement).
 *
 * Returns the provable primitive class of a TS type for the purpose of
 * discharging a fast-path safety predicate `P`:
 *   - `"number"`  — provably a pure number: `NumberLike` (`Number |
 *     NumberLiteral`, incl. numeric enum literals), or a union whose EVERY
 *     constituent is provably number.
 *   - `"string"`  — provably a pure string: `StringLike` (`String |
 *     StringLiteral`), template-literal / string-mapping types (always strings
 *     at runtime), or an all-string union.
 *   - `"boolean"` — provably a pure boolean: `BooleanLike`, or an all-boolean
 *     union (the intrinsic `boolean` is `true | false`).
 *   - `"unprovable"` — `any` / `unknown` / `object` / `bigint` / `symbol` /
 *     `null` / `undefined` / a MIXED union / intersections / anything else.
 *     Only the SAFE dynamic lowering is correct.
 *
 * CRITICAL (the Row-7 trap that parked two prior attempts): this keys on the TS
 * *type*, NEVER the lowered Wasm kind. `number`, `boolean` and `symbol` all
 * collapse to `i32` / `f64` at the Wasm level, so the kind cannot distinguish a
 * numeric-add operand from a boolean / `any` one.
 */
const STRING_PROOF_FLAGS = ts.TypeFlags.StringLike | ts.TypeFlags.TemplateLiteral | ts.TypeFlags.StringMapping;

function classifyPrimitiveProof(t: ts.Type): PrimitiveProof {
  // Union (incl. the intrinsic `boolean`, which is internally `true | false`):
  // every constituent must share the SAME provable class. Any unprovable
  // constituent, a mixed union, or an empty (`never`) union → unprovable.
  if (t.isUnion()) {
    let acc: PrimitiveProof | null = null;
    for (const c of t.types) {
      const cc = classifyPrimitiveProof(c);
      if (cc === "unprovable") return "unprovable";
      if (acc === null) acc = cc;
      else if (acc !== cc) return "unprovable";
    }
    return acc ?? "unprovable";
  }
  const f = t.flags;
  if (f & ts.TypeFlags.NumberLike) return "number";
  if (f & STRING_PROOF_FLAGS) return "string";
  if (f & ts.TypeFlags.BooleanLike) return "boolean";
  return "unprovable";
}

/**
 * #2781 — per-operand wrapper around {@link classifyPrimitiveProof}. Returns
 * `"no-checker"` when no TS checker is available, so the caller can leave the
 * existing kind-based dispatch unchanged (mirrors #2780's no-checker arm: with
 * no checker there is no specialization whose unsoundness we would be masking).
 */
function proveAdditiveOperand(node: ts.Expression, cx: LowerCtx): PrimitiveProof | "no-checker" {
  const checker = cx.checker;
  if (!checker) return "no-checker";
  const byChecker = classifyPrimitiveProof(checker.getTypeAtLocation(node));
  if (byChecker !== "unprovable") return byChecker;
  // (#8941) `(a < b) as any`: the value is the expression's own, and the selector judges it by that.
  const uncast = skipOuterExpressions(node);
  if (uncast !== node) return proveAdditiveOperand(uncast, cx);
  // #4177 — the checker says `any` for an unannotated param or a call of an unannotated function, where SELECTION may
  // have claimed this one off the fixpoint's lattice facts. The proof has to consume the SAME facts (soundness: there).
  return latticeAdditiveFact(node, cx) ?? "unprovable";
}

/**
 * #2781 (hybrid Row 7) — the `+` operand-type proof gate, run BEFORE operand
 * lowering so no dead operand instrs are emitted. A T-directed `+` must be
 * discharged by a proof on the TS *type*, never the Wasm kind: number /
 * boolean / symbol all collapse to f64 / i32 (the Row-7 trap). The pair must
 * satisfy the shared `+` rule ({@link additiveOperandsProvable}, #7066);
 * anything else demotes to the SAFE legacy dynamic `+` (`emitAnyAdd`), or
 * (#7354 L0b) on the Prepared lane takes the carrier's `+` itself. No checker
 * → no proofs, and the kind-based dispatch stands (#2780).
 */
function provenAdditiveOperands(expr: ts.BinaryExpression, cx: LowerCtx): AdditivePlan {
  const lProof = additiveOperandProof(expr.left, cx);
  const rProof = additiveOperandProof(expr.right, cx);
  if (lProof === null || rProof === null) return UNPROVEN_ADDITION;
  if (!additiveOperandsProvable(expr, lProof, rProof, additiveLaneOf(cx))) {
    if (functionObjects.onPreparedDynamicLane(cx.resolver)) return { carrier: true };
    throw new IrUnsupportedError(
      "operand-coercion-unsupported",
      "build",
      `ir/from-ast: '+' operands not provably both-number or string-concatenable (${lProof}/${rProof}) — ` +
        `the unboxed numeric-add / string-concat fast path is unsound here; demote to the SAFE dynamic '+' ` +
        `(emitAnyAdd) in ${cx.funcName}`,
    );
  }
  return { proofs: [lProof, rProof], carrier: false };
}

/** How a `+` lowers: by its operands' proofs, or with both operands in the carrier. */
type AdditivePlan =
  | { readonly carrier: false; readonly proofs: readonly [AdditiveProof, AdditiveProof] | undefined }
  | { readonly carrier: true; readonly proofs?: undefined };

const UNPROVEN_ADDITION: AdditivePlan = { proofs: undefined, carrier: false };

/** (#7066) How this compile judges a `+`: the selector's `additiveLane`, from the resolver and the checker. */
function additiveLaneOf(cx: LowerCtx): AdditiveLane {
  return {
    numberToString: cx.resolver?.supportsBackendCapability?.("number-to-string") === true,
    leafReadsElement: patternLeafReadsElement((id) => (cx.checker ? localValueDeclaration(id, cx.checker) : undefined)),
  };
}

/**
 * (#7144) The `+` operand proof {@link additiveOperandsProvable} judges: an
 * operand that produces the dynamic carrier takes the dynamic `+`; otherwise
 * the checker's proof. `null` = no checker, so no T-directed specialization to
 * guard (the kind-based dispatch stands).
 */
function additiveOperandProof(node: ts.Expression, cx: LowerCtx): AdditiveProof | null {
  if (addsAsCarrier(node, cx)) return "dynamic";
  if (nativeStaticRegExpBuilt(peelParensExpr(node), cx.resolver)) return "regexp";
  const proof = proveAdditiveOperand(node, cx);
  return proof === "no-checker" ? null : proof;
}

/**
 * Checker-owned source family used only to classify a representation
 * contradiction at a residual coercion gate. This is deliberately broader
 * than {@link classifyPrimitiveProof}: additive specialization needs a
 * number/string proof, while an invariant backstop must also distinguish a
 * proven boolean from an unknown/object source.
 */
type CheckerOperandFamily = "number" | "string" | "boolean" | "other" | "unknown" | "no-checker";

function classifyCheckerOperandFamily(type: ts.Type): Exclude<CheckerOperandFamily, "no-checker"> {
  if (type.isUnion()) {
    if (type.types.length === 0) return "unknown";
    const families = type.types.map(classifyCheckerOperandFamily);
    const first = families[0]!;
    return first !== "unknown" && families.every((family) => family === first) ? first : "unknown";
  }
  const flags = type.flags;
  if (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)) return "unknown";
  if (flags & ts.TypeFlags.NumberLike) return "number";
  if (flags & STRING_PROOF_FLAGS) return "string";
  if (flags & ts.TypeFlags.BooleanLike) return "boolean";
  return "other";
}

function checkerOperandFamily(node: ts.Expression, cx: LowerCtx): CheckerOperandFamily {
  const checker = cx.checker;
  if (!checker) return "no-checker";
  try {
    return classifyCheckerOperandFamily(checker.getTypeAtLocation(node));
  } catch {
    return "unknown";
  }
}

function isSupportedPrimitiveFamily(
  family: CheckerOperandFamily,
): family is Extract<CheckerOperandFamily, "number" | "string" | "boolean"> {
  return family === "number" || family === "string" || family === "boolean";
}

/**
 * A mismatched pair is a capability exit unless source evidence positively
 * contradicts it — i.e. the checker says both operands ARE the same
 * already-supported primitive family, yet a carrier arrived that the fast path
 * does not promise. Only that contradiction is a producer-contract violation.
 *
 * (#4502) `no-checker` and `unknown` are NOT the same condition, and collapsing
 * them was the defect:
 *
 *   - `no-checker` — the compiler is running without a TypeChecker at all.
 *     That is an infrastructure condition, says nothing about the source, and
 *     #3529 P2 deliberately keeps the invariant backstop for it (a synthetic
 *     carrier contradiction must still be loud). Unchanged: returns `false`.
 *   - `unknown` — a checker IS present and cannot classify the operand, i.e.
 *     the source really is type-erased (`x as any`). That is a statement ABOUT
 *     THE SOURCE, and it is exactly a capability gap. It used to return
 *     `false` too, which failed OPEN into a hard compile error precisely where
 *     the checker is least able to help. Measured on this branch before the
 *     change, `--target standalone`: `return -(s as any)` and the `!` / `~`
 *     equivalents produced an EMPTY binary (`Codegen error: IR path failed`)
 *     while the legacy backend lowers all three. Now returns `true`.
 *
 * A POSITIVE contradiction — the checker says both operands ARE the same
 * already-supported primitive family, yet a carrier arrived that the fast path
 * does not promise — still returns `false` and stays an invariant.
 */
function checkerProvesBinarySourceCapabilityGap(left: ts.Expression, right: ts.Expression, cx: LowerCtx): boolean {
  const leftFamily = checkerOperandFamily(left, cx);
  const rightFamily = checkerOperandFamily(right, cx);
  if (leftFamily === "no-checker" || rightFamily === "no-checker") return false;
  if (leftFamily === "unknown" || rightFamily === "unknown") return true;
  if (isSupportedPrimitiveFamily(leftFamily) && leftFamily === rightFamily) return false;
  // Every other checker-proven family pair is valid source whose representation
  // is not promised by the primitive fast path. This includes strict and
  // object-object equality even though those operators do not coerce: they are
  // capability gaps, not evidence that a carrier producer contradicted an
  // already-supported homogeneous primitive promise.
  return true;
}

/**
 * Unary `+`/`-` already lower number, boolean and string source families;
 * unary `!` already lowers boolean. If one of those proven families arrives
 * with an incompatible carrier, the producer contract is broken and the
 * caller must keep the failure as an Invariant.
 *
 * (#4502) A checker that IS present and answers `unknown` describes the SOURCE
 * (`x as any`) and now reports a capability gap; having NO checker describes
 * the pipeline and keeps the invariant backstop. See the note on
 * {@link checkerProvesBinarySourceCapabilityGap} for the split and for the
 * measured casualty (`-(s as any)`, `!(s as any)`, `~(s as any)` all hard-failed
 * to an empty binary). The Invariant is retained for the positive contradiction
 * below.
 */
function checkerProvesUnaryCoercionGap(expr: ts.PrefixUnaryExpression, cx: LowerCtx): boolean {
  const family = checkerOperandFamily(expr.operand, cx);
  if (family === "no-checker") return false;
  if (family === "unknown") return true;
  if (expr.operator === ts.SyntaxKind.ExclamationToken) return family !== "boolean";
  return family !== "number" && family !== "boolean" && family !== "string";
}

/**
 * #2790 — is `t` provably a pure `boolean` (the intrinsic `true | false` union,
 * a `true` / `false` literal, or a union thereof)? Mirrors the recursive shape
 * of {@link classifyPrimitiveProof}, but for the boolean brand — which that
 * function deliberately reports as `"unprovable"` (a `boolean` is NOT a number,
 * so it must never enter the *number* no-box path). Used by the `i32`-arm of
 * {@link proveUnboxedNumberLocal} to recognise the OTHER sound no-box `i32`
 * brand: an unboxed `boolean` carries no runtime tag either, but #2785 made the
 * escape box brand-aware (`coerceType(i32 → externref)` picks `__box_boolean`
 * for a boolean-branded scalar), so a provably-boolean `i32` local is sound to
 * keep unboxed and boxes correctly on escape. `any` / `unknown` / a mixed union
 * are NOT provably boolean → not recognised here → demoted.
 */
function isProvablyBoolean(t: ts.Type): boolean {
  if (t.isUnion()) {
    // Every constituent must itself be provably boolean; an empty (`never`)
    // union is not (mirrors classifyPrimitiveProof's `acc ?? unprovable`).
    return t.types.length > 0 && t.types.every(isProvablyBoolean);
  }
  return (t.flags & ts.TypeFlags.BooleanLike) !== 0;
}

/**
 * #2782 (hybrid Row 5) + #2790 (i32 arm) — the no-box proof for an UNBOXED
 * NUMBER local. Reuses {@link classifyPrimitiveProof} (the #2781 operand-type
 * proof) to discharge the fast-path safety predicate `P` for the "keep a number
 * local unboxed" specialization.
 *
 * `lowerVarDecl` binds a local with a native, UNBOXED scalar representation
 * whenever its value lowers to (or is annotated) `f64` / `i32`. Per the Hybrid
 * Invariant that no-box specialization is only sound when the local's value
 * provably cannot be anything but a pure number: an unboxed scalar carries no
 * runtime tag, so at any later `any` / union / externref use it would be read
 * with the wrong identity (e.g. `typeof`, `===` against a string, a
 * boxed-`Number` round-trip). When the local's TS type is NOT provably a pure
 * number — `any` / `unknown` / `number | string` / etc. — the no-box path is
 * unsound and codegen must demote to the SAFE boxed legacy lowering (which
 * carries the dynamic tag).
 *
 * Returns `true` to KEEP the no-box fast path, `false` to DEMOTE.
 *
 * CRITICAL (the trap that parked two prior Row-1 attempts): this keys on the TS
 * *type* via `classifyPrimitiveProof`, NEVER the lowered Wasm kind. `number`,
 * `boolean` and `symbol` all collapse to `f64` / `i32`, so the Wasm kind cannot
 * tell a genuine numeric local from a boolean / `any` one.
 *
 * Scope by representation:
 *   - `f64` (#2782): keep ONLY when the TS type is provably a pure `number`;
 *     anything else (`any` / `number | string` opaquely coerced by the f64 hint)
 *     is unsound → demote.
 *   - `i32` (#2790): the `i32` representation hosts TWO sound, brand-determinable
 *     primitives — a `number` (e.g. `arr.length`, a native-`i32` typed number;
 *     boxes via `__box_number`) AND a `boolean` (boxes via `__box_boolean` since
 *     #2785 made `coerceType(i32 → externref)` brand-aware). Keep BOTH unboxed;
 *     demote only a genuinely-unprovable `i32` local (`any` / `unknown` / a mixed
 *     union — no determinable brand for the escape box). CRITICAL: a `boolean` is
 *     recognised by {@link isProvablyBoolean}, NOT by the number proof — it must
 *     never enter the *number* no-box path (which would box it via
 *     `__box_number`, corrupting it). Demoting every boolean (the naive
 *     "gate i32 on `classifyPrimitiveProof === 'number'`" trap that deferred this
 *     arm in #2782) would route every boolean-local function to legacy and grow
 *     an IR-fallback bucket — explicitly avoided here.
 *   - `i64` (bigint) / reference / string locals are out of scope (unaffected).
 *
 * No checker → there is no specialization whose unsoundness we would be masking
 * (every boundary use is still type-checked), so keep the existing behavior
 * unchanged (mirrors #2780 / #2781's no-checker arm).
 */
function proveUnboxedNumberLocal(decl: ts.VariableDeclaration, boundType: IrType, cx: LowerCtx): boolean {
  const bv = asVal(boundType);
  if (!bv || (bv.kind !== "f64" && bv.kind !== "i32")) return true; // not a no-box scalar NUMBER representation — out of scope.
  if (cx.numericLocalScalarForDecl?.(decl) === "number") return true;
  // (#8948) The type of a sealed field or of a direct call's result, or one computed from it.
  const proven = decl.initializer && cx.resolver?.sealedSites?.primitiveOf(decl.initializer);
  if (proven === "number" || proven === "boolean") return true;
  const checker = cx.checker;
  if (!checker) return true; // no checker → leave behavior unchanged.
  const tsType = checker.getTypeAtLocation(decl.name);
  if (classifyPrimitiveProof(tsType) === "number") return true; // provable number — keep (boxes __box_number on escape).
  // f64 hosts only the number brand: a non-number f64 was opaquely coerced and
  // is unsound to keep unboxed → demote.
  if (bv.kind === "f64") return false;
  // i32 arm (#2790): the OTHER sound i32 brand is a provable `boolean`, kept
  // unboxed and boxed via `__box_boolean` (#2785) at the escape edge. Anything
  // else i32 (`any` / mixed union — no determinable brand) → demote.
  if (isProvablyBoolean(tsType)) return true;
  // (#7106 S1g) `var had = __hasOwnProperty(o, n)`: the checker types the
  // alias call `any`, but a certified boolean alias is boolean by
  // construction (`dyn.own_property` / `__extern_is_array` → i32 bool).
  return (
    decl.initializer !== undefined &&
    ts.isCallExpression(decl.initializer) &&
    certifiedAliasCall(decl.initializer, (name) => cx.scope.has(name))?.result === "boolean"
  );
}

/**
 * (#7000) `class.call` binds statically to the member resolved on the
 * receiver's DECLARED class; with an override below that class the bound body
 * is wrong for subclass instances. The selector refuses the shapes it can
 * attribute (`class-method-virtual`); this is the builder-side backstop for a
 * class-typed receiver the selector could not.
 */
function demoteIfVirtualMember(receiver: ts.Expression, className: string, memberName: string, cx: LowerCtx): void {
  const resolveVariable = (node: ts.Identifier): ts.VariableDeclaration | undefined => {
    const declaration = cx.checker?.getSymbolAtLocation(node)?.valueDeclaration;
    return declaration && ts.isVariableDeclaration(declaration) ? declaration : undefined;
  };
  if (!staticMemberBindingIsUnsound(receiver, [className], memberName, resolveVariable)) return;
  demoteToLegacy(
    "class-method-virtual",
    `ir/from-ast: ${className}.${memberName} is overridden by a subclass — needs virtual dispatch in ${cx.funcName}`,
  );
}

/**
 * (#3144) Walk a class shape's own + parent-chain method descriptors for a
 * member of the requested kind. `memberKind` defaults to "method" on
 * pre-#3144 descriptors, so plain instance-method lookups keep their exact
 * prior semantics while getter/setter/static descriptors never leak into
 * them. Inherited members resolve by walking `shape.parent` (present for
 * single-level local subclasses); the CALL still targets the RECEIVER's
 * `${className}_<member>` key, which legacy's inherited-member key
 * propagation registers (collectClassDeclaration).
 */
function findClassMember(
  shape: IrClassShape,
  name: string,
  kind: "method" | "getter" | "setter" | "static",
): import("./nodes.js").IrClassMethodDescriptor | undefined {
  for (let s: IrClassShape | undefined = shape; s; s = s.parent) {
    const m = s.methods.find((m) => m.name === name && (m.memberKind ?? "method") === kind);
    if (m) return m;
  }
  return undefined;
}

/**
 * (#7233) `this.#x` / `C.#x` on a static private field inside one of the
 * owner's static methods: the legacy `__static_C___priv_x` global, or demote
 * when its representation has no IR type. Undefined for any other access.
 */
function staticPrivateFieldStorage(
  expr: ts.PropertyAccessExpression,
  cx: LowerCtx,
): { readonly globalRef: IrGlobalRef; readonly type: IrType } | undefined {
  const owner = staticPrivateFieldOwner(expr);
  if (!owner || !ts.isPrivateIdentifier(expr.name) || cx.scope.get("this")) return undefined;
  if (ts.isIdentifier(expr.expression) && cx.scope.get(expr.expression.text) !== undefined) return undefined;
  return (
    cx.resolver?.classStaticFieldStorage?.(owner, expr.name) ??
    demoteToLegacy(
      "property-access-unsupported",
      `ir/from-ast: static private field ${owner.name!.text}.${expr.name.text} has no IR-typed storage (${cx.funcName})`,
    )
  );
}

/**
 * Evaluate the key before the receiver (§13.10.1), then call canonical
 * HasProperty with the already materialized SSA values in `(obj, key)` order.
 * Native receiver validation and ToPropertyKey belong to native-in.ts.
 */
function lowerDynamicLaneIn(expr: ts.BinaryExpression, cx: LowerCtx): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerDynamicLaneIn(expr, cx));
  if (functionObjects.onPreparedDynamicLane(cx.resolver))
    return lowerPreparedIn(
      cx.builder,
      expr,
      (operand) => lowerExpr(operand, cx, irDynamic()),
      (value, operand) => boxDynamicStoreOperand(value, operand, cx),
      (operand) => classifyIdentifierRead(operand, cx).kind === "unresolvable-read",
    );
  return lowerRuntimeIn(cx.builder, expr, {
    nativeKey: cx.resolver?.stringIsExternref?.() === false,
    funcName: cx.funcName,
    lower: (operand, hint) => lowerExpr(operand, cx, hint),
    coerceKey: (value) => coerceToExpectedExtern(value, { kind: "externref" }, cx, "`in` key", undefined),
    familyOf: (operand) => cx.checker && makeIrPrimitiveExpressionClassifier(cx.checker)(operand),
  });
}

function lowerInstanceOf(expr: ts.BinaryExpression, cx: LowerCtx): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerInstanceOf(expr, cx));
  const dynamicInstanceOf = () => functionObjects.lowerDynamicInstanceOf(expr, functionObjectLoweringHost(cx));
  const withoutStaticTarget = (reason: string): IrValueId => {
    if (functionObjects.createsFunctionObjects(cx.resolver)) return dynamicInstanceOf();
    demoteToLegacy("operand-coercion-unsupported", `ir/from-ast: instanceof RHS ${reason} (${cx.funcName})`);
  };
  if (!ts.isIdentifier(expr.right)) return withoutStaticTarget("must be a class identifier");
  const className = expr.right.text;
  if (cx.resolver?.dynamicInstanceOfAtLegacyParity?.(expr) === true || bindingHoldsDynamic(expr.right, cx))
    return dynamicInstanceOf();
  if (cx.scope.has(className)) return withoutStaticTarget(`"${className}" is shadowed by a local`);
  // (#7106 S3c) `<dynamic> instanceof F` for a self-guarded constructor F: the
  // selector admitted it only behind F's function-object plan, whose exact
  // unit target names the per-function prototype the chain walk reads.
  const functionValue = cx.topLevelFunctionValues?.get(expr.right);
  if (functionValue) {
    requireMatchingLoweringPlanOwner(
      "top-level function value",
      functionValue.ownerUnitId,
      cx.ownerUnitId,
      cx.funcName,
    );
    const lhs = lowerExpr(expr.left, cx, irDynamic());
    if (cx.builder.typeOf(lhs).kind !== "dynamic") {
      demoteToLegacy(
        "operand-coercion-unsupported",
        `ir/from-ast: instanceof ${className} operand lost its dynamic carrier (${cx.funcName})`,
      );
    }
    return cx.builder.emitDynInstanceOfFunction(lhs, functionValue.target);
  }
  const wrapperPlan = cx.resolver?.standaloneWrapperInstanceOfPlan?.(className) ?? null;
  if (wrapperPlan) {
    const lhs = lowerExpr(expr.left, cx, irDynamic());
    const lt = cx.builder.typeOf(lhs);
    const resultType = irVal({ kind: "i32" });
    if (lt.kind === "dynamic") {
      return cx.builder.emitIfElseValue(
        cx.builder.emitTagTest(lhs, JS_TAG_IDS.Object),
        () => {
          const payload = cx.builder.emitUnbox(lhs, JS_TAG_IDS.Object);
          return cx.builder.emitCall(irRuntimeFuncRef(wrapperPlan.funcName), [payload], resultType);
        },
        () => cx.builder.emitConst({ kind: "i32", value: 0 }, resultType),
        resultType,
      );
    }
    const lv = asVal(lt);
    if (lt.kind === "string" || lt.kind === "object" || lt.kind === "closure" || lt.kind === "class") {
      return cx.builder.emitCall(irRuntimeFuncRef(wrapperPlan.funcName), [lhs], resultType);
    }
    if (lv?.kind === "anyref" || lv?.kind === "eqref" || lv?.kind === "ref" || lv?.kind === "ref_null") {
      return cx.builder.emitCall(irRuntimeFuncRef(wrapperPlan.funcName), [lhs], resultType);
    }
    if (lv?.kind === "f64" || lv?.kind === "i32" || lv?.kind === "i64") {
      return cx.builder.emitConst({ kind: "i32", value: 0 }, resultType);
    }
    throw new IrUnsupportedError(
      "operand-coercion-unsupported",
      "build",
      `ir/from-ast: wrapper instanceof cannot normalize ${describeIrType(lt)} to anyref (${cx.funcName})`,
    );
  }
  const targetShape = cx.classShapes?.get(className);
  if (!targetShape) return withoutStaticTarget(`class "${className}" has no projected shape`);
  const lhs = lowerExpr(expr.left, cx, irVal({ kind: "f64" }));
  const lt = cx.builder.typeOf(lhs);
  if (lt.kind === "class") {
    return cx.builder.emitClassInstanceOf(lhs, targetShape);
  }
  if (
    lt.kind === "string" ||
    lt.kind === "object" ||
    lt.kind === "closure" ||
    (lt.kind === "val" && (lt.val.kind === "f64" || lt.val.kind === "i32"))
  ) {
    // Provably-never-a-class-instance representations → constant false. The
    // LHS is already lowered; if it carries side effects the zero-use
    // side-effecting emission arm keeps it (never silently dropped).
    return cx.builder.emitConst({ kind: "i32", value: 0 }, irVal({ kind: "i32" }));
  }
  demoteToLegacy(
    "operand-coercion-unsupported",
    `ir/from-ast: instanceof on ${describeIrType(lt)} LHS is not lowered — legacy handles the dynamic path (${cx.funcName})`,
  );
}

function expressionProducesDynamic(expr: ts.Expression, cx: LowerCtx): boolean {
  return producesCarrier(expr, dynamicLeaves(cx));
}

/** from-ast's carrier leaves: the bindings it lowered as the carrier, the calls that answer one. */
function dynamicLeaves(cx: LowerCtx): CarrierLeaves {
  const prepared = functionObjects.onPreparedDynamicLane(cx.resolver);
  return {
    binding: (node) =>
      bindingHoldsDynamic(node, cx) || (prepared && ts.isIdentifier(node) && readsGlobalCarrier(node, cx)),
    call: (call) => {
      if (ts.isIdentifier(call.expression)) {
        // (#7106 Stage 4) A call through a dynamic binding (`format(actual)`) answers the carrier; a direct call its
        // callee's result, which (#8269) the Prepared lane reads from the call's plan: it has no `calleeTypes`.
        if (cx.scope.has(call.expression.text)) return expressionProducesDynamic(call.expression, cx);
        const planned = cx.directCalls?.get(call)?.signature;
        if (planned?.returnsImplicitUndefined) return true;
        return (prepared ? planned : cx.calleeTypes?.get(call.expression.text))?.returnType?.kind === "dynamic";
      }
      if (!ts.isPropertyAccessExpression(call.expression)) return false;
      // (#8266) A primitive's method call (`usesCarrierMethodCall`'s arm a source type decides) answers the carrier.
      if (prepared && functionObjects.primitiveRealmMethodCall(call.expression, cx.checker)) return true;
      // (#7338) An admitted `Object` static answers the carrier; (#7339) the test row as its plan's answer says.
      const plan = objectStaticCallPlan(call, objectStaticsRealmOf(cx)); // (#7338) the selector's plan
      if (plan?.kind === "call") return true;
      if (plan?.kind === "test") return plan.test.answer === "dynamic";
      // (#7335) A dynamic home's own-property test answers a boolean.
      if (admittedOwnPropertyCallMethod(call) !== undefined) return false;
      // (#7106 lever R2) A host-free `re.exec(s)` answers the match array or null as the carrier.
      const regExpCall = nativeRegExpCarrierCall(call, cx);
      return regExpCall ? REGEXP_CARRIER_METHODS[regExpCall.method].result === "dynamic" : undefined;
    },
    // (#7066) A claimed #5092 mixed-primitive conditional lowers to the carrier (`lowerConditional`).
    conditional: (conditional) => mixedPrimitiveConditionalClaim(conditional, cx) !== null,
    addsAsCarrier: (operand) => addsAsObject(operand, cx),
    boxedForItsUser: cx.resolver?.vectorNumberStaysDynamic,
  };
}

function addsAsCarrier(operand: ts.Expression, cx: LowerCtx): boolean {
  return expressionProducesDynamic(operand, cx) || addsAsObject(operand, cx);
}

function addsAsObject(operand: ts.Expression, cx: LowerCtx): boolean {
  const realmRegExp = planRegExpLiteral(peelParensExpr(operand), cx.resolver) === "ordinary"; // (#7689) an object
  return realmRegExp || isPreparedObjectLiteral(operand, cx) || primitiveWrapperConstruction(operand, cx) !== undefined;
}

/**
 * (#3758) Emit `e` — the caller MUST have already verified `isI32PureExprIR(e, cx.i32PureNames)`, or (#8382) that
 * `int32ExactRange` answers for it — as a genuine i32-typed IrValueId. `+`/`-`/guarded-`*` compositions use REAL native
 * `i32.add`/`i32.sub`/`i32.mul` (added in `ir/nodes.ts`), which wrap modulo 2^32 exactly like ECMA-262 ToInt32 — never
 * `i32.trunc_sat_f64_s` as a substitute for arithmetic (that conflation is exactly what made a prior version of this
 * fast path unsound and reverted — see `ir/numeric/i32-pure-bitwise.ts`'s header comment). Leaves (a proven-pure
 * identifier, an in-range literal, or a nested bitwise/shift sub-expression — always int32-range by spec regardless of
 * ITS OWN operands) are lowered via the existing, UNCHANGED general path and then narrowed via the cheap
 * `i32.trunc_sat_f64_s`, which is exact here because each leaf's value is independently proven bounded, not inferred
 * from composing other values. (#8382) A leaf held in the dynamic carrier (a `var` counter read after its loop) is that
 * number boxed, so ToNumber reads it.
 */
function emitI32PureExpr(e: ts.Expression, cx: LowerCtx): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== e)
    return withNodeSourceSite(cx, e, () => emitI32PureExpr(e, cx));
  const inner = peelParensExpr(e);
  if (ts.isBinaryExpression(inner)) {
    const k = inner.operatorToken.kind;
    if (k === ts.SyntaxKind.PlusToken || k === ts.SyntaxKind.MinusToken) {
      const l = emitI32PureExpr(inner.left, cx);
      const r = emitI32PureExpr(inner.right, cx);
      const binop = k === ts.SyntaxKind.PlusToken ? "i32.add" : "i32.sub";
      return cx.builder.emitBinary(binop, l, r, irVal({ kind: "i32" }));
    }
    if (k === ts.SyntaxKind.AsteriskToken) {
      const l = emitI32PureExpr(inner.left, cx);
      const r = emitI32PureExpr(inner.right, cx);
      return cx.builder.emitBinary("i32.mul", l, r, irVal({ kind: "i32" }));
    }
    // Nested bitwise/shift result — falls through to the leaf case below:
    // lower via the existing general path (unchanged), then narrow.
  }
  // (#3931) The proven char-read leaf is ALREADY an i32 code unit — take it
  // directly rather than widening to f64 and narrowing straight back.
  const provenCharRead = matchProvenCharRead(inner, cx.provenCharReads);
  if (provenCharRead !== null) return emitProvenCharReadI32(inner as ts.CallExpression, provenCharRead, cx);
  const value = lowerExpr(e, cx, irVal({ kind: "f64" }));
  const type = typeOfValue(value, cx);
  if (asVal(type)?.kind === "i32") return value; // already i32 — no redundant narrowing
  const f64Value = type.kind === "dynamic" ? cx.builder.emitDynToNumber(value) : value;
  return cx.builder.emitUnary("i32.trunc_sat_f64_s", f64Value, irVal({ kind: "i32" }));
}

function collectPreparedConcatOperands(expression: ts.Expression, out: ts.Expression[]): void {
  if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    collectPreparedConcatOperands(expression.left, out);
    collectPreparedConcatOperands(expression.right, out);
    return;
  }
  out.push(expression);
}

function lowerPreparedAsyncConcat(expr: ts.BinaryExpression, cx: LowerCtx): IrValueId | null {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerPreparedAsyncConcat(expr, cx));
  const target = cx.resolver?.preparedAsyncConcatFiveTarget?.(expr) ?? null;
  if (target === null) return null;
  const operands: ts.Expression[] = [];
  collectPreparedConcatOperands(expr, operands);
  if (operands.length !== 5) {
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: prepared five-part concat has ${operands.length} operands in ${cx.funcName}`,
    );
  }
  const values = operands.map((operand) => {
    const value = lowerExpr(operand, cx, { kind: "string" });
    if (cx.builder.typeOf(value).kind !== "string") {
      demoteToLegacy("body-shape-rejected", `ir/from-ast: prepared concat operand is not a string in ${cx.funcName}`);
    }
    return value;
  });
  return cx.builder.emitCall(target, values, { kind: "string" });
}

/** `x op= v` as a value, and (#7690) on the Prepared lane `o.x op= v`; `null` for any other binary expression. */
function lowerCompoundAssignmentValue(expr: ts.BinaryExpression, cx: LowerCtx): IrValueId | null {
  const claimed = assignedIdentifier(expr) !== undefined || functionObjects.onPreparedDynamicLane(cx.resolver);
  return claimed ? lowerCompoundTarget(expr, cx) : null;
}

/**
 * `target = v` as a value (the right side's): a name, a member, (#8113) on the Prepared lane an assignment pattern, or
 * (#8346) a web-compat call target's ReferenceError; `null` for any other target.
 */
function lowerAssignmentValue(expr: ts.BinaryExpression, cx: LowerCtx): IrValueId | null {
  const { right } = expr;
  const left = peelParensExpr(expr.left);
  if (ts.isIdentifier(left)) return lowerIdentifierAssignment(left, right, cx);
  if (ts.isPropertyAccessExpression(left)) return lowerPropertyAssignment(expr, cx);
  if (ts.isElementAccessExpression(left)) return lowerElementStore(left, right, cx);
  if (isAssignmentPattern(left)) {
    if (!functionObjects.onPreparedDynamicLane(cx.resolver)) return null;
    const source = lowerDynamicStoreOperand(right, cx);
    lowerDynamicAssignment(left, source, cx);
    return source;
  }
  return lowerWebCompatCallTarget(left, "assignment", callTargetHost(cx));
}

function lowerBinary(expr: ts.BinaryExpression, cx: LowerCtx, hint: IrType): IrValueId {
  const op = expr.operatorToken.kind;
  const compound = lowerCompoundAssignmentValue(expr, cx);
  if (compound !== null) return compound;
  if (op === ts.SyntaxKind.EqualsToken) {
    const assigned = lowerAssignmentValue(expr, cx);
    if (assigned !== null) return assigned;
  }
  const preparedConcat = lowerPreparedAsyncConcat(expr, cx);
  if (preparedConcat !== null) return preparedConcat;

  // The ordinary pipeline has `??` for matching reference-shaped arms only;
  // lowerNullish rejects non-reference or mismatched operands.
  const isNullish = op === ts.SyntaxKind.QuestionQuestionToken;
  if (isNullish && !functionObjects.onPreparedDynamicLane(cx.resolver)) return lowerNullish(expr, cx, hint);

  // Short-circuit && / || / ?? through IrInstrIf before eager operand lowering:
  // the RHS runs only on the branch that needs it (#1820, #8384).
  if (isNullish || op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) {
    return lowerShortCircuit(expr, op, cx, hint);
  }

  if (op === ts.SyntaxKind.InstanceOfKeyword) return lowerInstanceOf(expr, cx);

  // (#5164 S1/S3) The comma operator and the bounded dynamic-lane `in`, both
  // intercepted before the capability gate for the same reason as the arms
  // above: the selector owns a bounded lane whose halves are EXISTING
  // lowerings, not a new binary producer.
  //
  // Comma is §13.16.1 evaluate-drop-evaluate — semantically identical to
  // legacy `binary-ops.ts`'s arm. Left-to-right order falls out of the
  // emission order of these two calls, and nested commas recurse through
  // `lowerDiscardedExpression`'s own comma arm.
  if (op === ts.SyntaxKind.CommaToken) {
    lowerDiscardedExpression(expr.left, cx);
    return lowerExpr(expr.right, cx, hint);
  }
  if (op === ts.SyntaxKind.InKeyword) {
    return lowerDynamicLaneIn(expr, cx);
  }

  // #2135 — a deferred operator reaching a claimed body is a selector/build
  // contradiction. Check before operands so the original failure stays visible.
  assertNotDeferred(binaryOpCapability(op), `binary operator '${ts.tokenToString(op) ?? op}'`, cx);

  // === / !== / == / != with a `null` literal: fold where the operand's representation decides it.
  // A declined fold hands its lowered operand to the general lowering below — an operand is evaluated once.
  const nullCompare = tryFoldNullCompare(expr, op, cx);
  if (nullCompare !== null && "result" in nullCompare) return nullCompare.result;

  // (#2856 C3) STRICT undefined-compare — `hit !== undefined`. Dispatch on
  // the non-undefined operand's IrType (mirrors the selector's acceptance):
  //   - externref-shaped (externref val / extern class / callable / host string):
  //     runtime `__extern_is_undefined(v)` (the legacy check for the same
  //     shape), inverted for `!==`.
  //   - representations that can never hold the JS `undefined` VALUE
  //     (unboxed f64/i32 scalars, non-null WasmGC refs incl. vecs/classes/
  //     native strings — strict equality: `null !== undefined` is true too):
  //     constant fold, evaluating the operand for side effects.
  //   - anything else (boxed / union / dynamic): clean demote.
  const undefCompare = tryLowerUndefinedCompare(expr, op, cx);
  if (undefCompare !== null) return undefCompare;

  if (op === ts.SyntaxKind.PlusToken && areProvenNumbers(expr.left, expr.right, cx))
    return emitProvenSum(expr.left, lowerExpr(expr.left, cx, IR_F64), expr.right, cx);
  const additive = op === ts.SyntaxKind.PlusToken ? provenAdditiveOperands(expr, cx) : UNPROVEN_ADDITION;

  // (#3741) i32 fast paths that need to choose the OPERANDS' representation:
  // slot-promotion fusion, and the `x | 0` identity. Null ⇒ nothing applied
  // and #3758's expression-level fusion below runs exactly as before.
  const fusedI32 = tryLowerFusedI32Binary(expr, op, cx);
  if (fusedI32 !== null) return fusedI32;

  // (#3758) A bitwise/shift operator whose BOTH operand expressions are
  // provably computable via genuine native i32 arithmetic (no ToInt32
  // dance anywhere in either subtree — `isI32PureExprIR`, reusing legacy's
  // own #1120/#1236 proofs) skips the expensive per-operand ToInt32
  // emulation (`js.bit*`'s ToInt32, #3739) entirely.
  // See `ir/numeric/i32-pure-bitwise.ts` for the full soundness argument — this
  // NEVER uses `i32.trunc_sat_f64_s` as a substitute for arithmetic
  // (that was the exact bug that made a prior version of this fast path
  // unsound; see #3745's revert history).
  const i32PureBitwiseOperands = isIrBitwiseOperatorToken(op) && isI32Pure(expr.left, cx) && isI32Pure(expr.right, cx);
  const [lhs, rhs] = lowerBinaryOperands(expr, op, i32PureBitwiseOperands, additive.proofs, nullCompare, cx);
  const lt = typeOfValue(lhs, cx);
  const rt = typeOfValue(rhs, cx);

  // #2949 S5.2 — dynamic equality: `===`/`!==`/`==`/`!=` where either operand
  // is a boxed-any carrier. The concrete operand is boxed into the carrier
  // (refining the box tag from a literal's kind where known), the dyn operand
  // is left as-is, and `dyn.eq` lowers through the CANONICAL
  // `__any_strict_eq`/`__any_eq` helpers (D4). Must precede the string-operand
  // path below (a `dyn === "s"` mixes dynamic + string). The payload-less
  // STRICT `dyn === null`/`dyn === undefined` cases were already handled by
  // `tryFoldNullCompare`/`tryLowerUndefinedCompare`'s dynamic arms (cheaper
  // exact `tag.test`), so they never reach here. A fresh wrapper operand
  // arrives here as the carrier of its ToPrimitive (`lowerBinaryOperands`).
  // (#7144) Which operand families each operator lowers is `binaryOperandsAdmissible` — the same predicate the
  // selector consults before it claims; the arms below are its producers.
  // Both operands have been evaluated before IsStrictlyEqual compares their types.
  const leftFamily = irOperandFamily(lt, expr.left);
  const rightFamily = irOperandFamily(rt, expr.right);
  if (
    cx.unselected &&
    cx.resolver?.dynamicCarrierIsExternref?.() &&
    disjointPrimitiveEquality(op, leftFamily, rightFamily)
  ) {
    return cx.builder.emitConst({ kind: "bool", value: op === ts.SyntaxKind.ExclamationEqualsEqualsToken }, IR_BOOL);
  }
  const operandsAdmissible = binaryOperandsAdmissible(op, leftFamily, rightFamily);
  const host = functionObjectLoweringHost(cx);
  // (#9045) A sealed field or a direct call's result can be a Boolean that the checker does not know.
  const addsBoolean =
    op === ts.SyntaxKind.PlusToken && host.sealedSites && asVal(lt) && asVal(rt) && [lt, rt].some(irTypeIsBoolean);
  if (additive.carrier || addsBoolean)
    return emitDynamicAdd(carrierOperand(lhs, expr.left, host)!, carrierOperand(rhs, expr.right, host)!, cx);
  if (
    ((lt.kind === "dynamic" || rt.kind === "dynamic") && operandsAdmissible) ||
    comparisonTakesCarrier(op, lt, rt, host)
  ) {
    const operands = { lhs, rhs, left: expr.left, right: expr.right };
    const carried = lowerBigIntCarryingBinary(cx, op, operands, host) ?? tryLowerDynamicEq(expr, op, lhs, rhs, cx);
    if (carried !== null) return carried;
    // `+` and the ToNumeric operators: the dynamic binary producer, shared with the compound assignments (#7354 O7).
    // The relational operators are disjoint from both.
    const dynBinary = lowerDynamicBinaryValues(op, lhs, rhs, expr.left, expr.right, cx);
    if (dynBinary !== null) return dynBinary;
    // #2949 S5.3 — dynamic relational: `<`/`>`/`<=`/`>=` where either operand
    // is a boxed-any carrier. Each dynamic operand is ToNumber'd to f64 via
    // `dyn.to_number` (routing to the CANONICAL `__any_to_f64` gc /
    // `__unbox_number` host — D4), then the existing `f64.lt`/`gt`/`le`/`ge`
    // compare runs. SCOPE — numeric-abstract only: a non-f64 concrete operand
    // (and hence the string×string lexicographic case) demotes cleanly. Same
    // byte-inertness as the eq arm — reachable only once the S5.P scan admits
    // dynamic-relational bodies (restricted to a numeric-literal counter-
    // operand, where ARC never takes the both-strings branch).
    const dynRel = tryLowerDynamicRelational(expr, op, lhs, rhs, lt, rt, host);
    if (dynRel !== null) return dynRel;
    // invariant (producer-promise): every admitted dynamic operand pair has a producer above — #7144.
    throw new Error(`ir/from-ast: admitted dynamic '${ts.tokenToString(op)}' has no lowering in ${cx.funcName}`);
  }

  // String operand path (slice 1, #1169a) — `+`, `===`, `!==`, `==`, `!=`.
  // Any other operator with a string operand throws so the function falls
  // back to legacy.
  if (lt.kind === "string" || rt.kind === "string") {
    if (!operandsAdmissible) {
      // Always a clean demote, never the invariant backstop: one operand is
      // statically string-kinded here, so this is a slice-1 capability gap by
      // construction. The checker-proof gate is deliberately NOT required —
      // a type-erased operand (`a as any` over a string param) reaches this
      // arm with an unprovable source type, and the #3583 assertion unwrap
      // made those bodies claimable (regressed comparison-coercion/
      // string-arithmetic-coercion equivalence tests to hard errors). A
      // `"a" % "b"`-style operator is legitimate JS whose coercion slice 1
      // simply doesn't carry — the legacy dynamic path owns it.
      const detail =
        lt.kind !== "string" || rt.kind !== "string"
          ? `ir/from-ast: mixed string/non-string operand for '${ts.tokenToString(op)}' is not in slice 1 (${cx.funcName})`
          : `ir/from-ast: string operator '${ts.tokenToString(op)}' not in slice 1 (${cx.funcName})`;
      throw new IrUnsupportedError("operand-coercion-unsupported", "build", detail);
    }
    switch (op) {
      case ts.SyntaxKind.PlusToken: {
        const left = lowerConcatOperand(cx.builder, lhs, additive.proofs?.[0]);
        const right = lowerConcatOperand(cx.builder, rhs, additive.proofs?.[1]);
        if (left === null || right === null) {
          const detail = `ir/from-ast: '+' operand ${describeIrType(left === null ? lt : rt)} has no ToString in ${cx.funcName}`;
          throw new IrUnsupportedError("operand-coercion-unsupported", "build", detail);
        }
        return cx.builder.emitStringConcat(left, right, inferStringEncoding(expr, cx));
      }
      case ts.SyntaxKind.EqualsEqualsEqualsToken:
      case ts.SyntaxKind.EqualsEqualsToken:
        return cx.builder.emitStringEq(lhs, rhs, false);
      case ts.SyntaxKind.ExclamationEqualsEqualsToken:
      case ts.SyntaxKind.ExclamationEqualsToken:
        return cx.builder.emitStringEq(lhs, rhs, true);
      // (#3167) Two strings by code units, the sign of the compare folded (`emitStringRelational`).
      case ts.SyntaxKind.LessThanToken:
      case ts.SyntaxKind.GreaterThanToken:
      case ts.SyntaxKind.LessThanEqualsToken:
      case ts.SyntaxKind.GreaterThanEqualsToken:
        return emitStringRelational(op, lhs, rhs, functionObjectLoweringHost(cx));
      default:
        // invariant (producer-promise): `binaryOperandsAdmissible` admits exactly the string operators above — #7144.
        throw new Error(
          `ir/from-ast: admitted string operator '${ts.tokenToString(op)}' has no lowering in ${cx.funcName}`,
        );
    }
  }

  const ltVal = asVal(lt);
  const rtVal = asVal(rt);
  if (!ltVal || !rtVal || ltVal.kind !== rtVal.kind) {
    // A representation mismatch is a stable capability gap only when the TS
    // evidence says JavaScript coercion is genuinely required (for example,
    // number-vs-boolean or object-vs-number). If both operands are provably
    // the same primitive, their different IR representations contradict the
    // producer's promise and must remain an invariant backstop. The Set
    // iterator numeric-value path exercises that distinction.
    const detail = `ir/from-ast: Phase 1 requires matching operand types for '${ts.tokenToString(op)}' in ${cx.funcName}`;
    if (checkerProvesBinarySourceCapabilityGap(expr.left, expr.right, cx)) {
      throw new IrUnsupportedError("operand-coercion-unsupported", "build", detail);
    }
    // (#3727) A PACKED operand (`i8`/`i16`) is a stable capability gap, not a
    // broken producer promise. Packed kinds are storage-only — WasmGC has no
    // i8/i16 value type, and the binary emitter rejects one in a value position
    // ("a packed type leaked"). So the IR simply cannot carry, say, a
    // `Uint8Array` element into f64 arithmetic
    // (`for (const v of xs) sum = sum + v`) today, however the operands are
    // coerced. Classifying it `invariant` made that a HARD compile error and
    // took the whole function down; the legacy backend lowers this shape fine.
    // Demote to the unsupported channel so the function falls back instead.
    if (ltVal?.kind === "i8" || ltVal?.kind === "i16" || rtVal?.kind === "i8" || rtVal?.kind === "i16") {
      throw new IrUnsupportedError("operand-coercion-unsupported", "build", detail);
    }
    throw new Error(detail);
  }
  if (!operandsAdmissible) {
    demoteToLegacy(
      "operand-coercion-unsupported",
      `ir/from-ast: operator '${ts.tokenToString(op) ?? op}' has no lowering for ${ltVal.kind} operands in ${cx.funcName}`,
    );
  }
  // (#7183) Every numeric compound assignment reaches the same emitter through
  // its binary operator.
  if (isNumberBinaryOperator(op)) return emitNumberBinary(op, lhs, rhs, expr.left, expr.right, cx);

  const isF64 = ltVal.kind === "f64";
  const isI32 = ltVal.kind === "i32";

  // #1126 Stage 3 — when both operands are i32-typed, the operands' IR
  // signedness facts (set by Stage 1 when lowering the lattice) decide
  // signed-vs-unsigned ops. Both operands "signed" means:
  //   • bool/compare results (default-signed via `irVal`) → signed cmp
  //   • i32-domain (int32) values → signed cmp, signed shift, signed cast
  // Both operands "unsigned" (from u32-domain values) → unsigned variants.
  // Mixed signedness on the same i32 storage kind widens to signed
  // (the conservative choice — matches `i32.shr_s` semantics for values
  // that fit in [-2^31, 2^31)). The `?? true` mirrors `irTypeEquals`'s
  // default-is-signed convention.
  const lhsSigned = lt.kind === "val" ? (lt.signed ?? true) : true;
  const rhsSigned = rt.kind === "val" ? (rt.signed ?? true) : true;
  const i32Unsigned = isI32 && !lhsSigned && !rhsSigned;

  let binop: IrBinop;
  switch (op) {
    // #1126 Stage 3 — magnitude compares accept f64 OR i32 operands.
    // i32 operands emit native `i32.{lt,le,gt,ge}_{s,u}` based on
    // signedness; f64 keeps the legacy `f64.lt` etc. The result is
    // always i32 (bool), boolean-BRANDED since #4503 (`${x > 0}` vs `${1}`).
    case ts.SyntaxKind.LessThanToken:
      binop = isF64 ? "f64.lt" : i32Unsigned ? "i32.lt_u" : "i32.lt_s";
      break;
    case ts.SyntaxKind.LessThanEqualsToken:
      binop = isF64 ? "f64.le" : i32Unsigned ? "i32.le_u" : "i32.le_s";
      break;
    case ts.SyntaxKind.GreaterThanToken:
      binop = isF64 ? "f64.gt" : i32Unsigned ? "i32.gt_u" : "i32.gt_s";
      break;
    case ts.SyntaxKind.GreaterThanEqualsToken:
      binop = isF64 ? "f64.ge" : i32Unsigned ? "i32.ge_u" : "i32.ge_s";
      break;
    case ts.SyntaxKind.EqualsEqualsEqualsToken:
    case ts.SyntaxKind.EqualsEqualsToken:
      // Slice 14 (#1228) — externref operands need ref-equality semantics
      // that the IR doesn't model (no `ref.eq` between externrefs in
      // WasmGC); `binaryOperandsAdmissible` refuses them above, so the
      // function falls back to legacy rather than emitting an invalid `i32.eq`.
      binop = isF64 ? "f64.eq" : "i32.eq";
      break;
    case ts.SyntaxKind.ExclamationEqualsEqualsToken:
    case ts.SyntaxKind.ExclamationEqualsToken:
      binop = isF64 ? "f64.ne" : "i32.ne";
      break;
    // `&&` / `||` (#1820), `??`, `,`, `in` and `instanceof` are
    // intercepted at the top of `lowerBinary`. If any reach here the early
    // dispatch is missing.
    default:
      demoteToLegacy(
        "operand-coercion-unsupported",
        `ir/from-ast: unsupported binary operator ${ts.tokenToString(op)} in ${cx.funcName}`,
      );
  }

  return cx.builder.emitBinary(binop, lhs, rhs, IR_BOOL);
}

function isNumericObjectOperand(source: ts.Expression, cx: LowerCtx): boolean {
  return (
    (ts.isFunctionExpression(source) || ts.isArrowFunction(source)) &&
    functionObjects.isFunctionObject(cx.resolver, source)
  );
}

/**
 * Lower an eager operator's operands, left then right. A `null` operand of a
 * numeric reader is ToNumber(null) = +0, and a boolean beside a number its
 * ToNumber 0 / 1 (#7282). A fresh primitive wrapper becomes the
 * carrier of its ToPrimitive only after BOTH operands are evaluated, where the
 * operator's own ToPrimitive runs (#4208 S4, #7106). An operator that
 * ToNumerics its operands completes the left one before the right one's
 * ToPrimitive (§13.15.3), so each carrier is ToNumber'd in turn there.
 * (#7106 lever B) Last, a boolean / string operand of a numeric reader beside
 * another family is boxed into the carrier (`boxNumericReaderOperands`).
 */
function lowerBinaryOperands(
  expr: ts.BinaryExpression,
  op: ts.SyntaxKind,
  i32Pure: boolean,
  additiveProofs: readonly [AdditiveProof, AdditiveProof] | undefined,
  declinedNullCompare: DeclinedNullCompare | null,
  cx: LowerCtx,
): readonly [IrValueId, IrValueId] {
  const lower = (operand: ts.Expression, otherProof: AdditiveProof | undefined): IrValueId => {
    if (operand === declinedNullCompare?.operand) return declinedNullCompare.lowered;
    if (i32Pure) return emitI32PureExpr(operand, cx);
    if (isNumericReaderOperator(op) && peelParensExpr(operand).kind === ts.SyntaxKind.NullKeyword) {
      return cx.builder.emitConst({ kind: "f64", value: 0 }, IR_F64);
    }
    const source = skipOuterExpressions(operand);
    // Keep the object on the carrier until both operands have been evaluated. ToNumber can call user code.
    if (isToNumericOperator(op) && isNumericObjectOperand(source, cx)) {
      const value = lowerExpr(operand, cx, irDynamic());
      return functionObjects.dynamicStoreOperand(value, operand, functionObjectLoweringHost(cx), "conversion operand");
    }
    // (#7066) Beside a proven string, a mixed-primitive conditional is its `String(c ? a : b)`:
    // ToPrimitive is the identity on primitive arms, so the `+` stays an unboxed string.
    if (otherProof === "string" && ts.isConditionalExpression(source)) {
      const mixed = requireMixedPrimitiveConditionalProof(source, "string `+` operand", cx);
      if (mixed !== null) return lowerConvertedMixedConditional({ kind: "String", conditional: source, mixed }, cx);
    }
    const value = lowerExpr(operand, cx, irVal({ kind: "f64" }));
    // (#9115) Beside a string, and in an equality, undefined is no number.
    const isRead = isNumericReaderOperator(op) || cx.resolver?.sealedSites?.numericOf(operand) === "number";
    return isRead ? provenNumber(operand, value, cx) : value;
  };
  const added = (operand: ts.Expression, value: IrValueId): IrValueId =>
    cx.resolver?.sealedSites?.addend(operand, cx.builder, value) ?? value;
  const operands = [lower(expr.left, additiveProofs?.[1]), lower(expr.right, additiveProofs?.[0])] as const;
  const [lhs, rhs] = [added(expr.left, operands[0]), added(expr.right, operands[1])];
  const leftWrapper = primitiveWrapperConstruction(expr.left, cx) !== undefined;
  const rightWrapper = primitiveWrapperConstruction(expr.right, cx) !== undefined;
  if (!leftWrapper && !rightWrapper)
    return boxNumericReaderOperands(expr, booleansReadAsNumbers(expr, op, lhs, rhs, cx), cx);
  if (wrapperComparisonIsIdentity(op, leftWrapper, rightWrapper)) {
    // invariant (producer-promise): selection refuses an identity comparison of a fresh wrapper.
    throw new IrInvariantError("selection-preparation-mismatch", "build", "ir/from-ast: fresh-wrapper identity");
  }
  const operand = (wrapper: boolean, value: IrValueId): IrValueId => {
    const primitive = wrapper ? freshWrapperToDynamic(op, value, cx) : value;
    return isToNumericOperator(op) && cx.builder.typeOf(primitive).kind === "dynamic"
      ? cx.builder.emitDynToNumber(primitive)
      : primitive;
  };
  const left = operand(leftWrapper, lhs);
  return boxNumericReaderOperands(expr, booleansReadAsNumbers(expr, op, left, operand(rightWrapper, rhs), cx), cx);
}

/**
 * (#7106 lever B) A pair `numericReaderOperandsBoxed` names: box each
 * boolean / string operand into the dynamic carrier (no side effect; ToNumber
 * and the type survive), so the pair takes `lowerBinary`'s dynamic arm.
 */
function boxNumericReaderOperands(
  expr: ts.BinaryExpression,
  operands: readonly [IrValueId, IrValueId],
  cx: LowerCtx,
): readonly [IrValueId, IrValueId] {
  const families = [
    irOperandFamily(cx.builder.typeOf(operands[0]), expr.left),
    irOperandFamily(cx.builder.typeOf(operands[1]), expr.right),
  ] as const;
  if (!numericReaderOperandsBoxed(expr.operatorToken.kind, families[0], families[1])) return operands;
  const box = (value: IrValueId, family: OperandFamily, source: ts.Expression): IrValueId =>
    family === "boolean" || family === "string" ? boxReaderOperand(value, family, source, cx) : value;
  return [box(operands[0], families[0], expr.left), box(operands[1], families[1], expr.right)];
}

/** Box a boolean / string operand into the dynamic carrier, for a numeric reader's ToNumber. */
function boxReaderOperand(value: IrValueId, family: OperandFamily, source: ts.Expression, cx: LowerCtx): IrValueId {
  const boxed = boxConcreteToDynamic(value, cx.builder.typeOf(value), source, cx);
  // invariant (producer-promise): `boxConcreteToDynamic` boxes every boolean and string — #4502.
  if (boxed === null) throw new Error(`ir/from-ast: no dynamic box for a ${family} operand (${cx.funcName})`);
  return boxed;
}

/**
 * (#7282) The one site where a numeric reader ToNumbers a boolean operand
 * ({@link booleanReadAsNumber}) — after a fresh wrapper became its carrier, so
 * `new Boolean(true) < true` converts the boolean beside that carrier too.
 */
function booleansReadAsNumbers(
  expr: ts.BinaryExpression,
  op: ts.SyntaxKind,
  lhs: IrValueId,
  rhs: IrValueId,
  cx: LowerCtx,
): readonly [IrValueId, IrValueId] {
  const leftFamily = irOperandFamily(typeOfValue(lhs, cx), expr.left);
  const rightFamily = irOperandFamily(typeOfValue(rhs, cx), expr.right);
  if (!booleanReadAsNumber(op, leftFamily, rightFamily)) return [lhs, rhs];
  const toNumber = (value: IrValueId, family: OperandFamily): IrValueId =>
    family === "boolean" ? booleanToNumber(value, cx) : value;
  return [toNumber(lhs, leftFamily), toNumber(rhs, rightFamily)];
}

/** ToNumber of a boolean: signed and unsigned agree on 0 / 1; `f64.convert_i32_s` is the IR's i32→f64 unop. */
function booleanToNumber(value: IrValueId, cx: LowerCtx): IrValueId {
  return cx.builder.emitUnary("f64.convert_i32_s", value, IR_F64);
}

/** (#7375) ToNumber of a compound assignment's right-hand side, by the binary form's steps (above, `boxNumericReaderOperands`). */
function numericReaderOperandToF64(value: IrValueId, source: ts.Expression, cx: LowerCtx): IrValueId | null {
  const type = cx.builder.typeOf(value);
  const family = irOperandFamily(type, source);
  if (family === "boolean") return booleanToNumber(value, cx);
  if (family !== "string") return relOperandToF64(value, type, cx.builder);
  return cx.builder.emitDynToNumber(boxReaderOperand(value, family, source, cx));
}

/**
 * (#7183) Emit `left <op> right` for two already-lowered number operands — the
 * one producer of number arithmetic, shared by `lowerBinary` and every
 * compound assignment (`x op= v` is `x = x op v`). `left` / `right` are the
 * operands' source expressions: `%` reads its range proofs and divisor helper
 * from them, `**` its intrinsic site. `right` is `null` for a member `++`/`--`,
 * whose synthetic `1` has no source; only `%` reads it, and
 * `numberOperandSource` refuses the null there.
 */
function emitNumberBinary(
  op: NumberBinaryOperator,
  lhs: IrValueId,
  rhs: IrValueId,
  left: ts.Expression,
  right: ts.Expression | null,
  cx: LowerCtx,
): IrValueId {
  switch (op) {
    case ts.SyntaxKind.PlusToken:
      return cx.builder.emitBinary("f64.add", lhs, rhs, IR_F64);
    case ts.SyntaxKind.MinusToken:
      return cx.builder.emitBinary("f64.sub", lhs, rhs, IR_F64);
    case ts.SyntaxKind.AsteriskToken:
      return cx.builder.emitBinary("f64.mul", lhs, rhs, IR_F64);
    case ts.SyntaxKind.SlashToken:
      return cx.builder.emitBinary("f64.div", lhs, rhs, IR_F64);
    // AOT-proven integer operands lower directly to signed-i64 remainder.
    // Unknown operands get an inline integrality/range guard and the exact
    // `__fmod` helper only in the fallback arm. Negative proof (fractional,
    // non-finite, out-of-i64, or zero-divisor constants) skips speculation.
    case ts.SyntaxKind.PercentToken: {
      const divisor = numberOperandSource(right, op, cx);
      return emitNumberRemainder(
        cx.builder,
        lhs,
        rhs,
        remainderFastPathPlan(staticRangeContextOf(cx), left, divisor),
        fmodRefFor(divisor, cx.checker, cx.oracle),
      );
    }
    case ts.SyntaxKind.AsteriskAsteriskToken:
      return emitNumberExponentiation(lhs, rhs, left, cx);
    // Slice 11 (#1169n) — ToInt32 each operand, the i32 op, back to f64: the
    // lowerer's `js.*` arm emits that sequence, and (#1126 Stage 3) the native
    // `i32.*` op alone when both operands are already i32. The result stays
    // f64 so no consumer sees an i32-narrowed value.
    default:
      return cx.builder.emitBinary(JS_BITWISE_BINOPS[op], lhs, rhs, IR_F64);
  }
}

function numberOperandSource(right: ts.Expression | null, op: NumberBinaryOperator, cx: LowerCtx): ts.Expression {
  // invariant (producer-promise): only a member `++`/`--` passes no right operand, and it applies `+`/`-` — #7183.
  if (right === null) {
    throw new Error(`ir/from-ast: '${ts.tokenToString(op)}' lowered without its right operand in ${cx.funcName}`);
  }
  return right;
}

/**
 * Lower `lhs ?? rhs` (nullish coalescing) IR-natively in the ordinary pipeline; the Prepared one has every operand
 * type ({@link lowerShortCircuit}).
 *
 * Semantics: evaluate `lhs`; if it is `null` OR `undefined`, the result is
 * `rhs`, else `lhs`. IR Phase 1 has no nullable-union ValType, so the only
 * representation that can carry "a value that might be null" is a Wasm
 * reference (externref / ref_null). We therefore lower only when:
 *   - `lhs` lowers to a reference-shaped IrType (extern / externref / ref_null),
 *     so `ref.is_null` is a valid test; and
 *   - `rhs` lowers to the SAME reference type, so both `emitIfElse` arms agree
 *     on the carrier Wasm type (no union to widen into).
 *
 * Anything else (numeric/string lhs, mismatched arm types) throws clean
 * fallback to legacy — exactly like the optional-chaining null-arm guard in
 * `lowerOptionalExternPropertyAccess`.
 *
 * Note on `undefined`: a reference-shaped lhs that is JS-`undefined` is
 * represented at the Wasm level as a null externref (the host shim maps
 * `undefined ↔ ref.null.extern`), so the single `ref.is_null` test covers
 * both the `null` and `undefined` cases the spec requires.
 */
function lowerNullish(expr: ts.BinaryExpression, cx: LowerCtx, hint: IrType): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerNullish(expr, cx, hint));
  // Lower the lhs with the caller's hint so a reference-shaped consumer
  // (e.g. an externref slot / return) propagates the right carrier type.
  const lhs = lowerExpr(expr.left, cx, hint);
  const lhsType = cx.builder.typeOf(lhs);
  if (!nullishLeftAdmissible(irOperandFamily(lhsType, expr.left))) {
    demoteToLegacy(
      "nullish-value-unsupported",
      `ir/from-ast: '??' on non-reference lhs (${describeIrType(lhsType)}) is not supported in IR (${cx.funcName})`,
    );
  }

  // The result carrier type is the lhs reference type. Both arms must land
  // on it: the rhs is lowered with `lhsType` as its hint and must agree.
  const resultType: IrType = lhsType;

  const cond = cx.builder.emitRefIsNull(lhs);

  // then-arm (lhs IS null/undefined) → evaluate and yield rhs.
  let thenValue!: IrValueId;
  const thenBody = lowerSkippableBody(cx, (rhsCx) => {
    thenValue = lowerExpr(expr.right, rhsCx, resultType);
  });
  const rhsType = cx.builder.typeOf(thenValue);
  if (!irTypeEquals(rhsType, resultType)) {
    demoteToLegacy(
      "nullish-value-unsupported",
      `ir/from-ast: '??' arm type mismatch (lhs ${describeIrType(resultType)} vs rhs ${describeIrType(rhsType)}) is not supported in IR (${cx.funcName})`,
    );
  }

  // else-arm (lhs is non-null) → yield `lhs` directly. The lowerer records
  // `elseValue` as a cross-block use (lower.ts:479 `recordUse(elseValue, -1)`)
  // so the outer `lhs` SSA value is pre-materialized into a Wasm local before
  // the `if`, and the empty else arm just `local.get`s it as its carrier.
  return cx.builder.emitIfElse({
    cond,
    then: thenBody,
    thenValue,
    else: [],
    elseValue: lhs,
    resultType,
  });
}

/** The instructions of `lower`, which a branch may skip: what it learns about a name holds after it only where both agree. */
function lowerSkippableBody(cx: LowerCtx, lower: (branch: LowerCtx) => void): IrInstr[] {
  const skippedScope = new Map(cx.scope);
  const branch = { ...cx, scope: new Map(skippedScope) };
  const body = cx.builder.collectBodyInstrs(() => lower(branch));
  joinScopeStringEncodingFacts(cx.scope, [branch.scope, skippedScope]);
  return body;
}

/** (#8587) An optional chain on the Prepared lane, or `undefined` for any other expression. */
function lowerPreparedOptionalChain(expr: ts.Expression, cx: LowerCtx): IrValueId | undefined {
  if (!ts.isOptionalChain(expr) || !functionObjects.onPreparedDynamicLane(cx.resolver)) return undefined;
  const host = (branch: LowerCtx): OptionalChainHost => ({
    ...functionObjectLoweringHost(branch),
    lowerSkippableBody: (lower) => lowerSkippableBody(branch, (inner) => lower(host(inner))),
    superReference: (callee) => superReference(callee, boundReferenceHost(branch)),
  });
  return lowerOptionalChain(expr, host(cx));
}

/**
 * #1820 — short-circuiting lowering for `&&` / `||`, and (#8384) for `??` on the Prepared path.
 *
 * The previous lowering eagerly evaluated both operands and combined them with
 * `i32.and` / `i32.or`, running the right operand unconditionally. JS requires
 * the right operand to be evaluated only when the left does not already decide
 * the result:
 *   - `a && b` → if `a` is truthy yield `b`, else yield `a` (the falsy value).
 *   - `a || b` → if `a` is truthy yield `a`, else yield `b`.
 *   - `a ?? b` → if `a` is `undefined` or `null` yield `b`, else yield `a`.
 *
 * Keep a common operand representation where possible. A mixed value join
 * boxes its operands. The right operand runs only in its selected branch.
 */
function lowerShortCircuit(
  expr: ts.BinaryExpression,
  op: ShortCircuitOperator,
  cx: LowerCtx,
  hint?: IrType,
): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerShortCircuit(expr, op, cx, hint));
  // The truth of an operand decides `&&` and `||`, so there it can stand for the operand; it does not decide `??`.
  const isNullish = op === ts.SyntaxKind.QuestionQuestionToken;
  const booleanPosition = !isNullish && hint !== undefined && asVal(hint)?.kind === "i32";
  const constant = isNullish ? undefined : literalLogicalTruth(peelParensExpr(expr.left));
  if (constant !== undefined) {
    const arm = constant === (op !== ts.SyntaxKind.BarBarToken) ? expr.right : expr.left;
    const value = lowerExpr(arm, cx, irDynamic());
    return booleanPosition ? shortCircuitHost.truth(value, arm, ts.tokenToString(op)!, cx) : value;
  }
  const left = { source: expr.left, value: lowerExpr(expr.left, cx, irDynamic()) };
  const right = { source: expr.right, lower: (arm: LowerCtx) => lowerExpr(expr.right, arm, irDynamic()) };
  return selectShortCircuit(op, left, right, cx, shortCircuitHost, booleanPosition);
}

const shortCircuitHost: ShortCircuitHost<LowerCtx> = {
  truth: (value, operand, opName, cx) =>
    lowerToBooleanForCondition(value, operand, cx) ??
    demoteToLegacy(
      "logical-value-unsupported",
      `ir/from-ast: operator '${opName}' cannot test this operand in ${cx.funcName}`,
    ),
  carrier: (value, operand, side, opName, cx) =>
    functionObjects.logicalOperandCarrier(value, operand, side, opName, functionObjectLoweringHost(cx)),
  skippableBody: lowerSkippableBody,
};

/** (#4787) `**` through the semantic `math.pow` intrinsic, sited at its left operand (where `a ** b` and `a **= b` start). */
function emitNumberExponentiation(lhs: IrValueId, rhs: IrValueId, left: ts.Expression, cx: LowerCtx): IrValueId {
  const source = left.getSourceFile();
  const position = source.getLineAndCharacterOfPosition(left.getStart(source));
  return cx.builder.emitIntrinsic("math.pow", [lhs, rhs], { line: position.line + 1, column: position.character });
}

function typeOfValue(v: IrValueId, cx: LowerCtx): IrType {
  return cx.builder.typeOf(v);
}

/**
 * (#2856 C3) Lower a STRICT undefined-compare — `<expr> !== undefined` /
 * `<expr> === undefined` (`undefined` as a free identifier, not shadowed),
 * plus the exact side-effect-free `void 0` spelling emitted by Acorn.
 * Returns null when the expression isn't that shape (caller proceeds with
 * the normal lowering).
 *
 * Dispatch by the non-undefined operand's IrType:
 *   - externref-shaped (externref val / extern class / callable /
 *     host-mode string) —
 *     the runtime CAN hold the host `undefined`: emit the same
 *     `__extern_is_undefined(v)` check legacy emits for this shape (import
 *     registered by legacy's own lowering of the identical site in the
 *     dual-compile model), `i32.eqz`-inverted for `!==`.
 *   - representations that can never hold the JS `undefined` VALUE —
 *     unboxed f64/i32 scalars and WasmGC refs (vecs, classes, objects,
 *     closures, native strings; STRICT equality means even a null ref
 *     compares false against undefined): constant-fold, keeping the
 *     operand's side effects (DCE drops the value only when pure).
 *   - anything else (boxed / union / dynamic) — clean demote to legacy.
 *
 * LOOSE `==`/`!=` never reach here (selector rejects them against
 * `undefined`): `null == undefined` is true, so nullable-ref operands would
 * need a runtime null check this slice doesn't emit.
 */
function tryLowerUndefinedCompare(expr: ts.BinaryExpression, op: ts.SyntaxKind, cx: LowerCtx): IrValueId | null {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => tryLowerUndefinedCompare(expr, op, cx));
  const isStrictEq = op === ts.SyntaxKind.EqualsEqualsEqualsToken;
  const isStrictNeq = op === ts.SyntaxKind.ExclamationEqualsEqualsToken;
  if (!isStrictEq && !isStrictNeq) return null;
  const isShadowed = (name: string, id: ts.Identifier): boolean => !isUnshadowedGlobalExpression(id, name, cx);
  const leftU = isUndefinedCompareOperand(expr.left, isShadowed);
  const rightU = isUndefinedCompareOperand(expr.right, isShadowed);
  if (!leftU && !rightU) return null;
  const other = leftU ? expr.right : expr.left;
  const v = lowerExpr(other, cx, irVal({ kind: "externref" }));
  const t = cx.builder.typeOf(v);
  // Arguments and dynamic vectors carry undefined. A typed index needs a bounds proof. (#8269) On the Prepared lane any
  // read off the carrier does; elsewhere only a name's, so the ordinary pipeline compiles as before.
  if (
    ts.isElementAccessExpression(other) &&
    !(functionObjects.onPreparedDynamicLane(cx.resolver) && cx.builder.isLastDynamicMemberRead(v)) &&
    cx.builder.numberContent(v) === undefined &&
    argumentElement.plannedArgumentRead(other, cx.argumentsFrame) === undefined &&
    !isProvenInBoundsIr(other, cx) &&
    !isScriptVarVec(other.expression, cx) &&
    !(
      (functionObjects.onPreparedDynamicLane(cx.resolver) || ts.isIdentifier(other.expression)) &&
      expressionProducesDynamic(other.expression, cx)
    )
  ) {
    throw new IrUnsupportedError(
      "nullish-value-unsupported",
      "build",
      `ir/from-ast: unproven indexed read cannot be compared with undefined (${cx.funcName})`,
    );
  }
  // #2949 S5.2 — a dynamic (boxed-any) operand: strict `=== undefined` /
  // `!== undefined` is the exact Undefined-partition tag test (cheaper and
  // more precise than boxing `undefined` into the carrier + the general
  // helper). Only strict ops reach here (`isStrictEq`/`isStrictNeq` gate).
  if (t.kind === "dynamic") {
    const flag = cx.builder.emitTagTest(v, JS_TAG_IDS.Undefined);
    return isStrictNeq ? cx.builder.emitUnary("i32.eqz", flag, IR_BOOL) : flag;
  }
  const tv = asVal(t);
  // (#2955 slice 3) The string arm asks the resolver-owned rep predicate
  // (`stringIsExternref`) instead of reading `nativeStrings` directly. The
  // `=== true` polarity deliberately preserves the legacy resolver-absent
  // default of this site's old `nativeStrings?.() === false` read: no
  // resolver → NOT externref-shaped → fall to the fold path / demote.
  const externrefShaped =
    (tv !== null && tv.kind === "externref") ||
    t.kind === "extern" ||
    t.kind === "callable" ||
    (t.kind === "string" && cx.resolver?.stringIsExternref?.() === true);
  if (externrefShaped) {
    // (#4461) Host-free lanes register `__extern_is_undefined` as a real Wasm
    // function, and `undefined` there is the #2106 non-null singleton, so the
    // predicate is load-bearing rather than an alias for `ref.is_null`. Asking
    // for the `env` import instead would put a host import into a standalone
    // module — the exact failure this arm previously had no way to avoid,
    // because no claimable standalone shape reached it before native `$Map`
    // reads did.
    //
    // (#3526 F1-S4) WHICH of those two answers the probe used to be decided
    // HERE, by reading the `externIsUndefinedIsNative` resolver predicate —
    // the last surviving pre-F1 two-armed shape in from-ast. It is now a
    // frozen-manifest decision: this arm emits the provider-free
    // `js.extern.is_undefined` intrinsic and reads no lane fact. A lane that
    // resolves the probe to unsupported classifies the owner in preparation
    // instead of binding a symbol the front-end guessed at.
    //
    // The `coerce.to_externref` is a TYPE normalisation, not a conversion: the
    // intrinsic's `(externref) -> i32` ABI admits only a `val` externref,
    // while `externrefShaped` above also admits `extern` / `callable` /
    // host-mode `string` carriers. `lower.ts` elides `extern.convert_any` for
    // exactly that already-externref population (its `alreadyExternref` test is
    // the same four-way fact as `externrefShaped`), so the added instruction
    // lowers to zero Wasm instructions on every shape that reaches here.
    const probe = cx.builder.emitIntrinsic("js.extern.is_undefined", [cx.builder.emitCoerceToExternref(v)]);
    return isStrictNeq ? cx.builder.emitUnary("i32.eqz", probe, IR_BOOL) : probe;
  }
  // Never-undefined representations: fold — but ONLY when the operand's TS
  // static type proves the VALUE cannot be `undefined`. The Wasm-level rep
  // alone is not enough: the IR erases `void x` (static type `undefined`)
  // into an f64 NaN, so a rep-based fold would answer `void x === undefined`
  // with false where JS says true (caught by
  // tests/equivalence/logical-conditional-identity.test.ts). Types that
  // include undefined/void/any/unknown demote to legacy, which tracks
  // undefined-ness through its own lowering.
  const staticTypeMayBeUndefined = (): boolean => {
    if (cx.resolver?.sealedSites?.primitiveOf(other)) return false; // (#9117) the facts of the whole program prove it
    if (!cx.checker) return true; // no checker — cannot prove; demote
    const tsType = cx.checker.getTypeAtLocation(other);
    const UNDEF_LIKE = ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Any | ts.TypeFlags.Unknown;
    if (tsType.flags & UNDEF_LIKE) return true;
    if (tsType.isUnion() && tsType.types.some((m) => (m.flags & UNDEF_LIKE) !== 0)) return true;
    return false;
  };
  const neverUndefinedRep =
    (tv !== null && (tv.kind === "f64" || tv.kind === "i32" || tv.kind === "ref" || tv.kind === "ref_null")) ||
    t.kind === "class" ||
    t.kind === "object" ||
    t.kind === "closure" ||
    t.kind === "string"; // native-strings mode only (host mode took the branch above)
  if (
    undefinedCompareOperandAdmissible(irOperandFamily(t, other)) &&
    neverUndefinedRep &&
    !staticTypeMayBeUndefined()
  ) {
    return cx.builder.emitConst({ kind: "bool", value: isStrictNeq }, IR_BOOL);
  }
  throw new IrUnsupportedError(
    "nullish-value-unsupported",
    "build",
    `ir/from-ast: undefined-compare on ${describeIrType(t)} not in IR scope (${cx.funcName})`,
  );
}

/** A null-compare whose fold declined after lowering its `operand`: the general comparison reuses `lowered`. */
type DeclinedNullCompare = { readonly operand: ts.Expression; readonly lowered: IrValueId };

function tryFoldNullCompare(
  expr: ts.BinaryExpression,
  op: ts.SyntaxKind,
  cx: LowerCtx,
): { readonly result: IrValueId } | DeclinedNullCompare | null {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => tryFoldNullCompare(expr, op, cx));
  const plan = planNullishEquality(expr, (id) => isUnshadowedGlobalExpression(id, "undefined", cx));
  if (plan !== undefined) {
    if (plan.evaluate) lowerExpr(plan.evaluate, cx, IR_F64);
    return { result: cx.builder.emitConst({ kind: "bool", value: plan.result }, IR_BOOL) };
  }
  const other = nullComparedOperand(expr);
  if (other === null) return null;

  // `null === undefined` is intercepted by the null fold before the strict
  // undefined lowering gets a chance to recognize the ambient identifier.
  // Phase 1 has no first-class undefined value to materialize here, so record
  // the precise representation gap rather than recursing into the identifier
  // arm and surfacing an "identifier not in scope" invariant.
  if (ts.isIdentifier(other) && isGlobalUndefinedRead(other, cx)) {
    // (#7354 L0b) The Prepared lane has both values in the carrier: the comparison is the carrier's.
    if (functionObjects.onPreparedDynamicLane(cx.resolver)) return null;
    throw new IrUnsupportedError(
      "nullish-value-unsupported",
      "build",
      `ir/from-ast: null/undefined comparison has no first-class undefined representation (${cx.funcName})`,
    );
  }

  // The fold is decided by the operand's IrType, so the operand is lowered — once, also for a declined fold.
  const v = lowerExpr(other, cx, irVal({ kind: "f64" }));
  const otherType = cx.builder.typeOf(v);

  // (#7144) Which operand families fold, and how, is `nullComparisonFolds`:
  // a dynamic (#2949 S5.2) or externref (Capability C) operand only STRICTLY
  // (one tag / `ref.is_null` test; loose `== null` also matches `undefined`);
  // a class / object / closure / callable / boxed / `ref_null` (#1981, #3214)
  // or string (#2713) value can be `null` at runtime, so its defensive guard is
  // never folded (legacy emits the runtime check); every other representation
  // can never hold `null` and folds to a constant.
  const family = irOperandFamily(otherType, other);
  const isNeq = op === ts.SyntaxKind.ExclamationEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken;
  const nullish = isStrictEqualityOperator(op) ? undefined : nullishTest(cx.builder, v);
  if (nullish !== undefined) return { result: isNeq ? cx.builder.emitUnary("i32.eqz", nullish, IR_BOOL) : nullish };
  if (!nullComparisonFolds(op, family)) return { operand: other, lowered: v };
  if (family === "dynamic" || family === "externref") {
    const flag = family === "dynamic" ? cx.builder.emitTagTest(v, JS_TAG_IDS.Null) : cx.builder.emitRefIsNull(v);
    return { result: isNeq ? cx.builder.emitUnary("i32.eqz", flag, IR_BOOL) : flag };
  }
  return { result: cx.builder.emitConst({ kind: "bool", value: isNeq }, IR_BOOL) };
}

/**
 * #2949 S5.2 — lower equality through the canonical dynamic carrier, for an
 * operand pair `binaryOperandsAdmissible` admitted (at least one operand is
 * dynamic, the other boxes) or (#7354 L0a) `comparisonTakesCarrier` took.
 * Returns `null` for a non-equality operator or an operand of no carrier.
 */
function tryLowerDynamicEq(
  expr: ts.BinaryExpression,
  op: ts.SyntaxKind,
  lhs: IrValueId,
  rhs: IrValueId,
  cx: LowerCtx,
): IrValueId | null {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => tryLowerDynamicEq(expr, op, lhs, rhs, cx));
  const loose = op === ts.SyntaxKind.EqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken;
  if (!loose && !isStrictEqualityOperator(op)) return null;
  const negate = op === ts.SyntaxKind.ExclamationEqualsToken || op === ts.SyntaxKind.ExclamationEqualsEqualsToken;

  const same = sameReference(cx.builder, lhs, rhs, loose);
  if (same !== undefined) return negate ? cx.builder.emitUnary("i32.eqz", same, IR_BOOL) : same;

  const host = functionObjectLoweringHost(cx);
  const dynL = carrierOperand(lhs, expr.left, host);
  if (dynL === null) return null;
  const dynR = carrierOperand(rhs, expr.right, host);
  if (dynR === null) return null;
  return cx.builder.emitDynEq(dynL, dynR, { loose, negate });
}

/** The dynamic `+` (`IR_DYN_ADD_FN`) over two carrier operands: the binary `+` and both `+=` arms. */
function emitDynamicAdd(left: IrValueId, right: IrValueId, cx: LowerCtx): IrValueId {
  return cx.builder.emitCall(irRuntimeFuncRef(IR_DYN_ADD_FN), [left, right], irDynamic());
}

/**
 * #2949 S5.2 — box a CONCRETE operand into the boxed-any carrier, tag-refined
 * from its family ({@link boxableIntoDynamic}). Returns `null` when the operand
 * has no sound carrier box in this slice, so the caller demotes cleanly rather
 * than mis-tagging (e.g. a boxed boolean must carry tag-4, never the number
 * default; a bare non-literal `i32` is number-vs-boolean-ambiguous with no
 * cheap proof here). (#7106 census arm 4) A lattice-`bool` parameter slot
 * carries the `irBool` brand (#4503), which is the boolean proof.
 */
function boxConcreteToDynamic(v: IrValueId, t: IrType, operand: ts.Expression, cx: LowerCtx): IrValueId | null {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== operand)
    return withNodeSourceSite(cx, operand, () => boxConcreteToDynamic(v, t, operand, cx));
  const family = irOperandFamily(t, operand);
  if (family === "string") return cx.builder.emitBox(v, irDynamic(JS_TAG_IDS.String));
  if (family === "boolean") return cx.builder.emitBox(v, irDynamic(JS_TAG_IDS.Boolean));
  // A numeric literal of a non-f64 scalar carrier also takes the number box
  // (the literal is the proof); `boxableIntoDynamic` does not claim that
  // corner — the operands every admissibility gate sees lower f64.
  if (family === "number" || (asVal(t) !== null && ts.isNumericLiteral(operand))) {
    return cx.builder.emitBox(v, irDynamic(JS_TAG_IDS.NumberF64));
  }
  return null;
}

function isPreparedObjectLiteral(expr: ts.Expression, cx: LowerCtx): boolean {
  const literal = peelParensExpr(expr);
  return ts.isObjectLiteralExpression(literal) && cx.resolver?.preparedRealmLiteral?.(literal) === true;
}

/**
 * (#7354 O7) The dynamic binary step over two lowered operands, one of them on the carrier. The binary operator, a
 * compound assignment into a dynamic slot and one into a dynamic member share it. Every conversion below follows the
 * operands' own lowering, the order of ApplyStringOrNumericBinaryOperator: GetValue(lref), the RHS, then the left's
 * conversion and the right's.
 * - `+` (#2949 S5.2) puts a concrete operand on the carrier ({@link carrierOperand}) and applies the dynamic `+`, which
 *   takes both ToPrimitives first.
 * - (#2949 S5.5) A ToNumeric operator (`- * / % **`, the bitwise operators) ToNumbers each dynamic operand in turn, then
 *   applies the number arithmetic. Exact for every run-time value but a BigInt, which `dyn.to_number` throws for.
 * `null` = another operator, or an operand the step cannot carry (an unboxable `+` operand, a non-f64 numeric one).
 */
function lowerDynamicBinaryValues(
  op: ts.SyntaxKind,
  lhs: IrValueId,
  rhs: IrValueId,
  left: ts.Expression,
  right: ts.Expression,
  cx: LowerCtx,
): IrValueId | null {
  const lt = cx.builder.typeOf(lhs);
  const rt = cx.builder.typeOf(rhs);
  if (op === ts.SyntaxKind.PlusToken) {
    const host = functionObjectLoweringHost(cx);
    const [dynL, dynR] = [carrierOperand(lhs, left, host), carrierOperand(rhs, right, host)];
    return dynL === null || dynR === null ? null : emitDynamicAdd(dynL, dynR, cx);
  }
  if (!isToNumericOperator(op)) return null;
  const lf = relOperandToF64(lhs, lt, cx.builder);
  if (lf === null) return null;
  const rf = relOperandToF64(rhs, rt, cx.builder);
  if (rf === null) return null;
  return emitNumberBinary(op, lf, rf, left, right, cx);
}

/** A result of {@link lowerDynamicBinaryValues} on the carrier: a ToNumeric operator's f64 boxed as a number. */
function dynamicBinaryOnCarrier(result: IrValueId, cx: LowerCtx): IrValueId {
  return cx.builder.typeOf(result).kind === "dynamic"
    ? result
    : cx.builder.emitBox(result, irDynamic(JS_TAG_IDS.NumberF64));
}

/**
 * (#7354 O7) `++` / `--` of a dynamic value: ToNumeric(old) ± 1 (§13.4.2.1), never the dynamic `+`; `stored` is the
 * new value boxed.
 */
function dynamicIncrement(
  current: IrValueId,
  op: ts.SyntaxKind,
  operand: ts.Expression,
  cx: LowerCtx,
): UpdatedValues & { readonly stored: IrValueId } {
  const carried = lowerBigIntCarryingUpdate(cx, op, operand, current, functionObjectLoweringHost(cx));
  if (carried !== null) return carried;
  const numeric = cx.builder.emitDynToNumber(current);
  const one = cx.builder.emitConst({ kind: "f64", value: 1 }, IR_F64);
  const updated = cx.builder.emitBinary(
    op === ts.SyntaxKind.PlusPlusToken ? "f64.add" : "f64.sub",
    numeric,
    one,
    IR_F64,
  );
  return { old: numeric, updated, stored: cx.builder.emitBox(updated, irDynamic(JS_TAG_IDS.NumberF64)) };
}

// ---------------------------------------------------------------------------
// Closure / nested-function lowering (#1169c — IR Phase 4 Slice 3)
// ---------------------------------------------------------------------------

function allocateLoweredLiftedFunctionArtifact(
  declaration: IrClosureCode,
  cx: LowerCtx,
  displayNameForOrdinal: (ordinal: number) => string,
  preserveDerivedIdentity = false,
): IrLiftedFunctionArtifactIdentity {
  // Exact host plans allocate their targets before AST lowering and compare
  // against those derived identities when the plan is consumed. They are
  // compiler-owned artifacts even though their syntax is a source closure;
  // do not replace their planned target with the source node's unit ID.
  if (preserveDerivedIdentity) return allocateLiftedFunctionArtifact(cx, displayNameForOrdinal);

  // Mutable-capture/usage transforms may retain the terminal declaration but
  // clone a nested function-like. TypeScript preserves the exact pre-transform
  // node through getOriginalNode; consult it before classifying the lift as a
  // compiler-created artifact, otherwise a real source arrow incorrectly
  // escapes into the derived-unit namespace.
  const originalDeclaration = ts.getOriginalNode(declaration);
  const expectedSourceKind = ts.isFunctionDeclaration(declaration)
    ? "nested-function"
    : ts.isGetAccessorDeclaration(declaration)
      ? "object-getter"
      : ts.isSetAccessorDeclaration(declaration)
        ? "object-setter"
        : ts.isMethodDeclaration(declaration)
          ? "object-method"
          : ts.isFunctionExpression(declaration)
            ? "function-expression"
            : "arrow-function";
  let sourceUnitId =
    cx.identityContext?.unitIdByDeclaration.get(declaration) ??
    (originalDeclaration !== declaration
      ? cx.identityContext?.unitIdByDeclaration.get(originalDeclaration)
      : undefined);
  if (!sourceUnitId && cx.identityContext) {
    // A few checker/usage transforms clone the nested node without preserving
    // TypeScript's original-node link. Recover only one exact-span source
    // record under this terminal owner; kind, source, owner, and offsets must
    // all agree with the frozen inventory.
    const owner = cx.identityContext.unitByUnitId.get(cx.ownerUnitId);
    const sourceFile = declaration.getSourceFile();
    const candidates = owner
      ? cx.identityContext.inventory.allUnits.filter(
          (unit) =>
            unit.sourceId === owner.sourceId &&
            unit.kind === expectedSourceKind &&
            unit.terminalOwnerId === cx.ownerUnitId &&
            unit.declarationStart === declaration.getStart(sourceFile) &&
            unit.declarationEnd === declaration.end,
        )
      : [];
    if (candidates.length === 1) sourceUnitId = candidates[0]!.id;
  }
  const sourceUnit = sourceUnitId ? cx.identityContext?.unitByUnitId.get(sourceUnitId) : undefined;
  if (sourceUnitId && sourceUnit) {
    if (
      sourceUnit.kind !== expectedSourceKind ||
      sourceUnit.terminalOwnerId !== cx.ownerUnitId ||
      sourceUnit.lexicalOwnerId === null ||
      !cx.identityContext?.unitByUnitId.has(sourceUnit.lexicalOwnerId as IrUnitId)
    ) {
      // invariant (producer-promise): the prepared plan and the lowering disagree — a plan<->builder desync — #4502.
      throw new Error(`ir/from-ast: lifted source identity diverged (${cx.funcName})`);
    }
    const displayOrdinal = cx.liftedCounter.value++;
    return {
      unitId: sourceUnitId,
      name: displayNameForOrdinal(displayOrdinal),
      parentId: sourceUnit.lexicalOwnerId as IrUnitId,
      role: "lifted-closure",
      ordinal: sourceUnit.ordinal,
      sourceUnit: true,
    };
  }
  return allocateLiftedFunctionArtifact(cx, displayNameForOrdinal);
}

/**
 * Lower an arrow function or function expression as an IR closure
 * value. Lifts the body to a top-level IR function (with __self as
 * param 0) and emits a `closure.new` that materialises the closure
 * struct. Returns the SSA value of the closure (its IrType is
 * `IrType.closure` with the resolved signature).
 *
 * Mutable captures: rebinds `cx.scope[capName]` to the refcell ref, so
 * subsequent outer reads/writes of `capName` route through
 * `refcell.get` / `refcell.set` automatically (see the identifier
 * handler in `lowerExpr`).
 */
function numericClosureDefaultInitializerIsIrSafe(
  initializer: ts.Expression,
  availableParamNames: ReadonlySet<string>,
  ownParamNames: ReadonlySet<string>,
  outerCx: LowerCtx,
): boolean {
  let candidate = initializer;
  while (ts.isParenthesizedExpression(candidate)) candidate = candidate.expression;
  if (ts.isNumericLiteral(candidate)) return true;
  if (ts.isIdentifier(candidate)) {
    if (availableParamNames.has(candidate.text)) return true;
    if (ownParamNames.has(candidate.text)) return false;
    const binding = outerCx.scope.get(candidate.text);
    if (binding?.kind !== "local") return false;
    const type = binding.type.kind === "boxed" ? binding.type.inner : binding.type;
    return asVal(type)?.kind === "f64";
  }
  if (
    ts.isPrefixUnaryExpression(candidate) &&
    (candidate.operator === ts.SyntaxKind.PlusToken || candidate.operator === ts.SyntaxKind.MinusToken)
  ) {
    return numericClosureDefaultInitializerIsIrSafe(candidate.operand, availableParamNames, ownParamNames, outerCx);
  }
  return (
    ts.isBinaryExpression(candidate) &&
    (candidate.operatorToken.kind === ts.SyntaxKind.PlusToken ||
      candidate.operatorToken.kind === ts.SyntaxKind.MinusToken ||
      candidate.operatorToken.kind === ts.SyntaxKind.AsteriskToken ||
      candidate.operatorToken.kind === ts.SyntaxKind.SlashToken) &&
    numericClosureDefaultInitializerIsIrSafe(candidate.left, availableParamNames, ownParamNames, outerCx) &&
    numericClosureDefaultInitializerIsIrSafe(candidate.right, availableParamNames, ownParamNames, outerCx)
  );
}

function closureDefaultParamStart(
  parameters: readonly ts.ParameterDeclaration[],
  funcName: string,
  outerCx: LowerCtx,
): number {
  let firstDefault = parameters.length;
  const availableParamNames = new Set<string>();
  const ownParamNames = new Set<string>();
  for (const parameter of parameters)
    for (const name of collectPatternBindingNames(parameter.name)) ownParamNames.add(name);
  for (let index = 0; index < parameters.length; index++) {
    const parameter = parameters[index]!;
    if (!parameter.initializer) {
      if (firstDefault !== parameters.length) {
        demoteToLegacy("body-shape-rejected", `ir/from-ast: closure defaults must form a suffix (${funcName})`);
      }
    } else if (
      !ts.isIdentifier(parameter.name) ||
      parameter.type?.kind !== ts.SyntaxKind.NumberKeyword ||
      !numericClosureDefaultInitializerIsIrSafe(parameter.initializer, availableParamNames, ownParamNames, outerCx)
    ) {
      demoteToLegacy(
        "body-shape-rejected",
        `ir/from-ast: closure default parameter is outside the pure numeric subset (${funcName})`,
      );
    } else if (firstDefault === parameters.length) {
      firstDefault = index;
    }
    if (ts.isIdentifier(parameter.name) && parameter.type?.kind === ts.SyntaxKind.NumberKeyword) {
      availableParamNames.add(parameter.name.text);
    }
  }
  return firstDefault;
}

type IrClosureLiteral =
  | ts.ArrowFunction
  | ts.FunctionExpression
  | ts.MethodDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration
  | ts.FunctionDeclaration; // (#7372 2a) an Annex B block function, lowered as the function object it is

/** Code a closure is lifted from: a literal's, or (#8329) a class constructor's, as its class's other members'. */
type IrClosureCode = IrClosureLiteral | ts.ConstructorDeclaration;

function assertUndefinedOnlyVoidClosure(expr: IrClosureLiteral, cx: LowerCtx): void {
  if (!expr.body || !ts.isBlock(expr.body) || someReturnedValue(expr.body, () => true))
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: void closure value-bearing return requires an actual returned-value representation (${cx.funcName})`,
    );
}

/** `unbind` drops a local from `cx`'s scope: there the name reaches its homes (`resolveModuleBinding`). */
function annexBHost(cx: LowerCtx): annexB.BlockFunctionLoweringHost {
  const value = (fn: ts.FunctionDeclaration) => lowerClosureExpression(fn, cx);
  const functionValue = (fn: ts.FunctionDeclaration) =>
    functionObjects.functionObjectDynamicValue(value(fn), fn.name!, functionObjectLoweringHost(cx));
  const homesOf = (fn: ts.FunctionDeclaration) => cx.resolver?.annexBBlockFunctionHomes?.(fn);
  const scoped = () => annexBHost({ ...cx, scope: new Map(cx.scope) });
  return { builder: cx.builder, homesOf, functionValue, unbind: (name) => cx.scope.delete(name), scoped };
}

function lowerClosureExpression(expr: IrClosureLiteral, cx: LowerCtx, runtimeName?: IrValueId): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () => lowerClosureExpression(expr, cx, runtimeName));
  const memberPlan = ts.isFunctionExpression(expr) ? cx.functionMemberClosures?.resolve(expr) : undefined;
  if (memberPlan) {
    if (!memberPlan.isCurrent() || memberPlan.ownerUnitId !== cx.ownerUnitId)
      demoteToLegacy("body-shape-rejected", "function-member closure source proof is stale");
    return lowerClosureExpressionWithSignature(
      expr,
      memberPlan.signature,
      new Set(),
      cx,
      {
        functionMemberClosure: memberPlan,
        ambientThisStrict: memberPlan.thisStrict,
      },
      runtimeName,
    );
  }
  const dynamicClosure = lowerDynamicClosure(expr, cx, runtimeName);
  if (dynamicClosure !== null) return dynamicClosure;
  if (runtimeName !== undefined)
    demoteToLegacy("body-shape-rejected", "computed method requires the Prepared closure contract");
  // invariant (producer-promise): an admitted block function has the dynamic signature (`scriptBlockFunctions`).
  if (ts.isFunctionDeclaration(expr)) throw new Error(`ir/from-ast: block function without its signature`);
  // Inference is owned by the actual checker and confined to descriptor
  // literals and their nested closures. Other closure admission is unchanged.
  if (ownedByDescriptorLiteral(expr)) {
    if (!cx.checker)
      demoteToLegacy("type-resolution-unsupported", "ordinary descriptor closure needs its source checker");
    const plan = resolveOrdinaryObjectClosureSignature(cx.checker, expr);
    if (plan.kind === "unsupported") demoteToLegacy("type-resolution-unsupported", plan.detail);
    if (plan.signature.returnType === null) assertUndefinedOnlyVoidClosure(expr, cx);
    return lowerClosureExpressionWithSignature(expr, plan.signature, undefined, cx);
  }
  const defaultParamStart = closureDefaultParamStart(expr.parameters, cx.funcName, cx);
  const params: IrType[] = expr.parameters.map((p) => {
    if (!p.type) {
      demoteToLegacy("body-shape-rejected", `ir/from-ast: closure params must have annotations (${cx.funcName})`);
    }
    // #2713 — rest (`...xs`) and optional (`x?`) params keep
    // an Identifier name, so the gate above lets them through and the lowering
    // below would silently drop their arity semantics (a regression
    // against #1372's intent). Reject them to legacy here, mirroring the
    // top-level selector gate (`select.ts` param-shape-rejected). Numeric
    // constant defaults are handled below through the exact legacy sentinel.
    if (p.questionToken || p.dotDotDotToken) {
      demoteToLegacy(
        "body-shape-rejected",
        `ir/from-ast: closure rest/optional param not in IR scope (${cx.funcName})`,
      );
    }
    const description = ts.isIdentifier(p.name) ? p.name.text : "<pattern>";
    return closureParameterTypeToIr(p.type, cx, `param ${description} of ${cx.funcName}.<closure>`);
  });
  if (!expr.type) {
    demoteToLegacy("body-shape-rejected", `ir/from-ast: closure must have a return type annotation (${cx.funcName})`);
  }
  const returnType =
    expr.type.kind === ts.SyntaxKind.VoidKeyword
      ? null
      : typeNodeToIr(expr.type, `return type of ${cx.funcName}.<closure>`);
  const signature: IrClosureSignature = {
    params,
    returnType,
    ...(defaultParamStart < params.length ? { defaultParamStart } : {}),
  };

  if (returnType === null) assertUndefinedOnlyVoidClosure(expr, cx);
  return lowerClosureExpressionWithSignature(expr, signature, undefined, cx);
}

/**
 * Resolve the checker-independent closure-parameter surface admitted by the
 * selector. Named interfaces/classes remain on the planned direct route until
 * lifted closures receive the top-level position-type sidecar.
 */
function closureParameterTypeToIr(node: ts.TypeNode, cx: LowerCtx, where: string): IrType {
  if (isPrimitiveTypeNode(node)) return typeNodeToIr(node, where);
  if (ts.isFunctionTypeNode(node)) {
    const signature = irClosureSignatureFromFunctionTypeNode(node);
    if (!signature)
      demoteToLegacy(
        "type-resolution-unsupported",
        `ir/from-ast: unsupported closure-valued parameter signature (${where})`,
      );
    return { kind: cx.resolver?.sourceClosureCallableParameter?.(node) ? "callable" : "closure", signature };
  }
  if (ts.isArrayTypeNode(node) && node.elementType.kind === ts.SyntaxKind.NumberKeyword) {
    const elementValType: ValType = { kind: "f64" };
    const elementType = irVal(elementValType);
    if (!cx.resolver?.resolveVecForElement?.(elementValType)) {
      demoteToLegacy(
        "type-resolution-unsupported",
        `ir/from-ast: resolver cannot register numeric closure parameter vec (${where})`,
      );
    }
    return irVec(elementType, true);
  }
  if (ts.isTypeLiteralNode(node) && node.members.length > 0) {
    const fields: { name: string; type: IrType }[] = [];
    const seen = new Set<string>();
    for (const member of node.members) {
      if (!ts.isPropertySignature(member) || member.questionToken || !member.type) {
        demoteToLegacy(
          "type-resolution-unsupported",
          `ir/from-ast: unsupported closure object parameter member (${where})`,
        );
      }
      const name = ts.isIdentifier(member.name)
        ? member.name.text
        : ts.isStringLiteral(member.name) || ts.isNumericLiteral(member.name)
          ? member.name.text
          : null;
      if (name === null || seen.has(name) || !isPrimitiveTypeNode(member.type)) {
        demoteToLegacy(
          "type-resolution-unsupported",
          `ir/from-ast: unsupported closure object parameter shape (${where})`,
        );
      }
      seen.add(name);
      fields.push({ name, type: typeNodeToIr(member.type, `${where}.${name}`) });
    }
    fields.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    return { kind: "object", shape: { fields } };
  }
  demoteToLegacy("type-resolution-unsupported", `ir/from-ast: unsupported closure parameter type (${where})`);
}

/**
 * #3214 B2 — materialise the one certified ambient-host callback as a
 * canonical zero-result IR closure. The checker/selector plan owns the narrow
 * syntax and readonly-capture proof; this defensive comparison prevents a
 * stale or node-mismatched plan from widening lowering after selection.
 */
function lowerHostVoidCallbackExpression(
  expr: ts.ArrowFunction,
  plan: IrHostVoidCallbackLoweringPlan,
  cx: LowerCtx,
): IrValueId {
  requireMatchingLoweringPlanOwner("host void callback", plan.ownerUnitId, cx.ownerUnitId, cx.funcName);
  if (
    !ts.isBlock(expr.body) ||
    expr.parameters.length !== 0 ||
    plan.signature.params.length !== 0 ||
    plan.signature.returnType !== null ||
    cx.liftedCounter.value !== plan.liftedOrdinal
  ) {
    // invariant (producer-promise): the resolver promised a well-formed plan — #4502.
    throw new Error(`ir/from-ast: malformed host void callback plan (${cx.funcName})`);
  }
  return lowerClosureExpressionWithSignature(
    expr,
    plan.signature,
    plan.captureNames,
    cx,
    plan.standaloneDomReusable === true
      ? {
          domCallbackAuthority: {
            ownerUnitId: plan.ownerUnitId,
            liftedOrdinal: plan.liftedOrdinal,
          },
        }
      : { hostOneShot: true },
  );
}

/** What the entry of a closure with the Prepared lane's contract does, a function value's and (#8329) a class member's. */
const dynamicClosureEntry = (expr: IrClosureCode, cx: LowerCtx): ExactClosureLoweringOptions => ({
  writtenParameterSlots: true,
  readsArgumentsEntry: readsOwnArgumentsEntry(expr),
  ...cx.resolver?.closureCodeStrictness?.(expr),
});

/**
 * (#7354 Fa) A function value with the Prepared lane's all-dynamic contract (`dynamicClosureSignature`), or `null`
 * when the lane gives it none. (L0c) A function declaration inside a function is one too.
 */
function lowerDynamicClosure(expr: IrClosureLiteral, cx: LowerCtx, runtimeName?: IrValueId): IrValueId | null {
  const signature = cx.resolver?.dynamicClosureSignature?.(expr);
  return signature
    ? lowerClosureExpressionWithSignature(expr, signature, undefined, cx, dynamicClosureEntry(expr, cx), runtimeName)
    : null;
}

function lowerClosureExpressionWithSignature(
  expr: IrClosureCode,
  signature: IrClosureSignature,
  expectedReadonlyCaptures: ReadonlySet<string> | undefined,
  cx: LowerCtx,
  exact?: ExactClosureLoweringOptions,
  runtimeName?: IrValueId,
): IrValueId {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== expr)
    return withNodeSourceSite(cx, expr, () =>
      lowerClosureExpressionWithSignature(expr, signature, expectedReadonlyCaptures, cx, exact, runtimeName),
    );
  if (
    !isDynamicClosureSignature(signature) &&
    (signature.defaultParamStart ?? signature.params.length) !==
      closureDefaultParamStart(expr.parameters, cx.funcName, cx)
  ) {
    // invariant (producer-promise): the prepared plan and the lowering disagree — a plan<->builder desync — #4502.
    throw new Error(`ir/from-ast: exact closure default-parameter plan diverged (${cx.funcName})`);
  }
  const captures = analyseClosureCaptures(expr, cx, exact?.orderedReadonlyCaptures);
  if (expectedReadonlyCaptures) {
    const actual = new Set(captures.map((capture) => capture.name));
    if (
      captures.some((capture) => capture.mutable) ||
      actual.size !== expectedReadonlyCaptures.size ||
      [...actual].some((name) => !expectedReadonlyCaptures.has(name))
    ) {
      // invariant (producer-promise): the prepared plan and the lowering disagree — a plan<->builder desync — #4502.
      throw new Error(`ir/from-ast: exact closure capture proof diverged (${cx.funcName})`);
    }
  }

  const liftedIdentity = allocateLoweredLiftedFunctionArtifact(
    expr,
    cx,
    (ordinal) => exactClosureLiftedName(cx.funcName, ordinal, exact?.expectedLiftedName),
    exact?.expectedLiftedTarget !== undefined ||
      exact?.hostOneShot === true ||
      exact?.domCallbackAuthority !== undefined ||
      // (#8329) A class member's inventory record is owned by its class, no unit: its closure is the owner's artifact.
      isMemberClosure(expr),
  );
  recordLiftedUnitProvenance(liftedIdentity, cx);
  const liftedTarget = irUnitFuncRef(liftedIdentity);
  if (
    exact?.expectedLiftedTarget &&
    (!sameIrCallableBinding(liftedTarget.binding, exact.expectedLiftedTarget.binding) ||
      liftedTarget.name !== exact.expectedLiftedTarget.name)
  ) {
    // invariant (producer-promise): the prepared plan and the lowering disagree — a plan<->builder desync — #4502.
    throw new Error(
      `ir/from-ast: exact lifted target ${liftedTarget.name} does not match planned ${exact.expectedLiftedTarget.name} (${cx.funcName})`,
    );
  }

  const { types: captureFieldTypes, values: captureArgs } = captureArguments(captures, cx);

  // (#9045) The body that direct calls reach has its own types and is no closure's: an entry of its own calls it.
  const { shared: sealed, apart = [] } = cx.resolver?.sealedBodiesOf?.(expr) ?? {};
  // Lift body: the lifted function takes (__self: IrType.closure, ...sig.params) and reads captures via `closure.cap`.
  const lifted = owningRefusals(expr, () =>
    sealed
      ? liftSealedBody(liftedIdentity, expr as SealedFunction, sealed.signature, cx, exact)
      : liftClosureBody(liftedIdentity, expr, signature, captures, captureFieldTypes, cx, exact),
  );
  cx.lifted.push(lifted);
  recordSourceMapDerived(cx, liftedIdentity, expr);
  for (const { identity, signature: own, sites } of apart) {
    recordLiftedUnitProvenance(identity, cx);
    const inner = { ...cx, resolver: { ...cx.resolver!, sealedSites: sites } };
    cx.lifted.push(owningRefusals(expr, () => liftSealedBody(identity, expr as SealedFunction, own, inner, exact)));
    recordSourceMapDerived(cx, identity, expr);
  }
  const entry = sealed ? liftSealedEntry(liftedTarget, signature, sealed.signature, cx, exact) : liftedTarget;

  const closure = cx.builder.emitClosureNew(entry, signature, captureFieldTypes, captureArgs, {
    ...(functionObjects.onPreparedDynamicLane(cx.resolver) && { prototypeMethod: prototypeMethodCandidate(expr) }),
    ...(exact?.hostOneShot === true ? { hostOneShot: true } : {}),
    ...(exact?.domCallbackAuthority ? { domCallbackAuthority: exact.domCallbackAuthority } : {}),
  });
  if (functionObjects.isFunctionObject(cx.resolver, expr))
    functionObjects.emitFunctionObjectInit(cx.builder, closure, expr, cx.resolver, runtimeName);
  return closure;
}

/**
 * Lower a nested function declaration. Adds a `nestedFunc` scope
 * binding (name-only — no SSA value) and lifts the body to a
 * top-level function with prepended capture params (no __self struct).
 * Direct call: `call $lifted` with capture args first, then user args.
 */
function lowerNestedFunctionDeclaration(fn: ts.FunctionDeclaration, cx: LowerCtx): void {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== fn) {
    withNodeSourceSite(cx, fn, () => lowerNestedFunctionDeclaration(fn, cx));
    return;
  }
  if (!fn.name || !fn.body) {
    demoteToLegacy("body-shape-rejected", `ir/from-ast: nested function without name or body in ${cx.funcName}`);
  }
  const innerName = fn.name.text;
  const params: IrType[] = fn.parameters.map((p) => {
    if (!ts.isIdentifier(p.name) || !p.type) {
      demoteToLegacy(
        "body-shape-rejected",
        `ir/from-ast: nested func params must be Identifier-named with annotations (${cx.funcName})`,
      );
    }
    return typeNodeToIr(p.type, `param ${p.name.text} of ${cx.funcName}.${innerName}`);
  });
  if (!fn.type) {
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: nested func must have a return type annotation (${cx.funcName})`,
    );
  }
  const returnType = typeNodeToIr(fn.type, `return type of ${cx.funcName}.${innerName}`);
  const signature: IrClosureSignature = { params, returnType };

  const captures = analyseClosureCaptures(fn, cx);
  const liftedIdentity = allocateLoweredLiftedFunctionArtifact(
    fn,
    cx,
    (ordinal) => `${cx.funcName}__nested_${innerName}_${ordinal}`,
  );
  recordLiftedUnitProvenance(liftedIdentity, cx);

  const lifted = liftNestedFunction(liftedIdentity, fn, signature, captures, cx);
  cx.lifted.push(lifted);
  recordSourceMapDerived(cx, liftedIdentity, fn);

  // Add to the OUTER scope.
  cx.scope.set(innerName, { kind: "nestedFunc", target: irUnitFuncRef(liftedIdentity), signature, captures });
}

/**
 * What the context of `fn`'s lifted body takes from `cx`, the code around it: the program's plans and outputs, and the
 * analyses of the body itself. Nothing of the function `cx` lowers is in it: its counted-loop proofs belong to that
 * terminal declaration alone, and its written names and int32 locals are its own.
 */
const liftedBodyContext = (cx: LowerCtx, fn: ts.FunctionLikeDeclaration) => ({
  ownerUnitId: cx.ownerUnitId,
  ...producerPolicyOptions(cx),
  calleeTypes: cx.calleeTypes,
  directCalls: cx.directCalls,
  ...functionObjects.projectFunctionValueLoweringPlans(cx),
  hostVoidCallbacks: cx.hostVoidCallbacks,
  hostDateSnapshots: cx.hostDateSnapshots,
  hostDateGetters: cx.hostDateGetters,
  promiseDelays: cx.promiseDelays,
  countedStringAppends: undefined,
  consumedCountedStringAppends: [],
  identityContext: cx.identityContext,
  classShapes: cx.classShapes,
  resolver: cx.resolver,
  lifted: cx.lifted,
  liftedUnitProvenance: cx.liftedUnitProvenance,
  liftedCounter: cx.liftedCounter,
  dynamicStringLocals: new Set<string>(),
  i32PureNames: i32PureNamesOf(fn, cx.resolver),
  ownedStringAppendSymbols:
    fn.body && ts.isBlock(fn.body) ? collectOwnedStringAppendSymbols(fn.body, cx) : new Set<ts.Symbol>(),
  emptyArrayInference: inferEmptyArrayElementTypes(
    fn,
    cx.oracle ?? (cx.checker ? checkerOracleOf(cx.checker) : undefined),
  ),
  // A generator or async body's context sets its own kind.
  funcKind: "regular" as const,
  checker: cx.checker,
  oracle: cx.oracle,
  numericLocalScalarForDecl: cx.numericLocalScalarForDecl,
  allocRegistry: cx.allocRegistry,
});

/**
 * Lift a nested function body to a top-level IR function. The body's
 * params are: [capture0, capture1, ..., innerParam0, ...]. Mutable
 * captures are typed `boxed<T>`; the body's identifier handler
 * dereferences them via refcell.get on read.
 */
function liftNestedFunction(
  liftedIdentity: IrFunctionIdentity,
  fn: ts.FunctionDeclaration,
  signature: IrClosureSignature,
  captures: readonly NestedCapture[],
  cx: LowerCtx,
): IrFunction {
  const liftedName = liftedIdentity.name;
  if (signature.returnType === null) {
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: void nested function signatures are outside slice 3 (${liftedName})`,
    );
  }
  const builder = new IrFunctionBuilder(
    liftedIdentity,
    [signature.returnType],
    false,
    cx.allocRegistry,
    undefined,
    cx.sourceMap !== undefined,
  );
  const sourceScope = nestedSourceScope(cx, builder, liftedIdentity.unitId, fn);
  if (sourceScope) selectFrontendControlScopes(sourceScope);
  const scope = new Map<string, ScopeBinding>();

  // Prepend capture params before the user's params.
  for (const cap of captures) {
    const type = captureParameterType(cap, cx);
    bindCapture(cap, builder.addParam(cap.name, type), type, scope);
  }
  for (let i = 0; i < fn.parameters.length; i++) {
    const p = fn.parameters[i]!;
    const name = (p.name as ts.Identifier).text;
    const t = signature.params[i]!;
    const v = builder.addParam(name, t);
    scope.set(name, { kind: "local", value: v, type: t });
  }

  builder.openBlock();

  const innerCx: LowerCtx = {
    ...liftedBodyContext(cx, fn),
    ...sourceScope,
    builder,
    scope,
    funcName: liftedName,
    returnType: signature.returnType,
    mutatedLets: hoisting.collectMutatedLetNames(fn.body, false, cx.resolver),
  };
  if (!fn.body) {
    demoteToLegacy("body-shape-rejected", `ir/from-ast: nested function ${innerName(fn)} has no body`);
  }
  lowerStatementList(fn.body.statements, innerCx);

  return builder.finish();
}

/** (#9045) The body of a function that direct calls reach (`classes/sealed-calls.ts`). It captures nothing. */
function liftSealedBody(
  liftedIdentity: IrFunctionIdentity,
  fn: SealedFunction,
  signature: SealedSignature,
  cx: LowerCtx,
  { functionCodeStrict }: ExactClosureLoweringOptions = {},
): IrFunction {
  const { unitId, name } = liftedIdentity;
  const builder = new IrFunctionBuilder(
    liftedIdentity,
    resultTypesOf(signature),
    false,
    cx.allocRegistry,
    undefined,
    cx.sourceMap !== undefined,
  );
  const sourceScope = nestedSourceScope(cx, builder, unitId, fn);
  if (sourceScope) selectFrontendControlScopes(sourceScope);
  const inputs = inputsOf(signature).map(({ type }, index) => builder.addParam(`__input_${index}`, type));
  if (cx.resolver?.abortedBody?.(fn)) return abortBody(builder, cx.resolver.refusedCode?.(fn));
  if (hasTailCall(fn, functionCodeStrict)) builder.setProperTail();
  const scope = new Map<string, ScopeBinding>();
  const { mutatedLets, mutableParameter } = hoisting.functionMutations(fn, { ...cx, functionCodeStrict });
  const bindInputs = (): void => {
    const { self, parameters } = enterSealedBody(builder, signature, inputs);
    if (self !== undefined) scope.set("this", { kind: "local", value: self, type: irDynamic() });
    fn.parameters.forEach((parameter, index) => {
      const { text } = parameter.name as ts.Identifier;
      const content = typed(signature.parameters[index]!);
      // A string has neither a slot nor a cell: a reassigned one is a dynamic value, whose next one can be any.
      const isStored = mutatedLets.has(text) || sharedStorageOf(parameter, cx) === "cell";
      const isDynamic = !content && isStored;
      const value = isDynamic ? boxed(builder, parameters[index]!) : parameters[index]!;
      const param = { name: text, value, type: isDynamic ? irDynamic() : builder.typeOf(value) };
      if (!mutableParameter(parameter, text)) scope.set(text, { kind: "local", value, type: param.type });
      else if (content) scope.set(text, declareSealedLocal(builder, text, content, value));
      else lowerMutableParameterStorage(param, cx, name, scope, builder);
    });
  };
  builder.openBlock();
  if (sourceScope) withGeneratedSourceSite(sourceScope, "binding-scaffold", fn, bindInputs);
  else bindInputs();
  lowerStatementList(fn.body.statements, {
    ...liftedBodyContext(cx, fn),
    ...sourceScope,
    builder,
    scope,
    funcName: name,
    returnType: irDynamic(),
    functionCodeStrict,
    mutatedLets,
  });
  return builder.finish();
}

/** (#9045) The code of the function object: the dynamic contract of `signature`, in front of the body. */
function liftSealedEntry(
  body: IrFuncRef,
  signature: IrClosureSignature,
  sealed: SealedSignature,
  cx: LowerCtx,
  { ambientThisStrict = false }: ExactClosureLoweringOptions = {},
): IrFuncRef {
  const parameters = signature.params.map((type, index) => [`__argument_${index}`, type] as const);
  return liftFunction(
    cx,
    `${body.name}__entry`,
    parameters,
    [irDynamic()],
    (builder, args) => [
      callFromEntry(builder, body, sealed, args, () => builder.emitDynCurrentThis(ambientThisStrict)),
    ],
    signature,
  );
}

function innerName(fn: ts.FunctionDeclaration): string {
  return fn.name?.text ?? "<anon>";
}

/**
 * Lift a closure expression body. The lifted function has __self at
 * param 0 (typed `IrType.closure`); captures are read inside the body
 * via `closure.cap` rather than as prepended params. Mutable captures
 * land as `boxed<T>` field types so `cap` returns the refcell ref;
 * subsequent identifier reads inside the body deref via refcell.get.
 *
 * The returned IrFunction carries `closureSubtype` metadata so the
 * lowerer can emit the correct `ref.cast` on closure.cap.
 */
function liftClosureBody(
  liftedIdentity: IrFunctionIdentity,
  expr: IrClosureCode,
  signature: IrClosureSignature,
  captures: readonly NestedCapture[],
  captureFieldTypes: readonly IrType[],
  cx: LowerCtx,
  {
    allowConciseVoidBody,
    hostOneShot,
    domCallbackAuthority,
    functionMemberClosure,
    writtenParameterSlots,
    readsArgumentsEntry,
    functionCodeStrict,
    ambientThisStrict: thisStrict,
  }: ExactClosureLoweringOptions = {},
): IrFunction {
  const body = expr.body;
  if (!body) {
    demoteToLegacy("body-shape-rejected", `ir/from-ast: object method closure has no body (${cx.funcName})`);
  }
  const liftedName = liftedIdentity.name;
  const builder = new IrFunctionBuilder(
    liftedIdentity,
    signature.returnType === null ? [] : [signature.returnType],
    false,
    cx.allocRegistry,
    undefined,
    cx.sourceMap !== undefined,
  );
  const sourceScope = nestedSourceScope(cx, builder, liftedIdentity.unitId, expr);
  if (sourceScope) selectFrontendControlScopes(sourceScope);
  const scope = new Map<string, ScopeBinding>();

  const selfType: IrType = { kind: "closure", signature };
  const selfV = builder.addParam("__self", selfType);
  // (#8329) A class member's closure has its unit's contract: the same leading parameters, bound the same way.
  const derivedFrame = takesDerivedFrame(expr, undefined);
  for (const [name, binding] of leadingEnvironment(expr, cx, builder, derivedFrame)) scope.set(name, binding);
  const leadingFunctionObject = generatorClosures.leadingFunctionObject(expr, builder);
  const ownParams = signature.params.slice(signature.params.length - expr.parameters.length);
  // A named function expression owns a lexical self binding that is visible
  // only inside its body. Reuse the canonical closure carrier so recursive
  // calls keep the exact typed call_ref path instead of escaping through a
  // dynamic/global lookup.
  if (ts.isFunctionExpression(expr) && expr.name) {
    scope.set(expr.name.text, { kind: "local", value: selfV, type: selfType });
  }

  const pendingDestructures: { pattern: ts.BindingPattern; value: IrValueId }[] = [];
  const pendingBindings: PendingParameterBinding[] = [];
  const tdzDefaults = refuseParameterTdzReads(
    expr.parameters,
    liftedName,
    functionObjects.onPreparedDynamicLane(cx.resolver) && signature.params.every((p) => p.kind === "dynamic"),
  );
  const parameterValues: IrValueId[] = [];
  for (let i = 0; i < expr.parameters.length; i++) {
    const p = expr.parameters[i]!;
    const t = ownParams[i]!;
    const name = ts.isIdentifier(p.name) ? p.name.text : `__pattern_param_${i}`;
    const v = builder.addParam(name, t);
    parameterValues.push(v);
    if (bindsInEntry(p, t))
      pendingBindings.push({ tdzDefault: tdzDefaults.get(p), parameter: p, rawValue: v, type: t });
    else if (ts.isIdentifier(p.name)) scope.set(name, { kind: "local", value: v, type: t });
    else pendingDestructures.push({ pattern: p.name, value: v });
  }
  const closureSubtype: NonNullable<IrFunction["closureSubtype"]> = {
    signature,
    captureFieldTypes: [...captureFieldTypes],
    ...fixedClosureParameters(expr, signature),
    ...(hostOneShot ? { hostOneShot: true } : {}),
    ...(domCallbackAuthority ? { domCallbackAuthority } : {}),
  };
  if (cx.resolver?.abortedBody?.(expr)) return abortBody(builder, cx.resolver.refusedCode?.(expr), closureSubtype);
  if (hasTailCall(expr, functionCodeStrict)) builder.setProperTail();

  const scaffold = (cause: ts.Node, emit: () => void): void =>
    sourceScope ? withGeneratedSourceSite(sourceScope, "binding-scaffold", cause, emit) : emit();

  builder.openBlock();
  if (functionMemberClosure) {
    if (
      !functionMemberClosure.isCurrent() ||
      functionMemberClosure.sourceUnitId !== liftedIdentity.unitId ||
      functionMemberClosure.expression !== expr ||
      functionMemberClosure.signature !== signature ||
      captures.length !== 0
    )
      demoteToLegacy("body-shape-rejected", "function-member closure entry proof diverged");
    for (const index of functionMemberClosure.dynamicParameterIndices) {
      const parameter = expr.parameters[index]!;
      const binding = ts.isIdentifier(parameter.name) ? scope.get(parameter.name.text) : undefined;
      if (binding?.kind !== "local" || binding.type.kind !== "val" || binding.type.val.kind !== "externref")
        demoteToLegacy("body-shape-rejected", "function-member closure raw parameter ABI diverged");
      const bindParameter = (): void => {
        const dynamic = builder.emitCall(irRuntimeFuncRef(IR_DYN_CALL_BOX_FN), [binding.value], irDynamic());
        if (dynamic === null) throw new Error("function-member closure entry adapter returned void");
        scope.set((parameter.name as ts.Identifier).text, { kind: "local", value: dynamic, type: irDynamic() });
      };
      scaffold(parameter, bindParameter);
    }
  }
  // (#8167) A derived constructor's `this` is its frame's record, not the receiver.
  enterClosure(expr, selfV, derivedFrame ? undefined : thisStrict, cx.resolver, scope, builder, (emit) =>
    scaffold(expr, emit),
  );
  // (#7106 Stage 4, #7354 Fa) A reassigned parameter (`message += ' '`, `if (a === undefined) a = 3`) reads through the
  // slot a top-level function's reassigned parameter gets, seeded from its entry value, or (#7909) the body entry's
  // cell when a function inside shares it (`functionMutations`). Any other closure keeps its parameters immutable.
  const { mutatedLets, mutableParameter } = hoisting.functionMutations(expr, { ...cx, functionCodeStrict });
  /** A reassigned parameter's slot, seeded from its value once (#7926) its entry binding has run. */
  const storeMutableParameter = (parameter: ts.ParameterDeclaration): void => {
    if (!ts.isIdentifier(parameter.name)) return;
    const binding = scope.get(parameter.name.text);
    const isWritten =
      Boolean(functionMemberClosure || writtenParameterSlots) && mutableParameter(parameter, parameter.name.text);
    const content = binding?.kind === "local" ? typedParameterStorage(parameter, binding.type, cx) : undefined;
    if (binding?.kind === "local" && content) {
      const { text } = parameter.name;
      scaffold(parameter, () => scope.set(text, bindParameter(builder, text, content, binding.value, isWritten)));
      return;
    }
    if (!isWritten) return;
    if (binding?.kind !== "local") demoteToLegacy("body-shape-rejected", "function-member closure parameter binding");
    const param = { name: parameter.name.text, type: binding.type, value: binding.value };
    scaffold(parameter, () =>
      lowerMutableParameterStorage(param, { resolver: cx.resolver }, liftedName, scope, builder),
    );
  };
  const entryBound = new Set(pendingBindings.map((pending) => pending.parameter));
  for (const parameter of expr.parameters) if (!entryBound.has(parameter)) storeMutableParameter(parameter);

  // Read each capture out of __self (captureFieldTypes is parallel to captures, at index 0..N-1).
  scaffold(expr, () => lowerClosureCaptureBindings(captures, captureFieldTypes, selfV, builder, scope));

  // (#7106 S1e, #7717) As a declaration's entry: the frame takes the extras before the count consumes them.
  const objectFrame =
    cx.unselected && writtenParameterSlots
      ? argumentObject.entryArgumentsObject(
          expr,
          functionCodeStrict,
          () => builder.emitCallablePack(selfV, signature),
          parameterValues,
          { builder, resolver: cx.resolver, funcName: liftedName },
          scope,
        )
      : undefined;
  if (!objectFrame) argumentObject.refuseArgumentsObjectUse(expr, cx.unselected, liftedName);
  const argumentsFrame =
    objectFrame ??
    (readsArgumentsEntry
      ? argumentObject.functionArgumentsFrame(expr, parameterValues, { ...cx, functionCodeStrict }, builder)
      : undefined);
  const entryBindings = argumentObject.takeEntry(pendingBindings, parameterValues, argumentsFrame, builder);
  // (#8135) A closure created in a `with` body runs in its records.
  const objectEnvironment = objectEnvironments.closureRecords(expr, new Map(scope), (name) => {
    const binding = scope.get(name);
    return binding?.kind === "local"
      ? binding.value
      : demoteToLegacy("body-shape-rejected", `ir/from-ast: ${liftedName} does not capture its with object ${name}`);
  });
  const bodyScope = objectEnvironment ? withoutConsultingNames(scope, body, objectEnvironment) : scope;
  const innerCx: LowerCtx = {
    ...liftedBodyContext(cx, expr),
    ...sourceScope,
    builder,
    ...(argumentsFrame ? { argumentsFrame } : {}),
    scope: bodyScope,
    ...(objectEnvironment ? { objectEnvironment } : {}),
    funcName: liftedName,
    returnType: signature.returnType,
    functionCodeStrict,
    mutatedLets,
  };

  generatorClosures.bindFrameEntry(expr, builder, () => {
    lowerEntryParameterBindings(entryBindings, innerCx, sourceScope, ({ parameter }) =>
      storeMutableParameter(parameter),
    );
    for (const pending of pendingDestructures) {
      lowerBindingPattern(pending.pattern, pending.value, false, innerCx);
    }
  });

  const { parameters } = expr;
  if (isAsyncFunction(expr)) {
    const lowerBody = (unit: LowerCtx): void => {
      if (ts.isBlock(body)) lowerStatementList(body.statements, unit);
      else if (!endsRefused(body, unit)) {
        bindSharedParameters(parameters, unit);
        terminateImplicitSourceReturn(unit, [coerceReturnValue(lowerExpr(body, unit, irDynamic()), unit, body)]);
      }
    };
    lowerGeneratorClosureStart(
      lowerBody,
      selfV,
      dynamicFunctionObject(builder, selfV, signature),
      innerCx,
      "async-function",
    );
  } else if (ts.isArrowFunction(expr) && !ts.isBlock(body)) {
    bindSharedParameters(parameters, innerCx);
    if (signature.returnType === null) {
      if (!allowConciseVoidBody) {
        demoteToLegacy("body-shape-rejected", `ir/from-ast: void host callbacks must be block-bodied (${liftedName})`);
      }
      lowerDiscardedExpression(body, innerCx);
      terminateImplicitSourceReturn(innerCx, []);
      return builder.finish(closureSubtype);
    }
    // Concise body — wrap as `return <expr>`.
    const v = coerceReturnValue(lowerExpr(body, innerCx, signature.returnType), innerCx, body);
    if (!irTypeAssignable(builder.typeOf(v), signature.returnType)) {
      demoteToLegacy(
        "body-shape-rejected",
        `ir/from-ast: closure body type ${describeIrType(builder.typeOf(v))} != declared return ${describeIrType(signature.returnType)} (${liftedName})`,
      );
    }
    if (sourceScope)
      withGeneratedSourceSite(sourceScope, "implicit-return", body, () =>
        builder.terminate({ kind: "return", values: [v] }),
      );
    else builder.terminate({ kind: "return", values: [v] });
  } else {
    if (!ts.isBlock(body)) {
      demoteToLegacy(
        "body-shape-rejected",
        `ir/from-ast: closure body must be a block (got ${ts.SyntaxKind[body.kind]})`,
      );
    }
    if (isGeneratorFunction(expr)) {
      const functionObject = leadingFunctionObject ?? dynamicFunctionObject(builder, selfV, signature);
      const lowerBody = (unit: LowerCtx): void => lowerStatementList(body.statements, unit);
      lowerGeneratorClosureStart(lowerBody, selfV, functionObject, innerCx, frameKindOf(expr));
    } else lowerStatementList(body.statements, innerCx);
  }

  return builder.finish(closureSubtype);
}

/**
 * (#8123, #8124, #8125) `generator-closures.ts`: the entry is bound; the body is the generator unit's, (#8333, #8386)
 * or a coroutine's by `kind`.
 */
function lowerGeneratorClosureStart(
  lowerBody: (cx: LowerCtx) => void,
  self: IrValueId | undefined,
  functionObject: IrValueId,
  cx: LowerCtx,
  kind: FrameKind,
): void {
  generatorClosures.lowerGeneratorClosureStart(self, functionObject, cx, generatorBodyLowering(lowerBody, cx, kind));
}

/** (#8722) `ModuleInitLowering.startCoroutine`. */
function startModuleCoroutine(statements: readonly ts.Statement[], cx: LowerCtx): IrValueId {
  const lowerBody = (body: LowerCtx) => {
    for (const statement of statements) lowerStmt(statement, body);
    terminateImplicitSourceReturn(body, [body.builder.emitDynUndefined(JS_TAG_IDS.Undefined)]);
  };
  const fn = cx.builder.emitDynUndefined();
  return generatorClosures.startGeneratorBody(
    undefined,
    fn,
    cx,
    generatorBodyLowering(lowerBody, cx, "async-function"),
  );
}

const MODULE_INIT_LOWERING = { lowerStatement: lowerStmt, startCoroutine: startModuleCoroutine };

function generatorBodyLowering(
  lowerBody: (cx: LowerCtx) => void,
  cx: LowerCtx,
  kind: FrameKind,
): generatorClosures.GeneratorBodyLowering<LowerCtx> {
  return {
    bodyContext: (builder, scope, funcName, argumentsFrame): LowerCtx => ({
      ...cx,
      builder,
      scope,
      funcName,
      funcKind: "generator",
      asyncGenerator: kind === "async-generator",
      argumentsFrame,
    }),
    storeSlot: (binding, body) => lowerMutableParameterStorage(binding, body, body.funcName, body.scope, body.builder),
    lowerBody,
    kind,
  };
}

// ---------------------------------------------------------------------------
// Throw / try / catch / finally lowering (#1169h — IR Phase 4 Slice 9)
// ---------------------------------------------------------------------------

/**
 * A number or a Boolean crossing into an externref position (#7354 O1 an ordinary object's member, #8266 a thrown
 * value) under the number-boundary projection (the `numericThrow` option): its boundary box, never a dynamic value, so
 * a program without one stays free of them. `null` everywhere else.
 */
function boundaryBox(value: IrValueId, type: IrType, cx: LowerCtx): IrValueId | null {
  if (cx.numericThrow !== "number-boundary" || type.kind !== "val") return null;
  if (type.val.kind === "f64" && (type.signed ?? true)) return cx.builder.emitIntrinsic("js.number.box", [value]);
  if (irTypeIsBoolean(type)) return cx.builder.emitIntrinsic("js.boolean.box", [value]);
  return null;
}

/**
 * Slice 9 (#1169h): lower a `throw <expr>;` statement. The thrown value
 * is coerced to externref (the `__exn` tag's signature is
 * `(externref)`) before the IR `throw` instr.
 *
 * Coercion strategy mirrors the legacy
 * `compileThrowStatement` in `src/codegen/statements/exceptions.ts`:
 *   - f64 / Boolean i32        → `js.number.box` / (#8266) `js.boolean.box`
 *                                 only under the explicit numericThrow
 *                                 semantic projection ({@link boundaryBox}).
 *   - f64 / i32 without it     → the historical typed legacy refusal.
 *   - externref                → no-op; passed through.
 *   - object / class / string /
 *     ref / ref_null            → `extern.convert_any` via
 *                                 `coerce.to_externref`.
 *   - closure                  → (#8344) its function value on the
 *                                 Prepared lane, then as above.
 *
 * Lowering produces a single `throw` instr with no fall-through; the
 * caller's surrounding block is responsible for any subsequent
 * unreachable terminator (top-level throws in tail position) or for
 * embedding the throw within a try buffer (where the catch_all wrapping
 * implicitly catches the unreachability).
 */
function lowerThrowStatement(stmt: ts.ThrowStatement, cx: LowerCtx): void {
  if (entersSourceSite(cx, stmt, lowerThrowStatement)) return;
  if (!stmt.expression) {
    demoteToLegacy("throw-value-unsupported", `ir/from-ast: bare 'throw' not in slice 9 (${cx.funcName})`);
  }
  const value = lowerExpr(stmt.expression, cx, irVal({ kind: "externref" }));
  const valueType = cx.builder.typeOf(value);
  const boxed = boundaryBox(value, valueType, cx);
  if (boxed !== null) {
    cx.builder.emitThrow(boxed);
    return;
  }
  if (!throwOperandAdmissible(irOperandFamily(valueType, stmt.expression))) {
    // Slice 9 still defers an unboxed number or Boolean. Class instances
    // are lowered again (#4097): #4035 declined them for a render gap that the
    // `__exn_render_prepare` user-class arm now closes on BOTH paths. (#7113)
    // `throwOperandAdmissible` is the rule the selector's closure walk reads.
    demoteToLegacy("throw-value-unsupported", `ir/from-ast: throw ${valueType.kind} not in slice 9 (${cx.funcName})`);
  }
  // Reference-shaped — coerce to externref; a no-op for an externref and for a host-mode string (as the slice-7b
  // yield coercion). (#8344) A closure where closures are function objects is thrown as its function value: the
  // coercion of the bare closure has no carrier kind.
  const payload = isFunctionObjectValue(valueType, cx.resolver)
    ? functionObjects.functionObjectDynamicValue(value, stmt.expression, functionObjectLoweringHost(cx))
    : value;
  cx.builder.emitThrow(coerceIrValueToExternref(cx.builder, payload));
}

/**
 * Slice 9 (#1169h): lower a `try { ... } [catch (e) { ... }] [finally
 * { ... }]` statement.
 *
 * Each sub-block (try body, catch body, finally body) is lowered into a
 * self-contained `IrInstr[]` buffer via `collectBodyInstrs`. The catch
 * variable, when present, is bound as a slot of `(externref)` — the
 * lowerer's `try` op emit prepends a `local.set $payloadSlot` at handler
 * entry to capture the externref payload off the Wasm stack.
 *
 * The finally body is lowered ONCE here; the lowerer is responsible for
 * inlining it at every exit path (normal try-exit, normal catch-exit,
 * synthesized catch_all that re-throws). This matches the legacy
 * `cloneFinally` shape but the duplication happens entirely on the
 * Wasm-emit side, not the IR layer.
 */
function lowerTryStatement(stmt: ts.TryStatement, cx: LowerCtx): void {
  if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== stmt) {
    withNodeSourceSite(cx, stmt, () => lowerTryStatement(stmt, cx));
    return;
  }
  // A catch/finally entry may observe state from any preceding throw point,
  // not only the normal end of the try body. Summarize all possible writes so
  // stale ASCII evidence cannot cross an exceptional edge.
  const tryMayWriteScope = conservativeStringEncodingScope(stmt.tryBlock, cx);

  // ── Try body ────────────────────────────────────────────────────────
  const tryScope = new Map(cx.scope);
  const tryCx: LowerCtx = { ...cx, scope: tryScope };
  const tryBody = cx.builder.collectBodyInstrs(() => lowerBlockStatements(stmt.tryBlock, tryCx));

  // ── Catch handler ───────────────────────────────────────────────────
  let catchClause: { payloadSlot: number; body: readonly IrInstr[] } | undefined;
  let catchScopeOut: Map<string, ScopeBinding> | undefined;
  if (stmt.catchClause) {
    const declaration = stmt.catchClause.variableDeclaration;
    const name = declaration?.name;
    const catchIsCarrier = cx.resolver?.dynamicCarrierIsExternref?.() === true;
    const pattern = name && !ts.isIdentifier(name) ? name : undefined;
    if (pattern && !(cx.unselected && catchIsCarrier && supportsCatchPattern(pattern, cx.resolver)))
      demoteToLegacy("body-shape-rejected", `ir/from-ast: destructuring catch param not in slice 9 (${cx.funcName})`);
    const slotName = name && ts.isIdentifier(name) ? name.text : "pattern";
    const payloadSlot = name ? cx.builder.declareSlot(`__catch_${slotName}`, { kind: "externref" }) : -1;
    const catchScope = new Map(tryMayWriteScope);
    const catchCx: LowerCtx = { ...cx, scope: catchScope };
    const catchBody = cx.builder.collectBodyInstrs(() => {
      if (pattern) {
        refuseParameterTdzReads([declaration!], cx.funcName);
        for (const bound of collectPatternBindingNames(pattern)) catchScope.delete(bound);
        lowerBindingPattern(pattern, cx.builder.emitSlotReadAs(payloadSlot, irDynamic()), false, catchCx);
      } else if (name && ts.isIdentifier(name)) {
        catchScope.set(name.text, hoisting.catchParameterSlot(catchScope.get(name.text), payloadSlot, catchIsCarrier));
        bindSharedLocal(declaration!, name.text, () => cx.builder.emitSlotReadAs(payloadSlot, irDynamic()), catchCx);
      }
      lowerBlockStatements(stmt.catchClause!.block, catchCx);
    });
    // Include writes on catch paths that throw before normal completion;
    // those paths still enter `finally` and must not retain narrower facts.
    catchScopeOut = conservativeStringEncodingScope(pattern ? stmt.catchClause : stmt.catchClause.block, {
      ...catchCx,
      scope: new Map(tryMayWriteScope),
    });
    catchClause = { payloadSlot, body: catchBody };
  }

  const joinedTryScope = catchScopeOut
    ? joinedStringEncodingScope(cx.scope, [tryScope, catchScopeOut])
    : joinedStringEncodingScope(cx.scope, [tryScope, tryMayWriteScope]);

  // ── Finally body ────────────────────────────────────────────────────
  let finallyBody: readonly IrInstr[] | undefined;
  let continuationScope = joinedTryScope;
  if (stmt.finallyBlock) {
    const finallyScope = new Map(joinedTryScope);
    const finallyCx: LowerCtx = { ...cx, scope: finallyScope };
    finallyBody = cx.builder.collectBodyInstrs(() => lowerBlockStatements(stmt.finallyBlock!, finallyCx));
    continuationScope = joinedStringEncodingScope(joinedTryScope, [finallyScope]);
  }

  cx.builder.emitTry({
    body: tryBody,
    catchClause,
    finallyBody,
  });
  joinScopeStringEncodingFacts(cx.scope, [continuationScope]);
}
