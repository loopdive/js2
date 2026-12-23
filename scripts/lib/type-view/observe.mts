// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839) The types one preparation of a program gives its declarations and expressions, by source position, so that
// two preparations of the same text can be compared.
import type ts from "typescript";
import { AbortBodies } from "../../../src/ir/control-flow/abort-bodies.ts";
import type { IrType } from "../../../src/ir/core/nodes.ts";
import { loweringTrace } from "../../../src/ir/lowering/lowering-trace.ts";
import type { PreparedIrProgram } from "../../../src/ir/program/prepared-contracts.ts";
import { skipOuterExpressions } from "../../../src/shared/binding-writes.ts";
import { ts as api } from "../../../src/ts-api.ts";

/** An object whose properties are not told apart. */
export const OBJECT = "Record<string, any>";
import { type CheckerView, prepareProgram } from "../prepare-program.mts";

const { SyntaxKind } = api;

const LOGICAL = new Set<ts.SyntaxKind>([
  SyntaxKind.AmpersandAmpersandToken,
  SyntaxKind.AmpersandAmpersandEqualsToken,
  SyntaxKind.BarBarToken,
  SyntaxKind.BarBarEqualsToken,
  SyntaxKind.QuestionQuestionToken,
  SyntaxKind.QuestionQuestionEqualsToken,
]);

const COMPARISONS = new Set<ts.SyntaxKind>([
  SyntaxKind.EqualsEqualsToken,
  SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken,
  SyntaxKind.LessThanToken,
  SyntaxKind.LessThanEqualsToken,
  SyntaxKind.GreaterThanToken,
  SyntaxKind.GreaterThanEqualsToken,
  SyntaxKind.InKeyword,
  SyntaxKind.InstanceOfKeyword,
]);

/** `a && b`, `a ||= b`, …: its value is one of its operands. */
export const isLogical = (node: ts.Node): node is ts.BinaryExpression =>
  api.isBinaryExpression(node) && LOGICAL.has(node.operatorToken.kind);

/** An operator whose result is true or false whatever its operands are. */
export const isTruth = (node: ts.Node): boolean =>
  (api.isBinaryExpression(node) && COMPARISONS.has(node.operatorToken.kind)) ||
  (api.isPrefixUnaryExpression(node) && node.operator === SyntaxKind.ExclamationToken);

/** A type name, or undefined where the IR holds the value as the general JavaScript value. */
export type HeldType = string | undefined;

export function heldType(type: IrType): HeldType {
  switch (type.kind) {
    case "val": {
      const { val } = type;
      if (val.kind === "i32") return val.boolean ? "boolean" : val.symbol ? "symbol" : "number";
      if (val.kind === "i64") return "bigint";
      return val.kind === "f64" || val.kind === "f32" ? "number" : undefined;
    }
    case "string":
      return "string";
    case "vec":
      return `${heldType(type.elementType) ?? "any"}[]`;
    case "object":
      return OBJECT;
    case "closure":
    case "callable":
      return "Function";
    case "class":
      return type.shape.className;
    default:
      return undefined;
  }
}

/** The view of a function's own line: its parameters by index, and its result. `null` is a function without one. */
interface FunctionTypes {
  readonly params: readonly HeldType[];
  readonly result: HeldType | null;
}

export interface Observation {
  readonly source: ts.SourceFile;
  readonly checker: ts.TypeChecker;
  /** By `keyOf`, for a parameter see `functions`; a node the lowering never reached has no entry. */
  readonly values: ReadonlyMap<string, HeldType>;
  /** The compiler computes this expression. */
  reached(node: ts.Expression): boolean;
  /** By the start of the function. */
  readonly functions: ReadonlyMap<number, FunctionTypes>;
  /** The functions the compiler cannot lower, by their start, with its reason. */
  readonly refused: ReadonlyMap<number, string>;
}

/** A declaration by its name's start, which an erased annotation does not move; an expression by its extent. */
function keyOf(node: ts.Node): string {
  if (api.isVariableDeclaration(node) || api.isBindingElement(node)) return `name:${node.name.getStart()}`;
  return `${node.kind}:${node.getStart()}:${node.end}`;
}

/** The type of an expression, of a declared name, or of a function's result. */
export function typeIn({ values, functions }: Observation, node: ts.Node): HeldType {
  if (api.isParameter(node)) {
    const fn = node.parent as ts.SignatureDeclaration;
    return functions.get(fn.getStart())?.params[fn.parameters.indexOf(node)];
  }
  if (!api.isFunctionLike(node)) return values.get(keyOf(node));
  const result = functions.get(node.getStart())?.result;
  return result === null ? "void" : result;
}

/** Throws the compiler's reason for a program it refuses as a whole; a single function's refusal is in `refused`. */
export function observeTypes(fileName: string, text: string, view?: CheckerView): Observation {
  const unlowerableBodies = new AbortBodies();
  const { source, checker, prepare } = prepareProgram(fileName, text, { view, unlowerableBodies });
  const nodes = new Map<string, readonly [ts.Node, HeldType]>();
  const result = loweringTrace.record(prepare, (node, type) => {
    nodes.set(keyOf(node as ts.Node), [node as ts.Node, heldType(type)]);
  });
  if (result.kind !== "prepared") throw new Error(`${fileName}: ${result.code}: ${result.detail}`);
  const refused = new Map(
    unlowerableBodies
      .rows()
      .map(({ line, column, detail }) => [source.getPositionOfLineAndCharacter(line - 1, column - 1), detail]),
  );
  /** The IR has a condition as a bare i32: not always marked as a boolean, and of `a && b` only the truth. */
  const valueType = (node: ts.Node): HeldType => {
    const type = nodes.get(keyOf(node))?.[1];
    if (type !== undefined && isTruth(node)) return "boolean";
    if (type !== "boolean" || !isLogical(node)) return type;
    const operands = [node.left, node.right].map((operand) => valueType(skipOuterExpressions(operand)));
    return operands.every((operand) => operand === "boolean") ? type : undefined;
  };
  const isRefused = (node: ts.Node): boolean => api.isFunctionLike(node) && refused.has(node.getStart());
  // A refused body was lowered up to the refusal, and its types went with it.
  const values = new Map(
    [...nodes]
      .filter(([, [node]]) => !api.findAncestor(node.parent, isRefused))
      .map(([key, [node]]) => [key, valueType(node)]),
  );
  return {
    source,
    checker,
    values,
    reached: (node) => values.has(keyOf(node)),
    functions: functionTypes(result.program, source, refused),
    refused,
  };
}

function functionTypes(
  program: PreparedIrProgram,
  source: ts.SourceFile,
  refused: ReadonlyMap<number, string>,
): Map<number, FunctionTypes> {
  const units = new Map(program.inventory.allUnits.map((unit) => [unit.id, unit]));
  const declarations = new Map<number, ts.SignatureDeclaration>();
  const visit = (node: ts.Node): void => {
    if (api.isFunctionLike(node)) declarations.set(node.getStart(), node);
    api.forEachChild(node, visit);
  };
  visit(source);
  const types = new Map<number, FunctionTypes>();
  for (const fn of program.ir.functions) {
    const unit = units.get(fn.unitId);
    const declaration = unit && declarations.get(unit.declarationStart);
    // The IR of a refused function only throws.
    if (!declaration || refused.has(declaration.getStart())) continue;
    // A closure takes itself first.
    const own = fn.params.filter((param) => param.name !== "__self");
    types.set(declaration.getStart(), {
      params: declaration.parameters.map((_, index) => own[index] && heldType(own[index]!.type)),
      result: fn.resultTypes.length === 0 ? null : heldType(fn.resultTypes[0]!),
    });
  }
  return types;
}
