// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { textOnPackage } from "./helpers/program-on-package.js";

const PROVIDER_FIELDLESS = `
  const state = new WeakMap();
  export class PD {
    constructor(y) { state.set(this, y === undefined ? 0 : y); }
    get y() { return state.get(this); }
    m() { return new PD(this.y + 1); }
  }
  export const NS = Object.freeze({ __proto__: null, PD: PD });`;

const PROVIDER_FIELDED = `
  export class PD {
    constructor(y) { this.y = y === undefined ? 0 : y; }
    m() { return new PD(this.y + 1); }
  }
  export const NS = Object.freeze({ __proto__: null, PD: PD });`;

describe("#6623 — cross-module class-tag collision, standalone", () => {
  it("does NOT claim a locally-declared field-less subclass's prototype for an unrelated provider instance (property-access heritage)", async () => {
    await expect(
      textOnPackage(
        PROVIDER_FIELDLESS,
        `(function(){
          class S extends NS.PD {}
          const plain = new NS.PD(9);
          const r = plain.m();
          const p = Object.getPrototypeOf(r);
          return p === S.prototype ? "WRONG" : "OK";
        })()`,
      ),
    ).resolves.toBe("OK");
  });

  it("does NOT claim a subclass's prototype through the FAITHFUL test262 shape (identifier heritage — a function parameter)", async () => {
    await expect(
      textOnPackage(
        PROVIDER_FIELDLESS,
        `(function(construct){
          class MySubclass extends construct { constructor() { super(1); } }
          const instance = new MySubclass();
          const result = instance.m();
          const p = Object.getPrototypeOf(result);
          return p === MySubclass.prototype ? "WRONG" : "OK";
        })(NS.PD)`,
      ),
    ).resolves.toBe("OK");
  });

  it("a module with no colliding local class still answers the provider's real prototype", async () => {
    await expect(
      textOnPackage(
        PROVIDER_FIELDLESS,
        `(function(){
          const plain = new NS.PD(9);
          const r = plain.m();
          const p = Object.getPrototypeOf(r);
          return p === NS.PD.prototype ? "PD.prototype" : (p === null ? "null" : "other");
        })()`,
      ),
    ).resolves.toBe("PD.prototype");
  });

  it("a field-HAVING provider is unaffected (the exclusion only applies to field-less classes)", async () => {
    await expect(
      textOnPackage(
        PROVIDER_FIELDED,
        `(function(construct){
          class MySubclass extends construct { constructor() { super(1); } }
          const instance = new MySubclass();
          try {
            instance.m();
            return "called";
          } catch (e) {
            return "threw:" + (e && e.message ? e.message : String(e));
          }
        })(NS.PD)`,
      ),
    ).resolves.toBe("called");
  });

  it("a class with unresolved heritage but its OWN declared field still answers ITS OWN prototype correctly", async () => {
    await expect(
      textOnPackage(
        PROVIDER_FIELDLESS,
        `(function(construct){
          class MySubclass extends construct {
            constructor() { super(1); this.ownField = 42; }
          }
          const instance = new MySubclass();
          const p = Object.getPrototypeOf(instance);
          return p === MySubclass.prototype ? "same" : (p === null ? "null" : "other");
        })(NS.PD)`,
      ),
    ).resolves.toBe("same");
  });
});
