// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { type HostProgram, jsCapability, JS_OPERATIONS, type JsOperation } from "../../../shared/contracts/js-host.js";
import type { Instr } from "../../../wasm/model/instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { defineFunction, ensureGlobal, openModule, START_UP } from "../host-functions.js";
import { domLiterals } from "./direct-dom.js";
import { importHosts } from "./host-services.js";

/** Link the numeric functions compiled by IR to the host operations, in source order. */
export function withJsHost<M extends PhysicalModuleStorage>(
  program: M,
  { steps, procedure }: HostProgram,
  deferred: boolean,
): M {
  const module = openModule(program);
  if (module.imports.length || module.startFuncIdx !== undefined || module.exports.some((e) => e.name === START_UP))
    throw new Error("Unexpected startup in JS host operands");
  const { literal, load, finish } = domLiterals(false);
  const names = [...new Set(steps.flatMap((step) => step.filter((op): op is JsOperation => typeof op === "string")))];
  const hosts = names.map((name) => {
    const { params, results } = JS_OPERATIONS[name];
    return {
      name,
      module: "env",
      provenance: { providerId: "embedder", capabilityId: jsCapability(name) },
      params: params.map((kind) => ({ kind })),
      results: results.map((kind) => ({ kind })),
    };
  });
  importHosts(module, hosts);
  const body: Instr[] = [];
  if (!procedure && deferred) {
    const done = ensureGlobal(module, "started", { kind: "i32" }, { op: "i32.const", value: 0 });
    body.push(
      { op: "global.get", index: done },
      { op: "if", blockType: { kind: "empty" }, then: [{ op: "return" }] },
      { op: "i32.const", value: 1 },
      { op: "global.set", index: done },
    );
  }
  const locals = [];
  const operands = new Map(module.exports.map((e) => [e.name, e.desc]));
  for (const step of steps)
    for (const op of step) {
      if (typeof op === "string") body.push({ op: "call", funcIdx: names.indexOf(op) });
      else if ("save" in op) {
        locals.push({ name: "node" + op.save, type: { kind: "externref" } as const });
        body.push({ op: "local.set", index: op.save });
      } else if ("read" in op) body.push({ op: "local.get", index: op.read });
      else if ("literal" in op) body.push(load(literal(op.literal)));
      else {
        const desc = operands.get(op.operand);
        if (desc?.kind !== "func") throw new Error("Missing host operand " + op.operand);
        body.push({ op: "call", funcIdx: desc.index });
        operands.delete(op.operand);
      }
    }
  module.exports = module.exports.filter((e) => operands.has(e.name));
  const index = defineFunction(module, procedure ?? START_UP, { params: [], results: [] }, { locals, body });
  if (procedure || deferred) module.exports.push({ name: procedure ?? START_UP, desc: { kind: "func", index } });
  else module.startFuncIdx = index;
  finish(module);
  return module;
}
