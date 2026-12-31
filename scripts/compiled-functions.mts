// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { TYPE } from "../src/emit/opcodes.js";
import {
  type SymbolInfo,
  type ParsedObject,
  parseObject,
  R_WASM_FUNCTION_INDEX_LEB,
  R_WASM_GLOBAL_INDEX_LEB,
  R_WASM_MEMORY_ADDR_LEB,
  R_WASM_MEMORY_ADDR_SLEB,
  type RelocEntry,
  SYMBOL_UNDEFINED,
  SYMTAB_FUNCTION,
} from "../src/link/reader.js";
import type {
  CodeLink,
  CompiledData,
  CompiledFunction,
  CompiledNumber,
} from "../src/shared/contracts/compiled-functions.js";
import { WasmEncoder } from "../src/emit/encoder.js";

const NUMBERS = new Map<number, CompiledNumber>([
  [TYPE.i32, "i32"],
  [TYPE.i64, "i64"],
  [TYPE.f32, "f32"],
  [TYPE.f64, "f64"],
]);
const numbers = (types: readonly number[]) => types.map((type) => NUMBERS.get(type)!);
const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");

/** The functions that the kernels reach, and their data. */
export class Reached {
  static read(name: string, bytes: Uint8Array): Reached {
    return new Reached(parseObject(name, bytes));
  }
  readonly functions: Record<string, CompiledFunction> = Object.create(null);
  private readonly symbols = new Map<string, SymbolInfo[]>();
  readonly data: CompiledData[] = [];
  private readonly segments = new Map<number, number>();
  private readonly imported: number;
  private readonly relocations: readonly RelocEntry[];

  constructor(private readonly object: ParsedObject) {
    for (const symbol of object.symbols)
      if (symbol.kind === SYMTAB_FUNCTION) {
        const group = this.symbols.get(symbol.name) ?? [];
        group.push(symbol);
        this.symbols.set(symbol.name, group);
      }
    this.imported = object.imports.filter(({ kind }) => kind === SYMTAB_FUNCTION).length;
    this.relocations = object.relocations.get("reloc.CODE")!;
  }

  function(name: string): void {
    const group = this.symbols.get(name);
    if (!group || group.length !== 1) throw new Error("Expected one definition of " + name);
    this.include(group[0]!);
  }

  private include(symbol: SymbolInfo): string {
    // Distinct translation units can have file-local helpers with identical names.
    const name = this.symbols.get(symbol.name)!.length === 1 ? symbol.name : symbol.name + "#" + symbol.index;
    if (symbol.flags & SYMBOL_UNDEFINED) throw new Error(name + " is used, but nothing defines it");
    if (Object.hasOwn(this.functions, name)) return name;
    const { functions, code, types } = this.object;
    const ordinal = symbol.index - this.imported;
    const { locals, body, offset } = code[ordinal]!;
    const out = new WasmEncoder();
    out.u32(locals.length);
    for (const { count, type } of locals) {
      out.u32(count);
      out.byte(type);
    }
    const start = out.length;
    out.bytes(body);
    const { params, results } = types[functions[ordinal]!.typeIdx]!;
    const links: CodeLink[] = [];
    this.functions[name] = { params: numbers(params), results: numbers(results), code: base64(out.finish()), links };
    for (const entry of this.relocations)
      if (entry.offset >= offset && entry.offset < offset + body.length)
        links.push(this.link(entry, entry.offset - offset + start, name));
    return name;
  }

  private link({ type, symbolIndex, addend = 0 }: RelocEntry, at: number, from: string): CodeLink {
    const symbol = this.object.symbols[symbolIndex]!;
    switch (type) {
      case R_WASM_FUNCTION_INDEX_LEB:
        return [at, this.include(symbol)];
      case R_WASM_GLOBAL_INDEX_LEB: {
        const global = this.object.imports.filter((entry) => entry.kind === 3)[symbol.index];
        if (global?.name !== "__stack_pointer" || global.globalType !== TYPE.i32 || !global.globalMutable)
          throw new Error(from + " references unsupported global " + (global?.name ?? symbol.name));
        return [at];
      }
      case R_WASM_MEMORY_ADDR_LEB:
      case R_WASM_MEMORY_ADDR_SLEB:
        if (symbol.flags & SYMBOL_UNDEFINED) throw new Error(`${from} uses ${symbol.name}, which nothing defines`);
        return [at, this.segment(symbol.index), symbol.offset! + addend];
      default:
        throw new Error(`${from} has a relocation of type ${type}`);
    }
  }

  private segment(index: number): number {
    const known = this.segments.get(index);
    if (known !== undefined) return known;
    const { bytes, offset } = this.object.data[index]!;
    const pointers = this.object.relocations.get("reloc.DATA") ?? [];
    if (pointers.some((entry) => entry.offset >= offset && entry.offset < offset + bytes.length))
      throw new Error(`the data ${index} has addresses`);
    const end = bytes.findLastIndex(Boolean) + 1;
    const place = this.data.push({ size: bytes.length, alignment: 16, bytes: base64(bytes.subarray(0, end)) }) - 1;
    this.segments.set(index, place);
    return place;
  }
}
