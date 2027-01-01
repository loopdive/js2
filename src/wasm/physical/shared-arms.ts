// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { codeText, nests, rewriteChildren, withoutOrigin } from "../model/instruction-walk.js";
import { atPosition, type LocalDef, type ValType } from "../model/instructions.js";
import type { LoweredInstr, NeutralInstr } from "../model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "./module-reservations.js";
import { opNumber } from "./operation-numbers.js";
import { escapes } from "./packed-escapes.js";
import type { Packed, PackedCode, PackedStorage } from "./packed-code.js";
import { accessedLocal, firstPosition, listRewriter, readsIncoming } from "./packed-lists.js";
import { indexPhysicalTypes } from "./type-layout.js";

/** Below this many instructions a call costs about what it saves. */
const SMALLEST = 24;
/** An arm above this size holds the repeated ones; to look at it as a whole would cost time without a find. */
const LARGEST = 1000;
/**
 * Instructions that a shared arm has to take out of the module. A small program has no code to wait for, and its
 * repeated arms can be what the compiler inlined on purpose: a recursive `fib` runs 8 % longer without its copies.
 */
const SMALLEST_SAVING = 200;
const MOST_PARAMETERS = 8;

const savesEnough = (sites: number, size: number): boolean => (sites - 1) * size >= SMALLEST_SAVING;

interface Arm {
  readonly list: number;
  readonly size: number;
  /** Equal for arms with equal code, and nearly always different otherwise. */
  readonly shape: number;
  readonly results: ValType[];
}

/** What an arm needs to move into a function. */
interface Movable {
  /** The locals it reads and never writes, which become parameters. */
  readonly inputs: readonly number[];
  /** The locals that only it uses, which move with it. */
  readonly scratch: readonly number[];
  /** The rows of immutable globals and of numbers for calls, in which sites may differ. */
  readonly constants: readonly number[];
}

interface Site extends Movable {
  /** The place of its function. */
  readonly owner: number;
  readonly list: number;
}

/** Sites with the same code apart from their constants. */
interface Group {
  readonly size: number;
  readonly results: ValType[];
  readonly parameters: readonly ValType[];
  readonly locals: readonly LocalDef[];
  readonly constantTypes: readonly ValType[];
  /** Whether the functions that hold the arms are lowered from source. */
  readonly ofProgram: true | undefined;
  readonly sites: Site[];
}

const mixed = (hash: number, word: number): number => (Math.imul(hash, 31) + word) | 0;

/** The arms below `root` that can be worth a function, by their instructions as often as they are emitted. */
function findArms(code: PackedCode, root: number): Arm[] {
  const measured = new Map<number, { readonly size: number; readonly shape: number }>();
  const arms: Arm[] = [];
  for (const list of code.innerFirst(root)) {
    let size = code.end(list) - code.start(list);
    let shape = size;
    for (let row = code.start(list); row < code.end(list); row++) {
      const nested = code.nestedIn(row);
      const part = code.part(row);
      shape = mixed(shape, part ? opNumber(part.op) : code.op[row]!);
      for (const inner of nested) {
        const own = measured.get(inner)!;
        size += own.size;
        shape = mixed(shape, own.shape);
      }
      if (part?.op !== "if" || part.blockType.kind === "type") continue;
      const results = part.blockType.kind === "val" ? [part.blockType.type] : [];
      for (const arm of nested) {
        const own = measured.get(arm)!;
        if (own.size >= SMALLEST && own.size <= LARGEST) arms.push({ list: arm, ...own, results });
      }
    }
    measured.set(list, { size, shape });
  }
  return arms;
}

/** How often code accesses each local and holds each list. A list held twice counts its content once. */
function usesIn(code: PackedCode, root: number, written?: Set<number>) {
  const locals = new Map<number, number>();
  const lists = new Map([[root, 1]]);
  const countHolder = (list: number) => {
    lists.set(list, (lists.get(list) ?? 0) + 1);
    return false;
  };
  code.walk(root, (row) => {
    const local = accessedLocal(code, row);
    if (local === undefined) code.someNested(row, countHolder);
    else {
      locals.set(local, (locals.get(local) ?? 0) + 1);
      if (written && !code.is(row, "local.get")) written.add(local);
    }
  });
  return { locals, lists };
}

/** Whether the row makes or marks an object that is free once the function it stands in ends (#9205). */
const isBoundToFunction = (code: PackedCode, row: number): boolean =>
  code.is(row, "object.temporary") || (code.is(row, "record.new") && code.isMarked(row, "isTemporary"));

function constantRows({ code, globals }: PackedStorage, lists: Iterable<number>): number[] {
  const rows: number[] = [];
  for (const list of lists)
    for (let row = code.start(list); row < code.end(list); row++)
      if (
        (code.is(row, "global.get") && globals[code.word(row, 0)]?.mutable === false) ||
        (code.is(row, "i32.const") && row + 1 < code.end(list) && code.is(row + 1, "call"))
      )
        rows.push(row);
  return rows;
}

/** What moving the arm takes, or undefined where it has to stay. */
function movable(mod: PackedStorage, arm: number, body: ReturnType<typeof usesIn>): Movable | undefined {
  const { code } = mod;
  const written = new Set<number>();
  const own = usesIn(code, arm, written);
  // A write visible outside the arm rules it out before we inspect its nested lists.
  for (const local of written) if (own.locals.get(local) !== body.locals.get(local)) return undefined;
  // Another place of the function that holds one of its lists too would lose the locals that move.
  for (const [list, holders] of own.lists) if (holders !== body.lists.get(list)) return undefined;
  if (escapes(code, code.start(arm), code.end(arm)) || code.some(arm, (row) => isBoundToFunction(code, row)))
    return undefined;
  for (const local of written) if (readsIncoming(code, arm, local)) return undefined;
  return {
    inputs: [...own.locals.keys()].filter((local) => !written.has(local)),
    scratch: [...written],
    constants: constantRows(mod, own.lists.keys()),
  };
}

/** The number that each local of the arm has in the shared function. */
const newLocals = ({ inputs, scratch }: Movable, firstScratch: number): Map<number, number> =>
  new Map([
    ...inputs.map((local, at) => [local, at] as const),
    ...scratch.map((local, at) => [local, firstScratch + at] as const),
  ]);

/** Equal for arms with the same code apart from the numbers of their locals and the values of their constants. */
function codeKey(code: PackedCode, list: number, arm: Movable): string {
  const locals = newLocals(arm, arm.inputs.length);
  const constants = new Set(arm.constants);
  const words: (number | string)[] = [];
  /** A list that the arm holds twice is written once: its constants count once, too. */
  const written = new Map<number, number>();
  const write = (from: number): void => {
    const before = written.get(from);
    if (before !== undefined) {
      words.push("again", before);
      return;
    }
    written.set(from, written.size);
    words.push("(");
    for (let row = code.start(from); row < code.end(from); row++) {
      const local = accessedLocal(code, row);
      if (constants.has(row)) words.push("constant", code.name(row));
      else if (local !== undefined) words.push(code.name(row), locals.get(local)!);
      else {
        const part = code.part(row);
        // Only instructions with nested code share one fixed part where they say the same. What a call says for the
        // truthiness profile is of no more use here.
        if (part && !nests(part)) words.push(codeText({ ...part, truthProfile: undefined }));
        else words.push(code.op[row]!, code.columnWord(row, 0));
        // The second word of a row with a fixed part is only the place of its nested lists.
        if (part) for (const inner of code.nestedIn(row)) write(inner);
        else words.push(code.columnWord(row, 1));
      }
    }
    words.push(")");
  };
  write(list);
  return words.join();
}

/**
 * The arms of each function that can save enough together. The text of an arm costs much more than its shape, and most
 * arms have a shape of their own.
 */
function repeatedArms({ code, functions }: PackedStorage, isFunction: (typeIdx: number) => boolean): Arm[][] {
  const found = functions.map(({ list, typeIdx }) => (isFunction(typeIdx) ? findArms(code, list) : []));
  const counts = new Map<number, number>();
  for (const { shape } of found.flat()) counts.set(shape, (counts.get(shape) ?? 0) + 1);
  return found.map((arms) => arms.filter(({ shape, size }) => savesEnough(counts.get(shape)!, size)));
}

/** The movable arms of the module, those with equal code together. */
function groupArms(mod: PackedStorage, types: ReturnType<typeof indexPhysicalTypes>["entries"]): Group[] {
  const { code } = mod;
  const groups = new Map<string, Group>();
  const armsOf = repeatedArms(mod, (typeIdx) => types[typeIdx]?.definition.kind === "func");
  for (const [owner, fn] of mod.functions.entries()) {
    const signature = types[fn.typeIdx]?.definition;
    const arms = armsOf[owner]!;
    if (signature?.kind !== "func" || !arms.length) continue;
    const { ofProgram } = fn;
    const typeOf = (local: number) => signature.params[local] ?? fn.locals[local - signature.params.length]!.type;
    const body = usesIn(code, fn.list);
    for (const { list, size, results } of arms) {
      const arm = movable(mod, list, body);
      if (!arm) continue;
      const parameters = arm.inputs.map(typeOf);
      const locals = arm.scratch.map((local, at) => ({ name: `scratch_${at}`, type: typeOf(local) }));
      const constantTypes = arm.constants.map(
        (row): ValType => (code.is(row, "global.get") ? mod.globals[code.word(row, 0)]!.type : { kind: "i32" }),
      );
      const key = JSON.stringify([parameters, locals, constantTypes, results, ofProgram]) + codeKey(code, list, arm);
      const group = groups.get(key) ?? { size, results, parameters, locals, constantTypes, ofProgram, sites: [] };
      group.sites.push({ owner, list, ...arm });
      groups.set(key, group);
    }
  }
  return [...groups.values()];
}

/** The function for a group, and the places of the constants that each site passes to it beyond its inputs. */
function sharedFunction(code: PackedCode, group: Group, sites: readonly Site[]) {
  const params = [...group.parameters];
  const passed: number[] = [];
  const parameterOf = new Map<string, number>();
  const site = sites[0]!;
  const parameterAt = new Map<number, number>();
  // Constants equal at all sites stay in the body, and two that change together are one parameter.
  for (const [place, type] of group.constantTypes.entries()) {
    const values = sites.map(({ constants }) => code.word(constants[place]!, 0));
    if (values.every((value) => value === values[0])) continue;
    const key = [code.name(site.constants[place]!), ...values].join();
    let parameter = parameterOf.get(key);
    if (parameter === undefined) {
      parameterOf.set(key, (parameter = params.push(type) - 1));
      passed.push(place);
    }
    parameterAt.set(site.constants[place]!, parameter);
  }
  const locals = newLocals(site, params.length);
  const rewrite = (list: number): NeutralInstr[] =>
    code.rowsOf(list).map((row): NeutralInstr => {
      const parameter = parameterAt.get(row);
      if (parameter !== undefined) return { op: "local.get", index: parameter };
      const op = code.shallow(row) as NeutralInstr;
      const local = accessedLocal(code, row);
      if (local !== undefined) return { ...op, index: locals.get(local)! } as NeutralInstr;
      const nested = Array.from(code.nestedIn(row), rewrite);
      let next = 0;
      return rewriteChildren(op, () => nested[next++]!);
    });
  return { params, passed, body: withoutOrigin(rewrite(site.list)) };
}

/** What changes in one function: the calls that replace arms, and every list that is gone with them. */
interface Edits {
  readonly calls: Map<number, number>;
  readonly gone: Set<number>;
}

function shareOnce<M extends PhysicalModuleStorage<LoweredInstr>>(mod: Packed<M>): Packed<M> {
  const { code } = mod;
  const { entries } = indexPhysicalTypes(mod.types);
  const functions = [...mod.functions];
  const types = [...mod.types];
  const edits = new Map<number, Edits>();
  for (const group of groupArms(mod, entries).sort((a, b) => b.size - a.size)) {
    const sites = group.sites.filter(({ owner, list }) => !edits.get(owner)?.gone.has(list));
    if (!savesEnough(sites.length, group.size)) continue;
    const { params, passed, body } = sharedFunction(code, group, sites);
    if (params.length > MOST_PARAMETERS) continue;
    const funcIdx = functions.length;
    functions.push({
      name: `__shared_arm_${funcIdx}`,
      typeIdx: entries.length + types.length - mod.types.length,
      locals: [...group.locals],
      list: code.pack(body),
      exported: false,
      ...(group.ofProgram && { ofProgram: true }),
    });
    types.push({ kind: "func", params, results: group.results });
    for (const { owner, list, inputs, constants } of sites) {
      const { calls, gone } = edits.get(owner) ?? { calls: new Map(), gone: new Set() };
      const call = atPosition<NeutralInstr>({ op: "call", funcIdx }, firstPosition(code, list));
      const values = inputs.map((index): NeutralInstr => ({ op: "local.get", index }));
      calls.set(list, code.add([...values, ...passed.map((place) => constants[place]!), call]));
      code.innerFirst(list, gone);
      edits.set(owner, { calls, gone });
    }
  }
  if (!edits.size) return mod;
  for (const [owner, { calls }] of edits) {
    const replaceArms = listRewriter(
      code,
      (row) => code.someNested(row, (list) => calls.has(list)),
      (list, child) =>
        code.rowsOf(list).map((row) => code.withNested(row, (inner) => calls.get(inner) ?? child(inner))),
    );
    const fn = functions[owner]!;
    functions[owner] = { ...fn, list: replaceArms(fn.list) };
  }
  return { ...mod, functions, types };
}

/**
 * (#9564) Code that many places repeat becomes one function that they call.
 *
 * An operation whose operand types are unknown writes all its cases at every place. V8 compiles each function when it
 * is first called, so a program that runs once waits for the machine code of each copy. The arms of an `if` are the
 * places to cut: the usual case mostly stands before them, and an arm takes nothing from the operand stack and leaves only its result.
 */
export function shareArms<M extends PhysicalModuleStorage<LoweredInstr>>(mod: Packed<M>): Packed<M> {
  // The index of an imported function or global would come before those of the module's own.
  if (mod.imports.length) return mod;
  // A shared arm can hold arms that it shares with others. Each round makes the module smaller, so there is a last one.
  for (let shared = mod; ; ) {
    const next = shareOnce(shared);
    if (next === shared) return shared;
    shared = next;
  }
}
