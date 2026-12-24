// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8886) The module-level arrays the Prepared lane lays out as number buffers (`core/number-buffers.ts`): a typed array
 * of a length known at compile time, and a table of number literals nothing stores into.
 *
 * Such an array is no value of the program if every use of its name reads or stores an element by a number, reads its
 * `length`, or is a `fill` statement: nothing then sees its identity, its other properties or its prototype. A typed
 * array takes no element past its end, so an index out of range reads `undefined` and stores nothing. A missing element
 * used as an index is `undefined`, which names a property (`undefined-property.ts`).
 *
 * (#9091) A typed array a function allocates is a value, a vector that never grows, if the same holds for everything
 * that holds it (`functions/typed-array-flow.ts`).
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
import { countedLoopProvesElementRead } from "../control-flow/fixed-literal-loop-proof.js";
import { enclosingFunction } from "../functions/function-declaration-values.js";
import type { TypedArrayFlow, TypedArrayGroup, TypedArrayPlace } from "../functions/typed-array-flow.js";
import type { MissingNumbers } from "./missing-numbers.js";
import { isUpdate } from "./number-consumers.js";
import {
  allocationIn,
  isTable,
  isView,
  MAX_TABLE_LENGTH,
  TABLE,
  tableOf,
  TYPED_ARRAYS,
  type View,
} from "./number-memory-allocations.js";
import { propertyBuffer, undefinedProperties } from "./undefined-property.js";

/** Memory of numbers: a buffer, or (#9091) what a typed array that is a value holds. */
export interface NumberMemory {
  readonly element: NumberBufferElement;
  /** Unknown where the program computes it. */
  readonly length?: number;
  readonly buffer?: IrNumberBuffer;
}

export interface NumberBufferAccess {
  readonly memory: NumberMemory;
  /**
   * What a read of no element answers: the value itself, NaN for a user that makes a number of it, or for an equality
   * of two elements the number neither can hold.
   */
  readonly missing: "undefined" | number;
  /** (#8993) Holds the property "undefined" of the array, if the key may be missing and a store may have made it. */
  readonly property?: IrNumberBuffer;
}

export interface NumberBufferFill {
  readonly memory: NumberMemory;
  readonly array: ts.Expression;
  readonly value: ts.Expression;
}

export interface SourceNumberBuffers {
  /** The memory `array` names or (#9091) evaluates to, or that a parameter or a result of the program holds. */
  readonly memoryOf: (array: ts.Expression | TypedArrayPlace) => NumberMemory | undefined;
  /** (#9091) The memory a typed array that is a value has from its allocation, and the length or the literal it is made of. */
  readonly allocationOf: (
    allocation: ts.NewExpression,
  ) => { readonly memory: NumberMemory; readonly source: ts.Expression } | undefined;
  /** `array` is some if its uses turn out to be proven. */
  readonly mayBeMemory: (array: ts.Expression) => boolean;
  /** The index is surely in range. */
  readonly hasElement: (access: ts.ElementAccessExpression) => boolean;
  /** The element may be missing, for a user that sees it is. */
  readonly answersUndefined: (access: ts.ElementAccessExpression) => boolean;
  /** (#8993, #9049) An element may be NaN or infinite, or that property NaN. */
  readonly mayHoldNonFinite: (array: ts.Expression) => boolean;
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
  memoryOf: () => undefined,
  allocationOf: () => undefined,
  mayBeMemory: () => false,
  hasElement: () => false,
  answersUndefined: () => false,
  mayHoldNonFinite: () => true,
  tellsMissingApart: () => false,
  accessOf: () => undefined,
  fillOf: () => undefined,
};

export interface NumberBufferProgram extends MissingNumbers {
  readonly sourceFiles: readonly ts.SourceFile[];
  readonly oracle: TypeOracle;
  readonly solved: FixpointQuestions;
  readonly isPristineGlobal: (name: ts.Identifier) => boolean;
  readonly typedArrays: TypedArrayFlow;
  readonly isNumber: (value: ts.Expression) => boolean;
  /** ToNumber is all that is applied to the element. */
  readonly isReadAsNumber: (element: ts.ElementAccessExpression) => boolean;
  /** The prototypes of arrays are what the realm made them: their elements, their iterator and their `length`. */
  readonly prototypesArePristine: () => boolean;
}

/** The program's memory has the buffers from the start, used or not. */
const MAX_LENGTH = 2 ** 20;
/** Below every engine's limit for the memory of a view. */
const MAX_VIEWED_BYTES = 8 * MAX_LENGTH;
interface KnownMemory extends NumberMemory {
  /** The constructor of a typed array; a table has none. */
  readonly allocator: ts.Identifier | undefined;
  readonly isUsedOtherwise: () => boolean;
  /** The users of its values, or of the names that may be its own. */
  readonly accesses: () => readonly ts.Node[];
}

export function sourceNumberBuffers(program: NumberBufferProgram): SourceNumberBuffers {
  const { sourceFiles, oracle, solved, isPristineGlobal, isNumber, isReadAsNumber, prototypesArePristine } = program;
  const { mayBeMissing, mayBeNaN, typedArrays } = program;
  const described = new Map<ts.VariableDeclaration | TypedArrayGroup, KnownMemory | undefined>();

  /** The memory `array` stands for, whatever is done with it. */
  const knownMemory = (array: ts.Expression | TypedArrayPlace): KnownMemory | undefined => {
    const group = typedArrays.groupOf(array);
    const name = !group && ts.isExpression(array) ? skipOuterExpressions(array) : undefined;
    const holder = group ?? (name && ts.isIdentifier(name) ? oracle.variableDeclarationOf(name) : undefined);
    if (!holder) return undefined;
    if (!described.has(holder)) described.set(holder, "places" in holder ? describeGroup(holder) : describe(holder));
    return described.get(holder);
  };
  const describeGroup = (group: TypedArrayGroup): KnownMemory | undefined => {
    const elements = TYPED_ARRAYS.get(group.type);
    if (!elements) return undefined;
    const lengths = new Set(group.allocations.map((allocation) => allocatedLength(allocationIn(allocation)?.source)));
    const [length] = lengths;
    return {
      element: elements[0],
      ...(lengths.size === 1 && length !== undefined && { length }),
      allocator: group.allocations[0]!.expression,
      isUsedOtherwise: () => !group.allocations.every(numbersFor) || !typedArrays.valuesOf(group).every(isProvenValue),
      accesses: () => typedArrays.valuesOf(group).map(({ parent }) => parent),
    };
  };
  const allocatedLength = (source: ts.Expression | View | undefined): number | undefined => {
    if (!source || isView(source)) return undefined;
    return isTable(source) ? source.elements.length : constantInteger(source);
  };
  /** (#9091) What the constructor gets, if it is a length or a literal of numbers. */
  const numbersFor = (allocation: ts.NewExpression): ts.Expression | undefined => {
    const source = allocationIn(allocation)?.source;
    if (!source || isView(source)) return undefined;
    const isProven = isTable(source)
      ? source.elements.length <= MAX_TABLE_LENGTH && source.elements.every(isNumber) && prototypesArePristine()
      : isNumber(source);
    return isProven ? source : undefined;
  };
  const describe = (declaration: ts.VariableDeclaration): KnownMemory | undefined => {
    const buffer = bufferIn(declaration);
    if (!buffer) return undefined;
    const { allocator, source } = allocationIn(declaration.initializer!)!;
    const references = () => referencesTo(buffer.name, declaration.getSourceFile());
    return {
      element: buffer.element,
      length: buffer.length,
      buffer,
      allocator,
      isUsedOtherwise: () =>
        // The elements of a table are inherited where it has none; a typed array takes them out of a literal by its iterator.
        (isTable(source) && !prototypesArePristine()) ||
        references().some((name) => {
          const named = ts.isExportSpecifier(name.parent) ? undefined : oracle.valueDeclarationOf(name);
          return named === declaration ? !isProvenUse(name, described.get(declaration)!) : named === undefined;
        }),
      accesses: () => references().map(({ parent }) => parent),
    };
  };
  const bufferIn = (declaration: ts.VariableDeclaration): IrNumberBuffer | undefined => {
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

  const property = undefinedProperties({ solved, memoryOf: knownMemory, mayBeMissing, mayBeNaN });
  const isUsedOtherwise = solved((memory: KnownMemory): boolean => memory.isUsedOtherwise());
  /** (#9091) The value goes on to what holds it too, or is used where it is held as a buffer is. */
  const isProvenValue = (value: ts.Expression): boolean => {
    const memory = knownMemory(value)!;
    const declaration = ts.isIdentifier(value) ? oracle.valueDeclarationOf(value) : undefined;
    if (declaration && !isInitializedFor(value, declaration)) return false;
    return (typedArrays.isPassedOn(value) && !isInSuspension(value)) || isProvenUse(value, memory);
  };
  const isInSuspension = (node: ts.Node): boolean => {
    const fn = enclosingFunction(node);
    return fn !== undefined && !ts.isClassStaticBlockDeclaration(fn) && suspends(fn);
  };
  const isProvenUse = (name: ts.Expression, { allocator, buffer }: KnownMemory): boolean => {
    const access = name.parent;
    if (isInSuspension(name)) return false;
    if (ts.isOptionalChain(access) || (ts.isExpression(access) && isDeleteOperand(access))) return false;
    if (ts.isPropertyAccessExpression(access)) return isProvenMember(access, allocator);
    if (!ts.isElementAccessExpression(access) || access.expression !== name || !isNumber(access.argumentExpression))
      return false;
    if (isStoreTarget(access) && (allocator === undefined || !storesNumber(access))) return false;
    if (!mayBeMissing(access.argumentExpression)) return true;
    return (
      keepsMembers(allocator) && (!property.isNamedBy(access) || (buffer !== undefined && isProvenProperty(access)))
    );
  };
  /** (#8993) The key is NaN only where it is missing. The property holds what is stored as it is: a number or NaN. */
  const isProvenProperty = (access: ts.ElementAccessExpression): boolean => {
    if (mayBeNaN(access.argumentExpression) || answersUndefined(access)) return false;
    return !isPlainAssignmentTarget(access) || isNumber(storedValue(access)!);
  };
  const mayHoldNonFinite = (array: ts.Expression): boolean => {
    const memory = knownMemory(array);
    if (!memory || property.mayBeNaN(memory)) return true;
    if (holdsIntegers(memory)) return false;
    // Nothing stores into a table.
    return memory.allocator !== undefined || !memory.buffer!.contents!.every(Number.isFinite);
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
        referencesTo(allocator.text, file).every(({ parent }) => ts.isNewExpression(parent) || ts.isTypeNode(parent)),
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
      const memory = read && memoryOf(read.expression);
      return memory !== undefined && holdsIntegers(memory) && !property.isNamedBy(read!);
    });
  /** Where the read is an operand of such a comparison, the number above every element of both buffers. */
  const missingMarker = (read: ts.ElementAccessExpression): number | undefined => {
    const user = outermostParenthesized(read).parent;
    if (!ts.isBinaryExpression(user) || !isEqualityOperator(user.operatorToken.kind)) return undefined;
    if (!tellsMissingApart(user)) return undefined;
    const layouts = comparedReads(user).map((compared) => BUFFER_LAYOUTS[memoryOf(compared!.expression)!.element]);
    return layouts.some(({ storage }) => storage === "i32") ? 2 ** 32 : 2 ** 16;
  };

  const memoryOf = (array: ts.Expression | TypedArrayPlace): NumberMemory | undefined => {
    const memory = knownMemory(array);
    return memory && !isUsedOtherwise(memory) ? memory : undefined;
  };
  const hasElement = (element: ts.ElementAccessExpression): boolean => {
    const { expression, argumentExpression } = element;
    if (typedArrays.groupOf(expression) && countedLoopProvesElementRead(element)) return true;
    const length = knownMemory(expression)?.length;
    const range = length === undefined ? undefined : staticIntegerRange({ oracle }, argumentExpression);
    return range !== undefined && range.min >= 0 && range.max < length!;
  };
  const answersUndefined = solved(
    (element: ts.ElementAccessExpression): boolean =>
      !isStoreTarget(element) && !hasElement(element) && !isReadAsNumber(element),
  );
  return {
    memoryOf,
    allocationOf: (allocation) => {
      const memory = memoryOf(allocation);
      const source = memory && numbersFor(allocation);
      return source && { memory, source };
    },
    mayBeMemory: (array) => knownMemory(array) !== undefined,
    hasElement,
    answersUndefined,
    mayHoldNonFinite,
    tellsMissingApart,
    accessOf: (member) => {
      const memory = memoryOf(member.expression);
      if (!memory) return undefined;
      if (!ts.isElementAccessExpression(member)) return { memory, missing: NaN };
      if (answersUndefined(member)) return { memory, missing: "undefined" };
      if (property.isNamedBy(member)) return { memory, missing: NaN, property: propertyBuffer(memory.buffer!) };
      return { memory, missing: missingMarker(member) ?? NaN };
    },
    fillOf: (call) => {
      const fill = fillStatement(call);
      const memory = fill && memoryOf(fill.array);
      return memory && { ...fill, memory };
    },
  };
}

function comparedReads({ left, right }: ts.BinaryExpression): readonly (ts.ElementAccessExpression | undefined)[] {
  return [left, right].map((side) => {
    const read = skipOuterExpressions(side);
    return ts.isElementAccessExpression(read) ? read : undefined;
  });
}

/** (#9091) The declaration ran before `use` does, in the same call: a closure or an earlier use may come first. */
function isInitializedFor(use: ts.Expression, declaration: ts.Declaration): boolean {
  if (enclosingFunction(declaration) !== enclosingFunction(use)) return false;
  if (ts.isParameter(declaration)) return true;
  const block = ts.findAncestor(declaration, ts.isVariableStatement)?.parent;
  return use.pos >= declaration.end && !(block && ts.isCaseOrDefaultClause(block));
}

/** `array.fill(value);` */
function fillStatement(call: ts.Node): Omit<NumberBufferFill, "memory"> | undefined {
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
