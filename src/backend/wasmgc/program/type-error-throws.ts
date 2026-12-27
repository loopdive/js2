// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { atPosition, type ValType } from "../../../wasm/model/instructions.js";
import { withoutOrigin } from "../../../wasm/model/instruction-walk.js";
import type { FuncTypeDef, InvocationContextSlots } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { CodeEntry, Packed, PackedFunction, PackedStorage } from "../../../wasm/physical/packed-code.js";
import { calleeIn, listRewriter, withNested } from "../../../wasm/physical/packed-lists.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";

const I32: ValType = { kind: "i32" };

/** The rows of a throw, and those among them that load what the call in their place takes. */
interface ThrowSite {
  readonly functionIndex: number;
  readonly from: number;
  readonly end: number;
  readonly args: readonly number[];
}
interface ThrowGroup {
  readonly params: ValType[];
  readonly expression: NeutralInstr[];
  bytesRemoved: number;
  readonly sites: ThrowSite[];
}
/** What a helper computes the message from. */
interface Message {
  readonly from: number;
  readonly args: readonly number[];
  readonly params: ValType[];
  readonly expression: NeutralInstr[];
  readonly bytes: number;
}
const indexBytes = (i: number) => (i < 128 ? 1 : i < 16384 ? 2 : i < 2097152 ? 3 : i < 268435456 ? 4 : 5);

/** Finds the messages that are thrown with `tag` after `isConstruct`. */
function messagesOf(mod: PackedStorage, isConstruct: (row: number) => boolean, tag: number) {
  const { code } = mod;
  const isImmutable = (row: number) => code.is(row, "global.get") && !mod.globals[code.word(row, 0)]!.mutable;
  const bytesOf = (...rows: number[]) => rows.reduce((sum, row) => sum + indexBytes(code.word(row, 0)), 0);
  const instruction = (row: number) => code.instruction(row) as NeutralInstr;

  return {
    bytesOf,
    /** The message of an arm that only throws it. */
    ofArm(list: number | undefined): number | undefined {
      if (list === undefined) return;
      const start = code.start(list);
      const length = code.end(list) - start;
      const padding = length === 4 ? code.name(start + 3) : "unreachable";
      return (length === 3 || length === 4) &&
        isImmutable(start) &&
        isConstruct(start + 1) &&
        code.is(start + 2, "throw", tag) &&
        (padding === "unreachable" || padding === "call" || padding === "object.null")
        ? start
        : undefined;
    },
    /** The message that ends in `last`, where the helper can choose it. The list begins at `start`. */
    upTo(last: number, start: number, sig: FuncTypeDef, fn: PackedFunction): Message | undefined {
      const isFlag = (row: number) => {
        if (row < start || !code.is(row, "local.get")) return false;
        const local = code.word(row, 0);
        return (sig.params[local] ?? fn.locals[local - sig.params.length]!.type).kind === "i32";
      };
      if (last < start) return;
      if (isImmutable(last))
        return { from: last, args: [], params: [], expression: [instruction(last)], bytes: 1 + bytesOf(last) };
      // Before Binaryen, reference selection is still commonly a typed if.
      const flag = last - 1;
      if (!isFlag(flag)) return;
      const choice = code.part(last);
      if (choice?.op === "if" && choice.blockType.kind === "val") {
        const arms = Array.from(code.nestedIn(last));
        const messages = arms.map((arm) => code.start(arm));
        if (arms.length !== 2 || !arms.every((arm, at) => code.end(arm) - messages[at]! === 1)) return;
        if (!messages.every(isImmutable)) return;
        const expression = [get(0), instruction(last)];
        return { from: flag, args: [flag], params: [I32], expression, bytes: 9 + bytesOf(...messages, flag) };
      }
      const [yes, no] = [last - 3, last - 2];
      if (yes < start || !code.is(last, "select") || !isImmutable(yes) || !isImmutable(no)) return;
      const expression = [instruction(yes), instruction(no), get(0), instruction(last)];
      return { from: yes, args: [flag], params: [I32], expression, bytes: 4 + bytesOf(yes, no, flag) };
    },
  };
}

/** The throws of each message expression, in the order in which they are found. */
function throwGroups(
  mod: PackedStorage,
  entries: ReturnType<typeof indexPhysicalTypes>["entries"],
  construct: number,
  message: ValType,
  tag: number,
): Iterable<ThrowGroup> {
  const { code } = mod;
  const callee = calleeIn(mod);
  const isConstruct = (row: number) => callee(row) === construct;
  const constructs = code.holding(isConstruct);
  const messages = messagesOf(mod, isConstruct, tag);
  const callAndThrow = 2 + indexBytes(construct) + indexBytes(tag);
  const groups = new Map<string, ThrowGroup>();
  function record(site: ThrowSite, params: ValType[], expression: NeutralInstr[], fullBytes: number) {
    const key = JSON.stringify(expression);
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { params, expression, sites: [], bytesRemoved: 0 }));
    group.bytesRemoved += fullBytes - site.args.length - messages.bytesOf(...site.args);
    group.sites.push(site);
  }
  for (const [functionIndex, fn] of mod.functions.entries()) {
    const sig = entries[fn.typeIdx]?.definition;
    if (sig?.kind !== "func" || !constructs(fn.list)) continue;
    const lists = new Set([fn.list]);
    for (const list of lists) {
      const start = code.start(list);
      for (let row = start; row < code.end(list); row++) {
        const end = row + 1;
        const part = code.part(row);
        // Binaryen typically combines these sibling throws into a single
        // reference select. Share them before that rewrite, passing only
        // immutable messages after the caller has evaluated the condition.
        if (part?.op === "if" && part.blockType.kind !== "type") {
          const [then, otherwise] = code.nestedIn(row);
          const [yes, no] = [messages.ofArm(then), messages.ofArm(otherwise)];
          if (yes !== undefined && no !== undefined) {
            record(
              { functionIndex, from: row, end, args: [yes, no] },
              [I32, message, message],
              [get(0), { op: "if", blockType: { kind: "val", type: message }, then: [get(1)], else: [get(2)] }],
              6 + 2 * callAndThrow + messages.bytesOf(yes, no),
            );
            continue;
          }
        }
        for (const inner of code.nestedIn(row)) lists.add(inner);
        if (row === start || !code.is(row, "throw", tag) || !isConstruct(row - 1)) continue;
        const known = messages.upTo(row - 2, start, sig, fn);
        record(
          { functionIndex, from: known?.from ?? row - 1, end, args: known?.args ?? [] },
          known?.params ?? [message],
          known?.expression ?? [get(0)],
          callAndThrow + (known?.bytes ?? 0),
        );
      }
    }
  }
  return groups.values();
}

/** A call stays beneath the original handler, with the original constructor,
 * payload and tag. In the general case even the message evaluation stays in
 * the caller. Only immutable reads may move through the new call boundary. */
export function outlineTypeErrorThrows<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  resource: InvocationContextSlots["typeError"],
): Packed<M> {
  if (!resource || mod.imports.length) return mod;
  const { code } = mod;
  const { tag } = resource;
  const entries = indexPhysicalTypes(mod.types).entries;
  const construct = physicalFunctionIndex(mod, resource.construct);
  const type = entries[mod.functions[construct]?.typeIdx ?? -1]?.definition;
  if (type?.kind !== "func" || type.params.length !== 1 || type.results.length !== 1) return mod;
  const functions = [...mod.functions];
  const types = [...mod.types];
  let nextType = entries.length;
  const signatures = new Map<string, number>();
  /** By function and first row, what stands in the place of a throw. */
  const edits = new Map<number, Map<number, { readonly end: number; readonly entries: readonly CodeEntry[] }>>();
  for (const { expression, params, sites, bytesRemoved } of throwGroups(
    mod,
    entries,
    construct,
    type.params[0]!,
    tag,
  )) {
    const funcIdx = functions.length;
    // Account for the new call and unreachable at every site and leave a
    // conservative margin for helper/type/code records and instruction bytes.
    if (sites.length < 2 || bytesRemoved - sites.length * (2 + indexBytes(funcIdx)) < 18 + expression.length * 3)
      continue;
    const key = JSON.stringify(params);
    let typeIdx = signatures.get(key);
    if (typeIdx === undefined) {
      typeIdx = nextType++;
      signatures.set(key, typeIdx);
      types.push({ kind: "func", params, results: [] });
    }
    functions.push({
      name: "__module_cold_chunk_throw_" + (funcIdx - mod.functions.length),
      typeIdx,
      exported: false,
      locals: [],
      list: code.pack([...withoutOrigin(expression), { op: "call", funcIdx: construct }, { op: "throw", tagIdx: tag }]),
    });
    for (const { functionIndex, from, end, args } of sites) {
      const call = atPosition<NeutralInstr>({ op: "call", funcIdx }, code.position(end - 1));
      const changes = edits.get(functionIndex) ?? new Map();
      edits.set(functionIndex, changes.set(from, { end, entries: [...args, call, { op: "unreachable" }] }));
    }
  }
  if (!edits.size) return mod;
  for (const [index, changes] of edits) {
    const rewrite = listRewriter(
      code,
      (row) => changes.has(row),
      (list, child) => {
        const out: CodeEntry[] = [];
        for (let row = code.start(list); row < code.end(list); ) {
          const edit = changes.get(row);
          out.push(...(edit?.entries ?? [withNested(code, row, child)]));
          row = edit?.end ?? row + 1;
        }
        return out;
      },
    );
    const fn = functions[index]!;
    functions[index] = { ...fn, list: rewrite(fn.list) };
  }
  return { ...mod, functions, types };
}
