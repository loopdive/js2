// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8930) Optional number types: `type i32 = number;` and an annotation `: i32` make a variable, parameter, result or
 * class field hold an i32, as if the source wrote `| 0` at every store. This module decides where the conversions go;
 * `source-edits.ts` puts them into a file no program has checked, so the rest of the compiler sees ordinary code.
 *
 * Arithmetic stays JavaScript's: `a * b` of two i32 is a double until it is stored. So a program means the same as with
 * the conversions written out, which is also what it does in Node.
 */
import { aliasedSymbol, aliasedSymbolAt } from "../shared/aliased-symbol.js";
import {
  identifierValueSymbol,
  isAssignmentOperator,
  isBindingSiteName,
  isCommaExpression,
  isTypePosition,
  skipOuterExpressions,
  storesRightOperand,
} from "../shared/binding-writes.js";
import { forEachChild, ts } from "../ts-api.js";
import { fixedWidthReceivers } from "./fixed-width-receivers.js";
import { HOLE, SourceEdits } from "./source-edits.js";

interface FixedWidthType {
  readonly base: "number" | "bigint";
  /** The conversion of an expression; none where every value of the base fits. */
  readonly convert?: (value: string) => string;
  /** The integers that convert to themselves, by their largest magnitudes below and above zero. */
  readonly holds: readonly [below: number, above: number];
  /** Whether adding one and taking it off again answers the same value. */
  readonly wraps: boolean;
  /** The global the conversion calls. */
  readonly calls?: "Math" | "BigInt";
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
  [
    "f32",
    { base: "number", convert: (v) => `+Math.fround(${v})`, holds: [2 ** 24, 2 ** 24], wraps: false, calls: "Math" },
  ],
  ["f64", { base: "number", holds: [2 ** 53, 2 ** 53], wraps: false }],
  [
    "i64",
    { base: "bigint", convert: (v) => `BigInt.asIntN(64, ${v})`, holds: NO_NUMBER, wraps: true, calls: "BigInt" },
  ],
  [
    "u64",
    { base: "bigint", convert: (v) => `BigInt.asUintN(64, ${v})`, holds: NO_NUMBER, wraps: true, calls: "BigInt" },
  ],
]);
const BASE_KEYWORDS = { number: ts.SyntaxKind.NumberKeyword, bigint: ts.SyntaxKind.BigIntKeyword } as const;
/** No code of TypeScript's own. */
const REFUSAL_CODE = 8930000;
/** A file without an alias of one of the names has nothing to do. */
export const DECLARES_ALIAS = /\btype\s+[iuf]\d{1,2}\s*=/;

/** The edits of each of `sources` that has a fixed-width type, and an error at each place that cannot be given its type. */
export function planFixedWidthTypes(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
): { readonly edits: ReadonlyMap<ts.SourceFile, SourceEdits>; readonly refusals: readonly ts.Diagnostic[] } {
  if (!sources.some((source) => DECLARES_ALIAS.test(source.text))) return { edits: new Map(), refusals: [] };
  const planner = new Planner(checker);
  const planned = sources.map((source) => [source, planner.plan(source)] as const);
  return { edits: new Map(planned.filter(([, edits]) => edits.size > 0)), refusals: planner.refusals() };
}

class Planner {
  private edits = new SourceEdits();
  private readonly refused: ts.Diagnostic[] = [];
  /** The globals the planned conversions call, and the names of the program that could stand for one. */
  private readonly called = new Set<string>();
  private readonly shadowing: ts.Identifier[] = [];
  private readonly mayBeFixedWidth: ReturnType<typeof fixedWidthReceivers>;
  /** {@link escapingNames} of the visited file. */
  private escaping: ReadonlySet<string> = new Set();

  constructor(private readonly checker: ts.TypeChecker) {
    this.mayBeFixedWidth = fixedWidthReceivers(checker, ({ type }) => isConvertible(this.typeOf(type)));
  }

  plan(source: ts.SourceFile): SourceEdits {
    this.edits = new SourceEdits();
    this.escaping = escapingNames(source);
    this.visit(source);
    return this.edits;
  }

  refusals(): readonly ts.Diagnostic[] {
    for (const name of this.shadowing)
      if (this.called.has(name.text))
        this.refuse(name, `a program that stores into a fixed-width number type cannot declare its own ${name.text}`);
    return this.refused;
  }

  private readonly visit = (node: ts.Node): void => {
    forEachChild(node, this.visit);
    if (ts.isTypeReferenceNode(node) || ts.isImportTypeNode(node)) this.annotation(node);
    else if (ts.isVariableDeclaration(node)) this.store(node.initializer, this.typeOfName(node.name));
    else if (ts.isPropertyDeclaration(node)) this.field(node);
    else if (ts.isFunctionLike(node)) this.signature(node);
    else if (ts.isCallExpression(node)) this.call(node);
    else if (ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind)) this.assignment(node);
    else if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
      if (isStep(node)) this.step(node);
    } else if (ts.isForInStatement(node) || ts.isForOfStatement(node)) {
      if (!ts.isVariableDeclarationList(node.initializer)) this.refuseTargets(node.initializer);
    } else if (ts.isIdentifier(node) && isBindingSiteName(node) && !isTypePosition(node)) this.shadowing.push(node);
  };

  /** The type an annotation names, where the program declares it as an alias of the type's base. */
  private typeOf(annotation: ts.TypeNode | undefined): FixedWidthType | undefined {
    while (annotation && ts.isParenthesizedTypeNode(annotation)) annotation = annotation.type;
    const named = annotation && typeNameOf(annotation);
    const declarations = named && aliasedSymbolAt(this.checker, named)?.declarations;
    // A function or a variable may share the name of the type.
    const alias = declarations?.find(ts.isTypeAliasDeclaration);
    const type = alias && FIXED_WIDTH_TYPES.get(alias.name.text);
    return type && alias.type.kind === BASE_KEYWORDS[type.base] ? type : undefined;
  }

  /** The type that converts a store to what the name of a variable, parameter or field stands for. */
  private typeOfName(name: ts.Node): Convertible | undefined {
    const symbol = ts.isIdentifier(name)
      ? identifierValueSymbol(this.checker, name)
      : this.checker.getSymbolAtLocation(name);
    const { valueDeclaration, declarations = [] } = (symbol && aliasedSymbol(this.checker, symbol)) ?? {};
    // A property of a union has a declaration in each member.
    const places = valueDeclaration ? [valueDeclaration] : declarations;
    const typeAt = (place: ts.Declaration): Convertible | undefined => {
      const isTyped = ts.isVariableDeclaration(place) || ts.isParameter(place) || ts.isPropertyDeclaration(place);
      const type = isTyped ? this.typeOf(place.type) : undefined;
      return isConvertible(type) ? type : undefined;
    };
    const [type, ...others] = new Set(places.map(typeAt));
    if (others.length > 0)
      this.refuse(name, "a fixed-width field that has another type in another member of the union");
    return type;
  }

  /** The type of the place a store writes. A key that is no literal names no field. */
  private typeOfTarget(target: ts.Expression): Convertible | undefined {
    const place = skipOuterExpressions(target);
    const name = nameOfPlace(place);
    const isMember = ts.isPropertyAccessExpression(place) || ts.isElementAccessExpression(place);
    if (!name || !isMember || this.checker.getSymbolAtLocation(name)) return name && this.typeOfName(name);
    if (this.mayBeFixedWidth(place, (name as ts.Identifier | ts.StringLiteralLike).text))
      this.refuse(name, "a store to a field of this name in a value without a known type");
    return undefined;
  }

  private refuse(node: ts.Node, messageText: string): void {
    const start = node.getStart();
    const place = { file: node.getSourceFile(), start, length: node.end - start };
    this.refused.push({ ...place, messageText, category: ts.DiagnosticCategory.Error, code: REFUSAL_CODE });
  }

  /**
   * The IR has a typed form of `number`, in variables, fields and the signature of a function declaration of a module.
   * Elsewhere it takes an unannotated value, which the conversions make the same number.
   */
  private annotation(node: ts.TypeNode): void {
    const type = this.typeOf(node);
    // A type without a conversion is a hint like any other.
    if (!type?.convert) return;
    let place: ts.Node = node;
    while (ts.isParenthesizedTypeNode(place.parent)) place = place.parent;
    const { parent } = place;
    if (ts.isPropertySignature(parent))
      this.refuse(node, "a fixed-width number type on a property of an interface or an object type: use a class");
    const isErased = (ts.isVariableDeclaration(parent) || ts.isPropertyDeclaration(parent)) && type.base === "bigint";
    this.edits.add(place, isErased ? { kind: "drop" } : { kind: "type", text: type.base });
  }

  /** The conversion of `value` to `type`. */
  private converted(type: Convertible, value: string): string {
    if (type.calls) this.called.add(type.calls);
    return type.convert(value);
  }

  private field(node: ts.PropertyDeclaration): void {
    const type = this.typeOf(node.type);
    if (node.questionToken && type?.convert)
      this.refuse(node, "a fixed-width number type on an optional field: a store of undefined would be converted");
    this.store(node.initializer, type);
  }

  private store(value: ts.Expression | undefined, type: FixedWidthType | undefined): void {
    if (value && isConvertible(type) && !isHeldLiteral(value, type))
      this.edits.add(value, { kind: "expression", text: this.converted(type, `(${HOLE})`) });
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
    const isTyped = hasTypedSignature(node) && !(node.name && this.escaping.has(node.name.text));
    const entry = typed.flatMap(({ parameter, type }) => {
      if (!isConvertible(type)) return [];
      if (parameter.questionToken || parameter.dotDotDotToken || ts.isParameterPropertyDeclaration(parameter, node))
        this.refuse(parameter, "a fixed-width number type on an optional parameter or a parameter property");
      // A write to the parameter itself would cost a hot function its fast form.
      const name = parameter.name.getText();
      const given = unusedName(name, node.getSourceFile());
      this.edits.add(parameter.name, { kind: "name", text: given });
      return [`var ${name} = ${this.converted(type, given)};`];
    });
    for (const parameter of node.parameters) this.refuseEarlyReads(parameter, node);
    if (entry.length > 0) this.edits.add(body, { kind: "entry", text: entry.join(" ") });
    if (isTyped) {
      for (const { parameter, type } of typed)
        if (type.base === "bigint") this.edits.add(parameter.type!, { kind: "drop" });
      if (result?.base === "bigint") this.edits.add(node.type!, { kind: "drop" });
      return;
    }
    for (const annotation of [...node.parameters.map((parameter) => parameter.type), node.type])
      if (annotation) this.edits.add(annotation, { kind: "drop" });
  }

  /**
   * The arguments of a function of a module, which converts them again. The IR lets no value of an unknown type pass to a
   * typed parameter.
   */
  private call(node: ts.CallExpression): void {
    const declaration = aliasedSymbolAt(this.checker, node.expression)?.valueDeclaration;
    if (!declaration || !ts.isFunctionDeclaration(declaration) || !hasTypedSignature(declaration)) return;
    for (const [index, argument] of node.arguments.entries()) {
      if (ts.isSpreadElement(argument)) return;
      this.store(argument, this.typeOf(declaration.parameters[index]?.type));
    }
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

  /** The parameters of `owner` are converted when its body starts, which is after all defaults. */
  private refuseEarlyReads(node: ts.Node, owner: ts.SignatureDeclaration): void {
    const declaration = ts.isIdentifier(node) && identifierValueSymbol(this.checker, node)?.valueDeclaration;
    if (
      declaration &&
      declaration.parent === owner &&
      node.parent !== declaration &&
      ts.isParameter(declaration) &&
      this.typeOf(declaration.type)?.convert
    )
      this.refuse(node, "a default that reads a parameter of a fixed-width number type");
    else forEachChild(node, (child) => this.refuseEarlyReads(child, owner));
  }

  private assignment(node: ts.BinaryExpression): void {
    const target = skipOuterExpressions(node.left);
    const type = this.typeOfTarget(target);
    if (ts.isArrayLiteralExpression(target) || ts.isObjectLiteralExpression(target)) this.refuseTargets(target);
    else if (storesRightOperand(node.operatorToken.kind)) this.store(node.right, type);
    else if (type && this.isRepeatable(target)) {
      const computed = `(${target.getText()} ${node.operatorToken.getText().slice(0, -1)} (${HOLE}))`;
      this.edits.add(node, { kind: "compound", text: `${target.getText()} = ${this.converted(type, computed)}` });
    }
  }

  /** `++` and `--`; the old value of the postfix form is the new one with the step taken back. */
  private step(node: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression): void {
    const target = skipOuterExpressions(node.operand);
    const type = this.typeOfTarget(target);
    if (!type || !this.isRepeatable(target)) return;
    const [step, back] = node.operator === ts.SyntaxKind.PlusPlusToken ? ["+", "-"] : ["-", "+"];
    const one = type.base === "bigint" ? "1n" : "1";
    const place = target.getText();
    const stored = `(${place} = ${this.converted(type, `(${place} ${step} ${one})`)})`;
    const answersStored = ts.isPrefixUnaryExpression(node) || isValueUnused(node);
    if (!answersStored && !type.wraps)
      this.refuse(node, "the old value of an f32 step: write the step as a statement of its own");
    this.edits.add(node, {
      kind: "replacement",
      text: answersStored ? stored : this.converted(type, `(${stored} ${back} ${one})`),
    });
  }

  /** A compound store names its place twice, so evaluating the place must have no effect. */
  private isRepeatable(place: ts.Expression): boolean {
    const isPure = (node: ts.Expression): boolean => {
      const expression = skipOuterExpressions(node);
      if (ts.isPropertyAccessExpression(expression))
        return isPure(expression.expression) && !this.isAccessor(expression.name);
      if (ts.isElementAccessExpression(expression))
        return (
          isPure(expression.expression) &&
          isPure(expression.argumentExpression) &&
          this.isPlainKey(expression.argumentExpression)
        );
      if (ts.isBinaryExpression(expression))
        return (
          !isAssignmentOperator(expression.operatorToken.kind) && isPure(expression.left) && isPure(expression.right)
        );
      if (ts.isPrefixUnaryExpression(expression)) return !isStep(expression) && isPure(expression.operand);
      return (
        ts.isIdentifier(expression) ||
        expression.kind === ts.SyntaxKind.ThisKeyword ||
        ts.isLiteralExpression(expression)
      );
    };
    if (isPure(place)) return true;
    this.refuse(
      place,
      "a compound store to a fixed-width field whose object or key is computed with a possible effect",
    );
    return false;
  }

  /** A literal that names no accessor, or a number, which names none in a class. */
  private isPlainKey(key: ts.Expression): boolean {
    if (ts.isStringLiteralLike(key)) return !this.isAccessor(key);
    return (this.checker.getTypeAtLocation(key).flags & ts.TypeFlags.NumberLike) !== 0;
  }

  private isAccessor(name: ts.Node): boolean {
    return ((this.checker.getSymbolAtLocation(name)?.flags ?? 0) & ts.SymbolFlags.Accessor) !== 0;
  }

  /** A pattern or a loop head stores values that no expression names. */
  private refuseTargets(node: ts.Node): void {
    if (ts.isExpression(node) && this.typeOfTarget(node))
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

/**
 * The IR lowers a typed signature with writes to its parameters only for a module's function without defaults. Nothing
 * but a call may read its name either ({@link escapingNames}).
 */
const hasTypedSignature = (node: ts.SignatureDeclaration): node is ts.FunctionDeclaration =>
  ts.isFunctionDeclaration(node) &&
  ts.isSourceFile(node.parent) &&
  !node.parameters.some((parameter) => parameter.initializer);

/** `name` with an ending that makes it a name `file` does not contain. */
function unusedName(name: string, file: ts.SourceFile): string {
  let unused = `${name}_given`;
  while (file.text.includes(unused)) unused += "_";
  return unused;
}

/**
 * The names of `source` that stand anywhere but in their declaration, in an export list or as the callee of a call
 * without a spread. A function with such a name is a value, or gets arguments that no call names.
 */
function escapingNames(source: ts.SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    forEachChild(node, visit);
    if (!ts.isIdentifier(node)) return;
    const { parent } = node;
    if ((ts.isFunctionDeclaration(parent) && parent.name === node) || ts.isExportSpecifier(parent)) return;
    const isCalled = ts.isCallExpression(parent) && parent.expression === node;
    if (!isCalled || parent.arguments.some(ts.isSpreadElement)) names.add(node.text);
  };
  visit(source);
  return names;
}

/** Nothing reads what `node` answers. */
function isValueUnused(node: ts.Expression): boolean {
  const { parent } = node;
  if (ts.isParenthesizedExpression(parent)) return isValueUnused(parent);
  if (ts.isBinaryExpression(parent) && isCommaExpression(parent)) return parent.left === node || isValueUnused(parent);
  return (
    ts.isExpressionStatement(parent) ||
    ts.isVoidExpression(parent) ||
    (ts.isForStatement(parent) && parent.condition !== node)
  );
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

type Convertible = FixedWidthType & { readonly convert: (value: string) => string };
const isConvertible = (type: FixedWidthType | undefined): type is Convertible => type?.convert !== undefined;

const isStep = ({ operator }: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression): boolean =>
  operator === ts.SyntaxKind.PlusPlusToken || operator === ts.SyntaxKind.MinusMinusToken;

/** The name a type reference (`i32`, `ns.i32`, `import("./types").i32`) ends in. */
function typeNameOf(node: ts.TypeNode): ts.Identifier | undefined {
  const name = ts.isTypeReferenceNode(node) ? node.typeName : ts.isImportTypeNode(node) ? node.qualifier : undefined;
  return name && ts.isQualifiedName(name) ? name.right : name;
}

/** What names the variable or the field that `place` is. */
function nameOfPlace(place: ts.Expression): ts.Node | undefined {
  if (ts.isPropertyAccessExpression(place)) return place.name;
  if (!ts.isElementAccessExpression(place)) return place;
  return ts.isStringLiteralLike(place.argumentExpression) ? place.argumentExpression : undefined;
}
