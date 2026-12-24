// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8930) Optional number types: `type i32 = number;` and an annotation `: i32` make a variable, parameter, result or
 * class field hold an i32, as if the source wrote `| 0` at every store. This module decides where the conversions go;
 * `source-edits.ts` puts them into a file no program has checked, so the rest of the compiler sees ordinary code.
 *
 * Arithmetic stays JavaScript's: `a * b` of two i32 is a double until it is stored. So a program means the same as with
 * the conversions written out, which is also what it does in Node.
 */
import { aliasedSymbolAt } from "../shared/aliased-symbol.js";
import {
  isBindingSiteName,
  isCommaExpression,
  isTypePosition,
  skipOuterExpressions,
  storesRightOperand,
} from "../shared/binding-writes.js";
import { forEachChild, ts } from "../ts-api.js";
import { HOLE, SourceEdits } from "./source-edits.js";

interface FixedWidthType {
  readonly base: "number" | "bigint";
  /** The conversion of an expression; none where every value of the base fits. */
  readonly convert?: (value: string) => string;
  /** The integers that convert to themselves, by their largest magnitudes below and above zero. */
  readonly holds: readonly [below: number, above: number];
  /** Whether adding one and taking it off again answers the same value. */
  readonly wraps: boolean;
}

function whole(bits: number, isSigned: boolean, convert: (value: string) => string): FixedWidthType {
  const holds = isSigned ? ([2 ** (bits - 1), 2 ** (bits - 1) - 1] as const) : ([0, 2 ** bits - 1] as const);
  return { base: "number", convert, holds, wraps: true };
}
const NO_NUMBER = [-1, -1] as const;
const FIXED_WIDTH_TYPES: ReadonlyMap<string, FixedWidthType> = new Map([
  ["i8", whole(8, true, (v) => `(${v} << 24) >> 24`)],
  ["u8", whole(8, false, (v) => `${v} & 255`)],
  ["i16", whole(16, true, (v) => `(${v} << 16) >> 16`)],
  ["u16", whole(16, false, (v) => `${v} & 65535`)],
  ["i32", whole(32, true, (v) => `${v} | 0`)],
  ["u32", whole(32, false, (v) => `${v} >>> 0`)],
  // The `+` states a number to a compiler that does not know what `Math.fround` is bound to.
  ["f32", { base: "number", convert: (v) => `+Math.fround(${v})`, holds: [2 ** 24, 2 ** 24], wraps: false }],
  ["f64", { base: "number", holds: [2 ** 53, 2 ** 53], wraps: false }],
  ["i64", { base: "bigint", convert: (v) => `BigInt.asIntN(64, ${v})`, holds: NO_NUMBER, wraps: true }],
  ["u64", { base: "bigint", convert: (v) => `BigInt.asUintN(64, ${v})`, holds: NO_NUMBER, wraps: true }],
]);
/** The globals the conversions call. */
const CALLED = new Set(["Math", "BigInt"]);
const BASE_KEYWORDS = { number: ts.SyntaxKind.NumberKeyword, bigint: ts.SyntaxKind.BigIntKeyword } as const;
/** No code of TypeScript's own. */
const REFUSAL_CODE = 8930000;
/** A file without an alias of one of the names has nothing to do. */
const DECLARES_ALIAS = /\btype\s+[iuf]\d{1,2}\s*=/;

/** `program` with the conversions of its fixed-width types, and an error at each place that cannot be given its type. */
export function withFixedWidthTypes(
  program: ts.Program,
  host: ts.CompilerHost,
): { readonly program: ts.Program; readonly refusals: readonly ts.Diagnostic[] } {
  const sources = program.getSourceFiles().filter((source) => !source.isDeclarationFile);
  if (!sources.some((source) => DECLARES_ALIAS.test(source.text))) return { program, refusals: [] };
  const refusals: ts.Diagnostic[] = [];
  const edited = new Map<string, ts.SourceFile>();
  for (const source of sources) {
    const planner = new FilePlanner(program.getTypeChecker(), refusals);
    planner.visit(source);
    if (planner.edits.size === 0) continue;
    const fresh = host.getSourceFile(source.fileName, source.languageVersion)!;
    planner.edits.apply(fresh);
    edited.set(source.fileName, fresh);
  }
  if (edited.size === 0) return { program, refusals: [] };
  const getSourceFile = (name: string) => edited.get(name) ?? program.getSourceFile(name);
  return {
    program: ts.createProgram(program.getRootFileNames(), program.getCompilerOptions(), { ...host, getSourceFile }),
    refusals,
  };
}

class FilePlanner {
  readonly edits = new SourceEdits();

  constructor(
    private readonly checker: ts.TypeChecker,
    private readonly refusals: ts.Diagnostic[],
  ) {}

  readonly visit = (node: ts.Node): void => {
    forEachChild(node, this.visit);
    if (ts.isTypeReferenceNode(node)) this.annotation(node);
    else if (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node))
      this.store(node.initializer, this.typeOf(node.type));
    else if (ts.isFunctionLike(node)) this.signature(node);
    else if (ts.isBinaryExpression(node) && isAssignment(node)) this.assignment(node);
    else if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) this.step(node);
    else if (ts.isForInStatement(node) || ts.isForOfStatement(node)) {
      if (!ts.isVariableDeclarationList(node.initializer)) this.refuseTargets(node.initializer);
    } else if (ts.isIdentifier(node) && CALLED.has(node.text) && isBindingSiteName(node) && !isTypePosition(node))
      this.refuse(node, `a program with fixed-width number types cannot declare its own ${node.text}`);
  };

  /** The type an annotation names, where the program declares it as an alias of the type's base. */
  private typeOf(annotation: ts.TypeNode | undefined): FixedWidthType | undefined {
    if (!annotation || !ts.isTypeReferenceNode(annotation) || annotation.typeArguments) return undefined;
    const name = ts.isIdentifier(annotation.typeName) ? annotation.typeName : annotation.typeName.right;
    const [alias, ...others] = aliasedSymbolAt(this.checker, name)?.declarations ?? [];
    if (!alias || others.length > 0 || !ts.isTypeAliasDeclaration(alias)) return undefined;
    const type = FIXED_WIDTH_TYPES.get(alias.name.text);
    return type && alias.type.kind === BASE_KEYWORDS[type.base] ? type : undefined;
  }

  /** The type of the variable, parameter or field a store writes. */
  private typeOfTarget(target: ts.Expression): FixedWidthType | undefined {
    const place = skipOuterExpressions(target);
    const name = ts.isPropertyAccessExpression(place)
      ? place.name
      : ts.isElementAccessExpression(place)
        ? place.argumentExpression
        : place;
    const declaration = aliasedSymbolAt(this.checker, name)?.valueDeclaration;
    return declaration &&
      (ts.isVariableDeclaration(declaration) || ts.isParameter(declaration) || ts.isPropertyDeclaration(declaration))
      ? this.typeOf(declaration.type)
      : undefined;
  }

  private refuse(node: ts.Node, messageText: string): void {
    const start = node.getStart();
    const place = { file: node.getSourceFile(), start, length: node.end - start };
    this.refusals.push({ ...place, messageText, category: ts.DiagnosticCategory.Error, code: REFUSAL_CODE });
  }

  /**
   * The IR has a typed form of `number`, in variables, fields and the signature of a function declaration of a module.
   * Elsewhere it takes an unannotated value, which the conversions make the same number.
   */
  private annotation(node: ts.TypeReferenceNode): void {
    const type = this.typeOf(node);
    if (!type) return;
    const { parent } = node;
    const isErased = (ts.isVariableDeclaration(parent) || ts.isPropertyDeclaration(parent)) && type.base === "bigint";
    this.edits.add(node, isErased ? { kind: "drop" } : { kind: "type", text: type.base });
  }

  private store(value: ts.Expression | undefined, type: FixedWidthType | undefined): void {
    if (value && type?.convert && !isHeldLiteral(value, type))
      this.edits.add(value, { kind: "expression", text: type.convert(`(${HOLE})`) });
  }

  private signature(node: ts.SignatureDeclaration): void {
    const result = this.typeOf(node.type);
    const typed = node.parameters.flatMap((parameter) => {
      const type = this.typeOf(parameter.type);
      return type ? [{ parameter, type }] : [];
    });
    const body = (node as ts.FunctionLikeDeclaration).body;
    if ((typed.length === 0 && !result) || !body) return;
    if (result) this.results(body, result);
    for (const { parameter } of typed)
      if (parameter.questionToken || parameter.dotDotDotToken || ts.isParameterPropertyDeclaration(parameter, node))
        this.refuse(parameter, "a fixed-width number type on an optional parameter or a parameter property");
    const entry = typed.flatMap(({ parameter, type }) => {
      const name = parameter.name.getText();
      return type.convert ? [`${name} = ${type.convert(name)};`] : [];
    });
    if (entry.length > 0) this.edits.add(body, { kind: "entry", text: entry.join(" ") });
    if (hasTypedSignature(node)) {
      for (const { parameter, type } of typed)
        if (type.base === "bigint") this.edits.add(parameter.type!, { kind: "drop" });
      if (result?.base === "bigint") this.edits.add(node.type!, { kind: "drop" });
      return;
    }
    for (const annotation of [...node.parameters.map((parameter) => parameter.type), node.type])
      if (annotation) this.edits.add(annotation, { kind: "drop" });
  }

  /** The values a function with the result `type` answers. */
  private results(body: ts.ConciseBody, type: FixedWidthType): void {
    if (!ts.isBlock(body)) {
      this.store(body, type);
      return;
    }
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
      if (ts.isReturnStatement(node)) this.store(node.expression, type);
      forEachChild(node, visit);
    };
    visit(body);
  }

  private assignment(node: ts.BinaryExpression): void {
    const target = skipOuterExpressions(node.left);
    const type = this.typeOfTarget(target);
    if (ts.isArrayLiteralExpression(target) || ts.isObjectLiteralExpression(target)) this.refuseTargets(target);
    else if (storesRightOperand(node.operatorToken.kind)) this.store(node.right, type);
    else if (type?.convert && this.isRepeatable(target)) {
      const computed = `(${target.getText()} ${node.operatorToken.getText().slice(0, -1)} (${HOLE}))`;
      this.edits.add(node, { kind: "compound", text: `${target.getText()} = ${type.convert(computed)}` });
    }
  }

  /** `++` and `--`; the old value of the postfix form is the new one with the step taken back. */
  private step(node: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression): void {
    if (node.operator !== ts.SyntaxKind.PlusPlusToken && node.operator !== ts.SyntaxKind.MinusMinusToken) return;
    const target = skipOuterExpressions(node.operand);
    const type = this.typeOfTarget(target);
    if (!type?.convert || !this.isRepeatable(target)) return;
    const { convert, wraps, base } = type;
    const [step, back] = node.operator === ts.SyntaxKind.PlusPlusToken ? ["+", "-"] : ["-", "+"];
    const one = base === "bigint" ? "1n" : "1";
    const place = target.getText();
    const stored = `(${place} = ${convert(`(${place} ${step} ${one})`)})`;
    const answersStored = ts.isPrefixUnaryExpression(node) || isValueUnused(node);
    if (!answersStored && !wraps)
      this.refuse(node, "the old value of an f32 step: write the step as a statement of its own");
    this.edits.add(node, {
      kind: "expression",
      text: answersStored ? stored : convert(`(${stored} ${back} ${one})`),
    });
  }

  /** A compound store names its place twice, so evaluating the place must have no effect. */
  private isRepeatable(place: ts.Expression): boolean {
    const isPure = (node: ts.Node): boolean =>
      ts.isIdentifier(node) ||
      node.kind === ts.SyntaxKind.ThisKeyword ||
      ts.isLiteralExpression(node) ||
      (ts.isPropertyAccessExpression(node) && isPure(node.expression)) ||
      (ts.isElementAccessExpression(node) && isPure(node.expression) && isPure(node.argumentExpression)) ||
      (ts.isParenthesizedExpression(node) && isPure(node.expression)) ||
      (ts.isNonNullExpression(node) && isPure(node.expression)) ||
      (ts.isBinaryExpression(node) && !isAssignment(node) && isPure(node.left) && isPure(node.right));
    if (isPure(place)) return true;
    this.refuse(place, "a compound store to a fixed-width field of an object that a call or an assignment answers");
    return false;
  }

  /** A pattern or a loop head stores values that no expression names. */
  private refuseTargets(node: ts.Node): void {
    if (ts.isExpression(node) && this.typeOfTarget(node)?.convert)
      this.refuse(
        node,
        "a destructuring assignment or a loop head that stores into a variable of a fixed-width number type",
      );
    else if (ts.isPropertyAssignment(node)) this.refuseTargets(node.initializer);
    else if (ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node))
      forEachChild(node, (child) => this.refuseTargets(child));
    else if (ts.isSpreadElement(node) || ts.isSpreadAssignment(node)) this.refuseTargets(node.expression);
    else if (ts.isShorthandPropertyAssignment(node)) this.refuseTargets(node.name);
    else if (ts.isBinaryExpression(node)) this.refuseTargets(node.left);
  }
}

/** The IR lowers a typed signature with writes to its parameters only for a module's function without defaults. */
const hasTypedSignature = (node: ts.SignatureDeclaration): boolean =>
  ts.isFunctionDeclaration(node) &&
  ts.isSourceFile(node.parent) &&
  !node.parameters.some((parameter) => parameter.initializer);

/** Nothing reads what `node` answers. */
function isValueUnused(node: ts.Expression): boolean {
  const { parent } = node;
  if (ts.isParenthesizedExpression(parent)) return isValueUnused(parent);
  if (ts.isBinaryExpression(parent) && isCommaExpression(parent)) return parent.left === node || isValueUnused(parent);
  return ts.isExpressionStatement(parent) || (ts.isForStatement(parent) && parent.condition !== node);
}

/** A literal the type holds as it is keeps its shape, which the analyses of loops and constants read. */
function isHeldLiteral(value: ts.Expression, { holds: [below, above] }: FixedWidthType): boolean {
  const expression = skipOuterExpressions(value);
  const isNegative = ts.isPrefixUnaryExpression(expression) && expression.operator === ts.SyntaxKind.MinusToken;
  const literal = isNegative ? expression.operand : expression;
  if (!ts.isNumericLiteral(literal)) return false;
  const magnitude = Number(literal.text);
  // `-0` is no integer: `| 0` answers 0 for it.
  return Number.isInteger(magnitude) && (isNegative ? magnitude > 0 && magnitude <= below : magnitude <= above);
}

function isAssignment({ operatorToken }: ts.BinaryExpression): boolean {
  const operator = operatorToken.kind;
  return operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment;
}
