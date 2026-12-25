// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { directlyWrittenIdentifier } from "../../shared/binding-writes.js";
import { hasStartupWork } from "../program/startup.js";
import { restrictedGlobalLexicalName } from "../../shared/script-lexical-names.js";
import { ts } from "../../ts-api.js";
import { isStaticElement } from "../../shared/class-syntax.js";
import { irModuleGlobalBindingId, irModuleTdzGlobalBindingId } from "../abi-bindings.js";
import { irUnitCallableBindingId } from "../callable-bindings.js";
import { createIrBindingId, type BuildIrUnitInventoryOptions, type IrBindingId, type IrSourceId } from "../identity.js";
import {
  declarationValueBindings,
  exportsAsValue,
  globalFunctionBindings,
  type CarrierExportProgram,
  type ValueDeclaration,
} from "../functions/function-declaration-values.js";
import { templateBindings } from "../arrays/template-homes.js";
import { blockFunctionBindings, blockFunctionFirstOrdinal } from "../functions/annexb-block-function-values.js";
import { annexBBlockFunctions, type AnnexBBlockFunction } from "../../shared/annexb-block-functions.js";
import { importsName } from "./module-declares.js";
import { moduleBindingDeclarations, type IrModuleBindingDeclaration } from "./module-bindings.js";
import { bindingDeclarationList } from "../bindings/binding-pattern-plan.js";
import {
  isGlobalConstantVar,
  isModuleInitGlobalDeclaration,
  moduleBindingDeclarationOrder,
} from "./module-init-vars.js";
import type { DeclaredGlobalKey } from "../../shared/contracts/provided-global-name.js";
import { liveFunctionDeclaration, sharesFunctionBinding } from "./script-function-bindings.js";
import type { ScriptVarModel } from "../../shared/var-declaration-lists.js";
import type { IrPlanningIdentityContext } from "../planning-identity.js";

import type {
  IrModuleInitTarget,
  IrModuleInitInvocationKind,
  IrModuleInitInvocationPolicy,
  IrModuleBindingDeclarationKind,
  IrModuleInitBindingIntent,
  IrModuleInitLiveSeedIntent,
  IrModuleInitEvaluationKind,
  IrModuleInitEvaluationEntry,
  IrModuleInitExportIntent,
  IrModuleInitPlanGapCode,
  IrModuleInitPlanGap,
  IrModuleInitPlan,
} from "../program/startup.js";
export type {
  IrModuleInitTarget,
  IrModuleInitInvocationKind,
  IrModuleInitInvocationPolicy,
  IrModuleBindingDeclarationKind,
  IrModuleInitBindingIntent,
  IrModuleInitLiveSeedIntent,
  IrModuleInitEvaluationKind,
  IrModuleInitEvaluationEntry,
  IrModuleInitExportIntent,
  IrModuleInitPlanGapCode,
  IrModuleInitPlanGap,
  IrModuleInitPlan,
} from "../program/startup.js";

export type IrModuleInitPlanInvariantCode =
  | "source-record-mismatch"
  | "duplicate-binding"
  | "duplicate-live-seed"
  | "duplicate-evaluation"
  | "non-canonical-order"
  | "invalid-invocation"
  | "invalid-source-range";

export class IrModuleInitPlanInvariantError extends Error {
  constructor(
    readonly code: IrModuleInitPlanInvariantCode,
    message: string,
  ) {
    super(message);
    this.name = "IrModuleInitPlanInvariantError";
  }
}

export interface BuildIrModuleInitPlanInput {
  readonly sourceFile: ts.SourceFile;
  readonly checker: ts.TypeChecker;
  readonly identityContext: IrPlanningIdentityContext;
  readonly target: IrModuleInitTarget;
  readonly deferTopLevelInit: boolean;
  /** (#7354 F1b, #7840) The declarations read as values whose homes this script's bindings hold. */
  readonly declarationValues?: readonly ValueDeclaration[];
  /** (#8825) The class whose definition gives a source startup work where no other statement does. */
  readonly evaluatedClass?: BuildIrUnitInventoryOptions["evaluatedClass"];
  /** Whether (#8825) a class's binding (`class-binding-reads.ts`) or (#8894) a module's namespace needs a TDZ slot. */
  readonly needsTdzSlot?: (declaration: ts.ClassDeclaration | ts.SourceFile) => boolean;
  /** (#7829) The program's carrier-export projection (`exportsAsValue`); absent: none. */
  readonly carrierExports?: CarrierExportProgram;
  /**
   * Its call site runs the source, not startup: (#7363) it holds a literal eval's text (`literal-dynamic-code.ts`), or
   * (#8894) only an `import()` reaches it.
   */
  readonly called?: boolean;
  /** (#7377) Which `var` lists declare script vars (`isModuleInitVarList`): the pipeline's own model. */
  readonly scriptEntry?: boolean;
  readonly scriptVarModel: ScriptVarModel;
  readonly evalVarProperty?: boolean;
  /** A `var`'s or (#8143) an Annex B block function's var binding is the global object's property. */
  readonly scriptVarProperty?: (declaration: IrModuleBindingDeclaration | ts.FunctionDeclaration) => boolean;
  /** (#8718) `IrModuleInitPlan.globalKeys` and `readsUnstoredGlobalKey`; absent: none. */
  readonly globalKeys?: readonly DeclaredGlobalKey[];
  readonly readsUnstoredGlobalKey?: boolean;
  /** (#8855) The initializer has a prologue (`IrModuleInitPlan.prologue`). */
  readonly prologue?: boolean;
  /** (#8679) `IrModuleInitPlan.globalNames`; absent: none. */
  readonly globalNames?: IrModuleInitPlan["globalNames"];
  /** (#8862) `IrModuleInitPlan.storesUndefined`. */
  readonly storesUndefined?: boolean;
  /** (#8894) `IrModuleInitPlan.importable`. */
  readonly importable?: boolean;
  /** (#7672, #8373) The `var` names a property the global object has before the Script runs, so it binds nothing. */
  readonly repeatsGlobal?: (declaration: ts.Node) => boolean;
  /** (#7372 2a) The script's Annex B block functions, whose homes follow the function values' (`blockFunctionBindings`). */
  readonly blockFunctions?: readonly AnnexBBlockFunction[];
  /** (#8955) The source's tagged templates, whose homes come last (`templateBindings`). */
  readonly templateSites?: readonly ts.TaggedTemplateExpression[];
}

export interface LegacyModuleInitStaticEntry {
  readonly initializer?: ts.Expression;
  readonly staticBlock?: ts.ClassStaticBlockDeclaration;
}

export interface LegacyModuleInitObservationInput {
  readonly liveFunctionNames: Iterable<string>;
  readonly staticEntries: readonly LegacyModuleInitStaticEntry[];
  readonly moduleStatements: readonly ts.Statement[];
}

export interface IrModuleInitParityReport {
  readonly aligned: boolean;
  readonly plannedEntryCount: number;
  readonly legacyEntryCount: number;
  readonly missingFromLegacy: readonly string[];
  readonly extraInLegacy: readonly string[];
  readonly reordered: readonly { readonly planned: string; readonly observed: string }[];
  readonly plannedOrder: readonly string[];
  readonly legacyOrder: readonly string[];
}

export interface IrModuleInitPlanningEvidence {
  readonly plan: IrModuleInitPlan;
  readonly parity: IrModuleInitParityReport;
}

function sourceRange(node: ts.Node, sourceFile: ts.SourceFile): { readonly start: number; readonly end: number } {
  return { start: node.getStart(sourceFile), end: node.end };
}

function legacyNodeKey(kind: "statement" | "static", node: ts.Node, sourceFile: ts.SourceFile): string {
  const { start, end } = sourceRange(node, sourceFile);
  return `${kind}:${start}:${end}`;
}

function bindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  const names: string[] = [];
  for (const element of name.elements) {
    if (ts.isOmittedExpression(element)) continue;
    names.push(...bindingNames(element.name));
  }
  return names;
}

function declarationKind(list: ts.VariableDeclarationList): IrModuleBindingDeclarationKind {
  if ((list.flags & ts.NodeFlags.Const) !== 0) return "const";
  if ((list.flags & ts.NodeFlags.Let) !== 0) return "let";
  return "var";
}

function hasExportModifier(node: ts.Node): boolean {
  return (
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ?? false)
  );
}

function hasDefaultModifier(node: ts.Node): boolean {
  return (
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword) ?? false)
  );
}

function invocationPolicy(
  executable: boolean,
  target: IrModuleInitTarget,
  deferTopLevelInit: boolean,
  called: boolean,
): IrModuleInitInvocationPolicy {
  const kind: IrModuleInitInvocationKind = !executable
    ? "none"
    : called
      ? "called"
      : target === "wasi"
        ? "wasi-start-export"
        : deferTopLevelInit
          ? "deferred-export"
          : "wasm-start";
  return Object.freeze({ target, kind, exactlyOnce: kind !== "called" });
}

function collectReassignedTopLevelFunctions(
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
): readonly ts.FunctionDeclaration[] {
  const declarations = sourceFile.statements.filter(
    (statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) && statement.name !== undefined && statement.body !== undefined,
  );
  const reassigned = new Set<ts.FunctionDeclaration>();
  const declarationSet = new Set(declarations);
  const visit = (node: ts.Node): void => {
    const target = ts.isBinaryExpression(node) ? directlyWrittenIdentifier(node) : undefined;
    if (target) {
      const symbol = checker.getSymbolAtLocation(target);
      for (const declaration of symbol?.declarations ?? []) {
        // (#8300) A Script's redeclared name has one binding, its live declaration's.
        if (ts.isFunctionDeclaration(declaration) && declarationSet.has(declaration))
          reassigned.add(liveFunctionDeclaration(declaration));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return declarations.filter((declaration) => reassigned.has(declaration));
}

function frozen<T extends object>(value: T): Readonly<T> {
  return Object.freeze(value);
}

function pushExportIntent(
  exports: IrModuleInitExportIntent[],
  seen: Set<string>,
  intent: IrModuleInitExportIntent,
): void {
  const identity = `${intent.externalName}\u0000${intent.start}\u0000${intent.end}`;
  if (seen.has(identity)) return;
  seen.add(identity);
  exports.push(frozen(intent));
}

/**
 * The planned local target of each name a local `export { … }` clause may name: a top-level `var`/`let`/`const`
 * identifier (its module global) or a function declaration (its callable). Export clauses are order-independent
 * (`export { value }` may precede `value`), so the targets are resolved up front. Any other local is unresolved.
 */
export function localExportTargets(
  sourceFile: ts.SourceFile,
  sourceId: IrSourceId,
  identityContext: BuildIrModuleInitPlanInput["identityContext"],
): Map<string, IrBindingId> {
  const targets = new Map<string, IrBindingId>();
  let declarationOrdinal = 0;
  for (const statement of sourceFile.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name))
          targets.set(declaration.name.text, irModuleGlobalBindingId(sourceId, declarationOrdinal));
        declarationOrdinal++;
      }
    } else if (ts.isFunctionDeclaration(statement) && statement.name) {
      const unitId = identityContext.unitIdByDeclaration.get(statement);
      if (unitId) targets.set(statement.name.text, irUnitCallableBindingId(unitId));
    }
  }
  return targets;
}

/**
 * The value specifiers of a local `export { … }` clause (no module specifier) with their local names; else undefined. (#8162)
 * One that names an import is an indirect export (§16.2.1.6.1 step 10.a.ii.4), as `export … from` is: its binding is
 * another module's, which `indirect` imports it from.
 */
export function localExportSpecifiers(statement: ts.Statement):
  | readonly {
      readonly element: ts.ExportSpecifier;
      readonly localName: string;
      readonly indirect: ts.ImportDeclaration | undefined;
    }[]
  | undefined {
  if (!ts.isExportDeclaration(statement) || statement.moduleSpecifier || !statement.exportClause) return undefined;
  if (!ts.isNamedExports(statement.exportClause)) return [];
  const { statements } = statement.getSourceFile();
  return statement.exportClause.elements
    .filter((element) => !ts.isTypeOnlyImportOrExportDeclaration(element))
    .map((element) => {
      const localName = (element.propertyName ?? element.name).text;
      const indirect = statements.find(
        (other): other is ts.ImportDeclaration => ts.isImportDeclaration(other) && importsName(other, localName),
      );
      return { element, localName, indirect };
    });
}

type ValueHomes = ReadonlyMap<ts.FunctionDeclaration | ts.ClassDeclaration, IrBindingId>;

/**
 * (#7829) An exported function value is exported as its home, not as its unit (`exportsAsValue`). (#7833) So is one the
 * `export` modifier exports, an anonymous `export default function` included, and (#8825) a class.
 */
function exportedValueHomes(
  { checker, declarationValues = [], carrierExports }: BuildIrModuleInitPlanInput,
  valueBindings: readonly IrModuleInitBindingIntent[],
): ValueHomes {
  const homes = new Map<ts.FunctionDeclaration | ts.ClassDeclaration, IrBindingId>();
  declarationValues.forEach((declaration, index) => {
    if (
      ts.isClassDeclaration(declaration) ||
      (ts.isFunctionDeclaration(declaration) && exportsAsValue(checker, declaration, carrierExports))
    )
      homes.set(declaration, valueBindings[index]!.globalBindingId!);
  });
  return homes;
}

/** (#8825) `export default C` exports the class's home: nothing writes the binding of a class that has one. */
function defaultExportHome(
  checker: ts.TypeChecker,
  { expression }: ts.ExportAssignment,
  homes: ValueHomes,
): IrBindingId | null {
  const declaration = checker.getSymbolAtLocation(expression)?.valueDeclaration;
  return declaration && ts.isClassDeclaration(declaration) ? (homes.get(declaration) ?? null) : null;
}

/** The homes of the script's Annex B block functions, after those of its function values. */
function blockFunctionHomes(
  { sourceFile, scriptVarModel, blockFunctions = [], scriptVarProperty }: BuildIrModuleInitPlanInput,
  sourceId: IrSourceId,
  declarationValues: Parameters<typeof blockFunctionFirstOrdinal>[1],
): IrModuleInitBindingIntent[] {
  const firstOrdinal = blockFunctionFirstOrdinal(sourceFile, declarationValues, scriptVarModel);
  return blockFunctionBindings(sourceFile, sourceId, blockFunctions, firstOrdinal, scriptVarProperty);
}

/** Build the semantic plan directly from source and structural R1 identities. */
export function buildIrModuleInitPlan(input: BuildIrModuleInitPlanInput): IrModuleInitPlan {
  const { sourceFile, checker, identityContext, scriptVarModel } = input;
  const sourceId = identityContext.sourceIdBySourceFile.get(sourceFile);
  if (!sourceId || identityContext.sourceFileBySourceId.get(sourceId) !== sourceFile) {
    throw new IrModuleInitPlanInvariantError(
      "source-record-mismatch",
      `module-init plan source ${sourceFile.fileName} is absent from the exact identity inventory`,
    );
  }

  const bindings: IrModuleInitBindingIntent[] = [];
  const liveSeeds: IrModuleInitLiveSeedIntent[] = [];
  const evaluations: IrModuleInitEvaluationEntry[] = [];
  const exports: IrModuleInitExportIntent[] = [];
  const gaps: IrModuleInitPlanGap[] = [];
  const targetBindingByName = localExportTargets(sourceFile, sourceId, identityContext);
  const exported = new Set<string>();
  let declarationOrdinal = 0;
  let sourceOrdinal = 0;
  const declarationOrder = moduleBindingDeclarationOrder(sourceFile, scriptVarModel);
  const redeclared = redeclaredScriptVarOrdinals(checker, scriptVarModel, declarationOrder);
  const declarationValues = input.declarationValues ?? [];
  const valueBindings = declarationValueBindings(
    sourceFile,
    sourceId,
    declarationValues,
    declarationOrder.length,
    "var",
    input.needsTdzSlot,
  );
  const valueHomes = exportedValueHomes(input, valueBindings);
  for (const [{ name }, home] of valueHomes) if (name) targetBindingByName.set(name.text, home);
  const startupClass = identityContext.moduleInitPopulationBySourceFile.get(sourceFile)?.length
    ? undefined
    : input.evaluatedClass?.(sourceFile);

  const pushDeclarationExport = (declaration: ts.ClassDeclaration | ts.FunctionDeclaration): void => {
    if (!hasExportModifier(declaration)) return;
    const unitId = identityContext.unitIdByDeclaration.get(declaration);
    const localName = declaration.name?.text ?? null;
    pushExportIntent(exports, exported, {
      externalName: hasDefaultModifier(declaration) ? "default" : (localName ?? "default"),
      localName,
      targetBindingId: valueHomes.get(declaration) ?? (unitId ? irUnitCallableBindingId(unitId) : null),
      ...sourceRange(declaration, sourceFile),
    });
  };

  const objectPropertyOf = objectProperties(input);
  for (let statementOrdinal = 0; statementOrdinal < sourceFile.statements.length; statementOrdinal++) {
    const statement = sourceFile.statements[statementOrdinal]!;
    const pushStatement = (kind: IrModuleInitEvaluationKind): void => {
      evaluations.push(
        frozen({
          key: `${sourceId}:eval:${sourceOrdinal}`,
          kind,
          sourceOrdinal: sourceOrdinal++,
          statementOrdinal,
          nestedOrdinal: 0,
          ...sourceRange(statement, sourceFile),
          classId: null,
          bindingIds: Object.freeze([]),
          legacyKey: legacyNodeKey("statement", statement, sourceFile),
        }),
      );
    };
    if (ts.isVariableStatement(statement)) {
      const kind = declarationKind(statement.declarationList);
      const statementBindingIds: IrBindingId[] = [];
      for (const declaration of statement.declarationList.declarations) {
        if (
          input.repeatsGlobal?.(declaration) ||
          (scriptVarModel === "with-for-in-of-heads" &&
            !input.evalVarProperty &&
            (sharesFunctionBinding(declaration) || isGlobalConstantVar(declaration)))
        ) {
          declarationOrdinal++;
          continue;
        }
        const canonical = redeclared.get(declaration);
        if (canonical !== undefined) {
          if (!objectPropertyOf(declaration)) statementBindingIds.push(irModuleGlobalBindingId(sourceId, canonical));
          declarationOrdinal++;
          continue;
        }
        const names = bindingNames(declaration.name);
        const identifier = ts.isIdentifier(declaration.name);
        const objectProperty = objectPropertyOf(declaration);
        const globalBindingId =
          identifier && !objectProperty ? irModuleGlobalBindingId(sourceId, declarationOrdinal) : null;
        const tdzBindingId = identifier ? irModuleTdzGlobalBindingId(sourceId, declarationOrdinal) : null;
        if (globalBindingId) {
          statementBindingIds.push(globalBindingId);
        } else if (!identifier && scriptVarModel !== "with-for-in-of-heads") {
          // (#7953) The Prepared producer's IR binds each leaf's own global (`nestedVarBindings`).
          gaps.push(
            frozen({
              code: "destructuring-binding-abi" as const,
              detail: `top-level binding pattern ${names.join(", ")} has no one-to-one Program ABI slot`,
              ...sourceRange(declaration, sourceFile),
            }),
          );
        }
        const { start, end } = sourceRange(declaration, sourceFile);
        bindings.push(
          frozen({
            declarationOrdinal,
            names: Object.freeze(names),
            declarationKind: kind,
            mutable: kind !== "const",
            initialization: kind === "var" ? "undefined-at-instantiation" : "tdz",
            ...(objectProperty ? { objectProperty } : {}),
            globalBindingId,
            tdzBindingId: kind === "var" ? null : tdzBindingId,
            start,
            end,
          }),
        );
        declarationOrdinal++;
      }
      if (statement.declarationList.declarations.some((declaration) => declaration.initializer !== undefined)) {
        const { start, end } = sourceRange(statement, sourceFile);
        evaluations.push(
          frozen({
            key: `${sourceId}:eval:${sourceOrdinal}`,
            kind: "variable-initializer" as const,
            sourceOrdinal: sourceOrdinal++,
            statementOrdinal,
            nestedOrdinal: 0,
            start,
            end,
            classId: null,
            bindingIds: Object.freeze(statementBindingIds),
            legacyKey: legacyNodeKey("statement", statement, sourceFile),
          }),
        );
      }
      if (hasExportModifier(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          for (const name of bindingNames(declaration.name)) {
            pushExportIntent(exports, exported, {
              externalName: name,
              localName: name,
              targetBindingId: targetBindingByName.get(name) ?? null,
              ...sourceRange(declaration, sourceFile),
            });
          }
        }
      }
      continue;
    }

    if (ts.isClassDeclaration(statement)) {
      const classId = identityContext.classIdByDeclaration.get(statement) ?? null;
      let nestedOrdinal = 0;
      if (statement === startupClass) pushStatement("statement");
      for (const member of statement.members) {
        const node = ts.isClassStaticBlockDeclaration(member)
          ? member
          : ts.isPropertyDeclaration(member) &&
              isStaticElement(member) &&
              identityContext.unitIdByDeclaration.has(member)
            ? member.initializer
            : undefined;
        if (!node) continue;
        const { start, end } = sourceRange(node, sourceFile);
        evaluations.push(
          frozen({
            key: `${sourceId}:eval:${sourceOrdinal}`,
            kind: ts.isClassStaticBlockDeclaration(member) ? "class-static-block" : "class-static-field",
            sourceOrdinal: sourceOrdinal++,
            statementOrdinal,
            nestedOrdinal: nestedOrdinal++,
            start,
            end,
            classId,
            bindingIds: Object.freeze([]),
            legacyKey: legacyNodeKey("static", node, sourceFile),
          }),
        );
      }
      if (statement.name || valueHomes.has(statement)) pushDeclarationExport(statement);
      continue;
    }

    if (ts.isFunctionDeclaration(statement)) {
      pushDeclarationExport(statement);
      continue;
    }

    const specifiers = localExportSpecifiers(statement);
    if (specifiers) {
      for (const { element, localName, indirect } of specifiers) {
        // Like a re-export declaration's below, its target belongs to the referenced module.
        if (indirect) continue;
        const targetBindingId = targetBindingByName.get(localName) ?? null;
        if (!targetBindingId) {
          const { start, end } = sourceRange(element, sourceFile);
          gaps.push(
            frozen({
              code: "unresolved-export-target" as const,
              detail: `export ${element.name.text} has no planned local binding target`,
              start,
              end,
            }),
          );
        }
        pushExportIntent(exports, exported, {
          externalName: element.name.text,
          localName,
          targetBindingId,
          ...sourceRange(element, sourceFile),
        });
      }
      continue;
    }

    // A re-export declaration has no source-local evaluation. Its target
    // binding belongs to the referenced module, so it must not manufacture an
    // executable module-init plan for this source.
    if (
      ts.isExportDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isImportDeclaration(statement) ||
      ts.isImportEqualsDeclaration(statement) ||
      ts.isEmptyStatement(statement)
    ) {
      continue;
    }

    pushStatement(ts.isExportAssignment(statement) ? "export-assignment" : "statement");
    if (ts.isExportAssignment(statement)) {
      pushExportIntent(exports, exported, {
        externalName: "default",
        localName: null,
        targetBindingId: defaultExportHome(checker, statement, valueHomes),
        ...sourceRange(statement, sourceFile),
      });
    }
  }

  bindings.push(
    ...nestedVarBindings(
      sourceFile,
      sourceId,
      scriptVarModel,
      declarationOrder,
      declarationOrdinal,
      (binding) => redeclared.has(binding) || input.repeatsGlobal?.(binding) === true,
      objectPropertyOf,
    ),
  );
  bindings.push(...valueBindings);
  bindings.push(...blockFunctionHomes(input, sourceId, declarationValues));
  bindings.push(
    ...globalFunctionBindings(sourceFile, sourceId, declarationValues, bindings.length, input.scriptVarProperty),
  );
  bindings.push(...templateBindings(sourceFile, sourceId, input.templateSites ?? [], bindings));

  collectLiveSeeds(input, liveSeeds);
  // A bare "let undefined;" throws even though it has no initializer to evaluate.
  const restrictedGlobalConflict = input.scriptEntry && restrictedGlobalLexicalName(sourceFile) !== undefined;
  const work = {
    liveSeeds: Object.freeze(liveSeeds),
    evaluations: Object.freeze(evaluations),
    ...(restrictedGlobalConflict ? { restrictedGlobalConflict: true as const } : {}),
    ...(input.prologue ? { prologue: true as const } : {}),
    ...(input.storesUndefined ? { storesUndefined: true as const } : {}),
    ...(input.importable ? { importable: true as const } : {}),
  };
  const executable = hasStartupWork(work);
  const unitId = identityContext.moduleInitUnitIdBySourceFile.get(sourceFile) ?? null;
  if (executable && unitId === null) {
    gaps.push(
      frozen({
        code: "missing-module-init-unit" as const,
        detail: "executable top-level semantics have no source-owned module-init terminal",
        start: 0,
        end: sourceFile.end,
      }),
    );
  }
  const plan = frozen({
    sourceId,
    unitId,
    executable,
    bindings: Object.freeze(bindings),
    ...work,
    exports: Object.freeze(exports),
    invocation: invocationPolicy(executable, input.target, input.deferTopLevelInit, input.called === true),
    gaps: Object.freeze(gaps),
    ...(input.globalKeys?.length ? { globalKeys: Object.freeze(input.globalKeys.map(frozen)) } : {}),
    ...(input.readsUnstoredGlobalKey ? { readsUnstoredGlobalKey: true as const } : {}),
    ...(input.globalNames ? { globalNames: input.globalNames } : {}),
  });
  verifyIrModuleInitPlan(plan, sourceFile, (input.blockFunctions?.length ?? 0) > 0);
  return plan;
}

/**
 * (#7372 1b) A repeated script `var` is one binding: a later declarator records no binding of its own, and its
 * statement initializes the first declarator's global. Maps each later declarator to that first one's ordinal.
 */
function redeclaredScriptVarOrdinals(
  checker: ts.TypeChecker,
  model: ScriptVarModel,
  declarationOrder: readonly IrModuleBindingDeclaration[],
): ReadonlyMap<ts.Node, number> {
  const ordinals = new Map(declarationOrder.map((declaration, ordinal) => [declaration, ordinal]));
  const redeclared = new Map<ts.Node, number>();
  for (const declaration of declarationOrder) {
    if (!ts.isIdentifier(declaration.name)) continue;
    const [first, ...later] = moduleBindingDeclarations(declaration.name, checker, model);
    if (first === declaration) for (const other of later) redeclared.set(other, ordinals.get(first)!);
  }
  return redeclared;
}

/** Which property of the global object a `var` of the source is, if it is one. */
const objectProperties =
  ({ evalVarProperty, scriptVarProperty }: Pick<BuildIrModuleInitPlanInput, "evalVarProperty" | "scriptVarProperty">) =>
  (declaration: IrModuleBindingDeclaration): IrModuleInitBindingIntent["objectProperty"] =>
    evalVarProperty ? "eval" : scriptVarProperty?.(declaration) || undefined;

/**
 * (#7372) The bindings of the script `var`s a nested modelled list declares (a block, branch, loop, `try` or
 * `switch` of top-level code) and of pattern leaves, where they are module-init globals
 * (`isModuleInitGlobalDeclaration`): their ordinals follow every top-level statement's
 * (`moduleBindingDeclarationOrder`), and each is `undefined` from instantiation, as a top-level `var` is.
 */
function nestedVarBindings(
  sourceFile: ts.SourceFile,
  sourceId: IrSourceId,
  model: ScriptVarModel,
  declarationOrder: readonly IrModuleBindingDeclaration[],
  firstOrdinal: number,
  ownsNoBinding: (declaration: IrModuleBindingDeclaration) => boolean,
  objectPropertyOf: ReturnType<typeof objectProperties>,
): IrModuleInitBindingIntent[] {
  return declarationOrder.slice(firstOrdinal).flatMap((binding, index) => {
    if (ownsNoBinding(binding) || !isModuleInitGlobalDeclaration(binding, model)) return [];
    const declarationOrdinal = firstOrdinal + index;
    const name = binding.name as ts.Identifier;
    // A leaf of a top-level `let`/`const` pattern is lexical; every other binding here is a `var`.
    const list = bindingDeclarationList(binding);
    const kind = list ? declarationKind(list) : "var";
    const objectProperty = objectPropertyOf(binding);
    return [
      frozen({
        declarationOrdinal,
        names: Object.freeze([name.text]),
        declarationKind: kind,
        mutable: kind !== "const",
        initialization: kind === "var" ? ("undefined-at-instantiation" as const) : ("tdz" as const),
        ...(objectProperty ? { objectProperty } : {}),
        globalBindingId: objectProperty ? null : irModuleGlobalBindingId(sourceId, declarationOrdinal),
        tdzBindingId: kind === "var" ? null : irModuleTdzGlobalBindingId(sourceId, declarationOrdinal),
        ...sourceRange(binding, sourceFile),
      }),
    ];
  });
}

/** Fail closed on malformed or non-canonical plan data before any body uses it. */
export function verifyIrModuleInitPlan(
  plan: IrModuleInitPlan,
  sourceFile: ts.SourceFile,
  expectsBlockHomes = false,
): void {
  const homes = plan.bindings.filter((binding) => binding.declarationKind === "block-function");
  if (expectsBlockHomes || homes.length > 0) {
    const declarations = annexBBlockFunctions(sourceFile).map((entry) => entry.declaration);
    if (
      homes.length !== declarations.length ||
      homes.some((home, index) => {
        const fn = declarations[index]!;
        return (
          home.start !== fn.getStart(sourceFile) ||
          home.end !== fn.end ||
          home.names.length !== 1 ||
          home.names[0] !== fn.name.text
        );
      })
    )
      throw new IrModuleInitPlanInvariantError("source-record-mismatch", "block function homes differ from source");
  }
  const bindingIds = new Set<IrBindingId>();
  for (const binding of plan.bindings) {
    if (binding.start < 0 || binding.end < binding.start || binding.end > sourceFile.end) {
      throw new IrModuleInitPlanInvariantError("invalid-source-range", "module binding has an invalid source range");
    }
    for (const bindingId of [binding.globalBindingId, binding.tdzBindingId]) {
      if (!bindingId) continue;
      if (bindingIds.has(bindingId)) {
        throw new IrModuleInitPlanInvariantError("duplicate-binding", `binding ${bindingId} occurs more than once`);
      }
      bindingIds.add(bindingId);
    }
  }
  const seedNames = new Set<string>();
  for (const seed of plan.liveSeeds) {
    if (seedNames.has(seed.name)) {
      throw new IrModuleInitPlanInvariantError("duplicate-live-seed", `live seed ${seed.name} occurs more than once`);
    }
    seedNames.add(seed.name);
  }
  const evaluationKeys = new Set<string>();
  for (let index = 0; index < plan.evaluations.length; index++) {
    const entry = plan.evaluations[index]!;
    if (entry.sourceOrdinal !== index) {
      throw new IrModuleInitPlanInvariantError(
        "non-canonical-order",
        `evaluation ${entry.key} has ordinal ${entry.sourceOrdinal}, expected ${index}`,
      );
    }
    if (entry.start < 0 || entry.end < entry.start || entry.end > sourceFile.end) {
      throw new IrModuleInitPlanInvariantError("invalid-source-range", `evaluation ${entry.key} has an invalid range`);
    }
    if (evaluationKeys.has(entry.key)) {
      throw new IrModuleInitPlanInvariantError("duplicate-evaluation", `evaluation ${entry.key} occurs more than once`);
    }
    evaluationKeys.add(entry.key);
  }
  if (
    (plan.restrictedGlobalConflict && !restrictedGlobalLexicalName(sourceFile)) ||
    plan.executable !== hasStartupWork(plan)
  ) {
    throw new IrModuleInitPlanInvariantError("invalid-invocation", "executable flag disagrees with planned entries");
  }
  if (
    (plan.invocation.kind === "none") !== !plan.executable ||
    plan.invocation.exactlyOnce !== (plan.invocation.kind !== "called")
  ) {
    throw new IrModuleInitPlanInvariantError("invalid-invocation", "module-init invocation policy is inconsistent");
  }
}

function duplicates(values: readonly string[], label: string): void {
  if (new Set(values).size !== values.length) {
    throw new IrModuleInitPlanInvariantError("duplicate-evaluation", `${label} contains duplicate queue identities`);
  }
}

interface QueueIdentityOccurrence {
  readonly key: string;
  readonly identity: string;
}

/**
 * Preserve queue multiplicity without treating a source-range collision as a
 * malformed semantic plan. The direct class-expression path may register the
 * same source initializer once per internal class owner. R4 must observe that
 * as extra legacy work; its read-only parity probe must not make otherwise
 * valid source fail compilation.
 */
function identifyQueueOccurrences(values: readonly string[]): readonly QueueIdentityOccurrence[] {
  const seen = new Map<string, number>();
  return values.map((key) => {
    const occurrence = seen.get(key) ?? 0;
    seen.set(key, occurrence + 1);
    return frozen({ key, identity: `${key}\u0000${occurrence}` });
  });
}

/** Compare the semantic order with the current direct-front-end queues. */
export function reconcileIrModuleInitPlan(
  plan: IrModuleInitPlan,
  sourceFile: ts.SourceFile,
  legacy: LegacyModuleInitObservationInput,
): IrModuleInitParityReport {
  const plannedOrder = [
    ...plan.liveSeeds.map((seed) => seed.legacyKey),
    ...plan.evaluations.map((entry) => entry.legacyKey),
  ];
  const legacyOrder = [
    ...[...legacy.liveFunctionNames].map((name) => `live:${name}`),
    ...legacy.staticEntries.flatMap((entry) => {
      const node = entry.staticBlock ?? entry.initializer;
      return node ? [legacyNodeKey("static", node, sourceFile)] : [];
    }),
    ...legacy.moduleStatements.map((statement) => legacyNodeKey("statement", statement, sourceFile)),
  ];
  duplicates(plannedOrder, "module-init plan");
  const plannedOccurrences = identifyQueueOccurrences(plannedOrder);
  const legacyOccurrences = identifyQueueOccurrences(legacyOrder);
  const plannedSet = new Set(plannedOccurrences.map((entry) => entry.identity));
  const legacySet = new Set(legacyOccurrences.map((entry) => entry.identity));
  const missingFromLegacy = plannedOccurrences
    .filter((entry) => !legacySet.has(entry.identity))
    .map((entry) => entry.key);
  const extraInLegacy = legacyOccurrences.filter((entry) => !plannedSet.has(entry.identity)).map((entry) => entry.key);
  const commonPlanned = plannedOccurrences.filter((entry) => legacySet.has(entry.identity));
  const commonLegacy = legacyOccurrences.filter((entry) => plannedSet.has(entry.identity));
  const reordered: { planned: string; observed: string }[] = [];
  for (let index = 0; index < Math.max(commonPlanned.length, commonLegacy.length); index++) {
    const planned = commonPlanned[index];
    const observed = commonLegacy[index];
    if (planned?.identity !== observed?.identity && planned !== undefined && observed !== undefined) {
      reordered.push(frozen({ planned: planned.key, observed: observed.key }));
    }
  }
  return frozen({
    aligned: missingFromLegacy.length === 0 && extraInLegacy.length === 0 && reordered.length === 0,
    plannedEntryCount: plannedOrder.length,
    legacyEntryCount: legacyOrder.length,
    missingFromLegacy: Object.freeze(missingFromLegacy),
    extraInLegacy: Object.freeze(extraInLegacy),
    reordered: Object.freeze(reordered),
    plannedOrder: Object.freeze(plannedOrder),
    legacyOrder: Object.freeze(legacyOrder),
  });
}

function collectLiveSeeds(
  { sourceFile, checker, identityContext }: BuildIrModuleInitPlanInput,
  liveSeeds: IrModuleInitLiveSeedIntent[],
): void {
  const functions = sourceFile.statements.filter(ts.isFunctionDeclaration);
  for (const declaration of collectReassignedTopLevelFunctions(sourceFile, checker)) {
    const unitId = identityContext.unitIdByDeclaration.get(declaration);
    if (!unitId || !declaration.name) continue;
    liveSeeds.push(
      frozen({
        name: declaration.name.text,
        unitId,
        callableBindingId: irUnitCallableBindingId(unitId),
        liveGlobalBindingId: createIrBindingId({ ownerId: unitId, domain: "global", role: "live-function" }),
        declarationOrdinal: functions.indexOf(declaration),
        legacyKey: `live:${declaration.name.text}`,
      }),
    );
  }
}
