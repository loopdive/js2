// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Pointers to functions. The IR has calls of known functions only, so a pointer is a number, and for each signature
 * there is a function that calls the one with that number. Zero is no function.
 */
import type { Signature } from "@loopdive/js2-core/frontend/addressed-module.js";
import { irTypeOf } from "@loopdive/js2-core/frontend/machine-code.js";
import type { IrFunctionBuilder } from "@loopdive/js2-core/ir/builder.js";
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import type { Address, RustProgram } from "./mir.js";
import { Numbers } from "./numbers.js";
import { keyOf, signatureOfFunction } from "./signature.js";

/** So many numbers fit into one jump table of the IR. */
const TABLE_SIZE = 128;

export class FunctionTable {
  private readonly numbers = new Map<number, number>();
  /** The functions of each signature, whose numbers follow each other. */
  private readonly groups = new Map<string, number[]>();

  constructor(program: RustProgram) {
    for (const index of addressedFunctions(program)) {
      const key = keyOf(signatureOfFunction(program.functions[index]!, program.types));
      const group = this.groups.get(key);
      if (group) group.push(index);
      else this.groups.set(key, [index]);
    }
    let next = 1;
    for (const group of this.groups.values()) for (const index of group) this.numbers.set(index, next++);
  }

  numberOf(index: number): number {
    return this.numbers.get(index)!;
  }

  functionsOf(signature: Signature): readonly number[] {
    return this.groups.get(keyOf(signature)) ?? [];
  }
}

function addressedFunctions({ start, functions, data }: RustProgram): Set<number> {
  const found = new Set(start ? [start.main] : []);
  const add = (address: Address | string): void => {
    if (typeof address === "object" && "function" in address) found.add(address.function);
  };
  for (const row of data) if ("addresses" in row) for (const [, target] of row.addresses) add(target);
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) node.forEach(visit);
    else if (typeof node === "object" && node !== null) {
      if ("constant" in node && Array.isArray(node.constant)) node.constant.forEach(add);
      else Object.values(node).forEach(visit);
    }
  };
  for (const { body } of functions) visit(body?.blocks);
  return found;
}

/** Its first parameter is the number of the function, and the others are that function's own. */
export function writeDispatcher(
  builder: IrFunctionBuilder,
  signature: Signature,
  first: number,
  callees: readonly ((passed: readonly IrValueId[]) => IrValueId | null)[],
): void {
  const numbers = new Numbers(builder);
  const { inside } = numbers;
  const callee = builder.addParam("callee", irTypeOf("i32"));
  const passed = signature.parameters.map((kind, index) => builder.addParam(`arg${index}`, irTypeOf(kind)));
  builder.openBlock();
  const discSlot = callees.length > 1 ? builder.declareSlot("callee", { kind: "i32" }) : 0;
  const call = (index: number) => (): void => builder.emitEarlyReturn(callees[index]!(passed));
  const choose = (from: number, to: number): void => {
    if (to - from === 1) {
      const isIt = numbers.binary("eq", "i32", callee, numbers.word(first + from));
      builder.emitIfStmt({ cond: isIt, then: inside(call(from)), else: [] });
    } else if (to - from <= TABLE_SIZE) {
      const all = Array.from({ length: to - from }, (_, index) => from + index);
      builder.emitSwitch({
        disc: callee,
        discSlot,
        tests: all.map((index) => first + index),
        bodies: all.map((index) => inside(call(index))),
        breakLabel: builder.freshLoopLabel(),
      });
    } else {
      const middle = from + Math.ceil((to - from) / 2 / TABLE_SIZE) * TABLE_SIZE;
      const isBelow = numbers.binary("lt_u", "i32", callee, numbers.word(first + middle));
      const [then, otherwise] = [inside(() => choose(from, middle)), inside(() => choose(middle, to))];
      builder.emitIfStmt({ cond: isBelow, then, else: otherwise });
    }
  };
  if (callees.length) choose(0, callees.length);
  builder.terminate({ kind: "unreachable" });
}
