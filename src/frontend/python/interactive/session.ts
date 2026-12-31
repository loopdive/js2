// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python at a prompt: each command runs at once, and what it leaves is there for the next one. */
import { PythonCompileError, PythonSyntaxError } from "../diagnostics.js";
import { parsePython } from "../parser.js";
import { raise, Raised } from "../staged/errors.js";
import { type Evaluator, isStackOverflow } from "../staged/evaluator.js";
import { type Evaluation, evaluation, type FindModule, START } from "../staged/program.js";
import type { FileScope } from "../staged/scope.js";
import { runStatements } from "../staged/statements.js";
import { reprOf } from "../staged/text.js";
import { float, NONE, type Value } from "../staged/values.js";
import type { TierHost } from "./compiled/site.js";
import { CompilingTier } from "./compiled/tier.js";
import type { Compile } from "./compiled/unit.js";
import { Descriptions } from "./descriptions.js";
import { LiveHeap } from "./live-heap.js";

export interface SessionHost {
  print(text: string): void;
  /** The file that `import name` means. */
  readonly find: FindModule;
  /** Whether somebody wants the command that runs to stop. Asking takes this back. */
  isInterrupted?(): boolean;
  /** Compiles what is hot; without it everything is interpreted. */
  readonly compile?: Compile;
  readonly isEager?: TierHost["isEager"];
  /** From so many nested calls on, functions that call themselves are compiled, because the stack is too short for Python's limit. */
  readonly safeDepth?: number;
  /** Told about each piece of code that is compiled, or why it is not. */
  note?: TierHost["note"];
}

/** A part of what a command prints, or its end. */
export interface Answer {
  readonly text?: string;
  readonly outcome?: Outcome;
}

export interface Outcome {
  /** The last line of Python's report, or what js2 does not support. */
  readonly error?: string;
  /** The command has ended the session with this exit code. */
  readonly exitCode?: number;
}

/** Python's own limit. */
const MAX_DEPTH = 1000;

/** What ends a program or a command from outside; a compiled program has neither. */
const ENDING = `
class KeyboardInterrupt(BaseException): pass
class SystemExit(BaseException): pass
def exit(code=None):
    raise SystemExit(code)
quit = exit
`;

/** What a compiled program asks its host for. */
const HOST: Readonly<Record<string, () => number>> = {
  _random_bits: () => crypto.getRandomValues(new Uint32Array(1))[0]!,
  kernel_time: () => Date.now(),
  kernel_perf_counter: () => performance.now(),
};

export class PythonSession {
  private readonly evaluation: Evaluation;
  private readonly main: FileScope;
  /** Somebody wants it, and the command has not ended yet. */
  private hasToStop = false;

  constructor(private readonly host: SessionHost) {
    const descriptions = new Descriptions();
    // Compiled code asks too, but only the interpreter can stop, inside of the `try` where it is.
    const isInterrupted = (): boolean => (this.hasToStop ||= host.isInterrupted?.() ?? false);
    const { compile, note, isEager, safeDepth = MAX_DEPTH } = host;
    const fewCalls = MAX_DEPTH - safeDepth;
    this.evaluation = evaluation({
      find: host.find,
      live: {
        tier: compile && new CompilingTier({ compile, isInterrupted, note, isEager, fewCalls }),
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
          const ask = HOST[name];
          if (!ask) throw new PythonCompileError("this library does not work at the prompt yet", at.position);
          return float(ask());
        },
        proceed: (at) => {
          if (!isInterrupted()) return;
          this.hasToStop = false;
          raise("KeyboardInterrupt", "", at);
        },
      },
    });
    const { names, load, open } = this.evaluation;
    const ending = load("_prompt", { name: "_prompt", text: ENDING }, true, START);
    for (const [name, value] of ending.cells) if (!name.startsWith("__")) names.set(name, value);
    this.main = open("__main__", "<stdin>", false).scope;
  }

  private get run(): Evaluator {
    return this.evaluation.run;
  }

  /** Run a whole command. What it did before an error stays, as in Python. */
  enter(command: string): Outcome {
    this.hasToStop = false;
    try {
      const statements = parsePython(command);
      const end = this.run.inFile(this.main, START, () => runStatements(this.run, this.main, statements));
      // The parser has refused a `break` and a `continue` that belong to no loop.
      return end ? { error: "SyntaxError: 'return' outside function" } : {};
    } catch (error) {
      if (error instanceof PythonSyntaxError) return { error: `SyntaxError: ${error.detail}` };
      if (error instanceof PythonCompileError) return { error: `js2: ${error.message}` };
      if (isStackOverflow(error)) return { error: "js2: this command is nested too deeply" };
      if (error instanceof RangeError) return { error: "js2: a value of this size is not supported" };
      // The state is worth more than a clean end.
      if (!(error instanceof Raised)) return { error: `js2: internal error: ${String(error)}` };
      try {
        const rendered = error.describe?.();
        const text = rendered?.kind === "str" ? rendered.value : error.text;
        if (error.exception === "SystemExit") return this.ended(error, text);
        return { error: text ? `${error.exception}: ${text}` : error.exception };
      } catch {
        return { error: `${error.exception}: <exception str() failed>` };
      }
    }
  }

  /** `exit()` takes a number for the system, or a text that says what went wrong. */
  private ended({ value }: Raised, text: string): Outcome {
    const args = value?.cells.get("args");
    const [code = NONE] = args?.kind === "tuple" ? args.items : [];
    if (code.kind === "none") return { exitCode: 0 };
    return code.kind === "int" || code.kind === "bool"
      ? { exitCode: Number(code.value) }
      : { exitCode: 1, error: text };
  }
}

function knownText(run: Evaluator, value: Value, at: Parameters<typeof reprOf>[2]): string {
  const text = reprOf(run, value, at);
  if (text.kind !== "str") throw new Error("a session has a value that is not known");
  return text.value;
}
