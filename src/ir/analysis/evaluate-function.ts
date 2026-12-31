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
/** Bound suspended frames as well as work. Recursive calls and nested control lists share the tighter limit. */
const MAX_FRAMES = 4096;
const MAX_NESTING = 300;

interface Invocation {
  readonly call: IrInstrCall;
  readonly operands: readonly IrConst[];
}

/** A frame suspends at a direct call and receives its numeric result when the callee returns. */
type Evaluation<T> = Generator<Invocation, T, IrConst>;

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
    const effort: Effort = { stepsLeft: steps, nesting: 1 };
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
    const active = new Set<IrFunction>();
    const stack: { fn: IrFunction; frame: Evaluation<IrConst>; recursive: boolean }[] = [];
    let next: Invocation = { call, operands };
    for (;;) {
      const fn = this.calleeOf(next.call);
      if (!fn || stack.length === MAX_FRAMES) throw UNKNOWN;
      const recursive = active.has(fn);
      if (recursive) {
        if (effort.nesting === MAX_NESTING) throw UNKNOWN;
        effort.nesting++;
      } else active.add(fn);
      const frame = new Frame(fn, next.operands, effort, this.globalValue).run();
      stack.push({ fn, frame, recursive });
      let answer = frame.next();
      while (answer.done) {
        const finished = stack.pop()!;
        if (finished.recursive) effort.nesting--;
        else active.delete(finished.fn);
        const caller = stack.at(-1);
        if (!caller) return answer.value;
        answer = caller.frame.next(answer.value);
      }
      next = answer.value;
    }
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
    private readonly globalValue: (instr: IrInstr) => IrConst | undefined,
  ) {
    fn.params.forEach(({ value }, index) => this.values.set(value, operands[index]!));
  }

  *run(): Evaluation<IrConst> {
    const blocks = this.fn.blocks.length > 1 ? new Map(this.fn.blocks.map((block) => [block.id, block])) : undefined;
    let block: IrBlock = this.fn.blocks[0]!;
    for (;;) {
      this.step();
      const exit = yield* this.execute(block.instrs);
      if (exit) return this.returned(exit.kind === "return" ? exit.value : null);
      const end = block.terminator;
      if (end.kind === "return") return this.returned(end.values[0] ?? null);
      if (end.kind === "unreachable") throw UNKNOWN;
      const branch = end.kind === "br" ? end.branch : this.isTrue(end.condition) ? end.ifTrue : end.ifFalse;
      if (blocks) block = blocks.get(branch.target)!;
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

  /** Nested control stays on the compiler's stack. Direct calls suspend the outer list instead. */
  private *list(instrs: readonly IrInstr[]): Evaluation<Exit | undefined> {
    if (this.effort.nesting === MAX_NESTING) throw UNKNOWN;
    this.effort.nesting++;
    const exit = yield* this.execute(instrs);
    this.effort.nesting--;
    return exit;
  }

  private *execute(instrs: readonly IrInstr[]): Evaluation<Exit | undefined> {
    let exit: Exit | undefined;
    for (let index = 0; !exit && index < instrs.length; index++) {
      this.step();
      const instr = instrs[index]!;
      switch (instr.kind) {
        case "early.return":
          return { kind: "return", value: instr.value };
        case "br.label":
          return { kind: instr.mode, label: instr.label };
        case "if.stmt":
          exit = yield* this.list(this.isTrue(instr.cond) ? instr.then : instr.else);
          break;
        case "if": {
          const taken = this.isTrue(instr.cond);
          exit = yield* this.list(taken ? instr.then : instr.else);
          if (!exit) this.values.set(instr.result!, this.valueOf(taken ? instr.thenValue : instr.elseValue));
          break;
        }
        case "labeled.block":
          exit = behind(yield* this.list(instr.body), instr.label);
          break;
        case "switch":
          exit = yield* this.switch(instr);
          break;
        case "while.loop":
        case "for.loop":
          exit = yield* this.loop(instr);
          break;
        case "slot.write":
          this.slots[instr.slotIndex] = this.valueOf(instr.value);
          break;
        default: {
          if (instr.result === null) throw UNKNOWN;
          const value =
            instr.kind === "call" && instr.target.binding.kind === "unit"
              ? yield { call: instr, operands: instr.args.map((id) => this.valueOf(id)) }
              : this.answer(instr);
          if (!value || !NUMBERS.has(value.kind)) throw UNKNOWN;
          this.values.set(instr.result, value);
        }
      }
    }
    return exit;
  }

  private *loop(loop: IrInstrWhileLoop | IrInstrForLoop): Evaluation<Exit | undefined> {
    const params = (loop.params ?? []).map(({ result }) => result!);
    this.assign(params, loop.inits ?? []);
    const testsLast = loop.kind === "while.loop" && loop.postCond === true;
    for (;;) {
      this.step();
      if (!testsLast && !(yield* this.goesOn(loop))) return undefined;
      const exit = yield* this.list(loop.body);
      if (exit && !(exit.kind === "continue" && exit.label === loop.loopLabel)) return behind(exit, loop.loopLabel);
      if (loop.kind === "for.loop") yield* this.unbroken(loop.update);
      if (testsLast && !(yield* this.goesOn(loop))) return undefined;
      this.assign(params, loop.nexts ?? []);
    }
  }

  private *goesOn({ cond, condValue }: IrInstrWhileLoop | IrInstrForLoop): Evaluation<boolean> {
    yield* this.unbroken(cond);
    return this.isTrue(condValue);
  }

  private *unbroken(instrs: readonly IrInstr[]): Evaluation<void> {
    if (yield* this.list(instrs)) throw UNKNOWN;
  }

  private *switch({ disc, tests, bodies, breakLabel }: IrInstrSwitch): Evaluation<Exit | undefined> {
    const value = this.valueOf(disc);
    if (value.kind !== "f64" && value.kind !== "i32") throw UNKNOWN;
    const matching = tests.findIndex((test) => test === value.value);
    const first = matching < 0 ? tests.indexOf(null) : matching;
    if (first < 0) return undefined;
    for (const body of bodies.slice(first)) {
      const exit = yield* this.list(body);
      if (exit) return behind(exit, breakLabel);
    }
    return undefined;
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
      case "call":
        return foldNumberFunction(instr, valueIn);
      case "select":
        return this.valueOf(this.isTrue(instr.condition) ? instr.whenTrue : instr.whenFalse);
      case "slot.read":
        return this.slots[instr.slotIndex];
      default:
        return this.globalValue(instr);
    }
  }
}

/** How the code behind a frame named `label` goes on. */
const behind = (exit: Exit | undefined, label: IrLabelId | undefined): Exit | undefined =>
  exit?.kind === "break" && exit.label === label ? undefined : exit;
