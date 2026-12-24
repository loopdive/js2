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
  isDeleteOperand,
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
import {
  BUFFER_LAYOUTS,
  holdsIntegers,
  type IrNumberBuffer,
  type NumberBufferElement,
} from "../core/number-buffers.js";
import { enclosingFunction } from "../functions/function-declaration-values.js";
import { isUpdate } from "./number-consumers.js";

export interface NumberBufferAccess {
  readonly buffer: IrNumberBuffer;
  /**
   * What a read of no element answers: the value itself, NaN for a user that makes a number of it, or for an equality
   * of two elements the number neither can hold.
   */
  readonly missing: "undefined" | number;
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

/** An element type, and what gives a literal's elements the bits they hold. */
type Elements = readonly [NumberBufferElement, (values: readonly number[]) => Iterable<number>];
const TABLE: Elements = ["float64", (values) => values];
/** The typed arrays laid out as they are. */
const TYPED_ARRAYS: ReadonlyMap<string, Elements> = new Map<string, Elements>([
  ["Int8Array", ["int8", (values) => Int8Array.from(values)]],
  ["Uint8Array", ["uint8", (values) => Uint8Array.from(values)]],
  ["Int16Array", ["int16", (values) => Int16Array.from(values)]],
  ["Uint16Array", ["uint16", (values) => Uint16Array.from(values)]],
  ["Int32Array", ["int32", (values) => Int32Array.from(values)]],
  ["Uint32Array", ["uint32", (values) => Int32Array.from(values)]],
  ["Float32Array", ["float32", (values) => Float32Array.from(values)]],
  ["Float64Array", TABLE],
]);

/** The program's memory has the buffers from the start, used or not. */
const MAX_LENGTH = 2 ** 20;
/** The elements of a table are operands of one instruction. */
const MAX_TABLE_LENGTH = 2 ** 12;

export function sourceNumberBuffers(program: NumberBufferProgram): SourceNumberBuffers {
  const { sourceFiles, oracle, solved, isPristineGlobal, isNumber, isReadAsNumber, prototypesArePristine } = program;
  const described = new Map<ts.VariableDeclaration, IrNumberBuffer | undefined>();

  /** The declaration `array` names, if it allocates a buffer, whatever is done with it. */
  const declarationOf = (array: ts.Expression): ts.VariableDeclaration | undefined => {
    const name = skipOuterExpressions(array);
    const declaration = ts.isIdentifier(name) ? oracle.variableDeclarationOf(name) : undefined;
    if (!declaration) return undefined;
    if (!described.has(declaration)) described.set(declaration, describe(declaration));
    return described.get(declaration) && declaration;
  };
  const describe = (declaration: ts.VariableDeclaration): IrNumberBuffer | undefined => {
    const { name, initializer } = declaration;
    if (!initializer || !ts.isIdentifier(name) || !isModuleConstant(declaration)) return undefined;
    const allocation = allocationIn(initializer);
    if (!allocation) return undefined;
    const { allocator, source } = allocation;
    const elements = allocator ? isPristineGlobal(allocator) && TYPED_ARRAYS.get(allocator.text) : TABLE;
    if (!elements) return undefined;
    const [element, held] = elements;
    const identity = { id: `${declaration.getSourceFile().fileName}:${declaration.pos}`, name: name.text, element };
    if (ts.isArrayLiteralExpression(source)) {
      const table = tableOf(source);
      return table && { ...identity, length: table.length, contents: [...held(table)] };
    }
    const length = staticIntegerRange({ oracle }, source);
    if (!length || length.min !== length.max || length.min < 1 || length.max > MAX_LENGTH) return undefined;
    return { ...identity, length: length.min };
  };

  const isUsedOtherwise = solved((declaration: ts.VariableDeclaration): boolean => {
    const { allocator, source } = allocationIn(declaration.initializer!)!;
    // The elements of a table are inherited where it has none; a typed array takes them out of a literal by its iterator.
    if (ts.isArrayLiteralExpression(source) && !prototypesArePristine()) return true;
    const { text } = declaration.name as ts.Identifier;
    return referencesTo(text, declaration.getSourceFile()).some((name) => {
      const named = ts.isExportSpecifier(name.parent) ? undefined : oracle.valueDeclarationOf(name);
      return named === declaration ? !isProvenUse(name, allocator) : named === undefined;
    });
  });
  const isProvenUse = (name: ts.Identifier, allocator: ts.Identifier | undefined): boolean => {
    const access = name.parent;
    const fn = enclosingFunction(name);
    if (fn && !ts.isClassStaticBlockDeclaration(fn) && suspends(fn)) return false;
    if (ts.isOptionalChain(access) || (ts.isExpression(access) && isDeleteOperand(access))) return false;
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
    const declaration = declarationOf(array);
    return declaration && !isUsedOtherwise(declaration) ? described.get(declaration) : undefined;
  };
  const hasElement = ({ expression, argumentExpression }: ts.ElementAccessExpression): boolean => {
    const declaration = declarationOf(expression);
    const range = declaration && staticIntegerRange({ oracle }, argumentExpression);
    return range !== undefined && range.min >= 0 && range.max < described.get(declaration!)!.length;
  };
  const answersUndefined = solved(
    (element: ts.ElementAccessExpression): boolean =>
      !isStoreTarget(element) && !hasElement(element) && !isReadAsNumber(element),
  );
  return {
    bufferOf,
    mayBeBuffer: (array) => declarationOf(array) !== undefined,
    hasElement,
    answersUndefined,
    accessOf: (member) => {
      const buffer = bufferOf(member.expression);
      if (!buffer) return undefined;
      if (!ts.isElementAccessExpression(member)) return { buffer, missing: NaN };
      if (answersUndefined(member)) return { buffer, missing: "undefined" };
      return { buffer, missing: missingMarker(member, bufferOf) ?? NaN };
    },
  };
}

/** Both reads are of buffers of integers, whose elements leave room for a number that says "missing". */
export function comparesIntegerElements(
  comparison: ts.BinaryExpression,
  bufferOf: SourceNumberBuffers["bufferOf"],
): boolean {
  return comparedBuffers(comparison, bufferOf).every((buffer) => buffer !== undefined && holdsIntegers(buffer));
}

function comparedBuffers({ left, right }: ts.BinaryExpression, bufferOf: SourceNumberBuffers["bufferOf"]) {
  return [left, right].map((side) => {
    const read = skipOuterExpressions(side);
    return ts.isElementAccessExpression(read) ? bufferOf(read.expression) : undefined;
  });
}

/** Where the read is an operand of such a comparison, the number above every element of both buffers. */
function missingMarker(
  read: ts.ElementAccessExpression,
  bufferOf: SourceNumberBuffers["bufferOf"],
): number | undefined {
  const user = outermostParenthesized(read).parent;
  if (!ts.isBinaryExpression(user) || !isEqualityOperator(user.operatorToken.kind)) return undefined;
  if (!comparesIntegerElements(user, bufferOf)) return undefined;
  const layouts = comparedBuffers(user, bufferOf).map((buffer) => BUFFER_LAYOUTS[buffer!.element]);
  return layouts.some(({ storage }) => storage === "i32") ? 2 ** 32 : 2 ** 16;
}

interface Allocation {
  /** The constructor of a typed array; a table has none. */
  readonly allocator?: ts.Identifier;
  /** What the elements come from: the table itself, or the constructor's argument. */
  readonly source: ts.Expression;
}

/** `[…]` or `new X(source)`. */
function allocationIn(initializer: ts.Expression): Allocation | undefined {
  const value = skipOuterExpressions(initializer);
  if (ts.isArrayLiteralExpression(value)) return { source: value };
  if (!ts.isNewExpression(value) || !ts.isIdentifier(value.expression) || value.arguments?.length !== 1)
    return undefined;
  return { allocator: value.expression, source: skipOuterExpressions(value.arguments[0]!) };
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
