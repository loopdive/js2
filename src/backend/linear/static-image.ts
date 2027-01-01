// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381) The objects a program's globals start with, laid out at compile time into the memory image the module starts
// from. An initializer builds them with the operations a function uses, so its evaluation here and the constructors in
// `heap.ts` write the same layouts.

import type { Instr, ValType } from "../../wasm/model/instructions.js";
import type { Constant } from "../../wasm/model/constants.js";
import type { GlobalDef } from "../../wasm/model/module-records.js";
import { type NeutralInstr, SMALL_INTEGER } from "../../wasm/model/neutral-instructions.js";
import {
  BLOCK_HEADER,
  JS_FLOAT64_ADDEND,
  JS_STRING_WIDE,
  JS_TAG,
  jsValue,
} from "../../shared/contracts/quickjs-layout.js";
import { type DeclaredTypes, isNeverNull } from "./declared-types.js";
import { FIRST_ADDRESS } from "../../shared/contracts/linear-memory-layout.js";
import { i32, i64 } from "./emit.js";
import type { FunctionTable } from "./function-table.js";
import { withRoom } from "./memory-image.js";
import { imageInputs, ImageWord, nonZeroSegments } from "../../wasm/physical/image-inputs.js";
import { align, type FieldLayout, HEADER_COUNT, HEADER_TYPE, type Layouts } from "./record-layout.js";

/** Address zero is null. The three words behind it are the block of the region of a call from the host (#8531). */
export const CALL_REGION = 4;
/** The bytes of a region's block. */
export const REGION_SIZE = 12;

export class StaticImage {
  readonly #types: DeclaredTypes;
  readonly #layouts: Layouts;
  readonly #functions: FunctionTable;
  #view = new DataView(new ArrayBuffer(1 << 16));
  /** The first address of the image. */
  readonly start: number;
  #end: number;
  #textEnd: number;
  #texts = 0;
  readonly #textTypes = new Set<number>();

  /** `reserved`: the first address behind the memory the program shares with its host (#8920). */
  constructor(types: DeclaredTypes, layouts: Layouts, functions: FunctionTable, reserved = FIRST_ADDRESS) {
    this.start = this.#end = this.#textEnd = reserved;
    this.#types = types;
    this.#layouts = layouts;
    this.#functions = functions;
  }

  /** The first address behind the image. */
  get end(): number {
    return this.#end;
  }
  /** The memory from its first address to the end of the image. */
  get bytes(): Uint8Array {
    return new Uint8Array(this.#view.buffer, 0, this.#end);
  }
  /** The first block after the initial strings and raw data. Small images keep the single scan. */
  get textEnd(): number {
    return this.#texts >= 1024 ? this.#textEnd : this.start;
  }
  /** Only the affected literal types decide which library writes need the helper. */
  textAnswers(): number[] {
    return this.textEnd === this.start ? [] : [...this.#textTypes].sort((a, b) => a - b);
  }
  mayWriteText(type: number): boolean {
    if (this.textEnd === this.start) return false;
    const { first, last } = this.#types.range(type);
    for (const number of this.#textTypes) if (first <= number && number <= last) return true;
    return false;
  }
  /** The bytes that are not zero, as memory is already. */
  segments(): { offset: number; bytes: Uint8Array }[] {
    const image = this.bytes;
    const segments = nonZeroSegments(image, this.start);
    imageInputs?.finish(this, image, this.start, segments);
    return segments;
  }

  /**
   * What the globals start with, and the type that its initializer gives each value. What the code of a library names, its
   * first `ofLibrary` as far as they never change, has the same place in all programs. What reads a later one is last.
   */
  globals(definitions: readonly Omit<GlobalDef<NeutralInstr>, "name">[], ofLibrary: number) {
    const readsLater = (index: number): boolean =>
      definitions[index]!.init.some((instr) => instr.op === "global.get" && instr.index >= index);
    const turnOf = (index: number): number =>
      index < ofLibrary && !definitions[index]!.mutable ? 0 : readsLater(index) ? 2 : 1;
    const turns = new Map(definitions.map((_, index) => [index, turnOf(index)]));
    /** Not widened to the types of the globals. */
    const sources: Constant[] = [];
    for (const [index] of [...turns].sort(([, a], [, b]) => a - b))
      sources[index] = this.#evaluate(definitions[index]!.init, sources);
    return definitions.map(({ type }, index) => {
      const source = sources[index]!;
      return { type, value: this.#convert(source, type), sourceType: source.type };
    });
  }

  #evaluate(initializer: readonly NeutralInstr[], sources: readonly Constant[]): Constant {
    const stack: Constant[] = [];
    const take = (count: number): Constant[] => stack.splice(stack.length - count, count);
    for (const instr of initializer) {
      if (imageInputs && instr.op === "i32.const") {
        const index = imageInputs.indices.get(instr);
        if (index !== undefined) {
          stack.push(new ImageWord(instr, index));
          continue;
        }
      }
      switch (instr.op) {
        case "i32.const":
        case "i64.const":
        case "f32.const":
        case "f64.const":
          stack.push({
            type: { kind: instr.op.slice(0, 3) as "i32" | "i64" | "f32" | "f64" },
            value: instr.value,
          });
          break;
        case "global.get":
          stack.push(sources[instr.index]!);
          break;
        case "object.null":
          stack.push(
            this.#null(instr.type === undefined ? { kind: "anyref" } : { kind: "ref_null", typeIdx: instr.type }),
          );
          break;
        case "value.null":
          stack.push(this.#null({ kind: "externref" }));
          break;
        case "function.null":
          stack.push(this.#null({ kind: "funcref" }));
          break;
        case "function.value": {
          const { slot, type: typeIdx } = this.#functions.value(instr.function);
          stack.push({ type: { kind: "ref", typeIdx }, value: slot });
          break;
        }
        case "value.to_object":
        case "value.from_object":
          break;
        case "integer.box":
          stack.push({
            type: { kind: "ref", typeIdx: SMALL_INTEGER },
            value: this.#types.encoding.integer.constant(take(1)[0]!.value as number),
          });
          break;
        case "record.new":
          stack.push(this.#record(instr.type, take(this.#types.record(instr.type).fields.length)));
          break;
        case "sequence.new": {
          const [value, length] = take(2);
          stack.push(this.#sequence(instr.type, Array(length!.value as number).fill(value)));
          break;
        }
        case "sequence.new_default": {
          const zero = this.#null(this.#types.defaultElement(instr.type));
          stack.push(this.#sequence(instr.type, Array(take(1)[0]!.value as number).fill(zero)));
          break;
        }
        case "sequence.new_fixed":
          stack.push(this.#sequence(instr.type, take(instr.length)));
          break;
        default:
          throw new Error(`linear backend: ${instr.op} in a constant initializer`);
      }
    }
    return stack.pop()!;
  }

  #null(type: ValType): Constant {
    return { type, value: this.#types.zero(type) };
  }

  #convert({ type: from, value }: Constant, type: ValType): number | bigint {
    if (isNeverNull(type) && !isNeverNull(from))
      throw new Error(`linear backend: a constant that may be null is used as ${JSON.stringify(type)}`);
    if (!this.#types.isValue(type) || this.#types.isValue(from)) return value;
    if (value === 0) return this.#types.encoding.nil;
    // A constant has the type of the instruction that made it, never a supertype.
    return jsValue(this.#types.tags((from as { typeIdx: number }).typeIdx).first, value as number);
  }

  #record(typeIdx: number, values: readonly Constant[]): Constant {
    const primitive = this.#types.primitive(typeIdx);
    if (primitive) {
      const field = values[0]!.value as number;
      const value = primitive === "number" ? doubleBits(field) - JS_FLOAT64_ADDEND : jsValue(JS_TAG.BOOL, field);
      return { type: { kind: "ref", typeIdx }, value: BigInt.asIntN(64, value) };
    }
    const { size, words, fields } = this.#layouts.record(typeIdx);
    const address = this.#block(typeIdx, size);
    this.#store(address, HEADER_COUNT, 1);
    for (const { offset, value } of words) this.#store(address, { offset, storage: "i32" }, value);
    this.#types.record(typeIdx).fields.forEach((field, index) => {
      this.#field(address, fields[index]!, values[index]!, field.type);
    });
    return { type: { kind: "ref", typeIdx }, value: address };
  }

  #sequence(typeIdx: number, values: readonly Constant[]): Constant {
    const { elements, elementSize, length } = this.#layouts.sequence(typeIdx);
    const { element } = this.#types.sequence(typeIdx);
    const address = this.#block(typeIdx, elements.offset + values.length * elementSize);
    this.#store(address, HEADER_COUNT, 1);
    this.#store(address, length, values.length);
    values.forEach((value, index) => {
      const at = { ...elements, offset: elements.offset + index * elementSize };
      this.#field(address, at, value, element);
    });
    return { type: { kind: "ref", typeIdx }, value: address };
  }

  #field(address: number, field: FieldLayout, value: Constant, type: ValType) {
    if (imageInputs && value instanceof ImageWord && ["i32", "i16", "i8"].includes(type.kind)) {
      const width = field.storage === "i32" ? 4 : field.storage === "i16" ? 2 : field.storage === "i8" ? 1 : 0;
      if (width) return this.#store(address, field, imageInputs.write(this, address + field.offset, width, value));
    }
    this.#store(address, field, this.#convert(value, type));
  }

  /** Literal data contains no references. A flat string can gain references through its memo fields. */
  #extendText(type: number, number: number): void {
    const layout = this.#types.definition(type);
    if (layout.kind === "array") {
      if (!this.#types.isReference(layout.element)) this.#textEnd = this.#end;
      return;
    }
    for (let at: number | undefined = type; at !== undefined; at = this.#types.parent(at)) {
      const role = this.#types.role(at);
      if (role === undefined) continue;
      if (role !== "flat-string") return;
      this.#textEnd = this.#end;
      this.#texts++;
      this.#textTypes.add(number);
      return;
    }
  }

  #block(typeIdx: number, bytes: number): number {
    const number = this.#types.range(typeIdx).first;
    const block = this.#end;
    const address = block + BLOCK_HEADER.size;
    this.#end = align(address + bytes, 8);
    if (block === this.#textEnd) this.#extendText(typeIdx, number);
    this.#view = withRoom(this.#view, this.#end);
    this.#store(address, HEADER_TYPE, number);
    return address;
  }

  #store(address: number, { storage, offset }: FieldLayout, value: number | bigint): void {
    STORE[storage](this.#view, address + offset, value);
  }
}

const STORE: Record<FieldLayout["storage"], (view: DataView, at: number, value: number | bigint) => void> = {
  identity: (view, at, value) => {
    if (value < 0 || value > 0xffffffff) throw new Error("linear backend: invalid static identity");
    view.setUint32(at, Number(value), true);
  },
  i8: (view, at, value) => view.setInt8(at, Number(value)),
  i16: (view, at, value) => view.setInt16(at, Number(value), true),
  i32: (view, at, value) => view.setInt32(at, Number(value), true),
  f32: (view, at, value) => view.setFloat32(at, Number(value), true),
  f64: (view, at, value) => view.setFloat64(at, Number(value), true),
  i64: (view, at, value) => view.setBigInt64(at, BigInt(value), true),
  "string-length": (view, at, value) => view.setInt32(at, Number(value) | JS_STRING_WIDE, true),
  "string-start": (view, at, value) => view.setInt32(at, Number(value) << 1, true),
};

function doubleBits(value: number): bigint {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  return view.getBigInt64(0);
}
