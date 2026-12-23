// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8886) The module-level arrays the Prepared lane lays out as number buffers (`core/number-buffers.ts`): a typed array
 * of a length known at compile time, and a table of number literals nothing stores into.
 *
 * Such an array is no value of the program if every use of its name reads or stores an element by a number, or reads its
 * `length`: nothing then sees its identity, its other properties or its prototype. A typed array takes no element past
 * its end, so an index out of range reads `undefined` and stores nothing. A store asks more of its index than a read: a
 * missing element used as one is `undefined`, which names a property, and a store would create it.
 *
 * Fail-closed: a use this module does not model keeps the realm array.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import {
  hasDynamicScope,
  isNonReferenceName,
  isPlainAssignmentTarget,
  isStoreTarget,
  outermostParenthesized,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { identifierIndex } from "../../shared/callee-name-index.js";
import { ts } from "../../ts-api.js";
import { numericLiteralValue } from "../analysis/i32-slots.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import { suspends } from "../analysis/loop-counter.js";
import { isEqualityOperator, isNumberCompoundAssignOperator } from "../analysis/operand-admissibility.js";
import { staticIntegerRange } from "../analysis/static-numeric-range.js";
import { isAssignedByPatternOrForOfHead } from "../bindings/destructuring-pattern-shape.js";
import { holdsIntegers, type IrNumberBuffer, type NumberBufferElement } from "../core/number-buffers.js";
import { enclosingFunction } from "../functions/function-declaration-values.js";
import { isUpdate } from "./number-consumers.js";

export interface NumberBufferAccess {
  readonly buffer: IrNumberBuffer;
  /**
   * What a read of no element answers: `undefined` as the number its user makes of it, a number no element holds (for an
   * equality of two elements), or the value itself.
   */
  readonly missing: "NaN" | "marker" | "undefined";
}

export interface SourceNumberBuffers {
  /** The buffer `array` names. */
  readonly bufferOf: (array: ts.Expression) => IrNumberBuffer | undefined;
  /** `array` names one if its uses turn out to be proven. */
  readonly mayBeBuffer: (array: ts.Expression) => boolean;
  /** The index is surely in range. */
  readonly hasElement: (access: ts.ElementAccessExpression) => boolean;
  /** The element may be missing, for a user that sees it is. */
  readonly answersUndefined: (access: ts.ElementAccessExpression) => boolean;
  /** How a member of a buffer is read or stored. */
  readonly accessOf: (
    member: ts.ElementAccessExpression | ts.PropertyAccessExpression,
  ) => NumberBufferAccess | undefined;
}

export const NO_NUMBER_BUFFERS: SourceNumberBuffers = {
  bufferOf: () => undefined,
  mayBeBuffer: () => false,
  hasElement: () => false,
  answersUndefined: () => false,
  accessOf: () => undefined,
};

export interface NumberBufferProgram {
  readonly sourceFiles: readonly ts.SourceFile[];
  readonly oracle: TypeOracle;
  readonly solved: FixpointQuestions;
  readonly isPristineGlobal: (name: ts.Identifier) => boolean;
  readonly isNumber: (value: ts.Expression) => boolean;
  /** ToNumber is all that is applied to the element. */
  readonly isReadAsNumber: (element: ts.ElementAccessExpression) => boolean;
  /** The prototypes of arrays are what the realm made them: their elements, their iterator and their `length`. */
  readonly prototypesArePristine: () => boolean;
}

/** The typed arrays laid out as they are, and what gives a literal's elements the bits they hold. */
const TYPED_ARRAYS: ReadonlyMap<
  string,
  readonly [NumberBufferElement, (values: readonly number[]) => Iterable<number>]
> = new Map([
  ["Int8Array", ["int8", (values) => Int8Array.from(values)]],
  ["Uint8Array", ["uint8", (values) => Uint8Array.from(values)]],
  ["Int16Array", ["int16", (values) => Int16Array.from(values)]],
  ["Uint16Array", ["uint16", (values) => Uint16Array.from(values)]],
  ["Int32Array", ["int32", (values) => Int32Array.from(values)]],
  ["Uint32Array", ["uint32", (values) => Int32Array.from(values)]],
  ["Float32Array", ["float32", (values) => Float32Array.from(values)]],
  ["Float64Array", ["float64", (values) => values]],
]);

/** The program's memory has the buffers from the start, used or not. */
const MAX_LENGTH = 2 ** 20;
/** The elements of a table are operands of one instruction. */
const MAX_TABLE_LENGTH = 2 ** 12;

export function sourceNumberBuffers(program: NumberBufferProgram): SourceNumberBuffers {
  const { sourceFiles, oracle, solved, isPristineGlobal, isNumber, isReadAsNumber, prototypesArePristine } = program;
  const described = new Map<ts.VariableDeclaration, IrNumberBuffer | undefined>();

  /** What the declaration allocates, whatever is done with it. */
  const allocationOf = (array: ts.Expression): ts.VariableDeclaration | undefined => {
    const name = skipOuterExpressions(array);
    const declaration = ts.isIdentifier(name) ? oracle.variableDeclarationOf(name) : undefined;
    if (!declaration) return undefined;
    if (!described.has(declaration)) described.set(declaration, describe(declaration));
    return described.get(declaration) && declaration;
  };
  const describe = (declaration: ts.VariableDeclaration): IrNumberBuffer | undefined => {
    const { name, initializer } = declaration;
    if (!initializer || !ts.isIdentifier(name) || !isModuleConstant(declaration)) return undefined;
    const file = declaration.getSourceFile();
    const identity = { id: `${file.fileName}:${declaration.pos}`, name: name.text };
    const value = skipOuterExpressions(initializer);
    const literal = literalOf(declaration);
    const table = literal && tableOf(literal);
    if (literal === value) return table && { ...identity, element: "float64", length: table.length, contents: table };
    const allocator = constructorOf(declaration);
    const typedArray = allocator && isPristineGlobal(allocator) ? TYPED_ARRAYS.get(allocator.text) : undefined;
    const args = (value as ts.NewExpression).arguments;
    if (!typedArray || args?.length !== 1) return undefined;
    const [element, held] = typedArray;
    if (literal) return table && { ...identity, element, length: table.length, contents: [...held(table)] };
    const length = staticIntegerRange({ oracle }, args[0]!);
    if (!length || length.min !== length.max || length.min < 1 || length.max > MAX_LENGTH) return undefined;
    return { ...identity, element, length: length.min };
  };

  const isUsedOtherwise = solved((declaration: ts.VariableDeclaration): boolean => {
    // The elements of a table are inherited where it has none; a typed array takes them out of a literal by its iterator.
    if (literalOf(declaration) && !prototypesArePristine()) return true;
    const { text } = declaration.name as ts.Identifier;
    return referencesTo(text, declaration.getSourceFile()).some((name) => {
      const named = ts.isExportSpecifier(name.parent) ? undefined : oracle.valueDeclarationOf(name);
      return named === declaration ? !isProvenUse(name, declaration) : named === undefined;
    });
  });
  const isProvenUse = (name: ts.Identifier, declaration: ts.VariableDeclaration): boolean => {
    const access = name.parent;
    const fn = enclosingFunction(name);
    if (fn && !ts.isClassStaticBlockDeclaration(fn) && suspends(fn)) return false;
    if (ts.isOptionalChain(access) || (ts.isExpression(access) && isDeleted(access))) return false;
    const allocator = constructorOf(declaration);
    if (ts.isPropertyAccessExpression(access))
      return access.name.text === "length" && !isStoreTarget(access) && keepsLength(allocator);
    if (!ts.isElementAccessExpression(access) || access.expression !== name || !isNumber(access.argumentExpression))
      return false;
    return !isStoreTarget(access) || (allocator !== undefined && storesNumber(access));
  };
  /** The `length` of a typed array is a getter of its prototype, which other uses of its constructor reach. */
  const keepsLength = (allocator: ts.Identifier | undefined): boolean =>
    allocator === undefined ||
    (prototypesArePristine() &&
      sourceFiles.every((file) =>
        referencesTo(allocator.text, file).every(({ parent }) => ts.isNewExpression(parent)),
      ));
  /** The store converts the value to a number, so a plain one may be anything the checker types a number. */
  const storesNumber = (target: ts.ElementAccessExpression): boolean => {
    if (isAssignedByPatternOrForOfHead(target)) return false;
    const user = target.parent;
    if (isUpdate(user)) return true;
    if (!ts.isBinaryExpression(user) || user.left !== target) return false;
    if (isPlainAssignmentTarget(target)) return oracle.typeFactOf(user.right).kind === "number";
    return isNumberCompoundAssignOperator(user.operatorToken.kind) && isNumber(user.right);
  };

  const bufferOf = (array: ts.Expression): IrNumberBuffer | undefined => {
    const declaration = allocationOf(array);
    return declaration && !isUsedOtherwise(declaration) ? described.get(declaration) : undefined;
  };
  const hasElement = ({ expression, argumentExpression }: ts.ElementAccessExpression): boolean => {
    const declaration = allocationOf(expression);
    const range = declaration && staticIntegerRange({ oracle }, argumentExpression);
    return range !== undefined && range.min >= 0 && range.max < described.get(declaration!)!.length;
  };
  const answersUndefined = solved(
    (element: ts.ElementAccessExpression): boolean =>
      !isStoreTarget(element) && !hasElement(element) && !isReadAsNumber(element),
  );
  return {
    bufferOf,
    mayBeBuffer: (array) => allocationOf(array) !== undefined,
    hasElement,
    answersUndefined,
    accessOf: (member) => {
      const buffer = bufferOf(member.expression);
      if (!buffer) return undefined;
      if (!ts.isElementAccessExpression(member)) return { buffer, missing: "NaN" };
      if (answersUndefined(member)) return { buffer, missing: "undefined" };
      return { buffer, missing: isComparedWithElement(member, bufferOf) ? "marker" : "NaN" };
    },
  };
}

/** Both reads are of buffers of integers, whose elements leave room for a number that says "missing". */
export function comparesIntegerElements(
  { left, right }: ts.BinaryExpression,
  bufferOf: SourceNumberBuffers["bufferOf"],
): boolean {
  return [left, right].every((side) => {
    const read = skipOuterExpressions(side);
    const buffer = ts.isElementAccessExpression(read) ? bufferOf(read.expression) : undefined;
    return buffer !== undefined && holdsIntegers(buffer);
  });
}

/** The read is an operand of such a comparison. */
function isComparedWithElement(read: ts.ElementAccessExpression, bufferOf: SourceNumberBuffers["bufferOf"]): boolean {
  const user = outermostParenthesized(read).parent;
  return (
    ts.isBinaryExpression(user) &&
    isEqualityOperator(user.operatorToken.kind) &&
    comparesIntegerElements(user, bufferOf)
  );
}

const isDeleted = (member: ts.Expression): boolean => ts.isDeleteExpression(outermostParenthesized(member).parent);

/** The constructor of the typed array the declaration allocates; a table has none. */
function constructorOf({ initializer }: ts.VariableDeclaration): ts.Identifier | undefined {
  const value = skipOuterExpressions(initializer!);
  return ts.isNewExpression(value) && ts.isIdentifier(value.expression) ? value.expression : undefined;
}

/** The literal the declaration takes the elements from, the array itself or the argument of the constructor. */
function literalOf({ initializer }: ts.VariableDeclaration): ts.ArrayLiteralExpression | undefined {
  const value = skipOuterExpressions(initializer!);
  const source = ts.isNewExpression(value) && value.arguments?.length === 1 ? value.arguments[0]! : value;
  const literal = skipOuterExpressions(source);
  return ts.isArrayLiteralExpression(literal) ? literal : undefined;
}

function referencesTo(name: string, file: ts.SourceFile): readonly ts.Identifier[] {
  return (identifierIndex(file).get(name) ?? []).filter((identifier) => !isNonReferenceName(identifier));
}

/** `const X = …` of a module, which exports it nowhere here and has no code that finds names at run time. */
function isModuleConstant({ parent: list }: ts.VariableDeclaration): boolean {
  const statement = list.parent;
  return (
    ts.isVariableDeclarationList(list) &&
    (list.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const &&
    ts.isVariableStatement(statement) &&
    !statement.modifiers?.length &&
    ts.isSourceFile(statement.parent) &&
    ts.isExternalModule(statement.parent) &&
    !hasDynamicScope(statement.parent)
  );
}

function tableOf({ elements }: ts.ArrayLiteralExpression): readonly number[] | undefined {
  if (elements.length === 0 || elements.length > MAX_TABLE_LENGTH) return undefined;
  const values = elements.map(numericLiteralValue);
  return values.every((value) => value !== undefined) ? values : undefined;
}
