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
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { forEachChild, ts } from "../../ts-api.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import { suspends } from "../analysis/loop-counter.js";
import { isEqualityOperator, isNumberCompoundAssignOperator } from "../analysis/operand-admissibility.js";
import { staticIntegerRange } from "../analysis/static-numeric-range.js";
import { isAssignedByPatternOrForOfHead } from "../bindings/destructuring-pattern-shape.js";
import { holdsIntegers, type IrNumberBuffer, type NumberBufferElement } from "../core/number-buffers.js";
import { enclosingFunction } from "../functions/function-declaration-values.js";
import { isUpdate } from "./number-consumers.js";

export interface SourceNumberBuffers {
  /** The buffer `array` names. */
  readonly bufferOf: (array: ts.Expression) => IrNumberBuffer | undefined;
  /** `array` names one if its uses turn out to be proven. */
  readonly mayBeBuffer: (array: ts.Expression) => boolean;
  /** The index is surely in range. */
  readonly hasElement: (access: ts.ElementAccessExpression) => boolean;
}

export interface NumberBufferProgram {
  readonly sourceFiles: readonly ts.SourceFile[];
  readonly oracle: TypeOracle;
  readonly solved: FixpointQuestions;
  readonly isPristineGlobal: (name: ts.Identifier) => boolean;
  readonly isNumber: (value: ts.Expression) => boolean;
  /** A missing array element may be read from a prototype. */
  readonly mayInheritElements: () => boolean;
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
  const { sourceFiles, oracle, solved, isPristineGlobal, isNumber, mayInheritElements } = program;
  const described = new Map<ts.VariableDeclaration, IrNumberBuffer | undefined>();
  const references = new Map<ts.SourceFile, ReadonlyMap<string, readonly ts.Identifier[]>>();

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
    if (ts.isArrayLiteralExpression(value)) {
      const contents = tableOf(value);
      return contents && { ...identity, element: "float64", length: contents.length, contents };
    }
    if (!ts.isNewExpression(value) || !ts.isIdentifier(value.expression) || value.arguments?.length !== 1)
      return undefined;
    const typedArray = TYPED_ARRAYS.get(value.expression.text);
    if (!typedArray || !isPristineGlobal(value.expression)) return undefined;
    const [element, held] = typedArray;
    const argument = skipOuterExpressions(value.arguments[0]!);
    if (ts.isArrayLiteralExpression(argument)) {
      const table = tableOf(argument);
      return table && { ...identity, element, length: table.length, contents: [...held(table)] };
    }
    const length = staticIntegerRange({ oracle }, argument);
    if (!length || length.min !== length.max || length.min < 1 || length.max > MAX_LENGTH) return undefined;
    return { ...identity, element, length: length.min };
  };

  /** The prototype of the typed arrays named so may be changed: a use of the constructor other than `new` reaches it. */
  const handsOutConstructor = (typedArray: string): boolean =>
    sourceFiles.some((file) =>
      referencesIn(file)
        .get(typedArray)
        ?.some(({ parent }) => !ts.isNewExpression(parent)),
    );
  const referencesIn = (file: ts.SourceFile): ReadonlyMap<string, readonly ts.Identifier[]> => {
    let found = references.get(file);
    if (!found) references.set(file, (found = referencesByName(file)));
    return found;
  };

  const isUsedOtherwise = solved((declaration: ts.VariableDeclaration): boolean => {
    const value = skipOuterExpressions(declaration.initializer!);
    const isTable = ts.isArrayLiteralExpression(value);
    if (isTable ? mayInheritElements() : handsOutConstructor((value as ts.NewExpression).expression.getText()))
      return true;
    const { text } = declaration.name as ts.Identifier;
    return (referencesIn(declaration.getSourceFile()).get(text) ?? []).some((name) => {
      const named = ts.isExportSpecifier(name.parent) ? undefined : oracle.valueDeclarationOf(name);
      return named === declaration ? !isProvenUse(name, isTable) : named === undefined;
    });
  });
  const isProvenUse = (name: ts.Identifier, isTable: boolean): boolean => {
    const access = name.parent;
    const fn = enclosingFunction(name);
    if (fn && !ts.isClassStaticBlockDeclaration(fn) && suspends(fn)) return false;
    if (ts.isOptionalChain(access) || ts.isDeleteExpression(access.parent)) return false;
    if (ts.isPropertyAccessExpression(access)) return access.name.text === "length" && !isStoreTarget(access);
    if (!ts.isElementAccessExpression(access) || access.expression !== name || !isNumber(access.argumentExpression))
      return false;
    return !isStoreTarget(access) || (!isTable && storesNumber(access));
  };
  /** The store converts the value to a number, so a plain one may be anything the checker types a number. */
  const storesNumber = (target: ts.ElementAccessExpression): boolean => {
    if (isAssignedByPatternOrForOfHead(target)) return false;
    const user = target.parent;
    if (isUpdate(user)) return true;
    if (!ts.isBinaryExpression(user) || user.left !== target) return false;
    if (isPlainAssignmentTarget(target)) return oracle.typeFactOf(user.right).kind === "number";
    return isNumberCompoundAssignOperator(user.operatorToken.kind) && isNumber(user.right);
  };

  return {
    bufferOf: (array) => {
      const declaration = allocationOf(array);
      return declaration && !isUsedOtherwise(declaration) ? described.get(declaration) : undefined;
    },
    mayBeBuffer: (array) => allocationOf(array) !== undefined,
    hasElement: ({ expression, argumentExpression }) => {
      const declaration = allocationOf(expression);
      const range = declaration && staticIntegerRange({ oracle }, argumentExpression);
      return range !== undefined && range.min >= 0 && range.max < described.get(declaration!)!.length;
    },
  };
}

/** Both reads are of buffers of integers, whose elements leave room for a number that says "missing". */
export function comparesIntegerElements(
  { left, right }: ts.BinaryExpression,
  { bufferOf }: Pick<SourceNumberBuffers, "bufferOf">,
): boolean {
  return [left, right].every((side) => {
    const read = skipOuterExpressions(side);
    const buffer = ts.isElementAccessExpression(read) ? bufferOf(read.expression) : undefined;
    return buffer !== undefined && holdsIntegers(buffer.element);
  });
}

/** The read is an operand of such a comparison. */
export function isComparedWithElement(
  read: ts.ElementAccessExpression,
  buffers: Pick<SourceNumberBuffers, "bufferOf">,
): boolean {
  let value: ts.Expression = read;
  while (skipOuterExpressions(value.parent as ts.Expression) === read) value = value.parent as ts.Expression;
  const user = value.parent;
  return (
    ts.isBinaryExpression(user) && isEqualityOperator(user.operatorToken.kind) && comparesIntegerElements(user, buffers)
  );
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
  const values = elements.map(literalNumber);
  return values.every((value) => value !== undefined) ? values : undefined;
}

function literalNumber(expression: ts.Expression): number | undefined {
  const node = skipOuterExpressions(expression);
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (!ts.isPrefixUnaryExpression(node) || node.operator !== ts.SyntaxKind.MinusToken) return undefined;
  return ts.isNumericLiteral(node.operand) ? -Number(node.operand.text) : undefined;
}

function referencesByName(file: ts.SourceFile): ReadonlyMap<string, readonly ts.Identifier[]> {
  const references = new Map<string, ts.Identifier[]>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && !isNonReferenceName(node)) {
      const named = references.get(node.text);
      if (named) named.push(node);
      else references.set(node.text, [node]);
    }
    forEachChild(node, visit);
  };
  visit(file);
  return references;
}
