// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { i32Const as bit, localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import {
  openingBlock,
  type Packed,
  type PackedCode,
  type PackedFunction,
  withLocals,
  withReplacedRows,
} from "../../../wasm/physical/packed-code.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex, rowCallMatcher } from "../../../wasm/physical/validate-module.js";
import { guardedBridge, type passReceiverArguments } from "./receiver-arguments.js";

type Direct = NonNullable<ReturnType<typeof passReceiverArguments>>["direct"];
type Block = Extract<NeutralInstr, { op: "block" }>;
const I32 = { kind: "i32" } as const;
const local = (op: NeutralInstr | undefined, index: number) => op?.op === "local.get" && op.index === index;

/** Whether the code from `row` to `end` begins with a branch by the value of the local `key`. */
function switchesOn(code: PackedCode, row: number, end: number, key: number): boolean {
  while (row < end && code.is(row, "block") && (code.part(row) as Block).blockType.kind === "empty") {
    const [inner] = code.nestedIn(row) as Iterable<number>;
    [row, end] = [code.start(inner!), code.end(inner!)];
  }
  const [read, at, minus] = [row, row + 1, row + 2];
  if (at >= end || !code.is(read, "local.get", key)) return false;
  const branch = code.part(minus + 1 < end && code.is(at, "i32.const") && code.is(minus, "i32.sub") ? minus + 1 : at);
  return branch?.op === "br_table" && branch.targets.length >= 4;
}

/**
 * What turns the f64 on the stack into the key of a `switch` over integers: `miss`, which no case has, for any other. The
 * code, from `row` to `last`, leaves the f64 in the local `number` and its integer in `integer`, and the program may read
 * both later.
 */
export function switchKey(code: PackedCode, row: number, end: number) {
  const [keep, read, trunc, save] = [row, row + 1, row + 2, row + 3];
  if (save >= end || !code.is(keep, "local.set") || !code.is(trunc, "i32.trunc_sat_f64_s")) return;
  const [number, integer] = [code.word(keep, 0), code.word(save, 0)];
  const reloads = code.is(save, "local.set");
  if (!code.is(read, "local.get", number) || (!reloads && !code.is(save, "local.tee"))) return;
  const test = save + (reloads ? 2 : 1);
  const last = test + 5;
  if (last >= end || (reloads && !code.is(test - 1, "local.get", integer)) || !code.is(test, "i32.const")) return;
  if (!code.is(test + 1, "local.get", number) || !code.is(test + 2, "local.get", integer)) return;
  if (!code.is(test + 3, "f64.convert_i32_s") || !code.is(test + 4, "f64.eq") || !code.is(last, "select")) return;
  return { number, integer, miss: code.word(test, 0), last };
}

/** Authenticate the entire Number-only selector. The body must not observe its temporary Locals. */
function switchEntry(code: PackedCode, fn: PackedFunction, sig: FuncTypeDef, isProjection: (row: number) => boolean) {
  const rows = code.rowsOf(fn.list);
  if (rows.length < 10 || fn.exported) return;
  const [arg, save, miss, key, read, , payload, check, loadKey, copyKey] = rows
    .slice(0, 10)
    .map((row) => code.shallow(row) as NeutralInstr);
  if (
    arg?.op !== "local.get" ||
    sig.params[arg.index]?.kind !== "anyref" ||
    save?.op !== "local.set" ||
    miss?.op !== "i32.const" ||
    key?.op !== "local.set" ||
    !local(read, save.index) ||
    !isProjection(rows[5]!) ||
    payload?.op !== "local.set" ||
    check?.op !== "if" ||
    check.blockType.kind !== "empty" ||
    !local(loadKey, key.index) ||
    copyKey?.op !== "local.set" ||
    !switchesOn(code, code.start(fn.list) + 10, code.end(fn.list), copyKey.index)
  )
    return;
  const [then, ...others] = Array.from(code.nestedIn(rows[7]!));
  const [from, end] = [code.start(then!), code.end(then!)];
  const found = switchKey(code, from + 1, end);
  if (found?.miss !== miss.value || !code.is(from, "local.get", payload.index)) return;
  if (found.last !== end - 2 || !code.is(end - 1, "local.set", key.index)) return;
  if (!others.every((list) => code.isEmpty(list))) return;
  const { number, integer } = found;

  const prefix = rows.slice(0, 8);
  const suffix = rows.slice(8);
  const scratch = new Set([save.index, payload.index, number, integer]);
  const count = sig.params.length;
  const kinds = [
    [save.index, "anyref"],
    [payload.index, "f64"],
    [number, "f64"],
    [integer, "i32"],
    [key.index, "i32"],
    [copyKey.index, "i32"],
  ] as const;
  if (
    new Set(kinds.map(([local]) => local)).size !== kinds.length ||
    kinds.some(([local, kind]) => fn.locals[local - count]?.type.kind !== kind)
  )
    return;
  const isScratch = (row: number) => code.isLocalAccess(row) && scratch.has(code.word(row, 0));
  if (code.someBelow(suffix, isScratch)) return;
  return { argument: arg.index, key: key.index, prefix, suffix, scratch };
}

export function forwardI32SwitchCalls<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  direct: Direct | undefined,
  project: number | undefined,
): Packed<M> {
  if (project === undefined || !direct?.size || mod.imports.length) return mod;
  const { code } = mod;
  const types = indexPhysicalTypes(mod.types).entries;
  const signature = (index: number) => {
    const fn = mod.functions[index];
    const type = fn && types[fn.typeIdx]?.definition;
    return type?.kind === "func" ? type : undefined;
  };
  const target = (op: NeutralInstr | undefined) =>
    op?.op === "call" ? physicalFunctionIndex(mod, op.funcIdx) : undefined;
  const calls = rowCallMatcher(mod);
  const projection = signature(project);
  if (
    projection?.params.length !== 1 ||
    projection.params[0]?.kind !== "anyref" ||
    projection.results.length !== 2 ||
    projection.results[0]?.kind !== "i32" ||
    projection.results[1]?.kind !== "f64"
  )
    return mod;

  const switches = new Map<number, ReturnType<typeof switchEntry>>();
  const plans = new Map<
    number,
    {
      entry: number;
      call: number;
      argument: number;
      sig: FuncTypeDef;
      entrySig: FuncTypeDef;
      hit: number;
      selector: NonNullable<ReturnType<typeof switchEntry>>;
    }
  >();
  for (const [wrapper, { entry, call }] of direct) {
    const fn = mod.functions[wrapper];
    const entrySig = signature(entry);
    const sig = signature(wrapper);
    const guard = fn && openingBlock(code, fn.list);
    const hit = guard?.block.body;
    if (
      !fn ||
      fn.exported ||
      fn.locals.length ||
      !sig ||
      !entrySig ||
      !hit ||
      !guardedBridge(guard.block, types) ||
      hit.length !== call + 2 ||
      target(hit[call]) !== entry ||
      hit[call + 1]?.op !== "return"
    )
      continue;
    if (!switches.has(entry))
      switches.set(
        entry,
        switchEntry(code, mod.functions[entry]!, entrySig, (row) => calls(row, project)),
      );
    const selector = switches.get(entry);
    if (!selector) continue;

    // The checked call's operands are parameter reads, optionally narrowed with an existing cast.
    const operands: (number | undefined)[] = [];
    let i = 10;
    while (i < call) {
      const arg = hit[i++];
      if (arg?.op !== "local.get" || arg.index >= sig.params.length) break;
      const next = hit[i];
      const cast = next?.op === "object.as" && !next.nullable;
      if (cast) i++;
      operands.push(cast ? undefined : arg.index);
    }
    const argument = operands[selector.argument];
    if (
      i !== call ||
      operands.length !== entrySig.params.length ||
      argument === undefined ||
      sig.params[argument]?.kind !== "anyref"
    )
      continue;
    plans.set(wrapper, { entry, call, argument, sig, entrySig, hit: guard.list, selector });
  }
  if (!plans.size) return mod;

  const functions = [...mod.functions],
    definitions = [...mod.types];
  const compiledSwitches = new Map<number, number>(),
    compiledWrappers = new Map<number, number>();
  function extend(sig: FuncTypeDef) {
    const index = types.length + definitions.length - mod.types.length;
    definitions.push({ ...sig, params: [...sig.params, I32] });
    return index;
  }
  function specialized(wrapper: number, plan: NonNullable<ReturnType<typeof plans.get>>) {
    const current = compiledWrappers.get(wrapper);
    if (current !== undefined) return current;
    const { entry, call, sig, entrySig, hit, selector } = plan;
    let shared = compiledSwitches.get(entry);
    if (shared === undefined) {
      const fn = mod.functions[entry]!,
        count = entrySig.params.length;
      const adapterLocals = [...selector.scratch, selector.key];
      const renamed = new Map(adapterLocals.map((local, i) => [local, count + i]));
      shared =
        functions.push({
          ...fn,
          name: fn.name + "__switch_i32",
          typeIdx: extend(entrySig),
          list: withLocals(code, code.add(selector.suffix), (local) =>
            local === selector.key ? count : local < count ? local : local + 1,
          ),
        }) - 1;
      functions[entry] = {
        ...fn,
        locals: adapterLocals.map((local) => fn.locals[local - count]!),
        list: code.add([
          ...code.rowsOf(withLocals(code, code.add(selector.prefix), (local) => renamed.get(local) ?? local)),
          ...entrySig.params.map((_, i) => get(i)),
          get(renamed.get(selector.key)!),
          { op: "call", funcIdx: shared },
        ]),
      };
      compiledSwitches.set(entry, shared);
    }
    const fn = mod.functions[wrapper]!;
    const hitRows = code.rowsOf(hit);
    const checked = code.add([
      ...hitRows.slice(0, call),
      get(sig.params.length),
      { op: "call", funcIdx: shared },
      hitRows[call + 1]!,
    ]);
    const [guard, ...miss] = code.rowsOf(fn.list) as [number, ...number[]];
    const variant =
      functions.push({
        ...fn,
        name: fn.name + "__switch_i32",
        typeIdx: extend(sig),
        list: code.add([{ of: guard, nested: [checked] }, ...miss]),
      }) - 1;
    compiledWrappers.set(wrapper, variant);
    return variant;
  }

  const calleeOf = (row: number) => {
    const callee = code.callee(row);
    return callee === undefined ? undefined : physicalFunctionIndex(mod, callee);
  };
  const isSought = code.holding((row) => plans.has(calleeOf(row)!));
  const isRead = (row: number) => code.is(row, "local.get") || code.is(row, "i32.const");
  for (const [index, fn] of mod.functions.entries()) {
    // Wrappers and switch bodies are installed from the original once.
    if (plans.has(index) || switches.get(index)) continue;
    const list = withReplacedRows(code, fn.list, isSought, (row, out, start) => {
      const wrapper = calleeOf(row);
      const plan = wrapper === undefined ? undefined : plans.get(wrapper);
      if (!plan) return false;
      const box = row - (plan.sig.params.length - plan.argument);
      const source = box - 1;
      if (source < start || !code.is(box, "integer.box") || !isRead(source)) return false;
      for (let at = box + 1; at < row; at++) if (!isRead(at)) return false;
      // These trailing operands never write Locals. Read the same scalar again
      // and sign-extend the low 31 bits exactly as integer.unbox would.
      out.push(
        source,
        bit(1),
        { op: "i32.shl" },
        bit(1),
        { op: "i32.shr_s" },
        { op: "call", funcIdx: specialized(wrapper!, plan) },
      );
      return true;
    });
    if (list !== fn.list) functions[index] = { ...fn, list };
  }
  return compiledSwitches.size ? { ...mod, functions, types: definitions } : mod;
}
