// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A Python frame can span many nested suites. Record it once during unwinding
 * and only materialize its locals if a handler needs the traceback. */
import type { Node } from "../syntax.js";
import { codeOf } from "./closures.js";
import { raise, type Raised } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import type { Scope } from "./scope.js";
import { suspensionType } from "./suspension.js";
import { DictObject, Instance, int, NONE, type Value } from "./values.js";

interface Entry {
  scope: Scope;
  at: Node;
  next?: Entry;
  trace?: Instance;
}
const entries = new WeakMap<Raised, Entry>();

export function crossedFrame(error: Raised, scope: Scope, at: Node): void {
  const next = entries.get(error);
  if (next?.scope !== scope) entries.set(error, { scope, at, next });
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
  // A snapshot would keep deleted references (including buffer exports) alive.
  frame.cells.set("f_locals", scope.namespace);
  frame.cells.set("f_globals", scope.module.namespace);
  frame.cells.set("f_lineno", int(at.position.line));
  if (scope.running && scope.running !== "class") frame.cells.set("f_code", codeOf(scope.running.callee));
  else
    frame.cells.set("f_code", {
      kind: "code",
      futureFlags: scope.module.futureFlags,
      sourceMode: "exec",
      name: "<module>",
      qualifiedName: "<module>",
      definition: { position: { line: 1, column: 1 } },
      parameters: [],
      free: [],
      body: [],
      fileName: scope.module.fileName,
    });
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
export function activeFrame(run: Evaluator, depth: number, at: Node): Instance {
  const index = run.frames.length - 1 - Math.max(depth, 0);
  if (index < 0) return raise("ValueError", "call stack is not deep enough", at);
  let parent: Value = NONE;
  for (let i = 0; i <= index; i++) {
    const scope = run.frames[i]!;
    const frame = frameOf(run, scope, scope.statement ?? at);
    if (frame.cells.get("f_back") !== parent) run.heap.set(frame.cells, "f_back", parent);
    parent = frame;
  }
  return parent as Instance;
}

function materialize(run: Evaluator, entry: Entry): Instance {
  if (entry.trace) return entry.trace;
  const { scope, at, next } = entry;
  const frame = frameOf(run, scope, at);
  const trace = new Instance(suspensionType(run, "traceback"));
  trace.cells.set("tb_frame", frame);
  trace.cells.set("tb_lineno", int(at.position.line));
  trace.cells.set("tb_next", next ? materialize(run, next) : NONE);
  return (entry.trace = trace);
}

export function tracebackOf(run: Evaluator, error: Raised, exception: Instance, scope: Scope): Value {
  const entry = entries.get(error) ?? { scope, at: error.at };
  const trace = materialize(run, entry);
  run.heap.set(exception.cells, "__traceback__", trace);
  return trace;
}
