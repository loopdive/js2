// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Reads a finished WebAssembly module without garbage collected types, as far as its translation needs it.
// It trusts the module: whoever calls it has had an engine or Binaryen validate the bytes.

import { BRANCH_HINT_SECTION, type BranchHint, decodeBranchHints } from "../emit/branch-hint-section.js";
import type { Limits } from "../link/byte-reader.js";
import { CodeReader } from "./code-reader.js";

export type NumericType = "i32" | "i64" | "f32" | "f64" | "v128";
export type ValueType = NumericType | "funcref" | "externref" | "exnref";

export interface Signature {
  /** Equal for equal types. References that differ only in the function type they name have one `ValueType`. */
  readonly key: string;
  readonly params: readonly ValueType[];
  readonly results: readonly ValueType[];
}
export type ExternalKind = "func" | "table" | "memory" | "global" | "tag";

/** The value a global, an offset or an element starts with. */
export type Initializer =
  | { readonly kind: "number"; readonly type: NumericType; readonly bits: bigint }
  | { readonly kind: "null" }
  | { readonly kind: "function"; readonly index: number }
  | { readonly kind: "global"; readonly index: number };

export interface DecodedFunction {
  readonly type: number;
  readonly locals: readonly ValueType[];
  /** Where the instructions lie in `NativeModule.bytes`. */
  readonly start: number;
  /** What the condition of the `if` or `br_if` at a place in `NativeModule.bytes` usually is, where the module says so. */
  readonly usually: ReadonlyMap<number, BranchHint["usually"]>;
}
export interface NativeModule {
  readonly bytes: Uint8Array;
  readonly types: Signature[];
  readonly imports: { readonly module: string; readonly name: string; readonly type: number }[];
  /** The type of every function, the imported ones first. */
  readonly functionTypes: number[];
  readonly functions: DecodedFunction[];
  readonly tables: Limits[];
  /** One that is imported comes first, from the C beside the module. */
  readonly memories: Limits[];
  readonly globals: { readonly type: ValueType; readonly mutable: boolean; readonly init: Initializer }[];
  readonly tags: number[];
  /** By the index of the function. The section stands in front of the code. */
  readonly branchHints: Map<number, readonly BranchHint[]>;
  readonly exports: { readonly name: string; readonly kind: ExternalKind; readonly index: number }[];
  start?: number;
  readonly elements: {
    readonly mode: "active" | "passive" | "declared";
    readonly table: number;
    readonly offset?: Initializer;
    readonly items: readonly Initializer[];
  }[];
  readonly data: { readonly memory: number; readonly offset?: Initializer; readonly bytes: Uint8Array }[];
  readonly names: Map<number, string>;
}

/** The module uses something the translation does not know. Never answered by leaving it out. */
export class NativeUnsupportedError extends Error {
  override readonly name = "NativeUnsupportedError";
}

const EXTERNAL_KINDS: readonly ExternalKind[] = ["func", "table", "memory", "global", "tag"];
/** The flags of a memory that threads share, which always has a maximum. */
const SHARED_LIMITS = 3;
const NUMERIC: ReadonlyMap<number, NumericType> = new Map([
  [0x7f, "i32"],
  [0x7e, "i64"],
  [0x7d, "f32"],
  [0x7c, "f64"],
  [0x7b, "v128"],
]);
/** Heap types as signed 33 bit numbers; a type index is not negative and names a function type here. */
const HEAP: Readonly<Record<number, ValueType>> = {
  [-0x10]: "funcref",
  [-0x0d]: "funcref",
  [-0x11]: "externref",
  [-0x0e]: "externref",
  [-0x17]: "exnref",
  [-0x0c]: "exnref",
};

export function heapType(reader: CodeReader): ValueType {
  const heap = Number(reader.signed());
  const type = heap >= 0 ? "funcref" : HEAP[heap];
  if (!type) throw new NativeUnsupportedError("a garbage collected reference (compile for linear memory instead)");
  return type;
}

export function valueType(reader: CodeReader): ValueType {
  const byte = reader.peek();
  const numeric = NUMERIC.get(byte);
  if (numeric || byte === 0x63 || byte === 0x64) reader.byte();
  return numeric ?? heapType(reader);
}

/** Names a reference to a function type by what that type is, not by its number; undefined for all other types. */
function typeKey(reader: CodeReader, types: readonly Signature[]): string | undefined {
  const kind = reader.byte();
  if (kind !== 0x63 && kind !== 0x64) return undefined;
  const heap = Number(reader.signed());
  return `(${kind} ${heap < 0 ? heap : (types[heap]?.key ?? `later ${heap}`)})`;
}

/** What `src/link` cannot read is as unsupported as what is refused here. */
export function supported<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    throw new NativeUnsupportedError(`this module: ${(error as Error).message}`);
  }
}

function initializer(reader: CodeReader): Initializer {
  const value = initialValue(reader);
  if (reader.byte() !== 0x0b) throw new NativeUnsupportedError("a computed initial value");
  return value;
}

function initialValue(reader: CodeReader): Initializer {
  const op = reader.byte();
  switch (op) {
    case 0x41:
      return { kind: "number", type: "i32", bits: BigInt.asUintN(32, reader.signed()) };
    case 0x42:
      return { kind: "number", type: "i64", bits: BigInt.asUintN(64, reader.signed()) };
    case 0x43:
      return { kind: "number", type: "f32", bits: reader.littleEndian(4) };
    case 0x44:
      return { kind: "number", type: "f64", bits: reader.littleEndian(8) };
    case 0x23:
      return { kind: "global", index: reader.u32() };
    case 0xd0:
      heapType(reader);
      return { kind: "null" };
    case 0xd2:
      return { kind: "function", index: reader.u32() };
    case 0xfd:
      if (reader.u32() === 12) return { kind: "number", type: "v128", bits: reader.littleEndian(16) };
  }
  throw new NativeUnsupportedError(`the initial value 0x${op.toString(16)}`);
}

export function decodeModule(bytes: Uint8Array): NativeModule {
  const module: NativeModule = {
    bytes,
    types: [],
    imports: [],
    functionTypes: [],
    functions: [],
    tables: [],
    memories: [],
    globals: [],
    tags: [],
    branchHints: new Map(),
    exports: [],
    elements: [],
    data: [],
    names: new Map(),
  };
  const reader = new CodeReader(bytes, 8);
  while (reader.remaining) {
    const id = reader.byte();
    const end = reader.u32() + reader.pos;
    if (id === 0) customSection(reader, module, end);
    else SECTIONS[id]?.(reader, module);
    reader.pos = end;
  }
  return module;
}

const SECTIONS: Readonly<Record<number, (reader: CodeReader, module: NativeModule) => void>> = {
  1: (reader, { types }) =>
    reader.repeat(() => {
      if (reader.byte() !== 0x60)
        throw new NativeUnsupportedError("garbage collected types (compile for linear memory instead)");
      const key: string[] = [];
      const list = (): ValueType[] => {
        key.push("|");
        return reader.list(() => {
          const start = reader.pos;
          const type = valueType(reader);
          key.push(typeKey(new CodeReader(reader.bytesBetween(start, reader.pos)), types) ?? type);
          return type;
        });
      };
      types.push({ params: list(), results: list(), key: key.join(" ") });
    }),
  2: readImports,
  3: (reader, { functionTypes }) => reader.repeat(() => functionTypes.push(reader.u32())),
  4: (reader, { tables }) =>
    reader.repeat(() => {
      if (valueType(reader) !== "funcref") throw new NativeUnsupportedError("a table of something else than functions");
      tables.push(supported(() => reader.limits()));
    }),
  5: (reader, { memories }) => reader.repeat(() => memories.push(supported(() => reader.limits()))),
  6: (reader, { globals }) =>
    reader.repeat(() => {
      const type = valueType(reader);
      const mutable = reader.byte() === 1;
      globals.push({ type, mutable, init: initializer(reader) });
    }),
  7: (reader, { exports }) =>
    reader.repeat(() => {
      const name = reader.name();
      exports.push({ name, kind: EXTERNAL_KINDS[reader.byte()]!, index: reader.u32() });
    }),
  8: (reader, module) => {
    module.start = reader.u32();
  },
  9: (reader, { elements }) => reader.repeat(() => elements.push(elementSegment(reader))),
  10: (reader, { functions, functionTypes, imports, branchHints }) =>
    reader.repeat((position) => {
      const index = imports.length + position;
      const size = reader.u32();
      const body = reader.pos;
      const end = body + size;
      const locals: ValueType[] = [];
      reader.repeat(() => {
        const count = reader.u32();
        const type = valueType(reader);
        for (let i = 0; i < count; i++) locals.push(type);
      });
      const usually = new Map(branchHints.get(index)?.map((hint) => [body + hint.offset, hint.usually]));
      functions.push({ type: functionTypes[index]!, locals, start: reader.pos, usually });
      reader.pos = end;
    }),
  11: (reader, { data }) => readDataSegments(reader, (segment) => data.push(segment)),
  13: (reader, { tags }) =>
    reader.repeat(() => {
      reader.byte();
      tags.push(reader.u32());
    }),
};

/** The image builder only needs the imported memories. The full decoder also records functions. */
export function readImports(reader: CodeReader, target?: NativeModule): Limits[] {
  const memories = target?.memories ?? [];
  reader.repeat(() => {
    const module = reader.name();
    const name = reader.name();
    const kind = EXTERNAL_KINDS[reader.byte()];
    if (kind === "memory" && reader.peek() === SHARED_LIMITS) return memories.push(reader.limits(true));
    if (kind !== "func")
      throw new NativeUnsupportedError(`the import ${module}.${name}, which is no function and no shared memory`);
    const type = reader.u32();
    target?.imports.push({ module, name, type });
    target?.functionTypes.push(type);
  });
  return memories;
}

/** The code and the data object must agree on every segment, including empty and passive ones. */
export function readDataSegments(reader: CodeReader, visit: (segment: NativeModule["data"][number]) => void): void {
  reader.repeat(() => {
    const flags = reader.u32();
    const memory = flags === 2 ? reader.u32() : 0;
    const offset = flags === 1 ? undefined : initializer(reader);
    const length = reader.u32();
    if (length > reader.remaining) throw new NativeUnsupportedError("a truncated data segment");
    const bytes = reader.bytesBetween(reader.pos, reader.pos + length);
    reader.pos += length;
    visit({ memory, offset, bytes });
  });
}

function elementSegment(reader: CodeReader): NativeModule["elements"][number] {
  const flags = reader.u32();
  const mode = flags & 1 ? (flags & 2 ? "declared" : "passive") : "active";
  const table = mode === "active" && flags & 2 ? reader.u32() : 0;
  const offset = mode === "active" ? initializer(reader) : undefined;
  const expressions = (flags & 4) !== 0;
  if (flags & 3) expressions ? valueType(reader) : reader.byte();
  const items = reader.list(
    (): Initializer => (expressions ? initializer(reader) : { kind: "function", index: reader.u32() }),
  );
  return { mode, table, offset, items };
}

function customSection(reader: CodeReader, module: NativeModule, end: number): void {
  const name = reader.name();
  if (name === "name") functionNames(reader, module, end);
  else if (name === BRANCH_HINT_SECTION)
    for (const [index, hints] of decodeBranchHints(reader.bytesBetween(reader.pos, end)))
      module.branchHints.set(index, hints);
}

function functionNames(reader: CodeReader, { names }: NativeModule, end: number): void {
  while (reader.pos < end) {
    const id = reader.byte();
    const next = reader.u32() + reader.pos;
    if (id === 1)
      reader.repeat(() => {
        const index = reader.u32();
        names.set(index, reader.name());
      });
    reader.pos = next;
  }
}
