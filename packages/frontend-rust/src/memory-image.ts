// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the memory holds when the program starts: the stack, and behind it the constants and variables. */
import { type DataSegment, STACK_ALIGNMENT, STACK_SIZE } from "@loopdive/js2-core/frontend/addressed-module.js";
import { RustCompileError } from "./diagnostics.js";
import { alignedTo } from "@loopdive/js2-core/frontend/machine-code.js";
import type { Address, Data } from "./mir.js";

export class MemoryImage {
  private readonly starts: number[] = [];
  readonly size: number;

  /** `numberOf`: of the function with that index in the program. */
  constructor(
    private readonly data: readonly Data[],
    private readonly numberOf: (index: number) => number,
  ) {
    let end = STACK_SIZE;
    for (const row of data) {
      if ("extern" in row) throw new RustCompileError(`the variable ${row.extern} is outside of the program`);
      const start = alignedTo(row.align, end);
      this.starts.push(start);
      end = start + row.bytes.length / 2;
    }
    this.size = alignedTo(STACK_ALIGNMENT, end);
  }

  address(target: Address): number {
    return "function" in target ? this.numberOf(target.function) : this.starts[target.data]! + target.offset;
  }

  /** One segment, without the zeros at its end. */
  get segments(): readonly DataSegment[] {
    const all = new Uint8Array(this.size - STACK_SIZE);
    const view = new DataView(all.buffer);
    this.data.forEach((row, index) => {
      if ("extern" in row) return;
      const start = this.starts[index]! - STACK_SIZE;
      all.set(Buffer.from(row.bytes, "hex"), start);
      for (const [at, target] of row.addresses) view.setUint32(start + at, this.address(target), true);
    });
    let { length } = all;
    while (length && !all[length - 1]) length--;
    return length ? [{ offset: STACK_SIZE, bytes: all.subarray(0, length) }] : [];
  }
}
