// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381) The objects a program's globals start with, laid out at compile time into the memory image the module starts
// from. An initializer builds them with the operations a function uses, so its evaluation here and the constructors in
// `heap.ts` write the same layouts.

import type { ValType } from "../../wasm/model/instructions.js";
import { type NeutralInstr, SMALL_INTEGER } from "../../wasm/model/neutral-instructions.js";
import {
  BLOCK_HEADER,
  JS_FLOAT64_ADDEND,
  JS_STRING_WIDE,
  JS_TAG,
  jsValue,
} from "../../shared/contracts/quickjs-layout.js";
import { type DeclaredTypes, isNeverNull } from "./declared-types.js";
import type { FunctionTable } from "./function-table.js";
import { align, type FieldLayout, HEADER_COUNT, HEADER_TYPE, type Layouts } from "./record-layout.js";

/** A value in the carrier of its type: a bigint is an i64, any other a number. */
export interface Constant {
  readonly type: ValType;
  readonly value: number | bigint;
}
/** Address zero is null. The three words behind it are the block of the region of a call from the host (#8531). */
export const CALL_REGION = 4;
const FIRST_ADDRESS = 16;
/** More zeros than another segment's header has bytes. */
const SPLITTING_ZEROS = 64;

export class StaticImage {
  readonly #types: DeclaredTypes;
  readonly #layouts: Layouts;
  readonly #functions: FunctionTable;
  #view = new DataView(new ArrayBuffer(1 << 16));
  #end = FIRST_ADDRESS;
  /** What the globals so far start with, not widened to their types: an initializer may read an earlier one. */
  readonly #globals: Constant[] = [];

  constructor(types: DeclaredTypes, layouts: Layouts, functions: FunctionTable) {
    this.#types = types;
    this.#layouts = layouts;
    this.#functions = functions;
  }

  /** The first address behind the image. */
  get end(): number {
    return this.#end;
  }
  /** The bytes that are not zero, as memory is already. */
  segments(): { offset: number; bytes: Uint8Array }[] {
    const image = new Uint8Array(this.#view.buffer, 0, this.#end);
    const segments: { offset: number; bytes: Uint8Array }[] = [];
    let offset = FIRST_ADDRESS;
    let end = FIRST_ADDRESS;
    const close = (): void => {
      if (end > offset) segments.push({ offset, bytes: image.subarray(offset, end) });
    };
    for (let at = FIRST_ADDRESS; at < image.length; at++) {
      if (image[at] === 0) continue;
      if (at - end >= SPLITTING_ZEROS) {
        close();
        offset = at;
      }
      end = at + 1;
    }
    close();
    return segments;
  }

  /** What a global of `type` starts with. `sourceType` is the type its initializer gives the value. */
  global(initializer: readonly NeutralInstr[], type: ValType): Constant & { readonly sourceType: ValType } {
    const source = this.#evaluate(initializer);
    this.#globals.push(source);
    return { type, value: this.#convert(source, type), sourceType: source.type };
  }

  #evaluate(initializer: readonly NeutralInstr[]): Constant {
    const stack: Constant[] = [];
    const take = (count: number): Constant[] => stack.splice(stack.length - count, count);
    for (const instr of initializer) {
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
          stack.push(this.#globals[instr.index]!);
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

  /** Null, or zero for a number. */
  #null(type: ValType): Constant {
    return { type, value: this.#types.isValue(type) ? this.#types.encoding.nil : type.kind === "i64" ? 0n : 0 };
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
      this.#store(address, fields[index]!, this.#convert(values[index]!, field.type));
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
      this.#store(address, at, this.#convert(value, element));
    });
    return { type: { kind: "ref", typeIdx }, value: address };
  }

  #block(typeIdx: number, bytes: number): number {
    const address = this.#end + BLOCK_HEADER.size;
    this.#end = align(address + bytes, 8);
    if (this.#end > this.#view.byteLength) {
      const grown = new Uint8Array(Math.max(this.#end, this.#view.byteLength * 2));
      grown.set(new Uint8Array(this.#view.buffer));
      this.#view = new DataView(grown.buffer);
    }
    this.#store(address, HEADER_TYPE, this.#types.range(typeIdx).first);
    return address;
  }

  #store(address: number, { storage, offset }: FieldLayout, value: number | bigint): void {
    const at = address + offset;
    switch (storage) {
      case "i8":
        this.#view.setInt8(at, value as number);
        break;
      case "i16":
        this.#view.setInt16(at, value as number, true);
        break;
      case "i32":
        this.#view.setInt32(at, value as number, true);
        break;
      case "f32":
        this.#view.setFloat32(at, value as number, true);
        break;
      case "f64":
        this.#view.setFloat64(at, value as number, true);
        break;
      case "i64":
        this.#view.setBigInt64(at, value as bigint, true);
        break;
      case "string-length":
        this.#view.setInt32(at, (value as number) | JS_STRING_WIDE, true);
        break;
      case "string-start":
        this.#view.setInt32(at, (value as number) << 1, true);
        break;
    }
  }
}

function doubleBits(value: number): bigint {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  return view.getBigInt64(0);
}
