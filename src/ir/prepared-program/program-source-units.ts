// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The body producer of `prepareIrProgramSources`: one terminal unit (a function declaration or a script's module-init)
// lowered from its AST and legalized, against the program-wide plans the producer prepared before any body.

import type { RealmNeeds } from "../analysis/object-flow/realm-needs.js";
import { importCallHelper, moduleHelper } from "../../shared/contracts/dynamic-import-helper.js";
import { importPhase } from "../../shared/import-calls.js";
import { type DynamicImports, isImportCall, unsupportedUseAt } from "../modules/dynamic-imports.js";
import { liftModuleHelper } from "../modules/import-call-lowering.js";
import { asyncModuleInit, importCallPlan, sourceIndex } from "./program-module-plans.js";
import { accessorFamily } from "../classes/shared-accessors.js";
import { rewriteBlocks } from "../passes/rewriting.js";
import { shareAccessors } from "../program/shared-accessor-bodies.js";
import type { SealedProgram } from "../classes/sealed-program.js";
import { identifierValueSymbol, isNonReferenceName } from "../../shared/binding-writes.js";
import {
  supportsIrBackendTargetCapability,
  type IrBackendTargetCapability,
  type IrBackendTargetProfile,
} from "../backend/legality.js";
import { lowerNumericBody } from "./numeric-bodies.js";
import { ts } from "../../ts-api.js";
import { staticRegExpPairEngineCompiles } from "../../regexp-compiler/static-pair.js";
import type { siteHomes } from "../modules/site-homes.js";
import type { BlockFunctionVars } from "../functions/annexb-block-function-values.js";
import { sourceBooleanAnyResult, assertSourceBooleanAnyReturns } from "../../frontend/boolean-return-boundary.js";
import { completesWithUndefined } from "../eval/eval-completion.js";
import {
  checkerScalar,
  nativeDynamicLane,
  type ProgramDynamicContracts,
  type RefusalOwners,
} from "../dynamic/source-dynamic-contracts.js";
import { generatorLoweringOption, suspendsAtAwait } from "../async/generator-selection.js";
import type { IrVecLowering } from "../backend/handles.js";
import type { IrDerivedUnitProvenance, IrSourceId } from "../identity.js";
import { nearestKnownUnit } from "../../shared/contracts/identity-values.js";
import type { ValType } from "../../wasm/model/instructions.js";
import type { LiftedFunctionHost } from "../functions/lifted-helper-function.js";
import type { ProgramAbiDerivedUnitRecord } from "../program/abi.js";
import { endsProgramStartup, ownSources } from "../realm-library/program-parts.js";
import { liftSharedFunctions } from "../objects/shared-functions.js";
import type { TypeOracle } from "../../checker/oracle.js";
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import {
  lowerFunctionAstToIr,
  type AstToIrOptions,
  type CodeStrictness,
  type IrFromAstResolver,
  type IrFunctionSourceMapContext,
} from "../from-ast.js";
import type { IrBindingId, IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { IrUnitInventory } from "../../shared/contracts/ir-unit-inventory.js";
import type { buildIrPlanningIdentityContext } from "../planning-identity.js";
import { restrictedGlobalLexicalName } from "../../shared/script-lexical-names.js";
import { makeModuleInitSynthetic, makeUnitSynthetic } from "../modules/module-init.js";
import { importMetaDeclaration, type ImportMetaHome } from "../modules/import-meta.js";
import { moduleNamespaceObject } from "../modules/module-namespace-objects.js";
import { isResolvedBinding, type ModuleExports } from "../modules/module-export-resolution.js";
import { bigIntOperandOption, bindingDeclarationCandidates } from "../modules/module-bindings.js";
import type { IrDirectCallLoweringPlan, IrDirectCallSignature, ModuleBindingGlobal } from "../ast-lowering-plans.js";
import type { PreparedIrFunction as IrFunction } from "../runtime/contracts/prepared.js";
import { irDynamic, irVal, type IrType } from "../core/types.js";
import { demoteToLegacy } from "../outcomes.js";
import { irRuntimeFuncRef, irUnitFuncRef } from "../core/callable-bindings.js";
import type { AbortBodies } from "../control-flow/abort-bodies.js";
import { throughClosures } from "../functions/unmade-callees.js";
import { PreparedIrProgramInvariantError } from "../program/errors.js";
import type { RuntimeManifestPolicy } from "../../runtime/contracts/provider-policy.js";
import type { instantiation, PreparedSourceGlobal } from "./program-source-globals.js";
import { sourceCallableUnit } from "../functions/function-declaration-values.js";
import { readsInnerClassName } from "../classes/class-binding-reads.js";
import { isClassMemberDeclaration } from "../classes/class-values.js";
import { classInitializerCode, classInitializerOf } from "../classes/class-initializer-units.js";
import { isLiteralFunctionSite, type LiteralDynamicCodeReceipt } from "../eval/literal-dynamic-code.js";
import { literalFunctionDeclaration } from "../eval/function-site-texts.js";
import type { SourceClosureInvocationPlan } from "../functions/source-closure-invocation.js";
import { prepareNativeStringOutputResolver } from "../../frontend/builtins/prepare-string-output.js";
import type { NativeAsyncSourceFamilies } from "./program-native-async-source.js";
import type { IrPromiseDelayLoweringPlan, IrPromiseDelayLoweringPlans } from "../async/promise-delay-lowering.js";

type TerminalUnit = IrUnitInventory["terminalUnits"][number];

/** What the producer prepared before any body. */
export interface SourceUnitLowering extends ReturnType<typeof instantiation> {
  readonly input: {
    readonly entrySource: ts.SourceFile;
    readonly entrySourceGoal?: "script" | "module";
    readonly checker: ts.TypeChecker;
    readonly oracle?: TypeOracle;
    readonly policy: RuntimeManifestPolicy;
    readonly sourceFiles: readonly ts.SourceFile[];
    readonly freezesBuiltIns?: boolean;
    readonly guardsKeys?: boolean;
    readonly virtualFilenames?: ReadonlyMap<string, string>;
  };
  readonly identity: ReturnType<typeof buildIrPlanningIdentityContext>;
  readonly allocations: AllocSiteRegistry;
  readonly numericBodies: Parameters<typeof lowerNumericBody>[2];
  readonly dynamicContracts: ProgramDynamicContracts;
  readonly signatures: ReadonlyMap<IrUnitId, IrDirectCallSignature>;
  readonly bodyResults: ReadonlyMap<IrUnitId, IrType | null>;
  readonly globals: readonly PreparedSourceGlobal[];
  readonly globalsIn: (source: IrSourceId) => readonly PreparedSourceGlobal[];
  readonly globalByDeclaration: ReadonlyMap<ts.Node, PreparedSourceGlobal>;
  readonly initialized: (unit: IrUnitId, binding: IrBindingId) => boolean;
  /** (#8948) Where the program has sealed constructors. */
  readonly sealed?: SealedProgram;
  /** (#9568) For a backend that manages memory itself. */
  readonly temporaryConstructions?: ReadonlySet<ts.Node>;
  readonly becomesText?: (fn: ts.Node) => boolean;
  readonly needs?: Pick<RealmNeeds, "neverRuns">;
  /** Each source's Prepared module-init statements (`preparedModuleInitPopulations`). */
  readonly moduleInitStatements: ReadonlyMap<ts.SourceFile, readonly ts.Statement[]>;
  /** The program's export resolution (`createModuleExports`). */
  readonly moduleExports: ModuleExports;
  readonly exportedUnits: ReadonlySet<IrUnitId>;
  readonly closureInvocations: ReadonlyMap<ts.CallExpression, SourceClosureInvocationPlan>;
  readonly closureCallableParameters: ReadonlySet<ts.Node | undefined>;
  readonly blockFunctionVars: BlockFunctionVars | undefined;
  readonly siteHomes: ReturnType<typeof siteHomes>;
  readonly directCalls: ReadonlyMap<ts.CallExpression, IrDirectCallLoweringPlan>;
  /** (#8855) `receiverlessFunctions` of the direct calls. */
  readonly receiverless: ReadonlySet<ts.Node>;
  readonly nativeFamily: NativeAsyncSourceFamilies | undefined;
  readonly nativeStringValues: boolean;
  readonly nativeStringOutput: boolean;
  /** The native Promise-delay plans by source, when that projection is selected. */
  readonly promiseDelaysBySource: ReadonlyMap<ts.SourceFile, IrPromiseDelayLoweringPlans> | undefined;
  readonly certifiedDelays: ReadonlyMap<IrUnitId, IrPromiseDelayLoweringPlan>;
  /** The source-map context of a unit's body, when a source map is captured. */
  readonly sourceMap: ((unit: TerminalUnit) => IrFunctionSourceMapContext) | undefined;
  /** (#7354 U) The `unlowerableBodies` policy, when switched on. */
  readonly abortBodies: AbortBodies | undefined;
  /** (#8894) What the program's `import()` calls load. */
  readonly imports: DynamicImports;
  /** (#7363, #7487) Each literal eval site's called source and each `Function` site's source. */
  readonly literalCode: Pick<
    LiteralDynamicCodeReceipt,
    | "sources"
    | "typeErrorEvalSites"
    | "evalCalls"
    | "localEvalVars"
    | "privateEvalSites"
    | "syntaxErrorEvalSites"
    | "syntaxErrorFunctionSites"
    | "guardedSites"
    | "functionSites"
    | "knownFunctionSites"
    | "completionSources"
    | "publishingEvalSources"
  >;
}

type LoweredSourceUnit = {
  readonly lowered: ReturnType<typeof lowerFunctionAstToIr>;
  readonly functions: readonly IrFunction[];
};

/** (#8948) What the lowering asks in a program with sealed constructors. */
function sealedResolver(
  { sites: sealedSites, bodiesOf: sealedBodiesOf, changesType, oneRunHome }: SealedProgram,
  unitBinding: (global: PreparedSourceGlobal) => ModuleBindingGlobal,
  closureCodeStrictness: CodeStrictness,
  { localNeedsDynamicCarrier }: Pick<IrFromAstResolver, "localNeedsDynamicCarrier">,
): Partial<IrFromAstResolver> {
  return {
    sealedSites,
    sealedBodiesOf,
    oneRunHome(name, scope) {
      const home = oneRunHome(name, scope);
      return home && unitBinding(home);
    },
    closureCodeStrictness,
    localNeedsDynamicCarrier: (local) =>
      localNeedsDynamicCarrier?.(local) === true || (ts.isVariableDeclaration(local) && changesType(local)),
  };
}

/** (#8722) The sources that run code at startup, in order, without what an `eval`, `Function` or `import()` call runs. */
const startupSourcesOf = ({ identity, literalCode, imports }: SourceUnitLowering): readonly ts.SourceFile[] =>
  identity.inventory.sources
    .map(({ id }) => identity.sourceFileBySourceId.get(id)!)
    .filter(
      (source) =>
        identity.moduleInitUnitIdBySourceFile.has(source) &&
        !literalCode.sources.has(source) &&
        !imports.deferred.has(source),
    );

/** `unit`'s body lowered from its AST, and its functions legalized. */
export function lowerSourceUnit(lowering: SourceUnitLowering, unit: TerminalUnit): LoweredSourceUnit {
  const { identity, nativeFamily } = lowering;
  const family = nativeFamily?.functions.get(unit.id);
  if (family) nativeFamily!.assertCurrent(unit.id);
  // A native async family's or a certified Promise-delay's frame is planned around the bodies it holds.
  if (family || lowering.certifiedDelays.has(unit.id))
    return lowerUnitOnce({ ...lowering, needs: undefined }, unit, family, undefined);
  const { abortBodies } = lowering;
  if (!abortBodies) return lowerUnitOnce(lowering, unit, undefined, undefined);
  // A script's module-init has no declaration: a refusal no function inside it owns stays the program's.
  const declaration = identity.declarationByUnitId.get(unit.id);
  const result = abortBodies.lower(lowering.allocations, declaration, () =>
    lowerUnitOnce(lowering, unit, undefined, abortBodies),
  );
  abortBodies.report(result.functions, sourceFunctionOf(identity, result.lowered.liftedUnitProvenance));
  return result;
}

const isShorthandName = (node: ts.Identifier): boolean =>
  ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node;

/**
 * The top-level `let` or `const` of the Script `source` that `node` names where a lib declaration hides it, which it can
 * even when its own declaration has a source symbol.
 */
function hiddenScriptLexical(
  { input, globalByDeclaration }: SourceUnitLowering,
  source: ts.SourceFile,
  node: ts.Identifier,
  declarations: readonly (ts.Declaration | undefined)[],
): SourceUnitLowering["globals"][number] | undefined {
  if (
    input.policy.target === "host" ||
    !(source.flags & ts.NodeFlags.JavaScriptFile) ||
    ts.isExternalModule(source) ||
    source !== node.getSourceFile() ||
    !declarations.some(Boolean) ||
    declarations.some((declaration) => declaration && !declaration.getSourceFile().isDeclarationFile) ||
    (isNonReferenceName(node) && !isShorthandName(node))
  )
    return undefined;
  const matches = source.statements.flatMap((statement) =>
    ts.isVariableStatement(statement) && statement.declarationList.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)
      ? statement.declarationList.declarations.filter(({ name }) => ts.isIdentifier(name) && name.text === node.text)
      : [],
  );
  return matches.length === 1 ? globalByDeclaration.get(matches[0]!) : undefined;
}

function lowerUnitOnce(
  lowering: SourceUnitLowering,
  unit: TerminalUnit,
  family: ReturnType<NativeAsyncSourceFamilies["functions"]["get"]>,
  abortBodies: AbortBodies | undefined,
): LoweredSourceUnit {
  const { input, identity, dynamicContracts } = lowering;
  const isAborted = (fn: ts.Node): boolean => hasAbortBody(lowering, abortBodies, fn);
  const source = identity.sourceFileBySourceId.get(unit.sourceId)!;
  // A home as this unit reads it; `initialized`: the read comes after the binding's initialization.
  const unitBinding = (global: PreparedSourceGlobal, initialized = false): ModuleBindingGlobal => ({
    ...global.binding,
    ownerUnitId: unit.id,
    ...(initialized || lowering.initialized(unit.id, global.binding.globalRef.binding.bindingId)
      ? { omitTdzReadCheck: true as const }
      : {}),
  });
  const homeOf = (declaration: ts.Node): ModuleBindingGlobal | undefined => {
    const global = lowering.globalByDeclaration.get(declaration);
    return global && unitBinding(global);
  };
  const importMetaHome = (module: ts.SourceFile): ImportMetaHome | undefined => {
    const declaration = importMetaDeclaration(module);
    const home = declaration && homeOf(declaration);
    const filename = input.virtualFilenames?.get(module.fileName);
    return home && filename ? { ...home, filename } : home;
  };
  const resolveBinding = (node: ts.Identifier, writeValue?: ts.Expression): ModuleBindingGlobal | undefined => {
    const shorthand = isShorthandName(node);
    const symbol = identifierValueSymbol(input.checker, node);
    const imported = symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0;
    // (#7688) A script var named like a lib global (`var Node`) is not the symbol's value declaration: lib's is.
    const declarations = imported
      ? [lowering.moduleExports.importedDeclaration(symbol)]
      : shorthand
        ? [symbol?.valueDeclaration, ...(symbol?.declarations ?? [])]
        : bindingDeclarationCandidates(node, input.checker, "with-for-in-of-heads");
    const inner = declarations.find((home) => home && readsInnerClassName(input.checker, node, home));
    const global =
      (inner && lowering.siteHomes.get(inner as ts.ClassDeclaration)) ??
      lowering.blockFunctionVars?.resolve(node, symbol) ??
      declarations.map((declaration) => declaration && lowering.globalByDeclaration.get(declaration)).find(Boolean) ??
      (imported ? undefined : hiddenScriptLexical(lowering, source, node, declarations));
    if (!global) return undefined;
    if (writeValue && !global.identity.mutable)
      demoteToLegacy("type-resolution-unsupported", `write to immutable module binding ${node.text}`);
    // A module's namespace object exists before any code runs; its slot answers `import()` alone (`importedNamespace`).
    const initialized = inner !== undefined || declarations.some((home) => home && ts.isSourceFile(home));
    return unitBinding(global, initialized);
  };
  const { sealed } = lowering;
  const codeStrictness: CodeStrictness = (code) => {
    const strictness = dynamicContracts.codeStrictness(code);
    const unitId = strictness.ambientThisStrict === false ? identity.unitIdByDeclaration.get(code) : undefined;
    return unitId && sealed?.receivesObject(unitId) ? { ...strictness, ambientThisStrict: true } : strictness;
  };
  const calledConstants = new Set<IrUnitId>();
  const resolver: IrFromAstResolver = {
    sourceClosureInvocation: (expression) => lowering.closureInvocations.get(expression),
    sourceClosureCallableParameter: (node) => lowering.closureCallableParameters.has(node),
    resolveModuleBinding: resolveBinding,
    resolveNamespaceExport: (access) => {
      const declaration = lowering.moduleExports.namespaceMember(access);
      return declaration && isResolvedBinding(declaration) ? homeOf(declaration) : undefined;
    },
    declarationHome: homeOf,
    importMetaHome: () => importMetaHome(source),
    ownsScriptVarProperty: dynamicContracts.declaresGlobalProperty,
    readsScriptVarProperty: (node) =>
      dynamicContracts.evalGlobalNames.has(node.text) || dynamicContracts.scriptVarProperties?.resolves(node) === true,
    readsEvalGlobalProperty: (node) => dynamicContracts.evalGlobalNames.has(node.text),
    // A single eval can contain both private lexical declarations and Annex B
    // copies. Only declarations in the publication plan own a global cell.
    ownsEvalVar: (node) =>
      (ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node)) &&
      !!node.name &&
      ts.isIdentifier(node.name) &&
      lowering.literalCode.publishingEvalSources.get(node.getSourceFile())?.has(node.name.text) === true,
    scriptPropertyMayBeAbsent: dynamicContracts.scriptVarProperties?.mayBeAbsent,
    scriptVarModel: () => "with-for-in-of-heads",
    restrictedGlobal: () =>
      source === input.entrySource && input.entrySourceGoal === "script"
        ? restrictedGlobalLexicalName(source)?.text
        : undefined,
    // (#7363) A called eval source makes none, so a call of it never remakes a function object.
    moduleInitFunctionValues: () => lowering.functionsOf(unit.id),
    moduleInitNamespaceObjects: () =>
      lowering
        .modulesOf(unit.id)
        .flatMap((module) => moduleNamespaceObject(module, lowering.moduleExports, homeOf) ?? []),
    moduleInitImportMetas: () => lowering.modulesOf(unit.id).flatMap((module) => importMetaHome(module) ?? []),
    importedNamespace: () => homeOf(source),
    asyncModuleInit: () => asyncModuleInit(lowering, source, unit.id),
    literalLocalEvalVar: (call) => lowering.literalCode.localEvalVars.get(call),
    literalEvalCalledInit: (call) => {
      const outcome = lowering.literalCode.privateEvalSites.get(call);
      if (outcome) return { init: null, completion: false, tdz: outcome === "tdz" };
      const called = lowering.literalCode.evalCalls.get(call);
      if (!called) return undefined;
      const unitId = identity.moduleInitUnitIdBySourceFile.get(called);
      const completion = lowering.literalCode.completionSources.has(called);
      if (completion && !unitId && !completesWithUndefined(called.statements))
        throw new PreparedIrProgramInvariantError(
          "invalid-prepared-data",
          "an eval completion with a value has no called unit",
        );
      const varNames = lowering.literalCode.publishingEvalSources.get(called);
      const declarations = new Map<string, ts.FunctionDeclaration>();
      if (varNames) {
        // EvalDeclarationInstantiation uses the last function of each name, in the
        // source order of those winning declarations.
        for (const fn of called.statements.filter(ts.isFunctionDeclaration)) {
          const name = fn.name!.text;
          declarations.delete(name);
          declarations.set(name, fn);
        }
      }
      return {
        init: unitId ? irUnitFuncRef({ unitId, name: identity.terminalByUnitId.get(unitId)!.displayName }) : null,
        completion,
        varNames: varNames && [...varNames].filter((name) => !declarations.has(name)),
        functions: [...declarations].map(([name, fn]) => ({
          name,
          value: sourceCallableUnit(identity, lowering.signatures, fn),
        })),
      };
    },
    importCall: (call) => {
      const unsupported = unsupportedUseAt(call);
      if (unsupported !== undefined) demoteToLegacy("body-shape-rejected", unsupported);
      if (!isImportCall(call) || !lowering.imports.sitesOf.has(source)) return undefined;
      const evaluated = lowering.imports.evaluated.get(call);
      return irRuntimeFuncRef(
        evaluated
          ? moduleHelper("namespace", sourceIndex(identity, evaluated))
          : importCallHelper(sourceIndex(identity, source), importPhase(call)),
      );
    },
    literalEvalTypeError: (site) => lowering.literalCode.typeErrorEvalSites.has(site),
    literalSyntaxError: (site) => {
      const { syntaxErrorEvalSites, syntaxErrorFunctionSites } = lowering.literalCode;
      if (ts.isCallExpression(site) && syntaxErrorEvalSites.has(site)) return "Invalid eval source";
      return syntaxErrorFunctionSites.has(site) ? "Invalid function source" : undefined;
    },
    literalFunction: (site) => {
      const { functionSites, knownFunctionSites, guardedSites } = lowering.literalCode;
      const source = functionSites.get(site);
      const sources = source ? [{ pieces: undefined, source }] : knownFunctionSites?.get(site);
      return (
        sources && {
          guarded: !source || guardedSites?.has(site) === true,
          candidates: sources.map(({ pieces, source }) => ({
            pieces,
            unit: sourceCallableUnit(identity, lowering.signatures, literalFunctionDeclaration(source)),
          })),
        }
      );
    },
    sourceCallableUnit: (declaration) => sourceCallableUnit(identity, lowering.signatures, declaration),
    scriptBlockFunctionVar: (declaration) =>
      resolver.ownsEvalVar!(declaration) ? "property" : lowering.blockFunctionVars?.writtenBy(declaration),
    siteHome: (site) => lowering.siteHomes.get(site)?.binding.globalRef,
    preparedAsyncAwaitSite: (awaitExpression) => {
      const resultType = checkerScalar(input.checker, awaitExpression);
      const operand = awaitExpression.expression;
      const operandType = dynamicContracts.lowersDynamic(operand)
        ? irDynamic()
        : (checkerScalar(input.checker, operand) ?? irVal({ kind: "externref" }));
      return resultType ? { resultType, operandType } : null;
    },
    ...family?.resolver,
    ...dynamicContracts.resolver,
    // `startupPrologues` keeps an initializer for the first source, and for the first of the program's own.
    realmBuiltinCaller: () =>
      dynamicContracts.resolver.realmBuiltinCaller?.() === true && source === startupSourcesOf(lowering)[0],
    freezesBuiltIns: () => input.freezesBuiltIns === true && source === ownSources(startupSourcesOf(lowering))[0],
    ...(sealed && sealedResolver(sealed, unitBinding, codeStrictness, dynamicContracts.resolver)),
    temporaryConstructions: lowering.temporaryConstructions,
    becomesText: lowering.becomesText,
    endsStartup: () => source === startupSourcesOf(lowering).at(-1) && endsProgramStartup(source),
    // A source that awaits is a module, also without an import or export: a Script that does is refused.
    errorEndsStartup: () =>
      (ts.isExternalModule(source) || suspendsAtAwait(source)) && startupSourcesOf(lowering).includes(source),
    abortedBody: isAborted,
    ...(abortBodies && { refusedCode: (node) => abortBodies.messageOf(node) }),
    callsConstant: (unitId) => calledConstants.add(unitId),
  };
  const moduleInit = unit.kind === "module-init";
  // (#7840) The module-init also evaluates the class statements; their code is their members', each its own unit's.
  const population = moduleInit ? (identity.moduleInitPopulationBySourceFile.get(source) ?? []) : undefined;
  // (#8336) An initializer unit runs its class's field initializers, and is lowered from no source function.
  const initializer = classInitializerOf(identity, unit);
  const declaration = population
    ? makeModuleInitSynthetic(lowering.moduleInitStatements.get(source)!)
    : initializer
      ? makeUnitSynthetic(unit.displayName, [])
      : identity.declarationByUnitId.get(unit.id)!;
  if (!ts.isFunctionDeclaration(declaration) && !isClassMemberDeclaration(declaration))
    demoteToLegacy("type-resolution-unsupported", `missing declaration producer for ${unit.kind}`);
  if (lowering.receiverless.has(declaration) && !isAborted(declaration))
    demoteToLegacy(
      "type-resolution-unsupported",
      `a direct call of ${unit.displayName} installs no receiver for its 'this'`,
    );
  const sourceRoots = population ?? (initializer ? classInitializerCode(initializer) : declaration);
  const home = ts.isFunctionDeclaration(declaration) ? lowering.globalByDeclaration.get(declaration) : undefined;
  Object.assign(resolver, prepareSourceBuiltinResolvers(lowering));
  const signature = lowering.signatures.get(unit.id);
  const options: AstToIrOptions = {
    booleanReturnBoundary: sourceBooleanAnyResult(input.checker, declaration) ? declaration : undefined,
    ownerUnitId: unit.id,
    ...(lowering.sourceMap === undefined ? {} : { sourceMap: lowering.sourceMap(unit) }),
    funcName: unit.displayName,
    exported: lowering.exportedUnits.has(unit.id),
    ...(initializer
      ? { classInitializer: initializer, functionCodeStrict: true }
      : codeStrictness(moduleInit ? source : declaration)),
    identityContext: identity,
    checker: input.checker,
    oracle: input.oracle,
    allocRegistry: lowering.allocations,
    directCalls: lowering.directCalls,
    resolver:
      lowering.nativeStringOutput && !family
        ? { ...resolver, ...prepareNativeStringOutputResolver(input.checker, declaration) }
        : resolver,
    ...(lowering.nativeStringValues ? { stringNumericCoercion: "number-boundary" as const } : {}),
    numericThrow: "number-boundary",
    unselected: true,
    // (#7874) A generator that owns a refusal gets no frame: it is lowered as before, the abort its whole body.
    ...generatorLoweringOption(nativeDynamicLane(input.policy) && !isAborted(declaration)),
    // (#8038) A generator's call and (#8151) an arguments object read its own function object, held by an unwritten home.
    ...(home && !home.identity.mutable ? { ownFunctionObject: unitBinding(home) } : {}),
    ...(lowering.promiseDelaysBySource ? { promiseDelays: lowering.promiseDelaysBySource.get(source) } : {}),
    ...(family ? { logicalVectorTypes: family.logicalVectorTypes } : {}),
    ...(moduleInit
      ? {
          moduleInitUnit: true,
          evalCompletion: lowering.literalCode.completionSources.has(source),
          returnTypeOverride: lowering.literalCode.completionSources.has(source) ? irDynamic() : null,
          moduleBindings: new Map(
            lowering
              .globalsIn(unit.sourceId)
              .map((global) => [global.binding.globalName, { ...global.binding, ownerUnitId: unit.id }]),
          ),
        }
      : { paramTypeOverrides: signature!.params, returnTypeOverride: lowering.bodyResults.get(unit.id)! }),
  };
  const own =
    (unit.kind === "top-level-function" || moduleInit) &&
    !sealed &&
    !family &&
    !lowering.needs &&
    !lowering.nativeStringOutput &&
    nativeDynamicLane(input.policy) &&
    ts.isFunctionDeclaration(declaration)
      ? lowerNumericBody(declaration, options, lowering.numericBodies)
      : lowerFunctionAstToIr(declaration, options);
  const reached = throughClosures(own, calledConstants);
  const lowered = sealed ? sealed.withUnreached(unit.id, reached, lowering.allocations) : reached;
  assertSourceBooleanAnyReturns(input.checker, declaration, lowered.main);
  if (
    lowering.certifiedDelays.has(unit.id) &&
    (lowered.lifted.length !== 0 || lowered.liftedUnitProvenance.length !== 0)
  )
    throw new PreparedIrProgramInvariantError(
      "invalid-prepared-data",
      `certified native Promise-delay ${unit.id} fabricated support bodies or provenance`,
    );
  const functions = dynamicContracts.legalize(
    sourceRoots,
    [lowered.main, ...lowered.lifted],
    refusalOwners(lowering, abortBodies, lowered.liftedUnitProvenance, source),
    (call) =>
      isLiteralFunctionSite(lowering.literalCode, call) ||
      (ts.isCallExpression(call) && dynamicContracts.conversions.preparedConversionCall(call)),
  );
  // Resolve named accesses and calls before any of their literal operands can become captures.
  const shared =
    !input.guardsKeys &&
    !lowering.sourceMap &&
    nativeDynamicLane(input.policy) &&
    shareAccessors(lowered.lifted, functions, {
      familyOf: accessorFamily,
      allocations: lowering.allocations,
      readBase: dynamicContracts.readBaseDemand,
      rewriteBlocks,
    });
  if (!shared) return { lowered, functions };
  return {
    functions: shared.functions,
    lowered: {
      ...lowered,
      main: shared.functions[0]!,
      lifted: shared.functions.slice(1),
      liftedUnitProvenance: lowered.liftedUnitProvenance.filter(({ id }) => shared.retained(id)),
    },
  };
}

/**
 * (#8402) The source function the body of a lowered unit is written in: the unit's own declaration or, for a body the
 * lowering lifted out of another (`lifted`), the one its nearest parent has. None for top-level code.
 */
const sourceFunctionOf = (
  identity: SourceUnitLowering["identity"],
  lifted: readonly IrDerivedUnitProvenance[],
): ((unit: IrUnitId) => ts.Node | undefined) => nearestKnownUnit(lifted, identity.declarationByUnitId);

/** Whether `node` gets the abort body: its own was refused, or nothing runs it. */
const hasAbortBody = ({ needs }: SourceUnitLowering, abortBodies: AbortBodies | undefined, node: ts.Node): boolean =>
  abortBodies?.has(node) === true || needs?.neverRuns(ts.getOriginalNode(node)) === true;

const refusalOwners = (
  lowering: SourceUnitLowering,
  abortBodies: AbortBodies | undefined,
  lifted: readonly IrDerivedUnitProvenance[],
  source?: ts.SourceFile,
): RefusalOwners => {
  const { identity } = lowering;
  const sourceOf = sourceFunctionOf(identity, lifted);
  return {
    declarationOf: (id) => identity.declarationByUnitId.get(id),
    sourceOf,
    aborted: (node) => hasAbortBody(lowering, abortBodies, node),
    abortSite: (fn, reason, shared) => abortBodies?.site(fn, reason, shared, sourceOf(fn.unitId) ?? source),
  };
};

/** Preserve exact original lifted provenance before admitting derived records. */
export function appendLiftedSourceProvenance(
  provenanceRecords: readonly IrDerivedUnitProvenance[],
  units: SourceUnitLowering["identity"]["unitByUnitId"],
  unit: TerminalUnit,
  derivedUnits: ProgramAbiDerivedUnitRecord[],
): void {
  for (const provenance of provenanceRecords) {
    if ("sourceUnit" in provenance) {
      const sourceUnit = units.get(provenance.id);
      if (
        !sourceUnit ||
        sourceUnit.sourceId !== unit.sourceId ||
        sourceUnit.lexicalOwnerId !== provenance.parentId ||
        sourceUnit.ordinal !== provenance.ordinal
      )
        throw new PreparedIrProgramInvariantError(
          "invalid-prepared-data",
          `lifted source ${provenance.id} contradicts the original inventory`,
        );
    } else derivedUnits.push({ ...provenance, sourceId: unit.sourceId, terminalOwnerId: unit.id });
  }
}

/**
 * (#7777) The lowered `functions` with the program's shared functions (`shared-functions.ts`), lifted
 * into their unit `owner` (`sharedFunctionOwners`), and the helpers' provenance. A derived unit's id is its parent and ordinal,
 * and `derivedUnits` holds every one the initializer's own lowering made, so the ordinals past its greatest are free
 * (a source closure numbered from the same counter is an inventory unit, with an id of its own).
 */
export function liftSourceSharedFunctions(
  lowering: SourceUnitLowering,
  owner: IrUnitId,
  functions: readonly IrFunction[],
  derivedUnits: readonly ProgramAbiDerivedUnitRecord[],
): { readonly functions: IrFunction[]; readonly provenance: readonly IrDerivedUnitProvenance[] } {
  const ordinals = derivedUnits.filter((unit) => unit.parentId === owner).map((unit) => unit.ordinal);
  const host: LiftedFunctionHost = {
    builder: { id: { unitId: owner } },
    liftedCounter: { value: Math.max(-1, ...ordinals) + 1 },
    lifted: [],
    liftedUnitProvenance: [],
    allocRegistry: lowering.allocations,
  };
  // No source function holds a helper: it is the program's, not a unit's.
  const owners = refusalOwners(lowering, lowering.abortBodies, []);
  const legalize = (helper: IrFunction) => lowering.dynamicContracts.legalizeDerived(helper, owners);
  const plan = importCallPlan(lowering);
  const liftImport = (symbol: string) => liftModuleHelper(host, symbol, plan);
  return {
    functions: liftSharedFunctions(functions, host, legalize, liftImport),
    provenance: host.liftedUnitProvenance,
  };
}

const PREPARED_LANE: IrBackendTargetProfile = Object.freeze({ backend: "wasmgc", target: "standalone" });
const PREPARED_LANE_CAPABILITIES: ReadonlySet<IrBackendTargetCapability> = new Set([
  "number-to-string",
  "native-dynamic-to-number",
]);

/**
 * (#8369) from-ast asks for a layout before it types a vector. The physical plan reserves the types after lowering
 * (`native-vector-resources.ts`), so a vector stays logical here: its indices name no type.
 */
function logicalNumberVector(element: ValType): IrVecLowering | null {
  if (element.kind !== "f64") return null;
  return { vecStructTypeIdx: -1, arrayTypeIdx: -1, lengthFieldIdx: 0, dataFieldIdx: 1, elementValType: element };
}

/** Combine source-owned call/read plans; no physical provider is selected here. */
function prepareSourceBuiltinResolvers({ input, dynamicContracts: provenance }: SourceUnitLowering) {
  return {
    ...provenance.conversions,
    preparedOrdinaryPropertyRead: provenance.preparedOrdinaryPropertyRead,
    preparedRealmLiteral: provenance.preparedRealmLiteral,
    ...(nativeDynamicLane(input.policy)
      ? {
          resolveVecForElement: logicalNumberVector,
          elementExists: provenance.numberVectors.hasElement,
          numberVectors: provenance.numberVectors,
          // The lane capabilities this path binds, through the backend legality rule; every other one stays
          // unanswered. (#7354 T) The native number formatter (Str2-c): a `+` of a string and a number converts the
          // number like a template does. (#7375) ToNumber of a boxed boolean / string compound right-hand side.
          supportsBackendCapability: (capability: IrBackendTargetCapability) =>
            (input.policy.stringConst?.storage === "native" &&
              (capability === "native-regexp" || capability === "native-regexp-object")) ||
            (PREPARED_LANE_CAPABILITIES.has(capability) &&
              supportsIrBackendTargetCapability(PREPARED_LANE, capability)),
          nativeRegExpCompiles: staticRegExpPairEngineCompiles,
          ...bigIntOperandOption(input.checker), // (#7525) refuse it by name
        }
      : {}),
  };
}
