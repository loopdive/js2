// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isLocalAccess, rewriteChildren, walkChildren, walkInstructionDag } from "../model/instruction-walk.js";
import { atPosition, type LocalDef, type ValType } from "../model/instructions.js";
import {
  accesses,
  type CodeUses,
  codeKey,
  codeUses,
  escaped,
  firstPosition,
  incomingLocals,
  ownUses,
  replaceLists,
  withoutPositions,
} from "../model/movable-code.js";
import type { NeutralInstr } from "../model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "./module-reservations.js";
import { indexPhysicalTypes } from "./type-layout.js";

type Code = NeutralInstr[];
type Module = PhysicalModuleStorage<NeutralInstr>;
type Constant = Extract<NeutralInstr, { op: "i32.const" | "global.get" }>;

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
/** A shared arm can hold arms that it shares with others. */
const ROUNDS = 4;

/** One `if` arm that can move into a function. */
interface Site {
  /** The place of its function. */
  readonly owner: number;
  readonly arm: Code;
  readonly size: number;
  /** The locals it reads and never writes, which become parameters. */
  readonly inputs: readonly number[];
  /** The locals that only it uses, which move with it. */
  readonly scratch: readonly number[];
  /** The immutable globals and the numbers for calls, in which sites may differ. */
  readonly constants: readonly Constant[];
}

/** Sites with the same code apart from their constants. */
interface Group {
  readonly parameters: readonly ValType[];
  readonly locals: readonly LocalDef[];
  readonly constantTypes: readonly ValType[];
  readonly results: ValType[];
  readonly sites: Site[];
}

/** The arms of the body, each with its instructions as often as they are emitted. */
function findArms(body: Code) {
  const sizes = new Map<Code, number>();
  const arms: { arm: Code; size: number; results: ValType[] }[] = [];
  const measure = (list: Code): number => {
    const known = sizes.get(list);
    if (known !== undefined) return known;
    let size = list.length;
    for (const op of list) {
      walkChildren(op, (child) => void (size += measure(child)));
      if (op.op !== "if" || op.blockType.kind === "type") continue;
      const results = op.blockType.kind === "val" ? [op.blockType.type] : [];
      for (const arm of op.else ? [op.then, op.else] : [op.then]) arms.push({ arm, size: measure(arm), results });
    }
    sizes.set(list, size);
    return size;
  };
  measure(body);
  return arms.filter(({ size }) => size >= SMALLEST && size <= LARGEST);
}

function movableConstants(mod: Module, lists: Iterable<Code>): Constant[] {
  const constants = new Set<Constant>();
  for (const list of lists)
    for (const [at, op] of list.entries())
      if (
        (op.op === "global.get" && mod.globals[op.index]?.mutable === false) ||
        (op.op === "i32.const" && list[at + 1]?.op === "call")
      )
        constants.add(op);
  return [...constants];
}

/** What moving the arm takes, or undefined where it has to stay. */
function movableArm(mod: Module, arm: Code, body: CodeUses): Omit<Site, "owner" | "size"> | undefined {
  const own = ownUses(arm, body);
  if (!own || escaped(arm)) return undefined;
  const { used, written } = accesses(arm);
  const incoming = incomingLocals(arm);
  for (const local of written)
    if (incoming.has(local) || own.locals.get(local) !== body.locals.get(local)) return undefined;
  return {
    arm,
    inputs: [...used].filter((local) => !written.has(local)),
    scratch: [...written],
    constants: movableConstants(mod, own.lists.keys()),
  };
}

/** The arm with its locals renumbered and each constant replaced by what `constant` answers for its place. */
function rewriteArm(site: Site, constant: (index: number, op: Constant) => NeutralInstr, firstScratch: number): Code {
  const locals = new Map([
    ...site.inputs.map((local, at) => [local, at] as const),
    ...site.scratch.map((local, at) => [local, firstScratch + at] as const),
  ]);
  const constants = new Map<NeutralInstr, number>(site.constants.map((op, at) => [op, at]));
  const rewrite = (list: Code): Code =>
    list.map((op) => {
      if (isLocalAccess(op)) return { ...op, index: locals.get(op.index)! };
      const place = constants.get(op);
      return place === undefined ? rewriteChildren(op, rewrite) : constant(place, op as Constant);
    });
  return rewrite(site.arm);
}

/** The movable arms of the module, those with equal code together. */
function groupArms(mod: Module, types: ReturnType<typeof indexPhysicalTypes>["entries"]): Group[] {
  const groups = new Map<string, Group>();
  for (const [owner, fn] of mod.functions.entries()) {
    const signature = types[fn.typeIdx]?.definition;
    if (signature?.kind !== "func") continue;
    const typeOf = (local: number) => signature.params[local] ?? fn.locals[local - signature.params.length]!.type;
    const body = codeUses(fn.body);
    for (const { arm, size, results } of findArms(fn.body)) {
      const movable = movableArm(mod, arm, body);
      if (!movable) continue;
      const site: Site = { owner, size, ...movable };
      const parameters = site.inputs.map(typeOf);
      const locals = site.scratch.map((local, at) => ({ name: `scratch_${at}`, type: typeOf(local) }));
      const constantTypes = site.constants.map(
        (op): ValType => (op.op === "global.get" ? mod.globals[op.index]!.type : { kind: "i32" }),
      );
      const code = rewriteArm(site, (index) => ({ op: "local.get", index: -1 - index }), site.inputs.length);
      const key = codeKey([parameters, locals, constantTypes, results, code]);
      const group = groups.get(key);
      if (group) group.sites.push(site);
      else groups.set(key, { parameters, locals, constantTypes, results, sites: [site] });
    }
  }
  return [...groups.values()];
}

/** The function for a group, and what each site passes to it beyond its inputs. */
function sharedFunction(group: Group, sites: readonly Site[]) {
  const params = [...group.parameters];
  const passed: number[] = [];
  const parameterOf = new Map<string, number>();
  // Constants equal at all sites stay in the body, and two that change together are one parameter.
  const places = group.constantTypes.map((type, place): number | undefined => {
    const values = sites.map(({ constants }) => codeKey(constants[place]));
    if (values.every((value) => value === values[0])) return undefined;
    const key = values.join();
    let parameter = parameterOf.get(key);
    if (parameter === undefined) {
      parameter = params.push(type) - 1;
      parameterOf.set(key, parameter);
      passed.push(place);
    }
    return parameter;
  });
  const constant = (place: number, op: Constant): NeutralInstr => {
    const index = places[place];
    return index === undefined ? op : { op: "local.get", index };
  };
  return { params, passed, body: withoutPositions(rewriteArm(sites[0]!, constant, params.length)) };
}

/** What changes in one function: the calls that replace arms, and every list that is gone with them. */
interface Edits {
  readonly calls: Map<Code, Code>;
  readonly gone: Set<Code>;
}

function shareOnce<M extends Module>(mod: M, name: (index: number) => string): M {
  const { entries } = indexPhysicalTypes(mod.types);
  const functions = [...mod.functions];
  const types = [...mod.types];
  const edits = new Map<number, Edits>();
  const largestFirst = groupArms(mod, entries).sort((a, b) => b.sites[0]!.size - a.sites[0]!.size);
  for (const group of largestFirst) {
    const sites = group.sites.filter(({ owner, arm }) => !edits.get(owner)?.gone.has(arm));
    if ((sites.length - 1) * group.sites[0]!.size < SMALLEST_SAVING) continue;
    const { params, passed, body } = sharedFunction(group, sites);
    if (params.length > MOST_PARAMETERS) continue;
    const funcIdx = functions.length;
    functions.push({
      name: name(functions.length),
      typeIdx: entries.length + types.length - mod.types.length,
      locals: [...group.locals],
      body,
      exported: false,
    });
    types.push({ kind: "func", params, results: group.results });
    for (const { owner, arm, inputs, constants } of sites) {
      const values = inputs.map((index): NeutralInstr => ({ op: "local.get", index }));
      const call = atPosition<NeutralInstr>({ op: "call", funcIdx }, firstPosition(arm));
      const { calls, gone } = edits.get(owner) ?? { calls: new Map(), gone: new Set() };
      calls.set(arm, [...values, ...passed.map((place) => constants[place]!), call]);
      gone.add(arm);
      walkInstructionDag(arm, (op) => walkChildren(op, (child) => gone.add(child)));
      edits.set(owner, { calls, gone });
    }
  }
  if (!edits.size) return mod;
  for (const [owner, { calls }] of edits) {
    const fn = functions[owner]!;
    functions[owner] = { ...fn, body: replaceLists(fn.body, calls) };
  }
  return { ...mod, functions, types };
}

/**
 * (#9564) Code that many places repeat becomes one function that they call.
 *
 * An operation whose operand types are unknown writes all its cases at every place. V8 compiles each function when it
 * is first called, so a program that runs once waits for the machine code of each copy. The arms of an `if` are the
 * places to cut: the usual case mostly stands before them, and an arm starts and ends with an empty operand stack.
 */
export function shareArms<M extends Module>(mod: M): M {
  // The index of an imported function or global would come before those of the module's own.
  if (mod.imports.length) return mod;
  const first = mod.functions.length;
  let shared = mod;
  for (let round = 0; round < ROUNDS; round++) {
    const next = shareOnce(shared, (index) => `__shared_arm_${index - first}`);
    if (next === shared) break;
    shared = next;
  }
  return shared;
}
