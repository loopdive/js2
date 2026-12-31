// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { LocalDef, ValType } from "../model/instructions.js";
import type { LoweredInstr } from "../model/neutral-instructions.js";
import { opNumber } from "./operation-numbers.js";
import { type PackedCode, type PackedFunction, type PackedStorage, withOwnLists } from "./packed-code.js";
import { indexPhysicalTypes } from "./type-layout.js";

const READ = opNumber("local.get");
const WRITE = opNumber("local.set");
const WRITE_AND_KEEP = opNumber("local.tee");
const isLocalAccess = (op: number): boolean => op === READ || op === WRITE || op === WRITE_AND_KEEP;

/** One nested instruction list on the current path. */
interface Region {
  readonly parent: Region | undefined;
  readonly isLoop: boolean;
  /** Locals written before this loop and used in it: the next round may read them, so they live to its end. */
  carried?: Set<number>;
}

/** The stretch of a body that holds one local's value, in the order of the text. */
interface Lifetime {
  readonly local: number;
  readonly start: number;
  end: number;
  /** The list of the first write. */
  readonly region: Region;
}
interface Lifetimes {
  readonly sharable: readonly Lifetime[];
  readonly unsharable: ReadonlySet<number>;
}

/**
 * The lifetimes of the locals that can share a slot, by start: the first access is a write, and every other access
 * follows it in the same instruction list or below it. A list is entered only at its head, so the write runs before
 * each of them: the local never shows its default value, an enclosing loop's next round writes it again, and a
 * non-nullable one stays valid. Within one lifetime only a loop below the write jumps back.
 *
 * `unsharable` are the other locals the body accesses. A local in neither has no use.
 */
function localLifetimes(code: PackedCode, body: number, parameters: number): Lifetimes {
  const lifetimes = new Map<number, Lifetime>();
  const unsharable = new Set<number>();
  const lists = new Set<number>();
  let position = 0;

  function keepSlot(local: number): void {
    if (local < parameters) return;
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
    let above: Region | undefined = region;
    while (above && above !== life.region) above = above.parent;
    if (!above) {
      keepSlot(local);
      return;
    }
    life.end = position;
    for (let inner = region; inner !== above; inner = inner.parent!)
      if (inner.isLoop) (inner.carried ??= new Set()).add(local);
  }
  function visit(list: number, parent: Region | undefined, isLoop: boolean): void {
    if (lists.has(list)) {
      // A list with several parents has one text for all of them, so one lifetime does not describe its locals.
      code.walk(list, (row) => {
        if (isLocalAccess(code.op[row]!)) keepSlot(code.word(row, 0));
      });
      return;
    }
    lists.add(list);
    const region: Region = { parent, isLoop };
    for (let row = code.start(list); row < code.end(list); row++) {
      position++;
      const op = code.op[row]!;
      if (isLocalAccess(op)) access(code.word(row, 0), op !== READ, region);
      else {
        const kept = code.kept(row);
        if (kept) for (const inner of kept.nested) visit(inner, region, kept.instr.op === "loop");
      }
    }
    for (const local of region.carried ?? []) {
      const life = lifetimes.get(local);
      if (life) life.end = position;
    }
  }
  visit(body, undefined, false);
  return { sharable: [...lifetimes.values()], unsharable };
}

/** Storage identity includes the exact heap type and its nullability. */
export const slotKind = (type: ValType): string => ("typeIdx" in type ? `${type.kind}:${type.typeIdx}` : type.kind);

interface Slots {
  readonly locals: LocalDef[];
  /** By local, for those behind the parameters. */
  readonly slots: ReadonlyMap<number, number>;
}
/** Gives locals of one type whose lifetimes do not overlap the same slot, and those without a use none. */
function slotsFor(before: readonly LocalDef[], parameters: number, { sharable, unsharable }: Lifetimes): Slots {
  const locals: LocalDef[] = [];
  const slots = new Map<number, number>();
  const definition = (local: number): LocalDef => before[local - parameters]!;
  const addSlot = (local: number): number => parameters + locals.push(definition(local)) - 1;

  for (const local of [...unsharable].sort((a, b) => a - b)) slots.set(local, addSlot(local));

  const free = new Map<string, number[]>();
  const byEnd = [...sharable].sort((a, b) => a.end - b.end);
  let ended = 0;
  for (const { local, start } of sharable) {
    for (; byEnd[ended]!.end < start; ended++) {
      const done = byEnd[ended]!.local;
      const kind = slotKind(definition(done).type);
      const list = free.get(kind);
      if (list) list.push(slots.get(done)!);
      else free.set(kind, [slots.get(done)!]);
    }
    slots.set(local, free.get(slotKind(definition(local).type))?.pop() ?? addSlot(local));
  }
  return { locals, slots };
}

/** Bodies whose locals, given here, share all they can. Those of a compiled library come again with every program. */
const shared = new WeakMap<readonly LoweredInstr[], readonly LocalDef[]>();

/** One body can be rewritten in place only after withOwnLists has separated it from other functions. */
export function shareFunctionLocals(
  code: PackedCode,
  fn: PackedFunction,
  parameters: number,
  owned = false,
): PackedFunction {
  const finished = code.finishedBody(fn.list);
  if (finished && shared.get(finished) === fn.locals) return fn;
  const { locals, slots } = slotsFor(fn.locals, parameters, localLifetimes(code, fn.list, parameters));
  if (locals.length === fn.locals.length) {
    if (finished) shared.set(finished, fn.locals);
    return fn;
  }
  const list = !owned || finished ? code.copyOf(fn.list) : fn.list;
  code.walk(list, (row) => {
    const slot = isLocalAccess(code.op[row]!) ? slots.get(code.word(row, 0)) : undefined;
    if (slot !== undefined) code.setWord(row, 0, slot);
  });
  return { ...fn, list, locals };
}

/**
 * (#8757) Shares the locals of each function of `module`, whose code this changes; V8 refuses a function with more than
 * 50,000. The result depends on that function alone. Steps that add locals run before this one.
 */
export function shareLocals<M extends PackedStorage>(module: M): M {
  const { code } = module;
  const types = indexPhysicalTypes(module.types).entries;
  const functions = withOwnLists(code, module.functions).map((fn): PackedFunction => {
    const definition = types[fn.typeIdx]?.definition;
    const signature = definition?.kind === "sub" ? definition.type : definition;
    return signature?.kind === "func" ? shareFunctionLocals(code, fn, signature.params.length, true) : fn;
  });
  return { ...module, functions };
}
