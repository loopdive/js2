// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { hasRareArm, withoutScans } from "./neutral-to-gc.js";
import type { PackedCode, PackedStorage } from "./packed-code.js";

/** Whether `body` can hold what `withoutScans` rewrites. Few functions do. */
function mayChange(code: PackedCode, body: number): boolean {
  let found = false;
  code.walk(body, (row) => {
    const instr = code.kept(row)?.instr;
    found ||= instr?.op === "sequence.scan" || hasRareArm(instr);
  });
  return found;
}

/**
 * (#9986) `module`, whose code this changes, as WasmGC has it: functions of GC instructions, with scans and rare arms
 * written out. The encoder knows the GC form of what the other constants hold.
 */
export function toGcModule<M extends PackedStorage>(module: M): M {
  const { code } = module;
  const functions = module.functions.map((fn) =>
    mayChange(code, fn.list) ? { ...fn, list: code.pack(withoutScans(code.unpack(fn.list, new Map()))) } : fn,
  );
  code.keepOnly(functions.map(({ list }) => list));
  code.toGcForm();
  return { ...module, functions };
}
