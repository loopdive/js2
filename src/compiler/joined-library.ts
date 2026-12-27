// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Puts what a finished program uses of a library of C (`link/library.ts`) into its module. The library keeps its
 * addresses, and the memory of the module is its memory. Where the program calls it there are functions that stand for
 * those of the library, which take their places here.
 */
import { nonZeroSegments } from "../backend/linear/memory-image.js";
import { WasmEncoder } from "../emit/encoder.js";
import { OP, TYPE } from "../emit/opcodes.js";
import { ByteReader } from "../link/byte-reader.js";
import {
  type DataPart,
  type FunctionPart,
  type Library,
  type LibraryPart,
  type LibraryStub,
  reach,
  rewritten,
  type Selection,
} from "../link/library.js";
import {
  type CodeEntry,
  type ParsedObject,
  R_WASM_FUNCTION_INDEX_LEB,
  R_WASM_GLOBAL_INDEX_LEB,
  R_WASM_MEMORY_ADDR_LEB,
  R_WASM_MEMORY_ADDR_REL_SLEB,
  R_WASM_MEMORY_ADDR_SLEB,
  R_WASM_TABLE_INDEX_I32,
  R_WASM_TABLE_INDEX_SLEB,
  R_WASM_TABLE_NUMBER_LEB,
  R_WASM_TYPE_INDEX_LEB,
} from "../link/reader.js";
import type { ValType } from "../wasm/model/instructions.js";
import type { FuncTypeDef, WasmFunction } from "../wasm/model/module-records.js";
import { sameValTypes } from "../wasm/physical/function-types.js";
import type { PhysicalModuleStorage } from "../wasm/physical/module-reservations.js";
import { addSignature, openModule, position, signatureAt } from "../runtime/platform/host-functions.js";

const VALUE_TYPES: Readonly<Record<number, ValType>> = {
  [TYPE.i32]: { kind: "i32" },
  [TYPE.i64]: { kind: "i64" },
  [TYPE.f32]: { kind: "f32" },
  [TYPE.f64]: { kind: "f64" },
};
export const valueType = (code: number): ValType => VALUE_TYPES[code]!;

/** The value of a constant expression `i32.const`. */
export const numberAt = (expression: Uint8Array): number => new ByteReader(expression, 1).i32();

/** The body of a function that the program does without. */
export const STOP = new Uint8Array([0, OP.unreachable, OP.end]);

/** The start of a function's code: its locals. */
export function bodyWith({ locals }: Pick<CodeEntry, "locals">): WasmEncoder {
  const out = new WasmEncoder();
  out.vector(locals, ({ count, type }, each) => {
    each.u32(count);
    each.byte(type);
  });
  return out;
}

/** `program` belongs to the result afterwards. */
export function joinLibrary<M extends PhysicalModuleStorage>(
  program: M,
  library: Library,
  stubs: readonly LibraryStub[],
  selection: Selection,
): M {
  const module = openModule(program);
  if (module.imports.length) throw new Error("joined library: the program must be closed");
  const roots = stubs.map(({ symbol }) => functionNamed(library, symbol));
  const kept = reach(roots, selection);
  const functions = [...kept].filter((part) => part.kind === "function");
  const data = [...kept].filter((part) => part.kind === "data");

  const indices = new Map(stubs.map(({ name }, index) => [roots[index]!, position(module.functions, name)!]));
  let next = module.functions.length;
  for (const part of functions) if (!indices.has(part)) indices.set(part, next++);
  const joining = new Joining(module, library.object, indices);

  for (const part of functions) {
    const index = indices.get(part)!;
    const { name, typeIdx } = joining.signatureOf(part);
    const stub = module.functions[index];
    if (stub && !sameSignature(signatureAt(module, stub.typeIdx), signatureAt(module, typeIdx)))
      throw new Error(`joined library: ${stub.name} has not the parameters or the result of ${name}`);
    const code = selection.absent.has(part) ? STOP : joining.encoded(part);
    module.functions[index] = { name: stub?.name ?? "", typeIdx, locals: [], body: [], exported: false, code };
  }
  module.dataSegments = [...module.dataSegments, ...joining.segments(data, kept)];
  joining.addTable();
  const [memory] = library.object.memories;
  module.memories = [{ min: Math.max(memory!.min, ...module.memories.map(({ min }) => min)) }];
  return module;
}

function functionNamed({ named }: Library, symbol: string): FunctionPart {
  const part = named.get(symbol);
  if (part?.kind !== "function") throw new Error(`joined library: there is no function ${symbol}`);
  return part;
}

const sameSignature = (left: FuncTypeDef, right: FuncTypeDef): boolean =>
  sameValTypes(left.params, right.params) && sameValTypes(left.results, right.results);

/** The places that the types, the globals and the functions behind pointers of a library get in a module. */
class Joining {
  private readonly types = new Map<number, number>();
  private readonly globals = new Map<number, number>();
  /** Slot 0 is the null pointer. */
  private readonly slots = new Map<FunctionPart, number>();
  private readonly table: number;

  constructor(
    private readonly module: PhysicalModuleStorage,
    private readonly object: ParsedObject,
    private readonly functions: ReadonlyMap<FunctionPart, number>,
  ) {
    this.table = module.tables.length;
  }

  signatureOf({ index, names }: FunctionPart): Pick<WasmFunction, "name" | "typeIdx"> {
    const { imports, functions } = this.object;
    const type = index < imports.length ? imports[index]!.typeIdx! : functions[index - imports.length]!.typeIdx;
    return { name: names[0]!, typeIdx: this.type(type) };
  }

  /** The body of the function with its locals. The library has no host, so a function of the host stops the program. */
  encoded({ index, references, names }: FunctionPart): Uint8Array {
    const code = this.object.code[index - this.object.imports.length];
    if (!code) return STOP;
    const out = bodyWith(code);
    rewritten(code.body, references, out, ({ type, target }, source) => {
      switch (type) {
        case R_WASM_MEMORY_ADDR_LEB:
          return out.u32(source.u32());
        case R_WASM_MEMORY_ADDR_SLEB:
        case R_WASM_MEMORY_ADDR_REL_SLEB:
          return out.i32(source.i32());
        case R_WASM_TABLE_INDEX_SLEB:
          source.i32();
          return out.i32(this.slot(target as FunctionPart));
        case R_WASM_FUNCTION_INDEX_LEB:
          source.u32();
          return out.u32(this.functions.get(target as FunctionPart)!);
        case R_WASM_TYPE_INDEX_LEB:
          return out.u32(this.type(source.u32()));
        case R_WASM_GLOBAL_INDEX_LEB:
          return out.u32(this.global(source.u32()));
        case R_WASM_TABLE_NUMBER_LEB:
          source.u32();
          return out.u32(this.table);
        default:
          throw new Error(`joined library: relocation ${type} in ${names[0]}`);
      }
    });
    return out.finish();
  }

  /** The first contents of the memory. A reference to what is not `kept` is null. */
  segments(data: readonly DataPart[], kept: ReadonlySet<LibraryPart>): PhysicalModuleStorage["dataSegments"] {
    const start = Math.min(...data.map(({ address }) => address));
    const end = Math.max(...data.map(({ address, bytes }) => address + bytes.length));
    const image = new Uint8Array(end - start);
    const view = new DataView(image.buffer);
    for (const { address, bytes, references } of data) {
      image.set(bytes, address - start);
      for (const { type, offset, target } of references) {
        const at = address - start + offset;
        if (target && !kept.has(target)) view.setUint32(at, 0, true);
        else if (type === R_WASM_TABLE_INDEX_I32) view.setUint32(at, this.slot(target as FunctionPart), true);
      }
    }
    return nonZeroSegments(image, 0).map(({ offset, bytes }) => ({ offset: start + offset, bytes }));
  }

  /** The functions that have slots by now, as a table of the module. */
  addTable(): void {
    const { module, slots, table } = this;
    const size = slots.size + 1;
    module.tables = [...module.tables, { elementType: "funcref", min: size, max: size }];
    const funcIndices = [...slots.keys()].map((part) => this.functions.get(part)!);
    module.elements = [...module.elements, { tableIdx: table, offset: [{ op: "i32.const", value: 1 }], funcIndices }];
  }

  private slot(part: FunctionPart): number {
    return placed(this.slots, part, () => this.slots.size + 1);
  }

  private type(index: number): number {
    return placed(this.types, index, () => {
      const { params, results } = this.object.types[index]!;
      return addSignature(this.module, { params: params.map(valueType), results: results.map(valueType) });
    });
  }

  private global(index: number): number {
    return placed(this.globals, index, () => {
      const { type, mutable, init } = this.object.globals[index]!;
      const value = numberAt(init);
      const global = { name: "", type: valueType(type), mutable, init: [{ op: "i32.const" as const, value }] };
      return this.module.globals.push(global) - 1;
    });
  }
}

function placed<K>(places: Map<K, number>, key: K, place: () => number): number {
  const known = places.get(key) ?? place();
  places.set(key, known);
  return known;
}
