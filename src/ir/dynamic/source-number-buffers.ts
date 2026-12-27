// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8886) The module-level arrays the Prepared lane lays out as number buffers (`core/number-buffers.ts`): a typed array
 * of a length known at compile time, and a table of number literals nothing stores into.
 *
 * Such an array is no value of the program if every use of its name reads or stores an element by a number, reads its
 * `length`, or is a `fill` or `set` statement: nothing then sees its identity, its other properties or its prototype. A typed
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
  isPlainAssignmentTarget,
  isDeleteOperand,
  isStoreTarget,
  outermostParenthesized,
  skipOuterExpressions,
  storedValue,
} from "../../shared/binding-writes.js";
import { referencesTo } from "../../shared/callee-name-index.js";
import { ts } from "../../ts-api.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import { suspends } from "../analysis/loop-counter.js";
import { isEqualityOperator, isNumberCompoundAssignOperator } from "../analysis/operand-admissibility.js";
import { staticIntegerConstant, staticIntegerRange } from "../analysis/static-numeric-range.js";
import {
  type ArrayCopy,
  type ArrayFill,
  copyTarget,
  isOnlyConstructed,
  writeStatement,
} from "../arrays/typed-array-uses.js";
import { isAssignedByPatternOrForOfHead } from "../bindings/destructuring-pattern-shape.js";
import {
  BUFFER_LAYOUTS,
  holdsIntegers,
  type IrNumberBuffer,
  type NumberBufferElement,
} from "../core/number-buffers.js";
import { countedLoopProvesElementRead } from "../control-flow/fixed-literal-loop-proof.js";
import { enclosingFunction } from "../functions/function-declaration-values.js";
import type { SealedMemory } from "../classes/sealed-facts.js";
import type { TypedArrayFlow, TypedArrayGroup, TypedArrayPlace } from "../functions/typed-array-flow.js";
import type { ModuleNumberBuffers } from "./module-number-buffers.js";
import type { MissingNumbers } from "./missing-numbers.js";
import type { NumberSources } from "./proven-numbers.js";
import { isUpdate } from "./number-consumers.js";
import {
  allocationIn,
  isTable,
  isView,
  MAX_TABLE_LENGTH,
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
  /** (#10028) The array is an object of the program, a struct that holds the memory. */
  readonly struct?: Pick<SealedMemory, "mayBeNullish">;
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
  /** (#9148) The access stores a value that may be a missing element, which that property holds as it is. */
  readonly storesMissing?: boolean;
}

/** A statement that stores into `memory` by a method; `from` is what a `set` copies. */
export type NumberBufferWrite =
  | (ArrayFill & { readonly memory: NumberMemory })
  | (ArrayCopy & { readonly memory: NumberMemory; readonly from: NumberMemory });

export interface SourceNumberBuffers {
  /** The memory `array` names or (#9091) evaluates to, or that a parameter or a result of the program holds. */
  readonly memoryOf: (array: ts.Expression | TypedArrayPlace) => NumberMemory | undefined;
  /** (#9091) The memory a typed array that is a value has from its allocation, and the length or the literal it is made of. */
  readonly allocationOf: (
    allocation: ts.NewExpression,
  ) => { readonly memory: NumberMemory; readonly source: ts.Expression } | undefined;
  /** (#9472) The buffer whose value `name` is, where the program passes it on. */
  readonly passedBuffer: (name: ts.Identifier) => IrNumberBuffer | undefined;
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
  /** (#8993) The access may read or store the property "undefined" of a buffer. */
  readonly mayNameProperty: (access: ts.ElementAccessExpression) => boolean;
  /** How a member of a buffer is read or stored. */
  readonly accessOf: (
    member: ts.ElementAccessExpression | ts.PropertyAccessExpression,
  ) => NumberBufferAccess | undefined;
  /** The `fill` or `set` statement of a buffer. */
  readonly writeOf: (call: ts.CallExpression) => NumberBufferWrite | undefined;
}

export const NO_NUMBER_BUFFERS: SourceNumberBuffers = {
  memoryOf: () => undefined,
  allocationOf: () => undefined,
  passedBuffer: () => undefined,
  mayBeMemory: () => false,
  hasElement: () => false,
  answersUndefined: () => false,
  mayHoldNonFinite: () => true,
  tellsMissingApart: () => false,
  mayNameProperty: () => false,
  accessOf: () => undefined,
  writeOf: () => undefined,
};

export interface NumberBufferProgram extends MissingNumbers, Pick<NumberSources, "otherWrites"> {
  /** (#10028) The memory of a typed array that the object flow has proven, where no other form is meant for it. */
  readonly structMemory: (array: ts.Expression) => SealedMemory | undefined;
  readonly sourceFiles: readonly ts.SourceFile[];
  readonly oracle: TypeOracle;
  readonly solved: FixpointQuestions;
  readonly typedArrays: TypedArrayFlow;
  /** What the declaration of a module's variable makes, whatever is done with it. */
  readonly bufferIn: ModuleNumberBuffers;
  readonly isNumber: (value: ts.Expression) => boolean;
  /** The value is a number, or the `undefined` of a missing element. */
  readonly isNumberOrMissing: (value: ts.Expression) => boolean;
  /** ToNumber is all that is applied to the element. */
  readonly isReadAsNumber: (element: ts.ElementAccessExpression) => boolean;
  /** The prototypes of arrays are what the realm made them: their elements, their iterator and their `length`. */
  readonly prototypesArePristine: () => boolean;
}

interface KnownMemory extends NumberMemory {
  /** The constructor of a typed array; a table has none. */
  readonly allocator: ts.Identifier | undefined;
  readonly isUsedOtherwise: () => boolean;
  /** The users of its values, or of the names that may be its own. */
  readonly accesses: () => readonly ts.Node[];
}

export function sourceNumberBuffers(program: NumberBufferProgram): SourceNumberBuffers {
  const { sourceFiles, oracle, solved, isNumber, isReadAsNumber, prototypesArePristine } = program;
  const { mayBeMissing, mayBeNaN, isNumberOrMissing, typedArrays, bufferIn, structMemory, otherWrites } = program;
  const described = new Map<ts.VariableDeclaration | TypedArrayGroup, KnownMemory | undefined>();

  /** The memory `array` stands for, whatever is done with it. */
  const knownMemory = (array: ts.Expression | TypedArrayPlace): KnownMemory | undefined => {
    const name = ts.isExpression(array) ? skipOuterExpressions(array) : undefined;
    const struct = name && structMemory(name);
    if (struct) return memoryOfStruct(struct);
    const variable = name && ts.isIdentifier(name) ? oracle.variableDeclarationOf(name) : undefined;
    const holder = variable && bufferIn(variable) ? variable : typedArrays.groupOf(array);
    return holder && memoryOfHolder(holder);
  };
  /** (#10028) Whatever is done with it is proven. No access names its property "undefined". */
  const memoryOfStruct = ({ element, mayBeNullish }: SealedMemory): KnownMemory => {
    const alike = mayBeNullish ? nullableStructs : structs;
    if (!alike.has(element)) {
      const uses = { allocator: undefined, isUsedOtherwise: () => false, accesses: () => [] };
      alike.set(element, { element, struct: { mayBeNullish }, ...uses });
    }
    return alike.get(element)!;
  };
  // The answers below are remembered by the memory they are about, so that alike ones have to be one object.
  const structs = new Map<NumberBufferElement, KnownMemory>();
  const nullableStructs = new Map<NumberBufferElement, KnownMemory>();
  const memoryOfHolder = (holder: ts.VariableDeclaration | TypedArrayGroup): KnownMemory | undefined => {
    if (!described.has(holder)) described.set(holder, "places" in holder ? describeGroup(holder) : describe(holder));
    return described.get(holder);
  };
  const describeGroup = (group: TypedArrayGroup): KnownMemory | undefined => {
    const elements = TYPED_ARRAYS.get(group.type);
    if (!elements) return undefined;
    const lengths = new Set(group.allocations.map((allocation) => allocatedLength(allocationIn(allocation)?.source)));
    const [length] = lengths;
    const buffers = [...group.places].filter((place) => ts.isVariableDeclaration(place)).filter(bufferIn);
    return {
      element: elements[0],
      ...(lengths.size === 1 && length !== undefined && { length }),
      allocator: group.allocations[0]!.expression,
      isUsedOtherwise: () =>
        !group.allocations.every((allocation) => numbersFor(allocation) && !structMemory(allocation)) ||
        !typedArrays.valuesOf(group).every(isProvenValue) ||
        buffers.some((variable) => isUsedOtherwise(memoryOfHolder(variable)!)),
      accesses: () => typedArrays.valuesOf(group).map(({ parent }) => parent),
    };
  };
  const allocatedLength = (source: ts.Expression | View | undefined): number | undefined => {
    if (!source || isView(source)) return undefined;
    return isTable(source) ? source.elements.length : staticIntegerConstant({ oracle }, source);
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
    const holders = typedArrays.groupOf(declaration);
    const group = holders && holders.places.size > 1 ? holders : undefined;
    const references = () => referencesTo(buffer.name, declaration.getSourceFile());
    return {
      element: buffer.element,
      length: buffer.length,
      buffer: group ? { ...buffer, isValue: true } : buffer,
      allocator,
      isUsedOtherwise: () =>
        // The elements of a table are inherited where it has none; a typed array takes them out of a literal by its iterator.
        (isTable(source) && !prototypesArePristine()) ||
        structMemory(declaration.initializer!) !== undefined ||
        (group !== undefined && isUsedOtherwise(memoryOfHolder(group)!)) ||
        references().some((name) => {
          const named = ts.isExportSpecifier(name.parent) ? undefined : oracle.valueDeclarationOf(name);
          if (named !== declaration) return named === undefined;
          return group === undefined && !isProvenUse(name, memoryOfHolder(declaration)!);
        }),
      accesses: () => references().map(({ parent }) => parent),
    };
  };

  const property = undefinedProperties({ solved, memoryOf: knownMemory, mayBeMissing, mayBeNaN });
  const isUsedOtherwise = solved((memory: KnownMemory): boolean => memory.isUsedOtherwise());
  /** (#9091) The value goes on to what holds it too, or is used where it is held as a buffer is. */
  const isProvenValue = (value: ts.Expression): boolean => {
    const memory = knownMemory(value)!;
    const declaration = ts.isIdentifier(value) ? oracle.valueDeclarationOf(value) : undefined;
    if (declaration && !memory.buffer && !isInitializedFor(value, declaration)) return false;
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
    const target = copyTarget(name);
    if (target) return memoryOf(target) !== undefined;
    if (!ts.isElementAccessExpression(access) || access.expression !== name) return false;
    if (!isNumberOrMissing(access.argumentExpression)) return false;
    if (isStoreTarget(access) && (allocator === undefined || !storesNumber(access))) return false;
    if (!mayBeMissing(access.argumentExpression)) return true;
    return (
      keepsMembers(allocator) &&
      (!property.isNamedBy(access) || (buffer !== undefined && !buffer.isValue && isProvenProperty(access)))
    );
  };
  /** (#8993) The property holds what is stored as it is: a number or `undefined`. */
  const isProvenProperty = (access: ts.ElementAccessExpression): boolean =>
    !isPlainAssignmentTarget(access) || isNumberOrMissing(storedValue(access)!);
  const mayHoldNonFinite = (array: ts.Expression): boolean => {
    const memory = knownMemory(array);
    if (!memory || property.mayBeNaN(memory)) return true;
    if (holdsIntegers(memory)) return false;
    // Nothing stores into a table.
    const isTyped = memory.struct !== undefined || memory.allocator !== undefined;
    return isTyped || !memory.buffer!.contents!.every(Number.isFinite);
  };
  const isProvenMember = (member: ts.PropertyAccessExpression, allocator: ts.Identifier | undefined): boolean => {
    if (!keepsMembers(allocator)) return false;
    if (member.name.text === "length") return !isStoreTarget(member);
    const write = writeStatement(member.parent);
    if (write?.array !== member.expression || allocator === undefined) return false;
    if (write.method === "set") return memoryOf(write.source) !== undefined && isPlaceIfGiven(write.offset);
    return storesAsNumber(write.value) && isPlaceIfGiven(write.start) && isPlaceIfGiven(write.end);
  };
  /** The members of a typed array are its prototype's, which other uses of its constructor reach. */
  const keepsMembers = (allocator: ts.Identifier | undefined): boolean =>
    allocator === undefined || (prototypesArePristine() && isOnlyConstructed(allocator.text, sourceFiles));
  const isPlaceIfGiven = (value: ts.Expression | undefined): boolean => value === undefined || isNumberOrMissing(value);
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
  /**
   * (#10028) Whether `array` is a struct that no function which the loop calls can exchange, nor the index: nothing stores
   * into the one name, and only the loop's own step into the other. The variables of a group are never stored into.
   */
  const keepsStruct = ({ expression: array, argumentExpression: index }: ts.ElementAccessExpression): boolean =>
    knownMemory(array)?.struct !== undefined && storesInto(array) === 0 && storesInto(index) === 1;
  /** How often the program stores into the variable or parameter `name`, not counting its initializer. */
  const storesInto = (name: ts.Expression): number | undefined => {
    const declaration = oracle.valueDeclarationOf(name as ts.Identifier);
    const isNamed = declaration && (ts.isVariableDeclaration(declaration) || ts.isParameter(declaration));
    return isNamed && ts.isIdentifier(declaration.name) ? otherWrites(declaration.name)?.length : undefined;
  };
  const hasElement = (element: ts.ElementAccessExpression): boolean => {
    const { expression, argumentExpression } = element;
    if (countedLoopProvesElementRead(element) && (typedArrays.groupOf(expression) || keepsStruct(element))) return true;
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
      // `NumberMemoryUses.madeAt` has proven the source to be a length or a literal of numbers.
      if (memory?.struct) return { memory, source: allocationIn(allocation)!.source as ts.Expression };
      const source = memory && numbersFor(allocation);
      return source && { memory, source };
    },
    passedBuffer: (name) => memoryOf(name)?.buffer,
    mayBeMemory: (array) => knownMemory(array) !== undefined,
    hasElement,
    answersUndefined,
    mayHoldNonFinite,
    tellsMissingApart,
    mayNameProperty: property.isNamedBy,
    accessOf: (member) => {
      const memory = memoryOf(member.expression);
      if (!memory) return undefined;
      if (!ts.isElementAccessExpression(member)) return { memory, missing: NaN };
      const missing = answersUndefined(member) ? "undefined" : (missingMarker(member) ?? NaN);
      if (!property.isNamedBy(member)) return { memory, missing };
      const storesMissing = isPlainAssignmentTarget(member) && mayBeMissing(storedValue(member)!);
      return { memory, missing, property: propertyBuffer(memory.buffer!), storesMissing };
    },
    writeOf: (call) => {
      const write = writeStatement(call);
      const memory = write && memoryOf(write.array);
      if (!memory) return undefined;
      return write.method === "fill" ? { ...write, memory } : { ...write, memory, from: memoryOf(write.source)! };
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
