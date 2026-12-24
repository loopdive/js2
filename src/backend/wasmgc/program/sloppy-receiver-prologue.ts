// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A sloppy function binds `this` in two steps (`ir/program/dynamic-this-binding.ts`): it normalizes the receiver of its
 * caller, then keeps an ordinary object or converts the rest. Every specialization of a method recognizes the one-step
 * prologue of strict code. Give both steps one function, so a sloppy method opens like a strict one.
 *
 * Only a module whose records get site caches (`recordsOnly`). Without the caches the records of sloppy constructors are
 * slower than ordinary objects, and no other pass gains from the short prologue (#8857).
 */
import { localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { isLocalAccess, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";

interface ReceiverFunctions {
  /** The receiver normalizer. */
  readonly receiver: number;
  /** Tests for an ordinary object. */
  readonly ordinary: number;
}

interface ReadSlots {
  readonly guard?: number;
  readonly receiverLayout?: { readonly receiver?: number; readonly recordsOnly?: boolean };
}

const isGet = (op: NeutralInstr | undefined, index: number) => op?.op === "local.get" && op.index === index;
const PROLOGUE = 6;

/** The shared function that converts every receiver but an ordinary object, if `fn` opens with both steps. */
function converter(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: ReceiverFunctions,
  fn: WasmFunction<NeutralInstr>,
): number | undefined {
  const target = (op: NeutralInstr | undefined) =>
    op?.op === "call" ? physicalFunctionIndex(mod, op.funcIdx) : undefined;
  const [arg, normalize, raw, tested, test, branch] = fn.body;
  if (
    arg?.op !== "local.get" ||
    target(normalize) !== slots.receiver ||
    raw?.op !== "local.set" ||
    !isGet(tested, raw.index) ||
    target(test) !== slots.ordinary ||
    branch?.op !== "if" ||
    branch.then.length !== 1 ||
    !isGet(branch.then[0], raw.index)
  )
    return;
  // The call can leave its result through a local of its own.
  const [input, convert, store, load] = branch.else ?? [];
  const helper = target(convert);
  if (!isGet(input, raw.index) || helper === undefined) return;
  const temporary = store?.op === "local.set" && isGet(load, store.index) ? store.index : undefined;
  if (branch.else!.length !== (temporary === undefined ? 2 : 4)) return;
  let uses = 0;
  walkInstructionDag(fn.body, (op) => {
    if (isLocalAccess(op) && (op.index === raw.index || op.index === temporary)) uses++;
  });
  return uses === (temporary === undefined ? 4 : 6) ? helper : undefined;
}

export function foldSloppyReceivers<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  reads: ReadSlots | undefined,
): { module: M; sloppyReceiver?: number } {
  const { receiver, recordsOnly } = reads?.receiverLayout ?? {};
  if (!recordsOnly || receiver === undefined || reads?.guard === undefined || mod.imports.length)
    return { module: mod };
  const slots = { receiver, ordinary: reads.guard };
  const sloppyReceiver = mod.functions.length;
  let shared: number | undefined;
  const functions = mod.functions.map((fn) => {
    const helper = converter(mod, slots, fn);
    if (helper === undefined || (shared !== undefined && helper !== shared)) return fn;
    shared = helper;
    const bind: NeutralInstr = { op: "call", funcIdx: sloppyReceiver };
    return { ...fn, body: [fn.body[0]!, bind, ...fn.body.slice(PROLOGUE)] };
  });
  if (shared === undefined) return { module: mod };
  const normalizer = mod.functions[slots.receiver]!;
  functions.push({
    name: "__sloppy_receiver",
    typeIdx: normalizer.typeIdx,
    exported: false,
    locals: [{ name: "receiver", type: { kind: "anyref" } }],
    body: [
      get(0),
      { op: "call", funcIdx: slots.receiver },
      { op: "local.tee", index: 1 },
      { op: "call", funcIdx: slots.ordinary },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "anyref" } },
        then: [get(1)],
        else: [get(1), { op: "call", funcIdx: shared }],
      },
    ],
  });
  return { module: { ...mod, functions }, sloppyReceiver };
}
