// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9336) The text of the module that holds a program's deferred namespace objects (`shared/contracts/deferred-modules.ts`). */
import { deferredNamespaceName } from "../shared/contracts/deferred-modules.js";

export interface DeferredModule {
  /** How the text names it. */
  readonly specifier: string;
  /** Its exports. */
  readonly names: readonly string[];
}

/**
 * It runs before any code of the program, so it keeps the built-ins as they are, and it uses none that a program could
 * change after that.
 */
const NAMESPACE_OBJECT = `
const { create, defineProperty, preventExtensions } = Object;
const { defineProperty: define, deleteProperty, get, getOwnPropertyDescriptor, has } = Reflect;
const { toStringTag } = Symbol;
const deferredNamespace = (evaluatedNamespace, names) => {
  const own = create(null);
  for (let i = 0; i < names.length; i++)
    defineProperty(own, names[i], { value: undefined, writable: true, enumerable: true, configurable: false });
  names[names.length] = toStringTag;
  defineProperty(own, toStringTag, { value: "Deferred Module" });
  preventExtensions(own);
  const holderOf = (key) => (typeof key === "symbol" || key === "then" ? own : evaluatedNamespace());
  return new Proxy(own, {
    __proto__: null,
    get(target, key) { return get(holderOf(key), key); },
    has(target, key) { holderOf(key); return has(own, key); },
    deleteProperty(target, key) { holderOf(key); return deleteProperty(own, key); },
    getOwnPropertyDescriptor(target, key) { return getOwnPropertyDescriptor(holderOf(key), key); },
    defineProperty(target, key, descriptor) { return define(holderOf(key), key, descriptor); },
    ownKeys() { evaluatedNamespace(); return names; },
    set() { return false; },
  });
};
`;

export function deferredModulesText(modules: readonly DeferredModule[]): string {
  const namespaces = modules.map(({ specifier, names }, index) => {
    // §16.2.1.10 GetModuleNamespace: a deferred namespace has no export `then`.
    const held = JSON.stringify(names.filter((name) => name !== "then").sort());
    const evaluate = `() => import.evaluate(${JSON.stringify(specifier)})`;
    return `export const ${deferredNamespaceName(index)} = deferredNamespace(${evaluate}, ${held});`;
  });
  return ["// @ts-nocheck", NAMESPACE_OBJECT, ...namespaces, ""].join("\n");
}
