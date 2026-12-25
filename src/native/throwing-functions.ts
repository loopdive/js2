// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Which functions an exception can leave. Calls of all others need no test behind them.

import { CodeReader } from "./code-reader.js";
import type { DecodedFunction, NativeModule } from "./decode-module.js";
import { blockType, catchClause, skipImmediates } from "./immediates.js";

interface Escapes {
  readonly throws: boolean;
  readonly callees: readonly number[];
  /** Types of the functions called through a table or a reference. */
  readonly types: readonly number[];
}

export function throwingFunctions(module: NativeModule): ReadonlySet<number> {
  const keys = module.types.map((type) => JSON.stringify(type));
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
    const { throws, callees, types } = escapes(module, fn);
    if (throws) pending.push(imported + i);
    for (const callee of callees) note(callee, imported + i);
    for (const type of types) note(keys[type]!, imported + i);
  });
  for (let index = pending.pop(); index !== undefined; index = pending.pop()) {
    if (throwing.has(index)) continue;
    throwing.add(index);
    // Any function counts as one that a reference can name.
    pending.push(...(callers.get(index) ?? []), ...(callers.get(keys[module.functionTypes[index]!]!) ?? []));
  }
  return throwing;
}

function escapes(module: NativeModule, fn: DecodedFunction): Escapes {
  const code = new CodeReader(module.bytes, fn.start);
  const callees = new Set<number>();
  const types = new Set<number>();
  let throws = false;
  /** For every open block, whether it or one around it catches everything. */
  const caught = [false];
  while (caught.length) {
    const op = code.byte();
    const inside = caught.at(-1)!;
    switch (op) {
      case 0x02:
      case 0x03:
      case 0x04:
        caught.push(inside);
        break;
      case 0x1f: {
        blockType(code, module.types);
        let all = inside;
        code.repeat(() => {
          if (catchClause(code).tag === undefined) all = true;
        });
        caught.push(all);
        continue;
      }
      case 0x0b:
        caught.pop();
        continue;
      case 0x08:
      case 0x0a:
        throws ||= !inside;
        break;
      case 0x10:
      case 0x12: {
        // A tail call leaves the handlers around it.
        const callee = code.u32();
        if (!inside || op === 0x12) callees.add(callee);
        continue;
      }
      case 0x11:
      case 0x13:
      case 0x14:
      case 0x15: {
        const type = code.u32();
        if (op < 0x14) code.u32();
        if (!inside || op === 0x13 || op === 0x15) types.add(type);
        continue;
      }
    }
    skipImmediates(code, op);
  }
  return { throws, callees: [...callees], types: [...types] };
}
