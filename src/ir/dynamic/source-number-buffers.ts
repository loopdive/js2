// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8886) The module-level arrays the Prepared lane lays out as number buffers (`core/number-buffers.ts`): a typed array
 * of a length known at compile time, and a table of number literals nothing stores into.
 *
 * Such an array is no value of the program if every use of its name reads or stores an element by a number, reads its
 * `length`, or is a `fill` statement: nothing then sees its identity, its other properties or its prototype. A typed
 * array takes no element past its end, so an index out of range reads `undefined` and stores nothing. A store asks more
 * of its index than a read: a missing element used as one is `undefined`, which names a property, and a store would
 * create it.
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
  storedValue,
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
  /** (#8993) Holds the property "undefined" of the array, if the key may be missing and a store may have made it. */
  readonly property?: IrNumberBuffer;
}

export interface NumberBufferFill {
  readonly buffer: IrNumberBuffer;
  readonly array: ts.Expression;
  readonly value: ts.Expression;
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
  /** (#8993) An element or that property may be NaN. */
  readonly holdsNaN: (array: ts.Expression) => boolean;
  /** Both operands of the equality are elements that differ from a missing one. */
  readonly tellsMissingApart: (equality: ts.BinaryExpression) => boolean;
  /** How a member of a buffer is read or stored. */
  readonly accessOf: (
    member: ts.ElementAccessExpression | ts.PropertyAccessExpression,
  ) => NumberBufferAccess | undefined;
  /** The statement `array.fill(value)` for a buffer. */
  readonly fillOf: (call: ts.CallExpression) => NumberBufferFill | undefined;
}

export const NO_NUMBER_BUFFERS: SourceNumberBuffers = {
  bufferOf: () => undefined,
  mayBeBuffer: () => false,
  hasElement: () => false,
  answersUndefined: () => false,
  holdsNaN: () => true,
  tellsMissingApart: () => false,
  accessOf: () => undefined,
  fillOf: () => undefined,
};

export interface NumberBufferProgram {
  readonly sourceFiles: readonly ts.SourceFile[];
  readonly oracle: TypeOracle;
  readonly solved: FixpointQuestions;
  readonly isPristineGlobal: (name: ts.Identifier) => boolean;
  readonly isNumber: (value: ts.Expression) => boolean;
  /** ToNumber is all that is applied to the element. */
  readonly isReadAsNumber: (element: ts.ElementAccessExpression) => boolean;
  /** The number may stand for a missing element. */
  readonly mayBeMissing: (value: ts.Expression) => boolean;
  /** The number may be NaN, and not for a missing element. */
  readonly mayBeNaN: (value: ts.Expression) => boolean;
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
/** Below every engine's limit for the memory of a view. */
const MAX_VIEWED_BYTES = 8 * MAX_LENGTH;
/** The elements of a table are operands of one instruction. */
const MAX_TABLE_LENGTH = 2 ** 12;

export function sourceNumberBuffers(program: NumberBufferProgram): SourceNumberBuffers {
  const { sourceFiles, oracle, solved, isPristineGlobal, isNumber, isReadAsNumber, prototypesArePristine } = program;
  const { mayBeMissing, mayBeNaN } = program;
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
    if (isTable(source)) {
      const table = tableOf(source);
      return table && { ...identity, length: table.length, contents: [...held(table)] };
    }
    const length = isView(source) ? viewLength(source, BUFFER_LAYOUTS[element].bytes) : constantInteger(source);
    return length !== undefined && length >= 1 && length <= MAX_LENGTH ? { ...identity, length } : undefined;
  };
  const constantInteger = (value: ts.Expression): number | undefined => {
    const range = staticIntegerRange({ oracle }, value);
    return range && range.min === range.max ? range.min : undefined;
  };
  /** The length of the view, if the constructors make one: they throw where the memory is too large or too small. */
  const viewLength = ({ allocator, byteLength, offset, length }: View, elementBytes: number): number | undefined => {
    const bytes = isPristineGlobal(allocator) ? constantInteger(byteLength) : undefined;
    const start = offset ? constantInteger(offset) : 0;
    if (bytes === undefined || bytes > MAX_VIEWED_BYTES || start === undefined) return undefined;
    const available = (bytes - start) / elementBytes;
    const elements = length ? constantInteger(length) : available;
    if (elements === undefined || !Number.isInteger(elements) || elements > available) return undefined;
    return start >= 0 && start % elementBytes === 0 ? elements : undefined;
  };

  const isUsedOtherwise = solved((declaration: ts.VariableDeclaration): boolean => {
    const { allocator, source } = allocationIn(declaration.initializer!)!;
    // The elements of a table are inherited where it has none; a typed array takes them out of a literal by its iterator.
    if (isTable(source) && !prototypesArePristine()) return true;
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
    if (ts.isPropertyAccessExpression(access)) return isProvenMember(access, allocator);
    if (!ts.isElementAccessExpression(access) || access.expression !== name || !isNumber(access.argumentExpression))
      return false;
    if (isStoreTarget(access) && (allocator === undefined || !storesNumber(access))) return false;
    return !namesProperty(access) || isProvenProperty(access, allocator);
  };
  /** (#8993) The key may be missing, and a store under such a key may have made the property it names. */
  const namesProperty = ({ expression, argumentExpression }: ts.ElementAccessExpression): boolean =>
    mayBeMissing(argumentExpression) && hasProperty(declarationOf(expression)!);
  const hasProperty = solved((declaration: ts.VariableDeclaration): boolean =>
    storesInto(declaration).some(({ argumentExpression }) => mayBeMissing(argumentExpression)),
  );
  /** Such a key is NaN only where it is missing, the array inherits no such property, and `undefined` is read as NaN. */
  const isProvenProperty = (access: ts.ElementAccessExpression, allocator: ts.Identifier | undefined): boolean =>
    !mayBeNaN(access.argumentExpression) && keepsMembers(allocator) && !answersUndefined(access);
  const storesInto = (declaration: ts.VariableDeclaration): readonly ts.ElementAccessExpression[] =>
    referencesTo((declaration.name as ts.Identifier).text, declaration.getSourceFile()).flatMap(({ parent }) =>
      ts.isElementAccessExpression(parent) && declarationOf(parent.expression) === declaration && isStoreTarget(parent)
        ? [parent]
        : [],
    );
  const propertyMayBeNaN = solved((declaration: ts.VariableDeclaration): boolean =>
    storesInto(declaration).some((store) => {
      const value = storedValue(store);
      return mayBeMissing(store.argumentExpression) && (value === undefined || mayBeNaN(value));
    }),
  );
  const holdsNaN = (array: ts.Expression): boolean => {
    const declaration = declarationOf(array);
    const buffer = declaration && described.get(declaration);
    return !buffer || !(holdsIntegers(buffer) || buffer.contents) || propertyMayBeNaN(declaration);
  };
  const isProvenMember = (member: ts.PropertyAccessExpression, allocator: ts.Identifier | undefined): boolean => {
    if (!keepsMembers(allocator)) return false;
    if (member.name.text === "length") return !isStoreTarget(member);
    const fill = fillStatement(member.parent);
    return fill?.array === member.expression && allocator !== undefined && storesAsNumber(fill.value);
  };
  /** The members of a typed array are its prototype's, which other uses of its constructor reach. */
  const keepsMembers = (allocator: ts.Identifier | undefined): boolean =>
    allocator === undefined ||
    (prototypesArePristine() &&
      sourceFiles.every((file) =>
        referencesTo(allocator.text, file).every(({ parent }) => ts.isNewExpression(parent)),
      ));
  /** The store converts the value to a number, so it may be anything the checker types a number. */
  const storesAsNumber = (value: ts.Expression): boolean =>
    oracle.typeFactOf(value).kind === "number" || isNumber(value);
  const storesNumber = (target: ts.ElementAccessExpression): boolean => {
    if (isAssignedByPatternOrForOfHead(target)) return false;
    const user = target.parent;
    if (isUpdate(user)) return true;
    if (!ts.isBinaryExpression(user) || user.left !== target) return false;
    if (isPlainAssignmentTarget(target)) return storesAsNumber(user.right);
    return isNumberCompoundAssignOperator(user.operatorToken.kind) && isNumber(user.right);
  };

  const tellsMissingApart = (equality: ts.BinaryExpression): boolean =>
    comparedReads(equality).every((read) => {
      const buffer = read && bufferOf(read.expression);
      return buffer !== undefined && holdsIntegers(buffer) && !namesProperty(read!);
    });
  /** Where the read is an operand of such a comparison, the number above every element of both buffers. */
  const missingMarker = (read: ts.ElementAccessExpression): number | undefined => {
    const user = outermostParenthesized(read).parent;
    if (!ts.isBinaryExpression(user) || !isEqualityOperator(user.operatorToken.kind)) return undefined;
    if (!tellsMissingApart(user)) return undefined;
    const layouts = comparedReads(user).map((compared) => BUFFER_LAYOUTS[bufferOf(compared!.expression)!.element]);
    return layouts.some(({ storage }) => storage === "i32") ? 2 ** 32 : 2 ** 16;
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
    holdsNaN,
    tellsMissingApart,
    accessOf: (member) => {
      const buffer = bufferOf(member.expression);
      if (!buffer) return undefined;
      if (!ts.isElementAccessExpression(member)) return { buffer, missing: NaN };
      if (answersUndefined(member)) return { buffer, missing: "undefined" };
      if (namesProperty(member)) return { buffer, missing: NaN, property: propertyOf(buffer) };
      return { buffer, missing: missingMarker(member) ?? NaN };
    },
    fillOf: (call) => {
      const fill = fillStatement(call);
      const buffer = fill && bufferOf(fill.array);
      return buffer && { ...fill, buffer };
    },
  };
}

/** What the property "undefined" of the array holds: NaN stands for `undefined`, and so for no such property. */
const propertyOf = ({ id, name }: IrNumberBuffer): IrNumberBuffer => ({
  id: `${id}:undefined`,
  name: `${name}.undefined`,
  element: "float64",
  length: 1,
  contents: [NaN],
});

function comparedReads({ left, right }: ts.BinaryExpression): readonly (ts.ElementAccessExpression | undefined)[] {
  return [left, right].map((side) => {
    const read = skipOuterExpressions(side);
    return ts.isElementAccessExpression(read) ? read : undefined;
  });
}

interface Allocation {
  /** The constructor of a typed array; a table has none. */
  readonly allocator?: ts.Identifier;
  /** What the elements come from: the table itself, or what the constructor gets. */
  readonly source: ts.Expression | View;
}

/** `new ArrayBuffer(byteLength), offset, length`: this memory has no name, and so no other view. */
interface View {
  readonly allocator: ts.Identifier;
  readonly byteLength: ts.Expression;
  readonly offset?: ts.Expression;
  readonly length?: ts.Expression;
}

const isView = (source: ts.Expression | View): source is View => "byteLength" in source;
const isTable = (source: ts.Expression | View): source is ts.ArrayLiteralExpression =>
  !isView(source) && ts.isArrayLiteralExpression(source);

/** `[…]`, `new X(source)` or `new X(new ArrayBuffer(byteLength), offset, length)`. */
function allocationIn(initializer: ts.Expression): Allocation | undefined {
  const value = skipOuterExpressions(initializer);
  if (ts.isArrayLiteralExpression(value)) return { source: value };
  const array = constructed(value);
  if (!array || array.args.length > 3) return undefined;
  const { allocator, args } = array;
  const [first, offset, length] = args;
  const memory = constructed(first!);
  if (memory?.allocator.text === "ArrayBuffer" && memory.args.length === 1)
    return { allocator, source: { allocator: memory.allocator, byteLength: memory.args[0]!, offset, length } };
  return args.length === 1 ? { allocator, source: skipOuterExpressions(first!) } : undefined;
}

/** `new X(…)` with arguments, none of them spread. */
function constructed(expression: ts.Expression) {
  const value = skipOuterExpressions(expression);
  if (!ts.isNewExpression(value) || !ts.isIdentifier(value.expression)) return undefined;
  const { expression: allocator, arguments: args } = value;
  return args?.length && !args.some(ts.isSpreadElement) ? { allocator, args } : undefined;
}

/** `array.fill(value);` */
function fillStatement(call: ts.Node): Omit<NumberBufferFill, "buffer"> | undefined {
  if (!ts.isCallExpression(call) || ts.isOptionalChain(call) || !ts.isExpressionStatement(call.parent))
    return undefined;
  const { expression: callee, arguments: args } = call;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "fill") return undefined;
  const [value] = args;
  return value && args.length === 1 && !ts.isSpreadElement(value) ? { array: callee.expression, value } : undefined;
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
