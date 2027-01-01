// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** CPython 3.14.6 Include/cpython/monitoring.h and Python/instrumentation.c.
 * sys owns this module directly. It isn't an importable entry in sys.modules. */
import { refuse } from "../../diagnostics.js";
import type { Node } from "../../syntax.js";
import { Cells, Instance, ModuleObject, NONE, int, str, typeName } from "../values.js";
import { suspensionFlags, existingCodeOf } from "../closures.js";
import { dictOf } from "../dicts.js";
import { raise } from "../errors.js";
import { indexOf, ssize } from "../indices.js";
import type { CodeObject, Value } from "../values.js";
import { positional, type Evaluator } from "../evaluator.js";

const eventNames = [
  "PY_START",
  "PY_RESUME",
  "PY_RETURN",
  "PY_YIELD",
  "CALL",
  "LINE",
  "INSTRUCTION",
  "JUMP",
  "BRANCH_LEFT",
  "BRANCH_RIGHT",
  "STOP_ITERATION",
  "RAISE",
  "EXCEPTION_HANDLED",
  "PY_UNWIND",
  "PY_THROW",
  "RERAISE",
  "C_RETURN",
  "C_RAISE",
  "BRANCH",
] as const;

const bit = (name: (typeof eventNames)[number]) => 1 << eventNames.indexOf(name);
const LINE = bit("LINE"),
  BRANCH = bit("BRANCH");
const returns = bit("C_RETURN") | bit("C_RAISE");
const ids = [5, 4, 3, 2, 1, 0];

function mask(value: number, local: boolean, at: Node): number {
  const invalid = () =>
    raise("ValueError", "invalid " + (local ? "local " : "") + "event set 0x" + (value >>> 0).toString(16), at);
  if (!local && (value < 0 || value >= 1 << eventNames.length)) invalid();
  if (value & returns && ((value & returns) !== returns || !(value & bit("CALL"))))
    raise("ValueError", "cannot set C_RETURN or C_RAISE events independently", at);
  value &= ~returns;
  if (value & BRANCH) value = (value & ~BRANCH) | bit("BRANCH_LEFT") | bit("BRANCH_RIGHT");
  if (local && (value < 0 || value >= bit("RAISE"))) invalid();
  return value;
}

function integer(run: Evaluator, value: Value, at: Node): number {
  const index = indexOf(run, value, at);
  if (index.kind !== "int" && index.kind !== "bool" && index.kind !== "wide")
    return raise("TypeError", "'" + typeName(value) + "' object cannot be interpreted as an integer", at);
  return ssize(Number(index.value), at, "Python int too large to convert to C int");
}

function activates(mask: number, event: number) {
  if (event === BRANCH) return mask & (bit("BRANCH_LEFT") | bit("BRANCH_RIGHT"));
  return mask & (event & returns ? bit("CALL") : event);
}

function globalMask(tool: Cells): number {
  const value = tool.get("mask");
  return value?.kind === "int" ? value.value : 0;
}

function lineEvents(run: Evaluator, tools: Cells[], disable: Value) {
  const local = new WeakMap<CodeObject, Cells>();
  const sites = new WeakMap<Node, Cells>();
  const epoch = new Cells();
  const { heap } = run;
  let notifying = false;

  // A cleared tool's local settings expire on the next entry to each
  // code object. A new owner of the same ID must never inherit them.
  const deliver: NonNullable<Evaluator["monitorLine"]> = ({ running }, stmt) => {
    if (notifying || !running || running === "class") return;
    const code = existingCodeOf(running.callee);
    if (!code) return;
    const enabled = local.get(code);
    if (!enabled?.size) return;
    for (const id of ids) {
      const token = enabled.get(String(id));
      if (!token) continue;
      const tool = tools[id]!;
      if (token !== tool.get("owner")) {
        heap.delete(enabled, String(id));
        continue;
      }
      const callback = tool.get(String(LINE));
      if (!callback) continue;
      const disabled = sites.get(stmt);
      if (disabled?.get(String(id)) === token && disabled.get("epoch" + id) === epoch.get("current")) continue;
      notifying = true;
      try {
        const result = run.call(callback, positional(code, int(stmt.position.line)), stmt);
        if (result === disable) {
          const cell = disabled ?? new Cells();
          sites.set(stmt, cell);
          heap.set(cell, String(id), token);
          heap.set(cell, "epoch" + id, epoch.get("current")!);
        }
      } finally {
        notifying = false;
      }
    }
  };
  const restart = () => {
    heap.set(epoch, "current", new Instance(run.object));
    return NONE;
  };
  restart();

  return { local, restart, deliver };
}

export function monitoringModule(run: Evaluator, at: Node): ModuleObject {
  const namespace = run.importModule("types", at).cells.get("SimpleNamespace");
  if (namespace?.kind !== "class") return refuse("sys.monitoring requires types.SimpleNamespace", at);
  const events = new Instance(namespace);
  eventNames.forEach((name, index) => events.cells.set(name, int(1 << index)));
  events.cells.set("NO_EVENTS", int(0));
  const fields = new Cells([
    ["__name__", str("sys.monitoring")],
    ["__package__", NONE],
    ["__spec__", NONE],
    ["events", events],
    ["DEBUGGER_ID", int(0)],
    ["COVERAGE_ID", int(1)],
    ["PROFILER_ID", int(2)],
    ["OPTIMIZER_ID", int(5)],
    ["MISSING", new Instance(run.object)],
    ["DISABLE", new Instance(run.object)],
  ]);
  const tools = ids.map(() => new Cells());
  const { heap } = run;
  const { local, restart, deliver } = lineEvents(run, tools, fields.get("DISABLE")!);

  function method(name: string, arity: number, invoke: (args: readonly Value[], at: Node) => Value) {
    fields.set(name, {
      kind: "builtin",
      name,
      call: ({ values, keywords }, at) => {
        const full = "sys.monitoring." + name + "()";
        if (keywords.size) return raise("TypeError", full + " takes no keyword arguments", at);
        if (values.length !== arity)
          return raise(
            "TypeError",
            arity < 2
              ? full + " takes " + (arity ? "exactly one argument" : "no arguments") + " (" + values.length + " given)"
              : name + " expected " + arity + " arguments, got " + values.length,
            at,
          );
        return invoke(values, at);
      },
    });
  }
  function withTool(
    name: string,
    arity: number,
    invoke: (tool: Cells, id: number, args: readonly Value[], at: Node) => Value,
  ) {
    method(name, arity, (args, at) => {
      const id = integer(run, args[0]!, at);
      const tool = tools[id];
      if (!tool) return raise("ValueError", "invalid tool " + id + " (must be between 0 and 5)", at);
      return invoke(tool, id, args, at);
    });
  }
  method("restart_events", 0, restart);
  method("_all_events", 0, () => {
    const result = new Cells();
    for (const name of eventNames) {
      let active = 0;
      for (const id of ids) if (globalMask(tools[id]!) & bit(name)) active |= 1 << id;
      if (active) result.set(name, int(active));
    }
    return dictOf(result);
  });
  withTool("get_tool", 1, (tool) => tool.get("name") ?? NONE);
  withTool("use_tool_id", 2, (tool, id, args, at) => {
    const name = args[1]!;
    if (name.kind !== "str") return raise("ValueError", "tool name must be a str", at);
    if (tool.has("name")) return raise("ValueError", "tool " + id + " is already in use", at);
    heap.set(tool, "name", name);
    heap.set(tool, "owner", new Instance(run.object));
    return NONE;
  });
  for (const free of [false, true])
    withTool(free ? "free_tool_id" : "clear_tool_id", 1, (tool) => {
      if (tool.has("name")) {
        for (const key of tool.keys()) if (free || key !== "name") heap.delete(tool, key);
        if (!free) heap.set(tool, "owner", new Instance(run.object));
      }
      return NONE;
    });
  withTool("register_callback", 3, (tool, _, args, at) => {
    const event = integer(run, args[1]!, at),
      callback = args[2]!;
    if (!event || event & (event - 1))
      return raise("ValueError", "The callback can only be set for one event at a time", at);
    if (event < 0 || event > BRANCH) return raise("ValueError", "invalid event " + event, at);
    const key = String(event);
    const previous = tool.get(key) ?? NONE;
    if (callback === NONE) heap.delete(tool, key);
    else {
      if (activates(globalMask(tool), event)) return refuse("sys.monitoring global callbacks", at);
      heap.set(tool, key, callback);
    }
    return previous;
  });
  withTool("get_events", 1, (tool) => int(globalMask(tool)));
  withTool("set_events", 2, (tool, id, args, at) => {
    const value = mask(integer(run, args[1]!, at), false, at);
    if (!tool.has("name")) return raise("ValueError", "tool " + id + " is not in use", at);
    for (const name of eventNames)
      if (activates(value, bit(name)) && tool.has(String(bit(name))))
        return refuse("sys.monitoring global callbacks", at);
    heap.set(tool, "mask", int(value));
    return NONE;
  });
  for (const set of [false, true])
    withTool(set ? "set_local_events" : "get_local_events", set ? 3 : 2, (tool, id, args, at) => {
      const code = args[1]!;
      if (code.kind !== "code") return raise("TypeError", "code must be a code object", at);
      const enabled = local.get(code) ?? new Cells();
      const key = String(id);
      if (!set) return int(enabled.has(key) ? LINE : 0);
      const value = mask(integer(run, args[2]!, at), true, at);
      const owner = tool.get("owner");
      if (!owner) return raise("ValueError", "tool " + id + " is not in use", at);
      if (value) {
        if (value !== LINE || code.sourceMode || suspensionFlags(code))
          return refuse("sys.monitoring only supports local LINE events on ordinary functions", at);
        local.set(code, enabled);
        heap.set(enabled, key, owner);
        run.monitorLine = deliver;
      } else heap.delete(enabled, key);
      return NONE;
    });
  return new ModuleObject("sys.monitoring", fields, "program");
}
