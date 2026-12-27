// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A library of C as a linker left it: at fixed addresses, with the relocations and the symbols still in the file. They
 * say which functions and data refer to which, and so what a program needs of it.
 */
import { WasmEncoder } from "../emit/encoder.js";
import { ByteReader } from "./byte-reader.js";
import {
  type ParsedObject,
  parseObject,
  R_WASM_TYPE_INDEX_LEB,
  type RelocEntry,
  SYMTAB_DATA,
  SYMTAB_FUNCTION,
} from "./reader.js";

interface Part {
  readonly names: readonly string[];
  readonly references: Reference[];
}

export interface FunctionPart extends Part {
  readonly kind: "function";
  readonly index: number;
}

export interface DataPart extends Part {
  readonly kind: "data";
  readonly address: number;
  readonly bytes: Uint8Array;
}

export type LibraryPart = FunctionPart | DataPart;

export interface Reference {
  /** One of `R_WASM_*`. */
  readonly type: number;
  /** From the start of the function's instructions or of the data. */
  readonly offset: number;
  /** The function or the data; undefined for the index of a type, of a global or of a table. */
  readonly target: LibraryPart | undefined;
}

export interface Library {
  readonly object: ParsedObject;
  /** By the index of the function. */
  readonly functions: readonly FunctionPart[];
  readonly data: readonly DataPart[];
  /** By the name of a symbol. Of several local ones with one name it is any. */
  readonly named: ReadonlyMap<string, LibraryPart>;
}

export function openLibrary(name: string, bytes: Uint8Array): Library {
  const object = parseObject(name, bytes);
  const functions = functionParts(object);
  const { data, partOf } = dataParts(object);
  const named = new Map<string, LibraryPart>();
  for (const part of [...data, ...functions]) for (const each of part.names) named.set(each, part);

  const targetOf = ({ symbolIndex, type }: RelocEntry): LibraryPart | undefined => {
    // It names a type in place of a symbol.
    if (type === R_WASM_TYPE_INDEX_LEB) return undefined;
    const { kind, index } = object.symbols[symbolIndex]!;
    if (kind === SYMTAB_FUNCTION) return functions[index];
    return partOf.get(symbolIndex);
  };
  const imported = functions.length - object.code.length;
  attach(
    object.relocations.get("reloc.CODE") ?? [],
    object.code.map(({ offset, body }, index) => ({
      start: offset,
      size: body.length,
      part: functions[imported + index]!,
    })),
    targetOf,
  );
  attach(
    object.relocations.get("reloc.DATA") ?? [],
    data.map((part) => ({ start: part.start, size: part.bytes.length, part })),
    targetOf,
  );
  return { object, functions, data, named };
}

function functionParts({ imports, code, symbols }: ParsedObject): FunctionPart[] {
  const count = imports.filter(({ kind }) => kind === 0).length + code.length;
  const names = Array.from({ length: count }, (): string[] => []);
  for (const { kind, index, name } of symbols) if (kind === SYMTAB_FUNCTION) names[index]!.push(name);
  return names.map((each, index) => ({ kind: "function", names: each, references: [], index }));
}

interface PlacedData extends DataPart {
  readonly names: string[];
  bytes: Uint8Array;
  /** In the section. */
  readonly start: number;
}

/** Symbols that share memory are one part. Those without a size are only addresses. */
function dataParts({ data, symbols }: ParsedObject): { data: PlacedData[]; partOf: Map<number, PlacedData> } {
  const placed = symbols
    .flatMap(({ kind, index, name, offset, size }, symbol) =>
      kind === SYMTAB_DATA && offset !== undefined && size
        ? [{ name, symbol, segment: data[index]!, offset, size }]
        : [],
    )
    .sort((left, right) => left.segment.offset - right.segment.offset || left.offset - right.offset);
  const parts: PlacedData[] = [];
  const partOf = new Map<number, PlacedData>();
  let current: PlacedData | undefined;
  for (const { name, symbol, segment, offset, size } of placed) {
    const start = segment.offset + offset;
    if (!current || start >= current.start + current.bytes.length) {
      const address = constantAddress(segment.target!.offsetExpr) + offset;
      current = { kind: "data", names: [], references: [], address, bytes: new Uint8Array(), start };
      parts.push(current);
    }
    const end = Math.max(current.start + current.bytes.length, start + size);
    current.bytes = segment.bytes.subarray(current.start - segment.offset, end - segment.offset);
    current.names.push(name);
    partOf.set(symbol, current);
  }
  return { data: parts, partOf };
}

/** The value of `i32.const address`. */
const constantAddress = (expression: Uint8Array): number => new ByteReader(expression, 1).i32();

interface Extent {
  readonly start: number;
  readonly size: number;
  readonly part: LibraryPart;
}

/** Give each part its relocations. Both lists are in the order of the section. */
function attach(
  relocations: readonly RelocEntry[],
  extents: readonly Extent[],
  targetOf: (entry: RelocEntry) => LibraryPart | undefined,
): void {
  let at = 0;
  for (const entry of [...relocations].sort((left, right) => left.offset - right.offset)) {
    while (at < extents.length && entry.offset >= extents[at]!.start + extents[at]!.size) at++;
    const extent = extents[at];
    if (!extent || entry.offset < extent.start) throw new Error(`Relocation at ${entry.offset} is in no symbol`);
    extent.part.references.push({
      type: entry.type,
      offset: entry.offset - extent.start,
      target: targetOf(entry),
    });
  }
}

/** A function of a program that one of the library takes the place of. */
export interface LibraryStub {
  /** The name of the function in the module, and that of the library's. */
  readonly name: string;
  readonly symbol: string;
}

export interface Selection {
  /** Parts that the program does without: a call of such a function stops the program, a pointer to one is null. */
  readonly absent: ReadonlySet<LibraryPart>;
  /** Whether data needs what it refers to. If not, the reference is null unless something else needs that. */
  needs(part: DataPart, reference: Reference): boolean;
}

/** `roots` and all that they need. */
export function reach(roots: readonly LibraryPart[], { absent, needs }: Selection): Set<LibraryPart> {
  const kept = new Set(roots);
  for (const part of kept) {
    if (absent.has(part)) continue;
    for (const reference of part.references) {
      const { target } = reference;
      if (!target || (part.kind === "data" && !needs(part, reference))) continue;
      const isCall = part.kind === "function" && target.kind === "function";
      if (isCall || !absent.has(target)) kept.add(target);
    }
  }
  return kept;
}

/**
 * The bytes with every reference as `rewrite` gives it. In a function each is a number padded to its full length, which
 * `rewrite` reads and writes in its short form.
 */
export function rewritten(
  bytes: Uint8Array,
  references: readonly Reference[],
  out: WasmEncoder,
  rewrite: (reference: Reference, source: ByteReader) => void,
): void {
  const source = new ByteReader(bytes);
  for (const reference of references) {
    out.bytes(bytes.subarray(source.pos, reference.offset));
    source.pos = reference.offset;
    rewrite(reference, source);
  }
  out.bytes(bytes.subarray(source.pos));
}
