// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Evaluate known Python source in the caller's dictionaries, using the ordinary staged parser and evaluator. */
import { PythonIndentationError, PythonSyntaxError, refuse } from "../diagnostics.js";
import { type AstPositions, ExpressionParser } from "../expressions.js";
import { importedFlags } from "../future.js";
import { eachStatement } from "../names.js";
import { parsePython } from "../parser.js";
import type { Node, Statement } from "../syntax.js";
import { tokenize } from "../tokens.js";
import { utf8Length } from "./code-positions.js";
import { localNamespace } from "./closures.js";
import { decodeSource } from "./source-decoding.js";
import { raise, Raised } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { exceptionOf } from "./exceptions.js";
import { evaluate } from "./expressions.js";
import { FileScope, Scope } from "./scope.js";
import { runStatements } from "./statements.js";
import {
  Cells,
  type ClosureCell,
  type CodeObject,
  moduleCode,
  type DictObject,
  FunctionObject,
  int,
  str,
  tuple,
  NONE,
  type Value,
} from "./values.js";

/** Functions defined by exec see the globals, not a second local mapping. */
class SourceScope extends Scope {
  constructor(
    private readonly local: DictObject,
    file: FileScope,
  ) {
    super(local.cells, file, file);
  }
  override get namespace(): DictObject {
    return this.local;
  }
  override get inside(): Scope {
    return this.module;
  }
  /** The symbol table marks module assignments global even for a nested declaration. */
  declarations(body: readonly Statement[]): void {
    eachStatement(body, (node) => {
      if (node.kind === "global") for (const name of node.names) this.globals.add(name);
      if (node.kind === "function" || node.kind === "class") this.declarations(node.body ?? []);
    });
  }
}

function namespace(run: Evaluator, caller: Scope, globals: Value | undefined, at: Node): FileScope {
  if (!globals || globals.kind === "none") return caller.module;
  if (globals.kind !== "dict") return raise("TypeError", "globals must be a dict", at);
  if (!globals.cells.has("__builtins__"))
    run.heap.set(globals.cells, "__builtins__", caller.module.builtinDict ?? run.importModule("builtins", at).dict);
  const provided = globals.cells.get("__builtins__")!;
  const builtins = provided.kind === "module" ? provided.dict : provided;
  if (builtins.kind !== "dict") return refuse("a custom builtins mapping is not supported", at);
  return new FileScope(globals.cells, "<string>", false, "", globals, builtins);
}

function executeCode(
  run: Evaluator,
  file: FileScope,
  code: CodeObject,
  closure: Value | undefined,
  expression: boolean,
  at: Node,
): Value {
  const aliases = new Map<string, ClosureCell>();
  if (code.free.length) {
    if (expression) return raise("TypeError", "code object passed to eval() may not contain free variables", at);
    if (
      closure?.kind !== "tuple" ||
      closure.items.length !== code.free.length ||
      closure.items.some((cell) => cell.kind !== "cell")
    )
      return raise("TypeError", `code object requires a closure of exactly length ${code.free.length}`, at);
    code.free.forEach((name, i) => aliases.set(name, closure.items[i] as ClosureCell));
  } else if (closure && closure.kind !== "none")
    return raise("TypeError", "cannot use a closure with this code object", at);
  const scope = aliases.size ? new Scope(new Cells(), file, file, undefined, "", aliases) : file;
  const fn = new FunctionObject(
    code.name,
    code.parameters,
    new Map(),
    code.body,
    scope,
    code.definition,
    code.qualifiedName,
  );
  const result = run.call(fn, { values: [], keywords: new Map() }, at);
  return expression ? result : NONE;
}

/** For a multi-line parser error CPython converts both UTF-8 offsets
 * against the first source line, including its terminating NUL. */
function multilineEnd(first: string, last: string, column: number): number {
  const encoder = new TextEncoder();
  const limit = encoder.encode(last.slice(0, column - 1)).length + 1;
  const bytes = encoder.encode(first + "\0");
  return Array.from(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(0, limit))).length;
}

/** Python offsets count code points. The lexer indexes UTF-16 code units. */
export function sourceError(
  run: Evaluator,
  error: PythonSyntaxError,
  text: string,
  filename: string,
  mode: string,
  at: Node,
): never {
  const { line, column } = error.position;
  const lines = text.split(/\r\n?|\n/);
  const raw = lines[line - 1] ?? "";
  const { end } = error;
  const multiline = !error.declaration && end.line !== line;
  const content = raw + (!multiline && (mode === "exec" || line < lines.length) ? "\n" : "");
  const offset = (row: number, index: number) => {
    const prefix = (lines[row - 1] ?? "").slice(0, index - 1);
    // The symbol table reports AST byte offsets, the tokenizer reports characters.
    return int(1 + (error.declaration ? utf8Length(prefix) : Array.from(prefix).length));
  };
  const details = tuple([
    str(filename),
    int(line),
    offset(line, column),
    error.declaration ? NONE : str(content),
    int(end.line),
    multiline ? int(multilineEnd(raw, lines[end.line - 1] ?? "", end.column)) : offset(end.line, end.column),
  ]);
  const kind = error instanceof PythonIndentationError ? "IndentationError" : "SyntaxError";
  const failure = new Raised(kind, error.detail, at, undefined, [str(error.detail), details]);
  if (!error.declaration) throw failure;
  const instance = exceptionOf(run, failure);
  instance.cells.set("args", tuple([str(error.detail)]));
  throw new Raised("SyntaxError", error.detail, at, instance);
}

export function compileSource(
  run: Evaluator,
  text: string,
  fileName: string,
  mode: string,
  at: Node,
  flags: number,
  ends?: AstPositions,
): CodeObject {
  if (mode !== "exec" && mode !== "eval" && mode !== "single")
    return raise("ValueError", "compile() mode must be 'exec', 'eval' or 'single'", at);
  let body: readonly Statement[];
  try {
    if (mode === "eval") {
      if (ends && /^(?:[ \t]*\r?\n)*[ \t]+[^ \t\r\n#]/.test(text))
        return raise("IndentationError", "unexpected indent", at);
      const value = new ExpressionParser(
        tokenize(ends ? text : text.trim()),
        undefined,
        false,
        ends,
        flags,
      ).evaluated();
      body = [{ kind: "expression", value, position: value.position }];
    } else {
      body = parsePython(text, ends, flags);
      if (mode === "single" && body.some((stmt) => stmt.position.line !== body[0]!.position.line))
        return raise("SyntaxError", "multiple statements found while compiling a single statement", at);
    }
  } catch (error) {
    if (error instanceof PythonSyntaxError) sourceError(run, error, text, fileName, mode, at);
    throw error;
  }
  return moduleCode(fileName, flags | importedFlags(body), mode, body, text);
}

export function executeSource(
  run: Evaluator,
  caller: Scope,
  expression: boolean,
  values: readonly Value[],
  closure: Value | undefined,
  at: Node,
): Value {
  const [source, globals, locals] = values;
  const file = namespace(run, caller, globals, at);
  if (source?.kind === "code" && !source.sourceMode)
    return executeCode(run, file.withFlags(source.futureFlags), source, closure, expression, at);
  if (source?.kind !== "str" && source?.kind !== "bytes" && source?.kind !== "code")
    return refuse("eval and exec require known Python source or a code object", at);
  if (closure && closure.kind !== "none")
    return raise("TypeError", "closure can only be used when source is a code object", at);
  const local =
    locals && locals.kind !== "none"
      ? locals
      : globals && globals.kind !== "none"
        ? file.namespace
        : localNamespace(caller);
  if (local.kind !== "dict") return refuse("a custom locals mapping is not supported", at);
  return run.within(expression ? "eval" : "exec", at, () => {
    const program =
      source.kind === "code"
        ? source
        : compileSource(
            run,
            source.kind === "bytes" ? decodeSource(run, source.value, at) : source.value,
            "<string>",
            expression ? "eval" : "exec",
            at,
            caller.module.futureFlags,
          );
    const frame = new SourceScope(local, file.withFlags(program.futureFlags));
    frame.code = program;
    const { body } = program;
    if (program.sourceMode === "eval" && body[0]?.kind === "expression") {
      run.frames.push(frame);
      try {
        const result = evaluate(run, frame, body[0].value);
        return expression ? result : NONE;
      } finally {
        run.frames.pop();
      }
    }
    frame.declarations(body);
    if (program.sourceMode === "single") {
      for (const stmt of body) {
        if (stmt.kind === "expression") {
          const value = evaluate(run, frame, stmt.value);
          run.callMethod(run.importModule("sys", at), "displayhook", [value], at);
        } else if (runStatements(run, frame, [stmt])) return refuse("unexpected control flow at module scope", at);
      }
      return NONE;
    }
    if (runStatements(run, frame, body)) return refuse("unexpected control flow at module scope", at);
    return NONE;
  });
}
