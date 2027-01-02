// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A recursion without end throws a RangeError that the program can catch. WebAssembly's own stack overflow is no
 * exception of the program: neither its handlers nor `catch_all` get it.
 *
 *     function f() { f(); }  try { f(); } catch (e) {}
 *
 *     f:    own = level; if (own) { if (own > LIMIT) throw RangeError; level = own + the size of a frame of f }  …
 *           level = own; return
 *     try:  before = level; if (!before) level = 1; try { … level = before } catch { level = before; … }
 *
 * Outside of every `try` the level is 0 and nothing is counted: there an overflow ends the program either way.
 */
import { guardedCycles } from "../../shared/contracts/guarded-cycles.js";
import { STACK_DEEPER } from "../../shared/contracts/stack-depth-abi.js";
import {
  atPosition,
  type BlockType,
  type FuncHandle,
  type LocalDef,
  SOURCE_POS,
  type SourcePos,
  type ValType,
} from "../model/instructions.js";
import { isTailCall, replaceChildren, someInstruction, walkInstructionDag } from "../model/instruction-walk.js";
import type { FuncTypeDef, WasmFunction } from "../model/module-records.js";
import type { NeutralInstr, TryTable } from "../model/neutral-instructions.js";
import {
  type CallingProgram,
  callsIn,
  callsLibrary,
  callsOf,
  isOwn,
  type OwnFunctions,
  targetOf,
} from "./call-targets.js";
import { countingPlaces } from "./counting-places.js";
import { frameSizes } from "./frame-size.js";
import { StoredBodies } from "./stored-bodies.js";
import { headOf, isStored, lookAtBody } from "./stored-body.js";
import type { PhysicalModuleStorage } from "./module-reservations.js";
import { indexPhysicalTypes } from "./type-layout.js";
import { importCount, physicalFunctionType } from "./validate-module.js";

/**
 * V8 has 984 KB unless it is told otherwise. The rest is for what was there before the first `try`, for who calls the
 * program, and where an estimate is too low: by up to a tenth in the programs measured (#11041).
 */
const LIMIT = 760_000;

/** The functions of a library until they run one of the program, such as the callback of a sort. */
const LIBRARY_FRAMES = 256;
/**
 * A level may take 34 KB then of the stack that a program linked with a library has (`DEEP_STACK_C`): clang's frames are
 * large without the optimizer, 16 KB for a level of a proxy's handler.
 */
const LIMIT_ON_LIBRARY = 1_500_000;

const I32: ValType = { kind: "i32" };

/**
 * `program` with its depth counted, where a recursion can end in a handler. `overflow` throws the RangeError. Of a
 * program on a library only the `own` functions count: a recursion through others is counted where these call them.
 */
export function countStackDepth<M extends PhysicalModuleStorage<NeutralInstr>>(
  program: M,
  overflow: FuncHandle,
  own?: OwnFunctions,
): M {
  const calling: CallingProgram = { ...program, own };
  const calls = callsOf(calling);
  const tries = triesOf(calling);
  const { recursive, leads } = guardedCycles(calls.all, tries);
  if (!tries.some(leads)) return program;
  const imports = importCount(program, "func");
  const level = importCount(program, "global") + program.globals.length;
  const sizes = frameSizes(program);
  const { entries, atCall } = countingPlaces(recursive, calls, (index) => sizes[index - imports]!);
  const isGuard = ({ body }: TryTable<NeutralInstr>) => leads(callsIn(calling, body));
  const stored = new StoredBodies();
  const functions = program.functions.map((fn, position) => {
    if (!isOwn(calling, position)) return fn;
    const index = imports + position;
    const bytesAt = (instr: NeutralInstr): number | undefined => {
      const target = targetOf(calling, instr);
      const bytes = target === undefined ? undefined : atCall(index, target);
      return recursive.has(index) && callsLibrary(calling, instr) ? (bytes ?? 0) + LIBRARY_FRAMES : bytes;
    };
    const depth: Depth = { level, deeper: imports + program.functions.length, isGuard, bytesAt };
    const parameters = physicalFunctionType(program, fn.typeIdx);
    const counted = new CountedFunction(fn, parameters, depth).withDepth(entries.get(index));
    if (isStored(fn)) stored.add(counted);
    return counted;
  });
  const deeper: WasmFunction<NeutralInstr> = {
    name: STACK_DEEPER,
    typeIdx: indexPhysicalTypes(program.types).entries.length,
    locals: [{ name: "$own", type: I32 }],
    body: deeperBody(level, overflow, own ? LIMIT_ON_LIBRARY : LIMIT),
    exported: false,
  };
  const type: FuncTypeDef = { kind: "func", name: "$stack_deeper_type", params: [I32], results: [I32] };
  const global = { name: "$stack_level", type: I32, mutable: true, init: [constant(0)] };
  return {
    ...program,
    types: [...program.types, type],
    functions: [...functions, deeper],
    globals: [...program.globals, global],
  };
}

/** Goes as many bytes deeper as its parameter says, if a `try` is running. Answers the level of its caller. */
const deeperBody = (level: number, overflow: FuncHandle, limit: number): NeutralInstr[] => [
  { op: "global.get", index: level },
  { op: "local.tee", index: 1 },
  when([
    { op: "local.get", index: 1 },
    constant(limit),
    { op: "i32.gt_s" },
    when([constant(0), { op: "global.set", index: level }, { op: "call", funcIdx: overflow }]),
    { op: "local.get", index: 1 },
    { op: "local.get", index: 0 },
    { op: "i32.add" },
    { op: "global.set", index: level },
  ]),
  { op: "local.get", index: 1 },
];

/** What each `try` runs. */
function triesOf(program: CallingProgram): readonly ReadonlySet<number>[] {
  const tries: ReadonlySet<number>[] = [];
  for (const fn of program.functions.filter((_, position) => isOwn(program, position)))
    walkInstructionDag(lookAtBody(fn), (instr) => {
      if (instr.op === "try_table") tries.push(callsIn(program, instr.body));
    });
  return tries;
}

interface Depth {
  /** The global. */
  readonly level: number;
  /** The function that counts ({@link deeperBody}). */
  readonly deeper: number;
  /** Whether a recursion can end in the handlers of a `try`. */
  readonly isGuard: (instr: TryTable<NeutralInstr>) => boolean;
  /** The bytes that a call counts, if it does. */
  readonly bytesAt: (instr: NeutralInstr) => number | undefined;
}

/** A place that a branch or a handler goes on at. */
interface Label {
  /** How many `try`s are open there. */
  readonly tries: number;
  isTarget?: true;
  /** The local that keeps the level of the code around it, once a handler goes on there. */
  before?: number;
}

class CountedFunction {
  private readonly locals: LocalDef[];
  private readonly body: readonly NeutralInstr[];
  /** The local that keeps the level of the caller. */
  private own: number | undefined;
  /** The local that keeps the level around a call that counts. */
  private callLevel: number | undefined;

  constructor(
    private readonly fn: WasmFunction<NeutralInstr>,
    private readonly signature: FuncTypeDef,
    private readonly depth: Depth,
  ) {
    this.locals = [...fn.locals];
    this.body = lookAtBody(fn);
  }

  withDepth(frame: number | undefined): WasmFunction<NeutralInstr> {
    const { fn, signature } = this;
    const end: Label = { tries: 0 };
    const code = frame === undefined ? this.code(this.body, [end], []) : this.entered(frame, end);
    if (this.locals.length === fn.locals.length) return fn;
    const whole = end.isTarget ? this.landing(end, { op: "block", blockType: resultOf(signature), body: code }) : code;
    const body = this.own === undefined ? whole : [...whole, ...this.write(this.own)];
    return { ...headOf(fn), locals: this.locals, body };
  }

  /**
   * The body, counting `frame` bytes once it is known that there is something to do. Many a setup of the runtime only
   * finds that it is done, and `withoutFinishedSetups` knows it by that question.
   */
  private entered(frame: number, end: Label): NeutralInstr[] {
    const { body } = this;
    this.own = this.newLocal("own_level");
    const place = firstPosition(body);
    const enter = this.enter(this.own, frame).map((instr) => atPosition(instr, place));
    const at = Math.max(
      0,
      body.findIndex((instr) => isWork(instr) && !endsInThrow(instr)),
    );
    const question = body
      .slice(0, at)
      .map((instr) =>
        endsInThrow(instr) ? { ...instr, then: [...enter, ...this.code(instr.then, [{ tries: 0 }, end], [])] } : instr,
      );
    return [...question, ...enter, ...this.code(body.slice(at), [end], [])];
  }

  private newLocal(name: string): number {
    this.locals.push({ name: `$${name}_${this.locals.length}`, type: I32 });
    return this.signature.params.length + this.locals.length - 1;
  }

  private read = (local: number): NeutralInstr[] => [
    { op: "global.get", index: this.depth.level },
    { op: "local.set", index: local },
  ];
  private write = (local: number): NeutralInstr[] => [
    { op: "local.get", index: local },
    { op: "global.set", index: this.depth.level },
  ];

  /** Keeps the level in `own` and goes `bytes` deeper. */
  private enter = (own: number, bytes: number): NeutralInstr[] => [
    constant(bytes),
    { op: "call", funcIdx: this.depth.deeper },
    { op: "local.set", index: own },
  ];

  private counted(call: NeutralInstr, bytes: number): NeutralInstr[] {
    this.callLevel ??= this.newLocal("call_level");
    const enter = this.enter(this.callLevel, bytes).map((instr) => atPosition(instr, call[SOURCE_POS]));
    return [...enter, call, ...this.write(this.callLevel)];
  }

  /** `labels`: those around `body`, innermost first. `tries`: the locals that keep the level around each open `try`. */
  private code(body: readonly NeutralInstr[], labels: readonly Label[], tries: readonly number[]): NeutralInstr[] {
    return body.flatMap((instr) => {
      if (instr.op === "return" || isTailCall(instr)) return [...this.leaving(tries), instr];
      switch (instr.op) {
        case "br":
          return [...this.jumping(labels, tries, [instr.depth]), instr];
        case "br_if":
        case "br_on_non_null": {
          const left = this.jumping(labels, tries, [instr.depth]);
          return left.length ? [...left, instr, ...this.guard()] : [instr];
        }
        case "br_table":
          return [...this.jumping(labels, tries, [...instr.targets, instr.defaultDepth]), instr];
        case "try_table":
          if (this.depth.isGuard(instr)) return this.guarded(instr, labels, tries);
      }
      const bytes = this.depth.bytesAt(instr);
      if (bytes !== undefined) return this.counted(instr, bytes);
      const label: Label = { tries: tries.length };
      const next = replaceChildren<NeutralInstr>(instr, (children) => this.code(children, [label, ...labels], tries));
      return this.landing(label, next);
    });
  }

  /** What stands before an exit from the function. */
  private leaving(tries: readonly number[]): NeutralInstr[] {
    const level = this.own ?? tries[0];
    return level === undefined ? [] : this.write(level);
  }

  /**
   * What stands before a branch to one of `targets`: the level around the outermost `try` that all of them leave. One
   * that leaves more puts its level back where it lands.
   */
  private jumping(labels: readonly Label[], tries: readonly number[], targets: readonly number[]): NeutralInstr[] {
    const landings = targets.map((target) => labels[target]!);
    const most = Math.max(...landings.map((label) => label.tries));
    for (const label of landings) {
      label.isTarget = true;
      if (label.tries < most) label.before ??= this.newLocal("landing_level");
    }
    const level = tries[most];
    return level === undefined ? [] : this.write(level);
  }

  /** Written without an `if`, by whose place a profile names an arm. */
  private guard = (): NeutralInstr[] => [
    { op: "global.get", index: this.depth.level },
    { op: "global.get", index: this.depth.level },
    { op: "i32.eqz" },
    { op: "i32.add" },
    { op: "global.set", index: this.depth.level },
  ];

  private guarded(instr: TryTable<NeutralInstr>, labels: readonly Label[], tries: readonly number[]): NeutralInstr[] {
    for (const { depth } of instr.catches) {
      const handler = labels[depth]!;
      handler.isTarget = true;
      handler.before ??= this.newLocal("handler_level");
    }
    const before = this.newLocal("try_level");
    const label: Label = { tries: tries.length };
    const body = this.code(instr.body, [label, ...labels], [...tries, before]);
    return [...this.read(before), ...this.guard(), ...this.landing(label, { ...instr, body }), ...this.write(before)];
  }

  /** `instr`, behind which a handler may go on: it has whatever level the exception left. */
  private landing({ before }: Label, instr: NeutralInstr): NeutralInstr[] {
    if (before === undefined) return [instr];
    if (instr.op === "loop") return [...this.read(before), { ...instr, body: [...this.write(before), ...instr.body] }];
    return [...this.read(before), instr, ...this.write(before)];
  }
}

const QUESTION: ReadonlySet<string> = new Set(["global.get", "i32.const", "i32.eq", "if", "return"]);
const isWork = (instr: NeutralInstr): boolean => someInstruction([instr], ({ op }) => !QUESTION.has(op));
/** An arm that nothing goes on behind, so what it counts ends with it. */
const endsInThrow = (instr: NeutralInstr): instr is Extract<NeutralInstr, { op: "if" }> =>
  instr.op === "if" &&
  !instr.else &&
  instr.then.at(-1)?.op === "throw" &&
  !someInstruction(instr.then, ({ op }) => op.startsWith("br"));
const constant = (value: number): NeutralInstr => ({ op: "i32.const", value });
const when = (then: NeutralInstr[]): NeutralInstr => ({ op: "if", blockType: { kind: "empty" }, then });
const resultOf = ({ results }: FuncTypeDef): BlockType =>
  results[0] ? { kind: "val", type: results[0] } : { kind: "empty" };

function firstPosition(body: readonly NeutralInstr[]): SourcePos | undefined {
  let first: SourcePos | undefined;
  walkInstructionDag(body, (instr) => (first ??= instr[SOURCE_POS]));
  return first;
}
