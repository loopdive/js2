// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Linear memory's collector rewrites thousands of global roots in sequence.
// Keep the order, including repeated globals and writes by the called function.
// Only the addresses are constant. Load each value at its turn.
import { OP } from "../emit/opcodes.js";
import { CodeReader } from "./code-reader.js";
import type { ModuleNames } from "./function-to-llvm.js";
import type { LlvmFunction, LlvmVariable } from "./llvm-definitions.js";

const MIN_UPDATES = 16;

export class GlobalWalks {
  readonly functions: LlvmFunction[] = [];
  readonly tables: LlvmVariable[] = [];

  /** Called after global.get and its index. Only consume code on success. */
  read(names: ModuleNames, caller: number, code: CodeReader, first: number): string | undefined {
    // The first get is consumed. The remaining call and set need at least four bytes.
    if (code.peek() !== OP.call || code.remaining < 4 + 6 * (MIN_UPDATES - 1)) return;
    const { module } = names;
    const { mutable, type } = module.globals[first]!;
    if (!mutable || (type !== "i32" && type !== "i64")) return;
    const scan = new CodeReader(code.data, code.pos + 1);
    const target = scan.u32();
    if (scan.byte() !== OP.global_set || scan.u32() !== first) return;
    const signature = module.functionTypes[target]!;
    const { params, results } = module.types[signature]!;
    if (
      params.length !== 1 ||
      params[0] !== type ||
      results.length !== 1 ||
      results[0] !== type ||
      names.mayThrow(target)
    )
      return;
    const indices = [first];
    let end = scan.pos;
    while (scan.peek() === OP.global_get) {
      scan.byte();
      const index = scan.u32();
      const next = module.globals[index]!;
      if (
        !next.mutable ||
        next.type !== type ||
        scan.byte() !== OP.call ||
        scan.u32() !== target ||
        scan.byte() !== OP.global_set ||
        scan.u32() !== index
      )
        break;
      end = scan.pos;
      indices.push(index);
    }
    if (indices.length < MIN_UPDATES) return;
    code.pos = end;
    const call = names.convention(signature) + " " + type + " " + names.functionName(target);
    return this.emit(
      indices.map((i) => names.globals.usedBy(caller, i)),
      type,
      call,
    );
  }

  private emit(addresses: string[], type: "i32" | "i64", call: string): string {
    const n = addresses.length;
    const name = "@walk." + this.functions.length;
    this.tables.push({
      name: name + ".list",
      kind: "constant",
      type: "[" + n + " x ptr]",
      value: "[" + addresses.map((address) => "ptr " + address).join(", ") + "]",
    });
    this.functions.push({
      head: "fastcc void " + name + "()",
      body: `entry:
  br label %walk
walk:
  %i = phi i64 [0, %entry], [%next, %walk]
  %loc = getelementptr inbounds ptr, ptr ${name}.list, i64 %i
  %ptr = load ptr, ptr %loc
  %old = load ${type}, ptr %ptr
  %new = call ${call}(${type} %old)
  store ${type} %new, ptr %ptr
  %next = add nuw i64 %i, 1
  %more = icmp ult i64 %next, ${n}
  br i1 %more, label %walk, label %end
end:
  ret void`,
    });
    return "call fastcc void " + name + "()";
  }
}
