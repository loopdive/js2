// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A Python frame can span many nested suites. Record it once during unwinding
 * and only materialize its locals if a handler needs the traceback. */
import type { Node } from "../syntax.js";
import { instructionOffset } from "./code-positions.js";
import { codeOf } from "./closures.js";
import { raise, type Raised } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import type { Scope } from "./scope.js";
import { suspensionType } from "./suspension.js";
import { cInteger } from "./indices.js";
import {
  bool,
  DictObject,
  Instance,
  int,
  moduleCode,
  NONE,
  type Value,
  typeName,
  type ClassObject,
  type Builtin,
} from "./values.js";

interface Entry {
  scope: Scope;
  at: Node;
  next?: Entry;
  trace?: Instance;
  caller?: Node;
}
const entries = new WeakMap<Raised, Entry>();

/** Record the calling expression only when a Python call unwinds.
 * The loop's iterator protocol uses its iterable expression as the caller. */
export function noteCaller(error: Raised, at: Node): void {
  const entry = entries.get(error);
  if (entry) entry.caller = at;
}

export function crossedFrame(error: Raised, scope: Scope, statement: Node): boolean {
  const next = entries.get(error);
  if (next?.scope === scope) return false;
  entries.set(error, { scope, at: next ? (next.caller ?? statement) : error.at, next });
  return true;
}

const fields = ["tb_next", "tb_frame", "tb_lasti", "tb_lineno"];
export function tracebackNew(run: Evaluator, type: ClassObject): Builtin {
  return {
    kind: "builtin",
    name: "__new__",
    call: ({ values: [cls, ...args], keywords }, at) => {
      if (cls !== type) return raise("TypeError", "traceback.__new__() requires the traceback type", at);
      if (args.length + keywords.size !== fields.length)
        return raise("TypeError", "traceback() takes exactly 4 arguments", at);
      const argument = (i: number) =>
        args[i] ?? keywords.get(fields[i]!) ?? raise("TypeError", "missing argument '" + fields[i] + "'", at);
      const frame = argument(1);
      if (frame.kind !== "instance" || frame.type !== suspensionType(run, "frame"))
        return raise("TypeError", "traceback() argument 'tb_frame' must be a frame", at);
      const last = cInteger(run, argument(2), at),
        line = cInteger(run, argument(3), at);
      const next = argument(0);
      if (next.kind !== "none" && (next.kind !== "instance" || next.type !== type))
        return raise("TypeError", "expected traceback object or None, got '" + typeName(next) + "'", at);
      return makeTrace(type, frame, last, line, next);
    },
  };
}

function makeTrace(type: ClassObject, frame: Instance, last: number, line: number, next: Value) {
  const trace = new Instance(type);
  trace.cells.set("tb_frame", frame);
  trace.cells.set("tb_lasti", int(last));
  trace.cells.set("tb_lineno", int(line));
  trace.cells.set("tb_next", next);
  return trace;
}

/** tb_next is the sole writable traceback link. Cycles are illegal. */
export function setNext(run: Evaluator, trace: Instance, value: Value | undefined, at: Node): void {
  if (!value) raise("TypeError", "can't delete tb_next attribute", at);
  if (value.kind !== "none" && (value.kind !== "instance" || value.type !== trace.type))
    raise("TypeError", "expected traceback object, got '" + value.kind + "'", at);
  for (let next: Value | undefined = value; next?.kind === "instance"; next = next.cells.get("tb_next")) {
    if (next === trace) raise("ValueError", "traceback loop detected", at);
  }
  run.heap.set(trace.cells, "tb_next", value);
}

const frames = new WeakMap<Scope, Instance>();

function frameOf(run: Evaluator, scope: Scope, at: Node): Instance {
  const saved = frames.get(scope);
  if (saved) {
    run.heap.set(saved.cells, "f_lineno", int(at.position.line));
    return saved;
  }
  const frame = new Instance(suspensionType(run, "frame"));
  frames.set(scope, frame);
  frame.cells.set("f_trace", NONE);
  frame.cells.set("f_trace_lines", bool(true));
  frame.cells.set("f_trace_opcodes", bool(false));
  // A snapshot would keep deleted references (including buffer exports) alive.
  frame.cells.set("f_locals", scope.namespace);
  frame.cells.set("f_globals", scope.module.namespace);
  frame.cells.set("f_lineno", int(at.position.line));
  frame.cells.set(
    "f_code",
    scope.running && scope.running !== "class"
      ? codeOf(scope.running.callee)
      : (scope.code ?? moduleCode(scope.module.fileName, scope.module.futureFlags)),
  );
  frame.cells.set("clear", {
    kind: "builtin",
    name: "clear",
    call: ({ values, keywords }, node) => {
      if (values.length || keywords.size) return raise("TypeError", "clear() takes no arguments", node);
      if (run.frames.includes(scope)) return raise("RuntimeError", "cannot clear an executing frame", node);
      // Detach this frame without erasing cells shared by escaped closures.
      if (scope.running && scope.running !== "class") run.heap.set(frame.cells, "f_locals", new DictObject());
      return NONE;
    },
  });
  return frame;
}

/** One Python frame per call, even when it contains several nested statement suites. */
export function activeFrame(run: Evaluator, depth: number, at: Node, site?: Node): Instance {
  const index = run.frames.length - 1 - Math.max(depth, 0);
  if (index < 0) return raise("ValueError", "call stack is not deep enough", at);
  let parent: Value = NONE;
  for (let i = 0; i <= index; i++) {
    const scope = run.frames[i]!;
    const current = (i === index && site) || scope.statement || at;
    const frame = frameOf(run, scope, current);
    const code = frame.cells.get("f_code");
    if (code?.kind === "code") run.heap.set(frame.cells, "f_lasti", int(instructionOffset(code, current)));
    if (frame.cells.get("f_back") !== parent) run.heap.set(frame.cells, "f_back", parent);
    parent = frame;
  }
  return parent as Instance;
}

function materialize(run: Evaluator, entry: Entry, tail: Value): Instance {
  if (entry.trace) return entry.trace;
  const { scope, at, next } = entry;
  const frame = frameOf(run, scope, at);
  const code = frame.cells.get("f_code")!;
  const offset = code.kind === "code" ? instructionOffset(code, at) : -1;
  const trace = makeTrace(
    suspensionType(run, "traceback"),
    frame,
    offset,
    at.position.line,
    next ? materialize(run, next, tail) : tail,
  );
  return (entry.trace = trace);
}

export function tracebackOf(run: Evaluator, error: Raised, exception: Instance, scope: Scope): Value {
  const entry = entries.get(error) ?? { scope, at: error.at };
  const trace = materialize(run, entry, exception.cells.get("__traceback__") ?? NONE);
  run.heap.set(exception.cells, "__traceback__", trace);
  return trace;
}
