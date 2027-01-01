// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Which functions an exception can leave. Calls of all others need no test behind them.

import type { LoopReaders } from "./loop-readers.js";
import { OP } from "../emit/opcodes.js";
import { CodeReader } from "./code-reader.js";
import type { DecodedFunction, NativeModule } from "./decode-module.js";
import { blockType, catchClause, walk } from "./immediates.js";

/** (#10862) What is known of functions that another module has for this one. */
export interface LinkedCode {
  /** Whether an exception can leave the function at `place` behind the imports, if only the other module has its code. */
  throws(place: number): boolean;
}

interface Escapes {
  readonly throws: boolean;
  readonly callees: readonly number[];
  /** Types of the functions called through a table or a reference. */
  readonly types: readonly number[];
}

/** Read the instructions once for escaping exceptions, tail call conventions and numeric loop calls. */
export function analyzeFunctions(
  module: NativeModule,
  signatures: readonly number[],
  readers?: LoopReaders,
  linked?: LinkedCode,
) {
  const changing = new Set<number>();
  const keys = module.types.map(({ key }) => key);
  const imported = module.imports.length;
  const throwing = new Set<number>();
  // Who throws when this one does: functions by index, signatures by their key.
  const callers = new Map<number | string, number[]>();
  const note = (callee: number | string, caller: number): void => {
    const list = callers.get(callee);
    if (list) list.push(caller);
    else callers.set(callee, [caller]);
  };
  const pending: number[] = [];
  module.functions.forEach((fn, i) => {
    const caller = signatures[fn.type]!;
    const tail = (type: number) => {
      const callee = signatures[type]!;
      if (caller !== callee) changing.add(caller).add(callee);
    };
    const { throws, callees, types } = escapes(module, fn, tail, imported + i, readers);
    // What a call through a table reaches in the other module is not seen here.
    if (throws || linked?.throws(i) || (linked && types.length)) pending.push(imported + i);
    for (const callee of callees) note(callee, imported + i);
    for (const type of types) note(keys[type]!, imported + i);
  });
  for (let index = pending.pop(); index !== undefined; index = pending.pop()) {
    if (throwing.has(index)) continue;
    throwing.add(index);
    // Any function counts as one that a reference can name.
    pending.push(...(callers.get(index) ?? []), ...(callers.get(keys[module.functionTypes[index]!]!) ?? []));
  }
  return { throwing, changing, inlineSites: readers?.inlineSites() };
}

function escapes(
  module: NativeModule,
  fn: DecodedFunction,
  tail: (type: number) => void,
  index: number,
  readers?: LoopReaders,
): Escapes {
  const code = new CodeReader(module.bytes, fn.start);
  const callees = new Set<number>();
  const types = new Set<number>();
  let throws = false;
  let loop = 0;
  const reader = readers?.reader(index);
  /** For every open block, whether it or one around it catches everything. */
  const caught = [false];
  walk(code, (op) => {
    const inside = caught.at(-1)!;
    reader?.observe(op);
    switch (op) {
      case OP.block:
      case OP.loop:
      case OP.if:
        caught.push(inside);
        if (op === OP.loop && loop === 0) loop = caught.length;
        break;
      case OP.try_table: {
        blockType(code, module.types);
        let all = inside;
        code.repeat(() => {
          if (catchClause(code).tag === undefined) all = true;
        });
        caught.push(all);
        return true;
      }
      case OP.end:
        if (caught.length === loop) loop = 0;
        caught.pop();
        break;
      case OP.throw:
      case OP.throw_ref:
        throws ||= !inside;
        break;
      case OP.call:
      case OP.return_call: {
        // A tail call leaves the handlers around it.
        const callee = code.u32();
        if (op === OP.return_call) tail(module.functionTypes[callee]!);
        else if (reader || loop) readers?.call(reader, callee, code.pos, loop !== 0);
        if (!inside || op === OP.return_call) callees.add(callee);
        return true;
      }
      case OP.call_indirect:
      case OP.return_call_indirect:
      case OP.call_ref:
      case OP.return_call_ref: {
        const type = code.u32();
        if (op === OP.call_indirect || op === OP.return_call_indirect) code.u32();
        const leaves = op === OP.return_call_indirect || op === OP.return_call_ref;
        if (leaves) tail(type);
        if (!inside || leaves) types.add(type);
        return true;
      }
    }
    return false;
  });
  if (reader) reader.bytes = code.pos - fn.start;
  return { throws, callees: [...callees], types: [...types] };
}
