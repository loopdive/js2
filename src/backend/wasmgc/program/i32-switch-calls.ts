// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { i32Const as bit, localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { isLocalAccess, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { readsLocal as local } from "./operand-start.js";
import {
  guardedBridge,
  remapReceiverLocals,
  rewriteReceiverBody,
  type passReceiverArguments,
} from "./receiver-arguments.js";

type Direct = NonNullable<ReturnType<typeof passReceiverArguments>>["direct"];
type Target = (op: NeutralInstr | undefined) => number | undefined;
const I32 = { kind: "i32" } as const;

function switchesOn(ops: NeutralInstr[], key: number): boolean {
  while (ops[0]?.op === "block" && ops[0].blockType.kind === "empty") ops = ops[0].body;
  if (!local(ops[0], key)) return false;
  const branch = ops[1]?.op === "i32.const" && ops[2]?.op === "i32.sub" ? ops[3] : ops[1];
  return branch?.op === "br_table" && branch.targets.length >= 4;
}

/**
 * What turns the f64 on the stack into the key of a `switch` over integers: `miss`, which no case has, for any other. The
 * code leaves the f64 in `number` and its integer in `integer`, and the program may read both later.
 */
export function switchKey(ops: readonly NeutralInstr[], start: number) {
  const [number, read, trunc, integer] = ops.slice(start, start + 4);
  if (number?.op !== "local.set" || !local(read, number.index) || trunc?.op !== "i32.trunc_sat_f64_s") return;
  if (integer?.op !== "local.set" && integer?.op !== "local.tee") return;
  const test = start + (integer.op === "local.tee" ? 4 : 5);
  if (integer.op === "local.set" && !local(ops[test - 1], integer.index)) return;
  const [miss, lhs, rhs, promote, exact, select] = ops.slice(test, test + 6);
  if (miss?.op !== "i32.const") return;
  if (!local(lhs, number.index) || !local(rhs, integer.index) || promote?.op !== "f64.convert_i32_s") return;
  if (exact?.op !== "f64.eq" || select?.op !== "select") return;
  return { number: number.index, integer: integer.index, miss: miss.value, end: test + 5 };
}

/** Authenticate the entire Number-only selector. The body must not observe its temporary Locals. */
function switchEntry(fn: WasmFunction<NeutralInstr>, sig: FuncTypeDef, calls: Target, project: number) {
  const ops = fn.body;
  const [arg, save, miss, key, read, projection, payload, check, loadKey, copyKey] = ops;
  if (
    fn.exported ||
    arg?.op !== "local.get" ||
    sig.params[arg.index]?.kind !== "anyref" ||
    save?.op !== "local.set" ||
    miss?.op !== "i32.const" ||
    key?.op !== "local.set" ||
    !local(read, save.index) ||
    calls(projection) !== project ||
    payload?.op !== "local.set" ||
    check?.op !== "if" ||
    check.blockType.kind !== "empty" ||
    check.else?.length ||
    !local(loadKey, key.index) ||
    copyKey?.op !== "local.set" ||
    !switchesOn(ops.slice(10), copyKey.index)
  )
    return;
  const from = check.then[0];
  const found = switchKey(check.then, 1);
  if (!local(from, payload.index) || found?.miss !== miss.value) return;
  const store = check.then[found.end + 1];
  if (check.then.length !== found.end + 2 || store?.op !== "local.set" || store.index !== key.index) return;
  const { number, integer } = found;

  const prefix = ops.slice(0, 8);
  const suffix = ops.slice(8);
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
  let live = false;
  walkInstructionDag(suffix, (op) => {
    if (isLocalAccess(op) && scratch.has(op.index)) live = true;
  });
  if (live) return;
  return { argument: arg.index, key: key.index, prefix, suffix, scratch };
}

export function forwardI32SwitchCalls<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  direct: Direct | undefined,
  project: number | undefined,
): M {
  if (project === undefined || !direct?.size || mod.imports.length) return mod;
  const types = indexPhysicalTypes(mod.types).entries;
  const signature = (index: number) => {
    const fn = mod.functions[index];
    const type = fn && types[fn.typeIdx]?.definition;
    return type?.kind === "func" ? type : undefined;
  };
  const target: Target = (op) => (op?.op === "call" ? physicalFunctionIndex(mod, op.funcIdx) : undefined);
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
      body: Extract<NeutralInstr, { op: "block" }>;
      selector: NonNullable<ReturnType<typeof switchEntry>>;
    }
  >();
  for (const [wrapper, { entry, call }] of direct) {
    const fn = mod.functions[wrapper];
    const entrySig = signature(entry);
    const sig = signature(wrapper);
    const body = fn?.body[0];
    if (
      !fn ||
      fn.exported ||
      fn.locals.length ||
      !sig ||
      !entrySig ||
      body?.op !== "block" ||
      !guardedBridge(body, types) ||
      body.body.length !== call + 2 ||
      target(body.body[call]) !== entry ||
      body.body[call + 1]?.op !== "return"
    )
      continue;
    if (!switches.has(entry)) switches.set(entry, switchEntry(mod.functions[entry]!, entrySig, target, project));
    const selector = switches.get(entry);
    if (!selector) continue;

    // The checked call's operands are parameter reads, optionally narrowed with an existing cast.
    const operands: (number | undefined)[] = [];
    let i = 10;
    while (i < call) {
      const arg = body.body[i++];
      if (arg?.op !== "local.get" || arg.index >= sig.params.length) break;
      const next = body.body[i];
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
    plans.set(wrapper, { entry, call, argument, sig, entrySig, body, selector });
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
    const { entry, call, sig, entrySig, body, selector } = plan;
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
          body: remapReceiverLocals(selector.suffix, (local) =>
            local === selector.key ? count : local < count ? local : local + 1,
          ),
        }) - 1;
      functions[entry] = {
        ...fn,
        locals: adapterLocals.map((local) => fn.locals[local - count]!),
        body: [
          ...remapReceiverLocals(selector.prefix, (local) => renamed.get(local) ?? local),
          ...entrySig.params.map((_, i) => get(i)),
          get(renamed.get(selector.key)!),
          { op: "call", funcIdx: shared },
        ],
      };
      compiledSwitches.set(entry, shared);
    }
    const fn = mod.functions[wrapper]!;
    const variant =
      functions.push({
        ...fn,
        name: fn.name + "__switch_i32",
        typeIdx: extend(sig),
        body: [
          {
            ...body,
            body: [
              ...body.body.slice(0, call),
              get(sig.params.length),
              { op: "call", funcIdx: shared },
              body.body[call + 1]!,
            ],
          },
          ...fn.body.slice(1),
        ],
      }) - 1;
    compiledWrappers.set(wrapper, variant);
    return variant;
  }

  for (const [index, fn] of mod.functions.entries()) {
    // Wrappers and switch bodies are installed from the original once.
    if (plans.has(index) || switches.get(index)) continue;
    let changed = false;
    const body = rewriteReceiverBody(fn.body, (op, ops, at, out) => {
      const wrapper = target(op);
      const plan = wrapper === undefined ? undefined : plans.get(wrapper);
      if (!plan) return false;
      const box = at - (plan.sig.params.length - plan.argument);
      const source = ops[box - 1];
      if (
        ops[box]?.op !== "integer.box" ||
        (source?.op !== "local.get" && source?.op !== "i32.const") ||
        !ops.slice(box + 1, at).every((op) => op.op === "local.get" || op.op === "i32.const")
      )
        return false;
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
      changed = true;
      return true;
    });
    if (changed) functions[index] = { ...fn, body };
  }
  return compiledSwitches.size ? { ...mod, functions, types: definitions } : mod;
}
