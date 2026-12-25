// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9336) The text of the module that evaluates a program's deferred modules (`shared/contracts/deferred-modules.ts`). */
import { deferredNamespaceName } from "../shared/contracts/deferred-modules.js";
import { unsupportedCall } from "../shared/contracts/unsupported-call.js";

/** When startup evaluates a module: how many of its modules end before the evaluation begins, and before it ends. */
export interface StartupPlace {
  readonly begins: number;
  readonly ends: number;
}

/** One module of a deferred module's graph. */
export interface GraphModule {
  /** How the text names it. */
  readonly specifier: string;
  /** Its requests, by their place in the graph. */
  readonly requests: readonly number[];
  /** Undefined: startup does not run it. */
  readonly startup: StartupPlace | undefined;
}

/** The export that counts startup's modules; each of them calls it when it ends. */
export const STARTUP_MODULE_ENDS = "startupModuleEnds";

/**
 * The evaluation of §16.2.1.6.1.3 for the modules startup leaves out, which have no `await`. It runs before any code of
 * the program, so it keeps the built-ins as they are, and it uses none that a program could change after that.
 */
const EVALUATION = `
const { create, defineProperty, preventExtensions } = Object;
const { defineProperty: define, deleteProperty, get, getOwnPropertyDescriptor, has } = Reflect;
const { toStringTag } = Symbol;
const NotReady = TypeError;
const LINKED = 0, EVALUATING = 1, EVALUATED = 2;
let ended = 0;
export function ${STARTUP_MODULE_ENDS}() { ended++; }
const stack = [];
let depth = 0;
let search = 0;
const module = (run, requests, begins, ends) => ({
  run, requests, begins, ends, status: LINKED, low: 0, seen: 0, failed: false, error: undefined,
});
const statusOf = (module) => {
  if (module.ends < 0) return module.status;
  return ended > module.ends ? EVALUATED : ended >= module.begins ? EVALUATING : LINKED;
};
const ready = (module) => {
  if (module.seen === search) return true;
  module.seen = search;
  const status = statusOf(module);
  if (status !== LINKED) return status === EVALUATED;
  for (let i = 0; i < module.requests.length; i++) if (!ready(modules[module.requests[i]])) return false;
  return true;
};
const evaluate = (module) => {
  if (module.ends >= 0) startupModuleBeforeItsTurn();
  const index = depth;
  module.status = EVALUATING;
  module.low = index;
  stack[depth++] = module;
  for (let i = 0; i < module.requests.length; i++) {
    const request = modules[module.requests[i]];
    if (statusOf(request) === LINKED) evaluate(request);
    if (request.failed) throw request.error;
    if (request.status === EVALUATING && request.low < module.low) module.low = request.low;
  }
  module.run();
  if (module.low === index) while (depth > index) stack[--depth].status = EVALUATED;
};
const evaluatedNamespace = (module) => {
  search++;
  if (!ready(module)) throw new NotReady("The deferred module is still being evaluated");
  if (statusOf(module) === LINKED) {
    const outer = depth;
    try {
      evaluate(module);
    } catch (error) {
      while (depth > outer) {
        const failed = stack[--depth];
        failed.status = EVALUATED;
        failed.failed = true;
        failed.error = error;
      }
      throw error;
    }
  }
  if (module.failed) throw module.error;
  return module.run();
};
const deferredNamespace = (module, names) => {
  const own = create(null);
  for (let i = 0; i < names.length; i++)
    defineProperty(own, names[i], { value: undefined, writable: true, enumerable: true, configurable: false });
  names[names.length] = toStringTag;
  defineProperty(own, toStringTag, { value: "Deferred Module" });
  preventExtensions(own);
  const holderOf = (key) => (typeof key === "symbol" || key === "then" ? own : evaluatedNamespace(module));
  return new Proxy(own, {
    __proto__: null,
    get(target, key) { return get(holderOf(key), key); },
    has(target, key) { holderOf(key); return has(own, key); },
    deleteProperty(target, key) { holderOf(key); return deleteProperty(own, key); },
    getOwnPropertyDescriptor(target, key) { return getOwnPropertyDescriptor(holderOf(key), key); },
    defineProperty(target, key, descriptor) { return define(holderOf(key), key, descriptor); },
    ownKeys() { evaluatedNamespace(module); return names; },
    set() { return false; },
  });
};
`;

/** `graph` starts with the deferred modules themselves, whose exports `names` lists in the same order. */
export function deferredModulesText(graph: readonly GraphModule[], names: readonly (readonly string[])[]): string {
  const modules = graph.map(({ specifier, requests, startup }) => {
    const { begins, ends } = startup ?? { begins: -1, ends: -1 };
    return `  module(() => import.evaluate(${JSON.stringify(specifier)}), [${requests}], ${begins}, ${ends}),`;
  });
  const namespaces = names.map((exported, index) => {
    // §16.2.1.10 GetModuleNamespace: a deferred namespace has no export \`then\`.
    const held = JSON.stringify(exported.filter((name) => name !== "then").sort());
    return `export const ${deferredNamespaceName(index)} = deferredNamespace(modules[${index}], ${held});`;
  });
  const early = `function startupModuleBeforeItsTurn() { return ${unsupportedCall("the early evaluation of a startup module")}; }`;
  return [
    "// @ts-nocheck",
    EVALUATION,
    graph.some(({ startup }) => startup && startup.begins > 0) ? early : "function startupModuleBeforeItsTurn() {}",
    "const modules = [",
    ...modules,
    "];",
    ...namespaces,
    "",
  ].join("\n");
}
