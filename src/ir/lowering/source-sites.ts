// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The source position of each instruction the AST lowering emits, for a compile that asked for source maps: the syntax
// node it comes from, or for the compiler's own instructions the node that caused them. A node without a place in the
// source refuses the function rather than get a wrong position.

import type { IrSiteId } from "../core/nodes.js";
import type { IrValueId } from "../nodes.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrDerivedUnitProvenance, IrFunctionIdentity } from "../identity.js";
import type { IrSourceId, IrUnitId } from "../../shared/contracts/ir-identity.js";
import type {
  IrSourceMapDerivedSource,
  IrSourceMapOrigin,
  IrSourceMapPoint,
  IrSourceMapSource,
  IrSourceMapSpan,
} from "../../shared/contracts/ir-unit-inventory.js";
import { IrUnsupportedError } from "../outcomes.js";
import { ts } from "../../ts-api.js";
import { loweringTrace } from "./lowering-trace.js";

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

export interface FrontendSourceMapState {
  readonly active: WeakMap<IrFunctionBuilder, ts.Node>;
  readonly causes: WeakMap<IrFunctionBuilder, IrSourceMapPoint>;
  readonly generated: Set<string>;
  readonly synthetic: WeakMap<
    ts.Node,
    { readonly cause: ts.Node; readonly role: "binding-scaffold" | "implicit-return" }
  >;
  readonly derived: IrSourceMapDerivedSource[];
}

export interface FrontendSourceScope {
  readonly builder: IrFunctionBuilder;
  readonly sourceMap?: IrFunctionSourceMapContext;
  readonly sourceMapState?: FrontendSourceMapState;
  readonly sourceMapBuilderUnitId?: IrUnitId;
  readonly sourceMapFunctionNode?: ts.Node;
}

export function sourceMapLoweringUnsupported(detail: string): never {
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

export function withGeneratedSourceSite<T>(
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

/** What binds the parameter or closure `cause`: the compiler's own instructions, at the place of `cause`. */
export function scaffoldBinding(scope: FrontendSourceScope | undefined, cause: ts.Node, emit: () => void): void {
  if (scope) withGeneratedSourceSite(scope, "binding-scaffold", cause, emit);
  else emit();
}

/** Basic CFG routing is compiler-created; source condition/value instructions keep their own scopes. */
export function selectFrontendControlScopes(scope: FrontendSourceScope): void {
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

export function withMutationSourceSite<T>(scope: FrontendSourceScope, node: ts.Expression, run: () => T): T {
  const operation = sourceMapMutationNode(node);
  if (operation === node) return sourceMapLoweringUnsupported("mutation lacks its actual assignment/update syntax");
  return withNodeSourceSite(scope, operation, run, node);
}

export function withGeneratedBindingOperation<T>(scope: FrontendSourceScope, key: string, run: () => T): T {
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

/** Where the lowering of `node` stands: what a statement consists of has its own place, without the `;`. */
export function placeOfStatement(node: ts.Statement | ts.Expression): ts.Node {
  if (ts.isExpressionStatement(node)) return node.expression;
  return ts.isVariableStatement(node) ? node.declarationList : node;
}

/** Lowers `stmt` with it as the position of what it emits; false when it is that already, and the caller lowers it. */
export function entersSourceSite<C extends FrontendSourceScope, S extends ts.Statement | ts.Expression>(
  cx: C,
  stmt: S,
  lower: (stmt: S, cx: C) => void,
): boolean {
  if (loweringTrace.misses(stmt)) loweringTrace.within(stmt, () => lower(stmt, cx), placeOfStatement(stmt));
  else if (cx.sourceMap && cx.sourceMapState!.active.get(cx.builder) !== stmt)
    withNodeSourceSite(cx, stmt, () => lower(stmt, cx));
  else return false;
  return true;
}

export function withNodeSourceSite<T>(scope: FrontendSourceScope, node: ts.Node, run: () => T, activeNode = node): T {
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

export function nestedSourceScope(
  cx: FrontendSourceScope,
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

export function recordSourceMapDerived(
  cx: FrontendSourceScope & { readonly liftedUnitProvenance: readonly IrDerivedUnitProvenance[] },
  identity: IrFunctionIdentity,
  declaration: ts.Node,
): void {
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

export function sourceMapResult(scope: FrontendSourceScope) {
  return scope.sourceMapState?.derived.length
    ? { sourceMapDerivedSources: Object.freeze([...scope.sourceMapState.derived]) }
    : undefined;
}

export function terminateImplicitSourceReturn(scope: FrontendSourceScope, values: readonly IrValueId[]): void {
  if (!scope.sourceMap) {
    scope.builder.terminate({ kind: "return", values });
    return;
  }
  withGeneratedSourceSite(scope, "implicit-return", scope.sourceMapFunctionNode, () =>
    scope.builder.terminate({ kind: "return", values }),
  );
}
