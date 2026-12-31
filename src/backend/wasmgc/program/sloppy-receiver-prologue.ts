// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A sloppy function binds `this` in two steps (`ir/program/dynamic-this-binding.ts`): it normalizes the receiver of its
 * caller, then keeps an ordinary object or converts the rest. Every specialization of a method recognizes the one-step
 * prologue of strict code. Give both steps one function, so a sloppy method opens like a strict one.
 *
 * That pays in two kinds of modules: where records get site caches (`recordsOnly`), and where a prototype is so large that
 * its instances get a layout. In any other one the reads would look for a layout that no object has, and the records of
 * sloppy constructors are slower than ordinary objects (#8857, #9895).
 */
import { localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { methodCandidates } from "../../../shared/contracts/method-candidates.js";
import { isLocalAccess, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { MIN_PROTOTYPE_SIZE } from "./receiver-layout-bodies.js";

interface ReceiverFunctions {
  /** The receiver normalizer. */
  readonly receiver: number;
  /** Its parameters: one where the receiver is passed, none where it is read from a global. */
  readonly arity: number;
  /** Tests for an ordinary object. */
  readonly ordinary: number;
}

interface ReadSlots {
  readonly guard?: number;
  readonly receiverLayout?: { readonly receiver?: number; readonly recordsOnly?: boolean };
}

const isGet = (op: NeutralInstr | undefined, index: number) => op?.op === "local.get" && op.index === index;
/** The number of instructions of both steps, behind the arguments of the normalizer. */
const PROLOGUE = 5;

/** The shared function that converts every receiver but an ordinary object, if `fn` opens with both steps. */
function converter(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: ReceiverFunctions,
  fn: WasmFunction<NeutralInstr>,
): number | undefined {
  const target = (op: NeutralInstr | undefined) =>
    op?.op === "call" ? physicalFunctionIndex(mod, op.funcIdx) : undefined;
  const [normalize, raw, tested, test, branch] = fn.body.slice(slots.arity);
  if (
    (slots.arity === 1 && fn.body[0]?.op !== "local.get") ||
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

/** Whether the calls of `mod` name so many methods of one prototype that its instances get a layout. */
function hasLargePrototype(mod: PhysicalModuleStorage<NeutralInstr>): boolean {
  const methods = new Map<string, Set<string>>();
  for (const { body } of mod.functions)
    walkInstructionDag(body, (op) => {
      if (op.op !== "call" || !op.prototypeMethod) return;
      for (const id of methodCandidates(op.prototypeMethod)) {
        const owner = id.slice(0, id.lastIndexOf("."));
        const known = methods.get(owner);
        if (known) known.add(id);
        else methods.set(owner, new Set([id]));
      }
    });
  return [...methods.values()].some(({ size }) => size >= MIN_PROTOTYPE_SIZE);
}

export function foldSloppyReceivers<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  reads: ReadSlots | undefined,
): { module: M; sloppyReceiver?: number } {
  const { receiver, recordsOnly } = reads?.receiverLayout ?? {};
  if (receiver === undefined || reads?.guard === undefined || mod.imports.length) return { module: mod };
  if (!recordsOnly && !hasLargePrototype(mod)) return { module: mod };
  const normalizer = mod.functions[receiver]!;
  const signature = indexPhysicalTypes(mod.types).entries[normalizer.typeIdx]?.definition;
  if (signature?.kind !== "func") return { module: mod };
  const arity = signature.params.length;
  const slots = { receiver, ordinary: reads.guard, arity };
  const sloppyReceiver = mod.functions.length;
  let shared: number | undefined;
  const functions = mod.functions.map((fn) => {
    const helper = converter(mod, slots, fn);
    if (helper === undefined || (shared !== undefined && helper !== shared)) return fn;
    shared = helper;
    const bind: NeutralInstr = { op: "call", funcIdx: sloppyReceiver };
    const rest = fn.body.slice(arity + PROLOGUE);
    // The search for receiver reads looks for a call and its `local.set`, as strict code has them.
    if (rest[0]?.op === "local.tee") rest.splice(0, 1, { ...rest[0], op: "local.set" }, get(rest[0].index));
    return { ...fn, body: [...fn.body.slice(0, arity), bind, ...rest] };
  });
  if (shared === undefined) return { module: mod };
  functions.push({
    name: "__sloppy_receiver",
    typeIdx: normalizer.typeIdx,
    exported: false,
    locals: [{ name: "receiver", type: { kind: "anyref" } }],
    body: [
      ...(arity ? [get(0)] : []),
      { op: "call", funcIdx: slots.receiver },
      { op: "local.tee", index: arity },
      { op: "call", funcIdx: slots.ordinary },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "anyref" } },
        then: [get(arity)],
        else: [get(arity), { op: "call", funcIdx: shared }],
      },
    ],
  });
  return { module: { ...mod, functions }, sloppyReceiver };
}
