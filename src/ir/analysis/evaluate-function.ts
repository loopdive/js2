// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9585) Runs a function of the program while compiling, for operands that are constants. It knows only instructions that
 * read nothing but numbers and do nothing else, and gives up at the first other one it reaches. So an answer never leaves
 * an effect out, and a function that throws or prints on some other way can still be answered on this one.
 */
import type {
  IrBlock,
  IrConst,
  IrFunction,
  IrInstr,
  IrInstrCall,
  IrInstrForLoop,
  IrInstrSwitch,
  IrInstrWhileLoop,
  IrLabelId,
  IrValueId,
} from "../core/nodes.js";
import { foldNumberFunction, foldOperator, truthOf } from "./operator-results.js";

/** The instructions one answer may take, and all answers of a program together. */
const MAX_STEPS = 50_000;
const MAX_PROGRAM_STEPS = 1_000_000;
/**
 * The lists of instructions inside each other, those of the callers included. Each takes a few frames of the compiler's
 * own stack, which must never be what decides whether there is an answer.
 */
const MAX_NESTING = 300;

/** What one answer has taken so far. */
interface Effort {
  stepsLeft: number;
  nesting: number;
}

const NUMBERS: ReadonlySet<IrConst["kind"]> = new Set(["f64", "i32", "i64", "bool"]);

/** How a list of instructions ends that does not run to its last one. */
type Exit =
  | { readonly kind: "return"; readonly value: IrValueId | null }
  | { readonly kind: "break" | "continue"; readonly label: IrLabelId };

/** A failed constant evaluation unwinds its frames without building a fresh error stack for every miss. */
const UNKNOWN = new Error("Unknown constant");

export class FunctionEvaluator {
  private stepsLeft = MAX_PROGRAM_STEPS;

  constructor(
    private readonly calleeOf: (call: IrInstrCall) => IrFunction | undefined,
    private readonly globalValue: (instr: IrInstr) => IrConst | undefined,
  ) {}

  /** What `call` answers with `operands`, or nothing if that is not known. */
  answerOf(call: IrInstrCall, operands: readonly IrConst[]): IrConst | undefined {
    const steps = Math.min(MAX_STEPS, this.stepsLeft);
    const effort: Effort = { stepsLeft: steps, nesting: 0 };
    try {
      return this.call(call, operands, effort);
    } catch (error) {
      if (error === UNKNOWN) return undefined;
      throw error;
    } finally {
      this.stepsLeft -= steps - effort.stepsLeft;
    }
  }

  private call(call: IrInstrCall, operands: readonly IrConst[], effort: Effort): IrConst {
    const callee = this.calleeOf(call);
    if (!callee) throw UNKNOWN;
    const nested = (inner: IrInstrCall, values: readonly IrConst[]) => this.call(inner, values, effort);
    return new Frame(callee, operands, effort, nested, this.globalValue).run();
  }
}

/** One call of a function. */
class Frame {
  private readonly values = new Map<IrValueId, IrConst>();
  private readonly slots: (IrConst | undefined)[] = [];

  constructor(
    private readonly fn: IrFunction,
    operands: readonly IrConst[],
    private readonly effort: Effort,
    private readonly call: (call: IrInstrCall, operands: readonly IrConst[]) => IrConst,
    private readonly globalValue: (instr: IrInstr) => IrConst | undefined,
  ) {
    fn.params.forEach(({ value }, index) => this.values.set(value, operands[index]!));
  }

  run(): IrConst {
    const blocks = new Map(this.fn.blocks.map((block) => [block.id, block]));
    let block: IrBlock = this.fn.blocks[0]!;
    for (;;) {
      this.step();
      const exit = this.list(block.instrs);
      if (exit) return this.returned(exit.kind === "return" ? exit.value : null);
      const end = block.terminator;
      if (end.kind === "return") return this.returned(end.values[0] ?? null);
      if (end.kind === "unreachable") throw UNKNOWN;
      const branch = end.kind === "br" ? end.branch : this.isTrue(end.condition) ? end.ifTrue : end.ifFalse;
      block = blocks.get(branch.target)!;
      this.assign(block.blockArgs, branch.args);
    }
  }

  private returned(value: IrValueId | null): IrConst {
    if (value === null) throw UNKNOWN;
    return this.valueOf(value);
  }

  private step(): void {
    if (this.effort.stepsLeft === 0) throw UNKNOWN;
    this.effort.stepsLeft--;
  }

  private valueOf(id: IrValueId): IrConst {
    const value = this.values.get(id);
    if (!value) throw UNKNOWN;
    return value;
  }

  private isTrue(id: IrValueId): boolean {
    const truth = truthOf(this.valueOf(id));
    if (truth === undefined) throw UNKNOWN;
    return truth;
  }

  /** Reads all of `from` before it changes any of `to`. */
  private assign(to: readonly IrValueId[], from: readonly IrValueId[]): void {
    const values = from.map((id) => this.valueOf(id));
    to.forEach((id, index) => this.values.set(id, values[index]!));
  }

  private list(instrs: readonly IrInstr[]): Exit | undefined {
    if (this.effort.nesting === MAX_NESTING) throw UNKNOWN;
    this.effort.nesting++;
    let exit: Exit | undefined;
    for (let index = 0; !exit && index < instrs.length; index++) {
      this.step();
      exit = this.control(instrs[index]!);
    }
    this.effort.nesting--;
    return exit;
  }

  private control(instr: IrInstr): Exit | undefined {
    switch (instr.kind) {
      case "early.return":
        return { kind: "return", value: instr.value };
      case "br.label":
        return { kind: instr.mode, label: instr.label };
      case "if.stmt":
        return this.list(this.isTrue(instr.cond) ? instr.then : instr.else);
      case "if": {
        const taken = this.isTrue(instr.cond);
        const exit = this.list(taken ? instr.then : instr.else);
        if (!exit) this.values.set(instr.result!, this.valueOf(taken ? instr.thenValue : instr.elseValue));
        return exit;
      }
      case "labeled.block":
        return behind(this.list(instr.body), instr.label);
      case "switch":
        return this.switch(instr);
      case "while.loop":
      case "for.loop":
        return this.loop(instr);
      case "slot.write":
        this.slots[instr.slotIndex] = this.valueOf(instr.value);
        return undefined;
      default:
        this.values.set(instr.result!, this.result(instr));
        return undefined;
    }
  }

  private loop(loop: IrInstrWhileLoop | IrInstrForLoop): Exit | undefined {
    const params = (loop.params ?? []).map(({ result }) => result!);
    this.assign(params, loop.inits ?? []);
    const testsLast = loop.kind === "while.loop" && loop.postCond === true;
    for (;;) {
      this.step();
      if (!testsLast && !this.goesOn(loop)) return undefined;
      const exit = this.list(loop.body);
      if (exit && !(exit.kind === "continue" && exit.label === loop.loopLabel)) return behind(exit, loop.loopLabel);
      if (loop.kind === "for.loop") this.unbroken(loop.update);
      if (testsLast && !this.goesOn(loop)) return undefined;
      this.assign(params, loop.nexts ?? []);
    }
  }

  private goesOn({ cond, condValue }: IrInstrWhileLoop | IrInstrForLoop): boolean {
    this.unbroken(cond);
    return this.isTrue(condValue);
  }

  private unbroken(instrs: readonly IrInstr[]): void {
    if (this.list(instrs)) throw UNKNOWN;
  }

  private switch({ disc, tests, bodies, breakLabel }: IrInstrSwitch): Exit | undefined {
    const value = this.valueOf(disc);
    if (value.kind !== "f64" && value.kind !== "i32") throw UNKNOWN;
    const matching = tests.findIndex((test) => test === value.value);
    const first = matching < 0 ? tests.indexOf(null) : matching;
    if (first < 0) return undefined;
    for (const body of bodies.slice(first)) {
      const exit = this.list(body);
      if (exit) return behind(exit, breakLabel);
    }
    return undefined;
  }

  private result(instr: IrInstr): IrConst {
    const value = instr.result === null ? undefined : this.answer(instr);
    if (!value || !NUMBERS.has(value.kind)) throw UNKNOWN;
    return value;
  }

  private answer(instr: IrInstr): IrConst | null | undefined {
    const valueIn = (id: IrValueId): IrConst => this.valueOf(id);
    switch (instr.kind) {
      case "const":
        return instr.value;
      case "binary":
      case "unary":
        return foldOperator(instr, valueIn);
      case "intrinsic":
        return foldNumberFunction(instr, valueIn);
      case "select":
        return this.valueOf(this.isTrue(instr.condition) ? instr.whenTrue : instr.whenFalse);
      case "slot.read":
        return this.slots[instr.slotIndex];
      case "call":
        return foldNumberFunction(instr, valueIn) ?? this.call(instr, instr.args.map(valueIn));
      default:
        return this.globalValue(instr);
    }
  }
}

/** How the code behind a frame named `label` goes on. */
const behind = (exit: Exit | undefined, label: IrLabelId | undefined): Exit | undefined =>
  exit?.kind === "break" && exit.label === label ? undefined : exit;
