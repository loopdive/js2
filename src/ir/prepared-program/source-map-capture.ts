// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Captures what a program's source map needs from its sources, before the preparation can change anything. */
import type { IrSourceId, IrUnitId } from "../../shared/contracts/ir-identity.js";
import type {
  IrPreparedSourceMap,
  IrSourceMapDerivedSource,
  IrSourceMapSource,
  IrSourceMapSpan,
  IrSourceMapStageProducer,
  IrSourceMapTextProjection,
  IrSourceMapTextStage,
  IrUnitInventory,
} from "../../shared/contracts/ir-unit-inventory.js";
import { ts } from "../../ts-api.js";
import { PositionMap } from "../../position-map.js";
import { classDefinitionParts, definitionParts, isStaticElement } from "../../shared/class-syntax.js";
import { declarationListKind } from "../../shared/var-declaration-lists.js";
import { irModuleGlobalBindingId, irModuleTdzGlobalBindingId } from "../abi-bindings.js";
import type { IrSourceMapNodeProjection, LoweredFunctionResult } from "../from-ast.js";
import { buildIrUnitInventory, getIrInventoryScannerMetadata } from "../identity.js";
import { buildIrPlanningIdentityContext } from "../planning-identity.js";
import type { ProgramAbiDerivedUnitRecord } from "../program/abi.js";
import { freezePreparedIrRuntimeValue } from "../program/data.js";
import { PreparedIrProgramInvariantError } from "../program/errors.js";
import { moduleInitPlanFields, type IrModuleInitPlan } from "../program/startup.js";
import { instantiation } from "./program-source-globals.js";
import type { IrProgramSourceInput } from "./program-source.js";
import type { SourceUnitLowering } from "./program-source-units.js";

export function sourceMapCaptureInvalid(detail: string): never {
  throw new PreparedIrProgramInvariantError("invalid-prepared-data", `source map capture: ${detail}`);
}

/** Frontend references are authenticated before detached projection data is captured. */
export interface IrSourceMapCaptureRequest {
  readonly kind: "capture-source-map";
  readonly sources: readonly {
    readonly sourceFile: ts.SourceFile;
    readonly projection: IrSourceMapTextProjection;
  }[];
}

export interface IrPreparedSourceMapProjector {
  readonly sourceMap: IrPreparedSourceMap;
  project(node: ts.Node): IrSourceMapNodeProjection;
}

function sourceMapCaptureFields(value: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    return sourceMapCaptureInvalid("requires a plain data record");
  const result: Record<string, unknown> = Object.create(null);
  const keys = Reflect.ownKeys(value);
  if (keys.length !== fields.length || keys.some((key) => typeof key !== "string" || !fields.includes(key)))
    return sourceMapCaptureInvalid("record fields differ from the closed capture contract");
  for (const field of fields) {
    const descriptor = Object.getOwnPropertyDescriptor(value, field);
    if (!descriptor || !("value" in descriptor) || descriptor.value === undefined)
      return sourceMapCaptureInvalid(`requires defined own data field ${field}`);
    result[field] = descriptor.value;
  }
  return result;
}

function sourceMapCaptureArray(value: unknown): readonly unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype)
    return sourceMapCaptureInvalid("requires an ordinary dense array");
  const length = Object.getOwnPropertyDescriptor(value, "length")?.value;
  if (!Number.isSafeInteger(length) || length < 0 || Reflect.ownKeys(value).length !== length + 1)
    return sourceMapCaptureInvalid("array has holes or extra properties");
  const entries: unknown[] = [];
  for (let index = 0; index < length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !("value" in descriptor) || descriptor.value === undefined)
      return sourceMapCaptureInvalid("array entries must be defined own data");
    entries.push(descriptor.value);
  }
  return entries;
}

function sourceMapCaptureString(value: unknown): string {
  if (typeof value !== "string") return sourceMapCaptureInvalid("text must be a primitive string");
  return value;
}

function sourceMapCaptureSpan(value: unknown, length: number): IrSourceMapSpan {
  const span = sourceMapCaptureFields(value, ["start", "end"]);
  const { start, end } = span;
  if (
    typeof start !== "number" ||
    typeof end !== "number" ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    end > length
  )
    return sourceMapCaptureInvalid("invalid UTF-16 span");
  return { start, end };
}

function sourceMapCaptureStage(value: unknown): IrSourceMapTextStage {
  const stage = sourceMapCaptureFields(value, ["producer", "inputText", "outputText", "edits"]);
  const inputText = sourceMapCaptureString(stage.inputText);
  const outputText = sourceMapCaptureString(stage.outputText);
  const producers: readonly IrSourceMapStageProducer[] = [
    "define",
    "stdin-prelude",
    "iterator-prelude",
    "listformat-prelude",
    "cjs-rewrite",
    "eval-super-rewrite",
    "imports",
  ];
  const producer = producers.find((entry) => entry === stage.producer);
  if (!producer) return sourceMapCaptureInvalid("unknown stage producer");
  const edits = sourceMapCaptureArray(stage.edits).map((entry) => {
    const edit = sourceMapCaptureFields(entry, ["input", "removed", "inserted", "kind"]);
    const input = sourceMapCaptureSpan(edit.input, inputText.length);
    const removed = sourceMapCaptureString(edit.removed);
    const inserted = sourceMapCaptureString(edit.inserted);
    if (edit.kind !== (input.start === input.end ? "generated-insertion" : "replacement"))
      return sourceMapCaptureInvalid("edit kind differs from actual input interval");
    return { input, removed, inserted, kind: edit.kind };
  });
  for (let index = 0; index < edits.length; index++) {
    const edit = edits[index]!;
    if (index > 0 && edit.input.start < edits[index - 1]!.input.end)
      return sourceMapCaptureInvalid("edits must be ordered and disjoint");
  }
  const actual = new PositionMap(
    edits.map((edit) => ({ origStart: edit.input.start, origEnd: edit.input.end, newLength: edit.inserted.length })),
  ).captureSourceMapStage(producer, inputText, outputText);
  if (JSON.stringify(actual.edits) !== JSON.stringify(edits))
    return sourceMapCaptureInvalid("stage edits contradict complete actual replay");
  return actual;
}

function sourceMapCaptureProjection(value: unknown): IrSourceMapTextProjection {
  const projection = sourceMapCaptureFields(value, ["originalText", "analyzedText", "stages"]);
  const originalText = sourceMapCaptureString(projection.originalText);
  const analyzedText = sourceMapCaptureString(projection.analyzedText);
  const stages = sourceMapCaptureArray(projection.stages).map(sourceMapCaptureStage);
  let text = originalText;
  for (const stage of stages) {
    if (stage.inputText !== text) return sourceMapCaptureInvalid("stage continuity differs from original input");
    text = stage.outputText;
  }
  if (text !== analyzedText) return sourceMapCaptureInvalid("complete replay differs from analyzed text");
  return { originalText, analyzedText, stages };
}

/** Requested-only finite SourceFile preflight before the semantic scanner or ancestor readers. */
function sourceMapPreflightSources(sourceFiles: readonly ts.SourceFile[]): void {
  const seen = new Set<ts.Node>();
  for (const candidate of sourceMapCaptureArray(sourceFiles)) {
    const sourceFile = candidate as ts.SourceFile;
    if (!sourceFile || sourceFile.kind !== ts.SyntaxKind.SourceFile || sourceFile.parent !== undefined)
      sourceMapCaptureInvalid("actual SourceFile root must have no parent");
    const visit = (node: ts.Node): void => {
      if (seen.has(node)) sourceMapCaptureInvalid("source tree contains repeated or cyclic nodes");
      seen.add(node);
      ts.forEachChild(node, (child) => {
        if (child.parent !== node) sourceMapCaptureInvalid("source tree child is detached from its actual parent");
        visit(child);
      });
    };
    visit(sourceFile);
  }
}

/** Authenticate each real planner occurrence against the same scanned source references. */
export function sourceMapStartupOccurrences(
  identity: ReturnType<typeof buildIrPlanningIdentityContext>,
  startup: readonly IrModuleInitPlan[],
): ReadonlyMap<ts.Node, IrSourceMapSpan> {
  const occurrences = new Map<ts.Node, IrSourceMapSpan>();
  const seenSources = new Set<IrSourceId>();
  const seenUnits = new Set<IrUnitId>();
  for (const plan of startup) {
    sourceMapCaptureFields(plan, moduleInitPlanFields(plan));
    const file = identity.sourceFileBySourceId.get(plan.sourceId);
    const unitId = file && identity.moduleInitUnitIdBySourceFile.get(file);
    if (
      !file ||
      seenSources.has(plan.sourceId) ||
      plan.unitId !== (unitId ?? null) ||
      (unitId !== undefined && seenUnits.has(unitId))
    )
      sourceMapCaptureInvalid("startup plan differs from actual unique source/module-init identity");
    seenSources.add(plan.sourceId);
    if (unitId !== undefined) seenUnits.add(unitId);
    const population = new Set(identity.moduleInitPopulationBySourceFile.get(file));
    const declarations = file.statements.flatMap((statement) =>
      ts.isVariableStatement(statement) ? [...statement.declarationList.declarations] : [],
    );
    sourceMapCaptureArray(plan.bindings);
    sourceMapCaptureArray(plan.evaluations);
    sourceMapCaptureArray(plan.gaps);
    if (plan.bindings.length !== declarations.length)
      sourceMapCaptureInvalid("startup binding census differs from actual top-level declarations");
    const bindingByDeclaration = new Map<ts.VariableDeclaration, IrModuleInitPlan["bindings"][number]>();
    for (const [index, binding] of plan.bindings.entries()) {
      sourceMapCaptureFields(binding, [
        "declarationOrdinal",
        "names",
        "declarationKind",
        "mutable",
        "initialization",
        "globalBindingId",
        ...(Object.hasOwn(binding, "objectProperty") ? ["objectProperty"] : []),
        "tdzBindingId",
        "start",
        "end",
      ]);
      const declaration = declarations[index]!;
      const statement = declaration.parent.parent;
      if (!ts.isVariableStatement(statement) || !population.has(statement))
        sourceMapCaptureInvalid("startup binding is not an actual module-init population declaration");
      const kind = declarationListKind(statement.declarationList);
      const identifier = ts.isIdentifier(declaration.name);
      const names = sourceMapCaptureArray(binding.names);
      const expectedNames: string[] = [];
      const collectNames = (name: ts.BindingName): void => {
        if (ts.isIdentifier(name)) expectedNames.push(name.text);
        else for (const element of name.elements) if (ts.isBindingElement(element)) collectNames(element.name);
      };
      collectNames(declaration.name);
      if (
        binding.declarationOrdinal !== index ||
        binding.start !== declaration.getStart(file) ||
        binding.end !== declaration.end ||
        binding.declarationKind !== kind ||
        binding.mutable !== (kind !== "const") ||
        binding.initialization !== (kind === "var" ? "undefined-at-instantiation" : "tdz") ||
        names.length !== expectedNames.length ||
        names.some((name, ordinal) => name !== expectedNames[ordinal]) ||
        (binding.objectProperty !== undefined &&
          (binding.objectProperty !== (plan.invocation.kind === "called" ? "eval" : true) || kind !== "var")) ||
        binding.globalBindingId !==
          (identifier && !binding.objectProperty ? irModuleGlobalBindingId(plan.sourceId, index) : null) ||
        binding.tdzBindingId !==
          (identifier && kind !== "var" ? irModuleTdzGlobalBindingId(plan.sourceId, index) : null)
      )
        sourceMapCaptureInvalid("startup binding differs from actual declaration/name/storage relation");
      bindingByDeclaration.set(declaration, binding);
      if (identifier && unitId !== undefined && plan.executable && plan.gaps.length === 0)
        occurrences.set(declaration, Object.freeze({ start: binding.start, end: binding.end }));
    }
    const expected = file.statements.flatMap((statement, statementOrdinal) => {
      if (ts.isVariableStatement(statement))
        return statement.declarationList.declarations.some((declaration) => declaration.initializer !== undefined)
          ? [
              {
                node: statement as ts.Node,
                statementOrdinal,
                nestedOrdinal: 0,
                kind: "variable-initializer",
                classId: null,
                legacyKind: "statement",
              },
            ]
          : [];
      if (ts.isClassDeclaration(statement)) {
        const nodes = statement.members.flatMap((member) => {
          if (ts.isClassStaticBlockDeclaration(member))
            return [{ node: member as ts.Node, kind: "class-static-block" }];
          return ts.isPropertyDeclaration(member) && isStaticElement(member) && identity.unitIdByDeclaration.has(member)
            ? [{ node: member.initializer as ts.Node, kind: "class-static-field" }]
            : [];
        });
        return nodes.map((row, nestedOrdinal) => ({
          ...row,
          statementOrdinal,
          nestedOrdinal,
          classId: identity.classIdByDeclaration.get(statement) ?? null,
          legacyKind: "static",
        }));
      }
      if (population.has(statement) || ts.isExportAssignment(statement))
        return [
          {
            node: statement as ts.Node,
            statementOrdinal,
            nestedOrdinal: 0,
            kind: ts.isExportAssignment(statement) ? "export-assignment" : "statement",
            classId: null,
            legacyKind: "statement",
          },
        ];
      return [];
    });
    if (expected.length !== plan.evaluations.length)
      sourceMapCaptureInvalid("startup evaluation census differs from actual source statements");
    for (const [index, evaluation] of plan.evaluations.entries()) {
      sourceMapCaptureFields(evaluation, [
        "key",
        "kind",
        "sourceOrdinal",
        "statementOrdinal",
        "nestedOrdinal",
        "start",
        "end",
        "classId",
        "bindingIds",
        "legacyKey",
      ]);
      const actual = expected[index]!;
      const start = actual.node.getStart(file),
        end = actual.node.end;
      const ids = sourceMapCaptureArray(evaluation.bindingIds);
      const expectedIds = ts.isVariableStatement(actual.node)
        ? actual.node.declarationList.declarations.flatMap((declaration) => {
            const id = bindingByDeclaration.get(declaration)!.globalBindingId;
            return id === null ? [] : [id];
          })
        : [];
      if (
        evaluation.key !== `${plan.sourceId}:eval:${index}` ||
        evaluation.sourceOrdinal !== index ||
        evaluation.statementOrdinal !== actual.statementOrdinal ||
        evaluation.nestedOrdinal !== actual.nestedOrdinal ||
        evaluation.kind !== actual.kind ||
        evaluation.classId !== actual.classId ||
        evaluation.start !== start ||
        evaluation.end !== end ||
        evaluation.legacyKey !== `${actual.legacyKind}:${start}:${end}` ||
        ids.length !== expectedIds.length ||
        ids.some((id, ordinal) => id !== expectedIds[ordinal])
      )
        sourceMapCaptureInvalid("startup evaluation differs from actual statement/kind/key/binding relation");
      if (
        unitId !== undefined &&
        plan.executable &&
        plan.gaps.length === 0 &&
        population.has(actual.node as ts.Statement) &&
        (actual.kind === "statement" || actual.kind === "variable-initializer")
      )
        occurrences.set(actual.node, Object.freeze({ start, end }));
    }
  }
  if (seenSources.size !== identity.sourceFileBySourceId.size)
    sourceMapCaptureInvalid("startup plan source census differs from actual scanner sources");
  return occurrences;
}

/** Validate only scanner-authentic tree references before any existing parent-chain lookup. */
export function sourceMapPreflightScannerTree(inventory: IrUnitInventory): void {
  const scanner = getIrInventoryScannerMetadata(inventory);
  if (!scanner) sourceMapCaptureInvalid("requires the exact inventory returned by buildIrUnitInventory");
  const sources = new Map<ts.Node, ts.SourceFile>();
  for (const { sourceFile } of scanner.sources) {
    if (sourceFile.kind !== ts.SyntaxKind.SourceFile || sourceFile.parent !== undefined)
      sourceMapCaptureInvalid("actual SourceFile root must have no parent");
    const visit = (node: ts.Node): void => {
      if (sources.has(node)) sourceMapCaptureInvalid("scanner source tree contains repeated or cyclic nodes");
      sources.set(node, sourceFile);
      ts.forEachChild(node, (child) => {
        if (child.parent !== node) sourceMapCaptureInvalid("scanner tree child is detached from its actual parent");
        visit(child);
      });
    };
    visit(sourceFile);
  }
  for (const entry of [...scanner.units, ...scanner.classes]) {
    if (sources.get(entry.declaration) !== entry.sourceFile)
      sourceMapCaptureInvalid("scanner declaration is absent from its actual source traversal");
  }
}

export function buildPreparedSourceMapCatalog(
  sourceFiles: readonly ts.SourceFile[],
  inventory: IrUnitInventory,
  request: IrSourceMapCaptureRequest,
  suppliedIdentity?: ReturnType<typeof buildIrPlanningIdentityContext>,
) {
  sourceMapPreflightScannerTree(inventory);
  const identity = suppliedIdentity ?? buildIrPlanningIdentityContext(inventory);
  const actualFiles = [...identity.sourceFileBySourceId.values()];
  if (actualFiles.some((file) => file.parent !== undefined))
    return sourceMapCaptureInvalid("actual SourceFile root must have no parent");
  const files = sourceMapCaptureArray(sourceFiles);
  if (
    files.length !== actualFiles.length ||
    new Set(files).size !== files.length ||
    files.some((file) => !actualFiles.some((actual) => actual === file))
  )
    return sourceMapCaptureInvalid("source reference census differs from authentic scanner population");
  const envelope = sourceMapCaptureFields(request, ["kind", "sources"]);
  if (envelope.kind !== "capture-source-map") return sourceMapCaptureInvalid("unknown request kind");
  const rows = sourceMapCaptureArray(envelope.sources);
  const projections = new Map<ts.SourceFile, IrSourceMapTextProjection>();
  for (const row of rows) {
    const fields = sourceMapCaptureFields(row, ["sourceFile", "projection"]);
    const file = actualFiles.find((entry) => entry === fields.sourceFile);
    if (!file || projections.has(file)) return sourceMapCaptureInvalid("foreign or duplicate source reference row");
    const projection = sourceMapCaptureProjection(fields.projection);
    if (file.text !== projection.analyzedText)
      return sourceMapCaptureInvalid("analyzed text differs from exact SourceFile");
    projections.set(file, projection);
  }
  if (projections.size !== actualFiles.length) return sourceMapCaptureInvalid("missing actual source reference row");
  const sources = inventory.sources.map((record): IrSourceMapSource => {
    const file = identity.sourceFileBySourceId.get(record.id);
    if (!file || identity.sourceIdBySourceFile.get(file) !== record.id || file.fileName !== record.originalFileName)
      return sourceMapCaptureInvalid("source record no longer resolves to actual scanner reference");
    return {
      sourceId: record.id,
      sourceKey: record.sourceKey,
      originalFileName: record.originalFileName,
      mapName: record.sourceKey,
      projection: projections.get(file)!,
    };
  });
  const sourceMap = freezePreparedIrRuntimeValue<IrPreparedSourceMap>({ schema: "prepared-ir-source-map-v1", sources });
  return { sourceMap, identity };
}

type SourceMapNodeSnapshot = {
  readonly file: ts.SourceFile;
  readonly source: IrSourceMapSource;
  readonly parent: ts.Node | undefined;
  readonly pos: number;
  readonly end: number;
  readonly kind: ts.SyntaxKind;
  readonly span: IrSourceMapSpan;
  readonly donorUnitId?: IrUnitId;
  readonly donorSpan?: IrSourceMapSpan;
};

function sourceMapReverseNodeSpan(span: IrSourceMapSpan, stage: IrSourceMapTextStage) {
  let delta = 0;
  let start: number | undefined;
  let end: number | undefined;
  let rewritten = false;
  let crossed = false;
  for (let index = 0; index < stage.edits.length; index++) {
    const edit = stage.edits[index]!;
    const lo = edit.input.start + delta;
    const hi = lo + edit.inserted.length;
    const intersects = span.start < hi && span.end > lo;
    if (intersects && edit.kind === "generated-insertion") {
      if (span.start >= lo && span.end <= hi) return { kind: "generated" as const, editIndex: index };
      return { kind: "unmapped" as const };
    }
    if (intersects) {
      rewritten = true;
      crossed ||= span.start < lo || span.end > hi;
    }
    if (start === undefined && span.start < hi) start = span.start < lo ? span.start - delta : edit.input.start;
    if (end === undefined && span.end <= hi) end = span.end <= lo ? span.end - delta : edit.input.end;
    delta += edit.inserted.length - (edit.input.end - edit.input.start);
  }
  return {
    kind: "source" as const,
    span: { start: start ?? span.start - delta, end: end ?? span.end - delta },
    rewritten,
    crossed,
  };
}

function sourceMapOriginalSyntaxIndex(source: IrSourceMapSource): ReadonlySet<string> {
  const original = ts.createSourceFile(
    source.originalFileName,
    source.projection.originalText,
    ts.ScriptTarget.Latest,
    true,
  );
  const spans = new Set<string>();
  const visit = (node: ts.Node): void => {
    spans.add(`${node.kind}:${node.getStart(original)}:${node.getEnd()}`);
    ts.forEachChild(node, visit);
  };
  visit(original);
  return spans;
}

function sourceMapProjectCapturedNode(
  node: ts.Node,
  captured: SourceMapNodeSnapshot,
  originalSpans: ReadonlySet<string>,
): IrSourceMapNodeProjection {
  const { source, donorUnitId, span: analyzed, file } = captured;
  const unmapped = (detail: string): IrSourceMapNodeProjection => ({
    kind: "unmapped",
    sourceId: source.sourceId,
    ...(donorUnitId === undefined ? {} : { unitId: donorUnitId }),
    detail,
  });
  let original = analyzed;
  let rewritten = false;
  let crossed = false;
  for (let index = source.projection.stages.length - 1; index >= 0; index--) {
    const result = sourceMapReverseNodeSpan(original, source.projection.stages[index]!);
    if (result.kind === "generated")
      return freezePreparedIrRuntimeValue({
        kind: "generated-text",
        sourceId: source.sourceId,
        analyzed,
        stageIndex: index,
        editIndex: result.editIndex,
      });
    if (result.kind === "unmapped") return unmapped("node crosses generated insertion partitions");
    original = result.span;
    rewritten ||= result.rewritten;
    crossed ||= result.crossed;
  }
  if (crossed && !originalSpans.has(`${node.kind}:${original.start}:${original.end}`))
    return unmapped("crossed replacement has no contiguous original syntax relation");
  if (donorUnitId === undefined) return unmapped("node has no actual indexed declaration or module-init donor");
  if (!captured.donorSpan || analyzed.start < captured.donorSpan.start || analyzed.end > captured.donorSpan.end)
    return unmapped("node escapes the actual indexed donor declaration span");
  const position = file.getLineAndCharacterOfPosition(analyzed.start);
  return freezePreparedIrRuntimeValue({
    kind: "source",
    site: {
      line: position.line + 1,
      column: position.character,
      origin: {
        kind: "source",
        point: { sourceId: source.sourceId, donorUnitId, analyzed, original, mapping: rewritten ? "rewrite" : "exact" },
      },
    },
  });
}

function sourceMapDeclarationKindMatches(kind: IrUnitInventory["allUnits"][number]["kind"], node: ts.Node): boolean {
  switch (kind) {
    case "top-level-function":
    case "nested-function":
      return ts.isFunctionDeclaration(node);
    case "function-expression":
      return ts.isFunctionExpression(node);
    case "arrow-function":
      return ts.isArrowFunction(node);
    case "class-constructor":
      return ts.isConstructorDeclaration(node);
    case "class-implicit-constructor":
    case "class-instance-initializer":
    case "class-static-initializer":
      return ts.isClassDeclaration(node) || ts.isClassExpression(node);
    case "class-instance-method":
    case "object-method":
      return ts.isMethodDeclaration(node);
    case "class-static-method":
      return ts.isMethodDeclaration(node) || (ts.isConstructorDeclaration(node) && isStaticElement(node));
    case "class-instance-getter":
    case "class-static-getter":
    case "object-getter":
      return ts.isGetAccessorDeclaration(node);
    case "class-instance-setter":
    case "class-static-setter":
    case "object-setter":
      return ts.isSetAccessorDeclaration(node);
    case "class-instance-field-initializer":
    case "class-static-field-initializer":
      return ts.isPropertyDeclaration(node);
    case "class-static-block":
      return ts.isClassStaticBlockDeclaration(node);
    case "export-assignment":
      return ts.isExportAssignment(node);
    case "synthetic-support":
      return ts.isFunctionDeclaration(node);
    case "module-init":
      return false;
  }
}

function sourceMapBypassesDeclaration(declaration: ts.Node, descendant: ts.Node): boolean {
  const parts = ts.isClassLike(declaration)
    ? classDefinitionParts(declaration)
    : ts.isClassElement(declaration) || ts.isMethodDeclaration(declaration) || ts.isAccessor(declaration)
      ? definitionParts(declaration)
      : [];
  return parts.some((part) => descendant.pos >= part.pos && descendant.end <= part.end);
}

function sourceMapNodeDonor(
  node: ts.Node,
  identity: ReturnType<typeof buildIrPlanningIdentityContext>,
  population: ReadonlySet<ts.Node>,
  file: ts.SourceFile,
): IrUnitId | undefined {
  const ancestors = new Set<ts.Node>();
  for (let parent: ts.Node | undefined = node; parent; parent = parent.parent) {
    if (ancestors.has(parent)) return sourceMapCaptureInvalid("cyclic node ancestry is not a source donor");
    ancestors.add(parent);
    const indexed = identity.unitIdByDeclaration.get(parent);
    if (indexed !== undefined && !sourceMapBypassesDeclaration(parent, node)) return indexed;
    if (population.has(parent)) return identity.moduleInitUnitIdBySourceFile.get(file);
  }
  return undefined;
}

function sourceMapVerifyLexicalOwners(identity: ReturnType<typeof buildIrPlanningIdentityContext>): void {
  for (const [unitId, declaration] of identity.declarationByUnitId) {
    const unit = identity.unitByUnitId.get(unitId)!;
    let actual: typeof unit.lexicalOwnerId = null;
    if (ts.isClassLike(declaration)) actual = identity.classIdByDeclaration.get(declaration) ?? null;
    else
      for (let parent = declaration.parent; parent; parent = parent.parent) {
        const classId = identity.classIdByDeclaration.get(parent as ts.ClassDeclaration | ts.ClassExpression);
        const owner =
          classId ??
          (sourceMapBypassesDeclaration(parent, declaration) ? undefined : identity.unitIdByDeclaration.get(parent));
        if (owner !== undefined) {
          actual = owner;
          break;
        }
        const file = identity.sourceFileBySourceId.get(unit.sourceId)!;
        if (identity.moduleInitPopulationBySourceFile.get(file)?.some((statement) => statement === parent)) {
          actual = identity.moduleInitUnitIdBySourceFile.get(file) ?? null;
          break;
        }
      }
    if (actual !== unit.lexicalOwnerId)
      sourceMapCaptureInvalid("declaration lexical owner differs from authentic scanner chain");
  }
}

/** Private real-preparation join; no caller-provided loose startup ranges. */
export function createSourceMapProjector(
  inventory: IrUnitInventory,
  catalog: ReturnType<typeof buildPreparedSourceMapCatalog>,
  occurrences?: ReadonlyMap<ts.Node, IrSourceMapSpan>,
): IrPreparedSourceMapProjector {
  const { sourceMap, identity } = catalog;
  const snapshots = new Map<ts.Node, SourceMapNodeSnapshot>();
  const seenDeclarations = new Set<ts.Node>();
  const seenClasses = new Set<ts.Node>();
  const originalIndexes = new Map(
    sourceMap.sources.map((source) => [source.sourceId, sourceMapOriginalSyntaxIndex(source)]),
  );
  for (const source of sourceMap.sources) {
    const file = identity.sourceFileBySourceId.get(source.sourceId)!;
    const population = new Set<ts.Node>(identity.moduleInitPopulationBySourceFile.get(file));
    const visit = (node: ts.Node): void => {
      if (snapshots.has(node)) sourceMapCaptureInvalid("actual AST traversal contains a repeated or cyclic node");
      if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
        const classId = identity.classIdByDeclaration.get(node);
        const record = inventory.classes.find((entry) => entry.id === classId);
        if (classId !== undefined) {
          if (
            !record ||
            record.sourceId !== source.sourceId ||
            identity.declarationByClassId.get(classId) !== node ||
            record.declarationStart !== node.getStart(file) ||
            record.declarationEnd !== node.getEnd() ||
            record.declarationKind !== (ts.isClassDeclaration(node) ? "declaration" : "expression")
          )
            sourceMapCaptureInvalid("class declaration differs from authentic scanner bounds or kind");
          seenClasses.add(node);
        }
      }
      const { instance, static: ofClass } = identity.classInitializersByDeclaration.get(node) ?? {};
      for (const indexed of [identity.unitIdByDeclaration.get(node), instance, ofClass]) {
        if (indexed === undefined) continue;
        const unit = identity.unitByUnitId.get(indexed);
        if (
          !unit ||
          unit.sourceId !== source.sourceId ||
          identity.declarationByUnitId.get(indexed) !== node ||
          !sourceMapDeclarationKindMatches(unit.kind, node) ||
          unit.declarationStart !== node.getStart(file) ||
          unit.declarationEnd !== node.getEnd()
        )
          sourceMapCaptureInvalid("declaration/source/unit bounds contradict authentic scanner association");
        seenDeclarations.add(node);
      }
      const donorUnitId = sourceMapNodeDonor(node, identity, population, file);
      const span = { start: node.getStart(file), end: node.getEnd() };
      let donorSpan =
        donorUnitId === undefined
          ? undefined
          : {
              start: identity.unitByUnitId.get(donorUnitId)!.declarationStart,
              end: identity.unitByUnitId.get(donorUnitId)!.declarationEnd,
            };
      if (occurrences && donorUnitId === identity.moduleInitUnitIdBySourceFile.get(file)) {
        for (let current: ts.Node | undefined = node; current; current = current.parent) {
          const occurrence = occurrences.get(current);
          if (occurrence && span.start >= occurrence.start && span.end <= occurrence.end) {
            donorSpan = occurrence;
            break;
          }
        }
      }
      if (span.start < 0 || span.end < span.start || span.end > file.text.length)
        sourceMapCaptureInvalid("actual traversal node has invalid source bounds");
      snapshots.set(node, {
        file,
        source,
        parent: node.parent,
        pos: node.pos,
        end: node.end,
        kind: node.kind,
        span,
        ...(donorUnitId === undefined
          ? {}
          : {
              donorUnitId,
              donorSpan,
            }),
      });
      ts.forEachChild(node, (child) => {
        if (child.parent !== node)
          return sourceMapCaptureInvalid("actual AST child is detached from its lexical parent");
        visit(child);
      });
    };
    visit(file);
  }
  for (const declaration of identity.declarationByUnitId.values()) {
    if (!seenDeclarations.has(declaration))
      return sourceMapCaptureInvalid("scanner declaration is absent from actual source traversal");
  }
  for (const declaration of identity.declarationByClassId.values()) {
    if (!seenClasses.has(declaration))
      sourceMapCaptureInvalid("scanner class declaration is absent from actual source traversal");
  }
  sourceMapVerifyLexicalOwners(identity);
  return Object.freeze({
    sourceMap,
    project(node: ts.Node): IrSourceMapNodeProjection {
      const captured = snapshots.get(node);
      if (!captured) return sourceMapCaptureInvalid("foreign or synthetic node is not in the captured AST traversal");
      if (
        captured.file.text !== captured.source.projection.analyzedText ||
        captured.file.fileName !== captured.source.originalFileName
      )
        return sourceMapCaptureInvalid("captured source text or filename changed");
      for (let current: ts.Node | undefined = node; current; current = snapshots.get(current)?.parent) {
        const snapshot = snapshots.get(current);
        if (
          !snapshot ||
          current.pos !== snapshot.pos ||
          current.end !== snapshot.end ||
          current.kind !== snapshot.kind ||
          current.parent !== snapshot.parent ||
          (snapshot.parent !== undefined &&
            ts.forEachChild(snapshot.parent, (child) => (child === current ? true : undefined)) !== true) ||
          current.getStart(captured.file) !== snapshot.span.start
        )
          return sourceMapCaptureInvalid("captured node or lexical donor chain changed");
      }
      return sourceMapProjectCapturedNode(node, captured, originalIndexes.get(captured.source.sourceId)!);
    },
  });
}

export function selectSourceMapCapture(input: IrProgramSourceInput): IrSourceMapCaptureRequest | undefined {
  const mapDescriptor = Object.getOwnPropertyDescriptor(input, "sourceMap");
  if (mapDescriptor && !("value" in mapDescriptor)) sourceMapCaptureInvalid("source map request must be own data");
  const sourceMapRequest: IrSourceMapCaptureRequest | undefined = mapDescriptor?.value;
  if (mapDescriptor) {
    sourceMapCaptureFields(sourceMapRequest, ["kind", "sources"]);
    sourceMapPreflightSources(input.sourceFiles);
  }
  return sourceMapRequest;
}

export function finishSourceMapCatalog(
  projector: ReturnType<typeof createSourceMapProjector>,
  rows: Map<IrUnitId, IrSourceMapDerivedSource>,
  derivedUnits: readonly ProgramAbiDerivedUnitRecord[],
): IrPreparedSourceMap {
  const ordered = derivedUnits.flatMap(({ id }) => rows.get(id) ?? []);
  if (ordered.length !== rows.size) sourceMapCaptureInvalid("unused derived source row has no actual derived record");
  return freezePreparedIrRuntimeValue<IrPreparedSourceMap>({
    ...projector.sourceMap,
    ...(ordered.length === 0 ? {} : { derivedSources: ordered }),
  });
}

export function appendSourceMapDerivedRows(
  rows: Map<IrUnitId, IrSourceMapDerivedSource>,
  lowered: LoweredFunctionResult,
  identity: SourceUnitLowering["identity"],
  unit: IrUnitInventory["terminalUnits"][number],
): void {
  for (const row of lowered.sourceMapDerivedSources ?? []) {
    const provenance = lowered.liftedUnitProvenance.find(
      (record) => record.id === row.unitId && !("sourceUnit" in record),
    );
    const donor = identity.unitByUnitId.get(row.donorUnitId);
    if (
      rows.has(row.unitId) ||
      !provenance ||
      !lowered.lifted.some((fn) => fn.unitId === row.unitId) ||
      !donor ||
      donor.sourceId !== unit.sourceId
    )
      sourceMapCaptureInvalid("derived source row differs from actual lifted original-declaration join");
    rows.set(row.unitId, row);
  }
}
