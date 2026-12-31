// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Once calls have been folded or copied, many functions are just ABI slots. A module
// can also be down to initializing globals nobody reads. Keep the slots and every observable
// startup effect. Only private, unread scalar stores can disappear.

import type { IrBindingId, IrUnitId } from "../../shared/contracts/ir-identity.js";
import { constantStoreBody } from "../analysis/adjacent-stores.js";
import { irGlobalBindingKey } from "../core/global-binding-keys.js";
import type { PreparedComponentAbiEntry } from "../program/abi-lookup.js";
import { preparedIrTypeKeys } from "../program/abi-signatures.js";
import { functionContents } from "../analysis/function-contents.js";
import { irModuleGlobalBindingId, parseIrModuleGlobalBindingId } from "../core/module-binding-ids.js";
import type { IrFunction } from "../core/nodes.js";
import { singleScalarBlock } from "../program/dynamic-carrier-types.js";

/** Only already cleaned bodies with no calls, local computations, or values flowing out through a return. */
export function fixedBody(fn: IrFunction) {
  const block = singleScalarBlock(fn);
  if (!block || fn.exported || fn.properTail || fn.realmOfParameter !== undefined || "asyncRuntime" in fn) return false;
  const { instrs, terminator } = block;
  if (terminator.kind === "unreachable") return !instrs.length;
  return (
    terminator.kind === "return" &&
    !terminator.values.length &&
    !fn.params.length &&
    !fn.resultTypes.length &&
    instrs.every(
      (i) =>
        i.alloc === undefined &&
        ((i.kind === "const" && (i.value.kind === "f64" || i.value.kind === "i32")) ||
          (i.kind === "global.set" && i.target.binding.kind === "source")),
    )
  );
}

/** A read can be in a nested arm, or in a function whose own calls are not known. A TDZ flag
 * also participates in the range of its corresponding value (numberPlaces). */
function dependencies(functions: readonly IrFunction[]) {
  const called = new Set<IrUnitId>();
  const read = new Set<IrBindingId>();
  for (const fn of functions) {
    const contents = functionContents(fn);
    for (const { ref } of contents.callables) if (ref.binding.kind === "unit") called.add(ref.binding.unitId);
    for (const { target } of contents.ofKind("global.get")) read.add(target.binding.bindingId);
    for (const { storage } of contents.ofKind("string.const")) if (storage) read.add(storage.binding.bindingId);
  }
  return (fn: IrFunction) => {
    if (called.has(fn.unitId)) return true;
    if (!read.size) return false;
    return functionContents(fn)
      .ofKind("global.set")
      .some(({ target }) => {
        const id = target.binding.bindingId;
        if (read.has(id)) return true;
        const flag = parseIrModuleGlobalBindingId(id);
        return flag?.role === "module-tdz" && read.has(irModuleGlobalBindingId(flag.sourceId, flag.declarationOrdinal));
      });
  };
}

/** The dependency scan already excludes reads, even from nested arms and async plans.
 * Keep every initialization in a body unless its complete set of writes is private,
 * correctly typed and owned by this unit. Check the original body before dropping it. */
function privateInitializers(entries: readonly PreparedComponentAbiEntry[]) {
  const local = new Map<IrBindingId, PreparedComponentAbiEntry>();
  for (const entry of entries) {
    const { intent } = entry;
    if (
      entry.slotPolicy === "required" &&
      intent.kind === "global" &&
      intent.origin === "source" &&
      intent.mutable &&
      !intent.capability
    )
      local.set(entry.id, entry);
  }
  for (const { aliasOf, intent } of entries) {
    if (aliasOf) local.delete(aliasOf);
    if (intent.kind === "export") local.delete(intent.targetId);
  }
  const key = preparedIrTypeKeys();
  return (fn: IrFunction): IrFunction => {
    const body = constantStoreBody(fn);
    if (!body?.length) return fn;
    for (let i = 0; i < body.length; i += 2) {
      const value = body[i]!;
      const store = body[i + 1]!;
      if (store.kind !== "global.set" || !value.resultType || store.site !== undefined || value.site !== undefined)
        return fn;
      const { binding } = store.target;
      const entry = local.get(binding.bindingId);
      if (
        entry?.intent.kind !== "global" ||
        entry.intent.unitId !== fn.unitId ||
        entry.intent.valueType !== key(value.resultType) ||
        entry.structuralReferenceKey !== irGlobalBindingKey(binding)
      )
        return fn;
    }
    return { ...fn, blocks: [{ ...fn.blocks[0]!, instrs: [] }], valueCount: 0 };
  };
}

/** The remaining passes replace functions in order and append specializations. Loop division,
 * which can insert functions between originals, runs with the complete list. */
export function optimizeRemainingBodies(
  functions: IrFunction[],
  cleaned: WeakSet<IrFunction>,
  verify: (fn: IrFunction) => IrFunction,
  optimize: (work: IrFunction[]) => void,
  entries?: readonly PreparedComponentAbiEntry[],
): void {
  const candidate = (fn: IrFunction) => cleaned.has(fn) && fixedBody(fn);
  if (!functions.some(candidate)) {
    optimize(functions);
    return;
  }
  const needed = dependencies(functions);
  let omit: ReturnType<typeof privateInitializers> | undefined;
  const finish = (fn: IrFunction) => {
    const checked = verify(fn);
    if (!entries || !checked.blocks[0]!.instrs.length) return checked;
    omit ??= privateInitializers(entries);
    return omit(checked);
  };
  // Compact in place so the old versions of the active functions can still be collected.
  const fixed = new Map<number, IrFunction>();
  const active: IrUnitId[] = [];
  functions.forEach((fn, index) => {
    if (candidate(fn) && !needed(fn)) fixed.set(index, finish(fn));
    else {
      functions[active.length] = fn;
      active.push(fn.unitId);
    }
  });
  functions.length = active.length;
  optimize(functions);
  if (!fixed.size) return;
  // Move appended functions first, then merge the two groups in their original order.
  for (let at = functions.length - 1; at >= active.length; at--) functions[at + fixed.size] = functions[at]!;
  let next = active.length;
  for (let at = next + fixed.size - 1; at >= 0; at--) {
    const kept = fixed.get(at);
    if (kept) functions[at] = kept;
    else {
      next--;
      if (functions[next]?.unitId !== active[next]) throw new Error("remaining passes changed the order of IR units");
      functions[at] = functions[next]!;
    }
  }
}
