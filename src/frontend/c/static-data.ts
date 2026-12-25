// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The part of the memory that a program starts with: its strings and its variables outside of functions. */
import { type DataSegment, STACK_SIZE } from "../addressed-module.js";
import { constantOf, convertedConstant } from "./constants.js";
import { refuse } from "./diagnostics.js";
import { type InitializerPart, initializerOf } from "./initializers.js";
import { type PlacedVariable, staticAddress, type StaticPlaces } from "./static-addresses.js";
import type { Variable } from "./syntax.js";
import { alignedTo } from "../machine-code.js";
import { alignmentOf, describe, isArithmetic, sizeOf } from "./types.js";

export class StaticData {
  private readonly segments: DataSegment[] = [];
  private readonly texts = new Map<string, number>();
  private end = STACK_SIZE;

  get size(): number {
    return this.end;
  }

  /** What is not zero at the start. */
  get contents(): readonly DataSegment[] {
    return this.segments.filter(({ bytes }) => bytes.some(Boolean));
  }

  /** The address of a string. Equal strings share it. */
  text(bytes: Uint8Array): number {
    const key = bytes.join();
    let address = this.texts.get(key);
    if (address === undefined) {
      address = this.reserve(bytes.length, 1);
      this.segments.push({ offset: address, bytes });
      this.texts.set(key, address);
    }
    return address;
  }

  reserve(size: number, alignment: number): number {
    const address = alignedTo(alignment, this.end);
    this.end = address + size;
    return address;
  }

  /** What a reserved place holds at the start. */
  fillWith(offset: number, bytes: Uint8Array): void {
    this.segments.push({ offset, bytes });
  }

  /** `placed` hears the address before the initializer is read, which can name the variable. */
  variable(
    { type: declared, initializer, position, name }: Variable,
    find: StaticPlaces["variable"],
    placed: (variable: PlacedVariable) => void,
  ): void {
    const { type, parts } = initializer ? initializerOf(declared, initializer) : { type: declared, parts: [] };
    const size = sizeOf(type);
    if (size === undefined) refuse(`the size of ${name} is not known`, { position });
    const address = this.reserve(size, alignmentOf(type));
    placed({ type, address });
    const bytes = new Uint8Array(size);
    for (const part of parts) this.fill(new DataView(bytes.buffer), part, find);
    this.segments.push({ offset: address, bytes });
  }

  private fill(to: DataView, { offset, type, value }: InitializerPart, find: StaticPlaces["variable"]): void {
    if (type.kind === "array" && value.kind === "text") {
      const length = Math.min(value.bytes.length, sizeOf(type)!);
      new Uint8Array(to.buffer, offset, length).set(value.bytes.subarray(0, length));
      return;
    }
    if (type.kind === "pointer") {
      const address = staticAddress(value, { variable: find, text: (bytes) => this.text(bytes) });
      if (!address) refuse("this address is not known before the program starts", value);
      to.setUint32(offset, address.address, true);
      return;
    }
    const constant = constantOf(value);
    if (!constant || !isArithmetic(type)) refuse(`the start value of a ${describe(type)} has to be a constant`, value);
    const number = convertedConstant(constant, type).value;
    if (type.kind === "floating") {
      if (type.size === 4) to.setFloat32(offset, Number(number), true);
      else to.setFloat64(offset, Number(number), true);
    } else {
      const low = BigInt.asUintN(64, BigInt(number));
      for (let byte = 0; byte < type.size; byte++)
        to.setUint8(offset + byte, Number((low >> BigInt(8 * byte)) & 0xffn));
    }
  }
}
