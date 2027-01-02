// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The modules that one test file replaces with `vi.mock` or `jest.mock`. `replaced-modules.mjs` writes the calls.
import { isPromise } from "./checks.js";

export class Replacements {
  constructor(framework) {
    this.isVitest = framework === "vitest";
    this.factories = new Map();
    this.made = new Map();
    this.loading = new Set();
  }
  /** The factory runs when the module is first loaded, and a later one for the same module counts. */
  set(key, factory) {
    this.factories.set(key, factory);
    this.made.delete(key);
  }
  /** Waits for a factory that answers a promise. */
  async load(key) {
    if (this.loading.has(key)) throw new Error("the replacement of " + key + " loads itself");
    this.loading.add(key);
    this.made.set(key, await this.make(key));
    this.loading.delete(key);
  }
  make(key) {
    if (!this.factories.has(key)) throw new Error("the test setup loaded " + key + " before its replacement");
    return this.factories.get(key)();
  }
  get(key) {
    if (!this.made.has(key)) {
      const made = this.make(key);
      if (isPromise(made)) throw new Error("the test setup did not wait for the replacement of " + key);
      this.made.set(key, made);
    }
    return this.made.get(key);
  }
  /** What `import` finds: the exports as they are when they are read. In Vitest one that is missing says so then. */
  exportsOf(key, realNames) {
    const made = this.get(key);
    const exports = {};
    for (const name of Object.keys(Object(made)))
      if (name !== "default") Object.defineProperty(exports, name, { enumerable: true, get: () => made[name] });
    for (const name of realNames)
      if (!(name in exports) && name !== "default")
        Object.defineProperty(exports, name, {
          get() {
            throw new Error("the replacement of " + key + " has no export " + name);
          },
        });
    return exports;
  }
  /** Jest compiles to CommonJS, where a module is its own default export unless it says that it is an ES module. */
  defaultOf(key) {
    const made = this.get(key);
    return this.isVitest || made?.__esModule ? made.default : made;
  }
}
