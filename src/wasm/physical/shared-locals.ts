// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isLocalAccess, rewriteChildren, walkChildren, walkInstructionDag } from "../model/instruction-walk.js";
import type { LocalDef, ValType } from "../model/instructions.js";
import type { WasmFunction } from "../model/module-records.js";
import type { NeutralInstr } from "../model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "./module-reservations.js";
import { indexPhysicalTypes } from "./type-layout.js";

/** One nested instruction list on the current path. */
interface Region {
  readonly parent: Region | undefined;
  readonly isLoop: boolean;
  /** Locals written before this loop and used in it: the next round may read them, so they live to its end. */
  readonly carried: Set<number>;
}

/** The stretch of a body that holds one local's value, in the order of the text. */
interface Lifetime {
  readonly local: number;
  readonly start: number;
  end: number;
  /** The list of the first write. */
  readonly region: Region;
}

/**
 * The lifetimes of the locals that can share a slot, by start: the first access is a write, and every other access
 * follows it in the same instruction list or below it. A list is entered only at its head, so the write runs before
 * each of them: the local never shows its default value, an enclosing loop's next round writes it again, and a
 * non-nullable one stays valid. Within one lifetime only a loop below the write jumps back.
 */
function sharableLifetimes(body: NeutralInstr[], parameters: number): Lifetime[] {
  const lifetimes = new Map<number, Lifetime>();
  const unsharable = new Set<number>();
  const visited = new WeakSet<NeutralInstr[]>();
  let position = 0;

  function keepSlot(local: number): void {
    unsharable.add(local);
    lifetimes.delete(local);
  }
  function access(local: number, writes: boolean, region: Region): void {
    if (local < parameters || unsharable.has(local)) return;
    const life = lifetimes.get(local);
    if (!life) {
      if (writes) lifetimes.set(local, { local, start: position, end: position, region });
      else keepSlot(local);
      return;
    }
    const loops: Region[] = [];
    let above: Region | undefined = region;
    for (; above && above !== life.region; above = above.parent) if (above.isLoop) loops.push(above);
    if (above) {
      life.end = position;
      for (const loop of loops) loop.carried.add(local);
    } else keepSlot(local);
  }
  function visit(list: NeutralInstr[], parent: Region | undefined, isLoop: boolean): void {
    if (visited.has(list)) {
      // A list with several parents has one text for all of them, so one lifetime does not describe its locals.
      walkInstructionDag(list, (op) => {
        if (isLocalAccess(op)) keepSlot(op.index);
      });
      return;
    }
    visited.add(list);
    const region: Region = { parent, isLoop, carried: new Set() };
    for (const op of list) {
      position++;
      if (isLocalAccess(op)) access(op.index, op.op !== "local.get", region);
      else walkChildren(op, (child) => visit(child, region, op.op === "loop"));
    }
    for (const local of region.carried) {
      const life = lifetimes.get(local);
      if (life) life.end = position;
    }
  }
  visit(body, undefined, false);
  return [...lifetimes.values()];
}

const slotKind = (type: ValType): string => ("typeIdx" in type ? `${type.kind}:${type.typeIdx}` : type.kind);

/** Give locals of one type whose lifetimes do not overlap the same slot. */
function shareLocalSlots(fn: WasmFunction<NeutralInstr>, parameters: number): WasmFunction<NeutralInstr> {
  const lifetimes = sharableLifetimes(fn.body, parameters);
  if (lifetimes.length < 2) return fn;
  const locals: LocalDef[] = [];
  const slots = new Map<number, number>();
  const definition = (local: number): LocalDef => fn.locals[local - parameters]!;
  const addSlot = (local: number): number => parameters + locals.push(definition(local)) - 1;

  const sharable = new Set(lifetimes.map((life) => life.local));
  for (let local = parameters; local < parameters + fn.locals.length; local++)
    if (!sharable.has(local)) slots.set(local, addSlot(local));

  const free = new Map<string, number[]>();
  const byEnd = [...lifetimes].sort((a, b) => a.end - b.end);
  let ended = 0;
  for (const { local, start } of lifetimes) {
    for (; byEnd[ended]!.end < start; ended++) {
      const done = byEnd[ended]!.local;
      const kind = slotKind(definition(done).type);
      const list = free.get(kind);
      if (list) list.push(slots.get(done)!);
      else free.set(kind, [slots.get(done)!]);
    }
    slots.set(local, free.get(slotKind(definition(local).type))?.pop() ?? addSlot(local));
  }
  if (locals.length === fn.locals.length) return fn;

  const rewritten = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  function rewrite(list: NeutralInstr[]): NeutralInstr[] {
    let out = rewritten.get(list);
    if (!out) {
      out = list.map((op) =>
        isLocalAccess(op) ? { ...op, index: slots.get(op.index) ?? op.index } : rewriteChildren(op, rewrite),
      );
      rewritten.set(list, out);
    }
    return out;
  }
  return { ...fn, locals, body: rewrite(fn.body) };
}

/**
 * (#8757) Share the locals of each function; V8 refuses one with more than 50,000. A function's result depends on that
 * function alone. Steps that add locals run before this one.
 */
export function shareLocals<M extends PhysicalModuleStorage<NeutralInstr>>(mod: M): M {
  const types = indexPhysicalTypes(mod.types).entries;
  const functions = mod.functions.map((fn) => {
    const definition = types[fn.typeIdx]?.definition;
    const signature = definition?.kind === "sub" ? definition.type : definition;
    return signature?.kind === "func" ? shareLocalSlots(fn, signature.params.length) : fn;
  });
  return functions.some((fn, index) => fn !== mod.functions[index]) ? { ...mod, functions } : mod;
}
