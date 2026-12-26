// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8886) The number buffer a module's variable could name by its declaration alone: a typed array of a length known at
 * compile time, or a table of number literals. Whether its uses allow it is `source-number-buffers.ts`'s question.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import { ts } from "../../ts-api.js";
import { staticIntegerRange } from "../analysis/static-numeric-range.js";
import { BUFFER_LAYOUTS, type IrNumberBuffer } from "../core/number-buffers.js";
import { allocationIn, isTable, isView, TABLE, tableOf, TYPED_ARRAYS, type View } from "./number-memory-allocations.js";

export type ModuleNumberBuffers = (declaration: ts.VariableDeclaration) => IrNumberBuffer | undefined;

export interface ModuleVariables {
  readonly oracle: TypeOracle;
  readonly isPristineGlobal: (name: ts.Identifier) => boolean;
  /** A module's own variable that no read finds without the value of its initializer. */
  readonly isInitializedInModule: (declaration: ts.VariableDeclaration) => boolean;
}

/** The program's memory has the buffers from the start, used or not. */
const MAX_LENGTH = 2 ** 20;
/** Below every engine's limit for the memory of a view. */
const MAX_VIEWED_BYTES = 8 * MAX_LENGTH;

export function constantInteger(value: ts.Expression, oracle: TypeOracle): number | undefined {
  const range = staticIntegerRange({ oracle }, value);
  return range && range.min === range.max ? range.min : undefined;
}

export function moduleNumberBuffers(variables: ModuleVariables): ModuleNumberBuffers {
  const { oracle, isPristineGlobal, isInitializedInModule } = variables;
  const found = new Map<ts.VariableDeclaration, IrNumberBuffer | undefined>();
  const bufferIn: ModuleNumberBuffers = (declaration) => {
    const { name, initializer } = declaration;
    const allocation = initializer && ts.isIdentifier(name) ? allocationIn(initializer) : undefined;
    if (!allocation || !isInitializedInModule(declaration)) return undefined;
    const { allocator, source } = allocation;
    const elements = allocator ? isPristineGlobal(allocator) && TYPED_ARRAYS.get(allocator.text) : TABLE;
    if (!elements) return undefined;
    const [element, held] = elements;
    const id = `${declaration.getSourceFile().fileName}:${declaration.pos}`;
    const identity = { id, name: (name as ts.Identifier).text, element };
    if (isTable(source)) {
      const table = tableOf(source);
      return table && { ...identity, length: table.length, contents: [...held(table)] };
    }
    const length = isView(source) ? viewLength(source, BUFFER_LAYOUTS[element].bytes) : constantInteger(source, oracle);
    return length !== undefined && length >= 1 && length <= MAX_LENGTH ? { ...identity, length } : undefined;
  };
  /** The length of the view, if the constructors make one: they throw where the memory is too large or too small. */
  const viewLength = ({ allocator, byteLength, offset, length }: View, elementBytes: number): number | undefined => {
    const bytes = isPristineGlobal(allocator) ? constantInteger(byteLength, oracle) : undefined;
    const start = offset ? constantInteger(offset, oracle) : 0;
    if (bytes === undefined || bytes > MAX_VIEWED_BYTES || start === undefined) return undefined;
    const available = (bytes - start) / elementBytes;
    const elements = length ? constantInteger(length, oracle) : available;
    if (elements === undefined || !Number.isInteger(elements) || elements > available) return undefined;
    return start >= 0 && start % elementBytes === 0 ? elements : undefined;
  };
  return (declaration) => {
    if (!found.has(declaration)) found.set(declaration, bufferIn(declaration));
    return found.get(declaration);
  };
}
