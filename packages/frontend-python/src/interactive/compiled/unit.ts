// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Compiled code of a session: made for the values that are there now, and run on copies of them. */
import type { ProgramInput } from "@loopdive/js2-core/frontend/program-input.js";
import type { HostStub } from "@loopdive/js2-core/shared/contracts/host-stub.js";
import { NONE, type Value } from "../../staged/values.js";
import { Crossing, type Exports } from "./crossing.js";
import { type Changes, changesOf } from "./effects.js";
import { OWN } from "./crossing-code.js";
import { Dependencies } from "./dependencies.js";
import type { Source } from "./entries.js";
import type { Layout } from "./layouts.js";
import { PAUSE, unitInput } from "./program.js";
import { Mismatch, Unfit } from "./unfit.js";
import { cellsOf, type Entry, ITEMS, RESULT, unitProgram, type Values, type Variable } from "./unit-code.js";

/** The rest of the compiler; `hosts` are the functions of the program that it has to import. */
export type Compile = (input: ProgramInput, hosts: readonly HostStub[]) => Uint8Array;

/** Thrown by the pause of compiled code that has to stop. */
export class Interrupted extends Error {}

/** The run ended with an exception or at a limit. Nothing has changed, so the interpreter can do the same again. */
export class Failed extends Error {}

export interface Run {
  /** What the entry returned. */
  readonly end: number;
  /** What the code returned, if it says so with its end. */
  readonly result: Value;
  /** How long the values took to go in and out, in milliseconds. */
  readonly crossing: number;
}

export class Unit {
  private readonly module: WebAssembly.Module;
  private instance: Exports | undefined;
  private readonly changes: Changes;
  private readonly variables: readonly Variable[];
  private readonly layouts: ReadonlyMap<string, Layout>;
  private readonly dependencies: Dependencies;
  private readonly uncounted: number;

  /** Throws `Unfit` or a `PythonCompileError` for code that cannot be compiled. */
  constructor(
    /** What the loop goes over. */
    readonly source: Source | undefined,
    entryWith: (dependencies: Dependencies) => Entry,
    values: Values,
    compile: Compile,
    private readonly isInterrupted: () => boolean,
  ) {
    this.dependencies = new Dependencies(values.scope.module);
    const { entry, program } = unitProgram(entryWith, this.dependencies, values);
    this.variables = entry.variables;
    this.layouts = program.layouts;
    this.changes = changesOf(program.code);
    this.uncounted = program.uncounted;
    this.module = new WebAssembly.Module(compile(unitInput(program), [PAUSE]) as BufferSource);
  }

  /** Whether everything is still as it was when this was compiled. */
  get isCurrent(): boolean {
    return this.dependencies.holds;
  }

  /** Throws `Mismatch` for values of other types, `Failed` and `Interrupted`; then nothing has changed. */
  run(values: Values, depth: number, args: readonly number[]): Run {
    if (depth < this.uncounted) throw new Failed("too few calls are left");
    return this.guarded(() => {
      const began = performance.now();
      const program = this.started();
      const crossing = new Crossing(program);
      program[`${OWN}reset`]!();
      program[`${OWN}allow`]!(depth - this.uncounted);
      for (const each of this.variables) crossing.set(each.slot, this.layoutOf(each.slot), heldBy(each, values));
      if (values.items) crossing.set(ITEMS, this.layoutOf(ITEMS), values.items);
      const entered = performance.now();
      const end = program[`${OWN}run`]!(...args);
      const left = performance.now();
      let result: Value = NONE;
      const commit = crossing.changes(this.changes, () => {
        const type = this.layouts.get(RESULT);
        if (type) result = crossing.get(RESULT, type);
        return this.variables.filter(({ isChanged }) => isChanged).map((each) => this.change(crossing, each, values));
      });
      commit();
      return { end, result, crossing: entered - began + performance.now() - left };
    });
  }

  private layoutOf(slot: string): Layout {
    return this.layouts.get(slot)!;
  }

  private change(crossing: Crossing, variable: Variable, values: Values): () => void {
    const { slot, name } = variable;
    const value = crossing.get(slot, this.layoutOf(slot), heldBy(variable, values));
    return () => cellsOf(variable, values).set(name, value);
  }

  private started(): Exports {
    if (this.instance) return this.instance;
    const pause = (): void => {
      if (this.isInterrupted()) throw new Interrupted();
    };
    const instance = new WebAssembly.Instance(this.module, { [PAUSE.from]: { [PAUSE.host]: pause } });
    this.instance = instance.exports as Exports;
    this.instance.__module_init!();
    return this.instance;
  }

  /** An instance that ended in the middle of something is of no use any more. */
  private guarded<T>(run: () => T): T {
    try {
      return run();
    } catch (error) {
      if (error instanceof Mismatch || error instanceof Unfit) throw error;
      this.instance = undefined;
      if (error instanceof Interrupted) throw error;
      throw new Failed(String(error));
    }
  }
}

const heldBy = (variable: Variable, values: Values): Value =>
  cellsOf(variable, values).get(variable.name) ?? absent(variable);

const absent = ({ name }: Variable): never => {
  throw new Mismatch(`'${name}' has no value`);
};
