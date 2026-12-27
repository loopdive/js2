// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python at a prompt: each command runs at once, and what it leaves is there for the next one. */
import { PythonCompileError } from "../diagnostics.js";
import { parsePython } from "../parser.js";
import { raise, Raised } from "../staged/errors.js";
import type { Evaluator } from "../staged/evaluator.js";
import { type Evaluation, evaluation, type FindModule, START } from "../staged/program.js";
import type { FileScope } from "../staged/scope.js";
import { runStatements } from "../staged/statements.js";
import { reprOf } from "../staged/text.js";
import { float, type Value } from "../staged/values.js";
import { Descriptions } from "./descriptions.js";
import { LiveHeap } from "./live-heap.js";

export interface SessionHost {
  print(text: string): void;
  /** The file that `import name` means. */
  readonly find: FindModule;
  /** Whether somebody wants the command that runs to stop. Asking takes this back. */
  isInterrupted?(): boolean;
}

export interface Outcome {
  /** The last line of Python's report, or what js2 does not support. */
  readonly error?: string;
  /** The command has ended the session. */
  readonly isOver?: boolean;
}

/** Python's own limit. */
const MAX_DEPTH = 1000;

/** What ends a program or a command from outside; a compiled program has neither. */
const ENDING = `
class KeyboardInterrupt(BaseException): pass
class SystemExit(BaseException): pass
def exit(code=None): raise SystemExit(code)
quit = exit
`;

const CLOCKS: Readonly<Record<string, () => number>> = {
  kernel_time: () => Date.now(),
  kernel_perf_counter: () => performance.now(),
};

export class PythonSession {
  private readonly evaluation: Evaluation;
  private readonly main: FileScope;

  constructor(private readonly host: SessionHost) {
    const descriptions = new Descriptions();
    this.evaluation = evaluation(host.find, undefined, {
      heap: new LiveHeap(),
      maxDepth: MAX_DEPTH,
      print: (text) => host.print(text),
      describe: (value) => descriptions.of(value),
      show: (scope, value, at) => {
        if (scope !== this.main || value.kind === "none") return;
        host.print(`${knownText(this.run, value, at)}\n`);
        this.evaluation.names.set("_", value);
      },
      kernel: (name, at) => {
        const clock = CLOCKS[name];
        if (!clock) throw new PythonCompileError("this library does not work at the prompt yet", at.position);
        return float(clock());
      },
      proceed: (at) => {
        if (host.isInterrupted?.()) raise("KeyboardInterrupt", "", at);
      },
    });
    const { names, load, open } = this.evaluation;
    const ending = load("_prompt", { name: "_prompt", text: ENDING }, false, START);
    for (const [name, value] of ending.cells) if (!name.startsWith("__")) names.set(name, value);
    this.main = open("__main__", "<stdin>", false).scope;
  }

  private get run(): Evaluator {
    return this.evaluation.run;
  }

  /** Run a whole command. What it did before an error stays, as in Python. */
  enter(command: string): Outcome {
    try {
      const statements = parsePython(command);
      this.run.inFile(this.main, START, () => runStatements(this.run, this.main, statements));
      return {};
    } catch (error) {
      if (error instanceof PythonCompileError) return { error: `js2: ${error.message}` };
      if (error instanceof RangeError) return { error: "js2: this command is nested too deeply" };
      if (!(error instanceof Raised)) throw error;
      if (error.exception === "SystemExit") return { isOver: true };
      return { error: error.text ? `${error.exception}: ${error.text}` : error.exception };
    }
  }
}

function knownText(run: Evaluator, value: Value, at: Parameters<typeof reprOf>[2]): string {
  const text = reprOf(run, value, at);
  if (text.kind !== "str") throw new Error("a session has a value that is not known");
  return text.value;
}
