// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #6625 — `Object.getPrototypeOf` of a class that comes from another module is
// `Function.prototype`; of a subclass it is the parent class.
import { describe, expect, it } from "vitest";
import { textOnPackage } from "./helpers/program-on-package.js";

/**
 * A base class (`PD`), a subclass (`Sub extends PD`), and an instance method
 * (`compare`), exported through a frozen namespace — the exact shape test262's
 * `built-ins/Temporal` (any class) `builtin.js` rows read through `Temporal`'s
 * class members.
 */
const PROVIDER = `
  export class PD {
    static compare(a, b) { return 0; }
    m() { return 1; }
  }
  export class Sub extends PD {}
  export const NS = Object.freeze({ __proto__: null, PD: PD, Sub: Sub });`;

describe("#6625 — `Object.getPrototypeOf(<class object>)` across the standalone wasm<->wasm link boundary", () => {
  it("a linked provider CLASS OBJECT answers `Function.prototype` (base tree: `false`)", async () => {
    const out = await textOnPackage(PROVIDER, "Object.getPrototypeOf(NS.PD) === Function.prototype");
    expect(out).toBe("true");
  });

  it("a linked provider FUNCTION VALUE is UNCHANGED (control — #6609/S22's own fix, must stay working)", async () => {
    const out = await textOnPackage(PROVIDER, "Object.getPrototypeOf(NS.PD.compare) === Function.prototype");
    expect(out).toBe("true");
  });

  it(
    "a linked provider INSTANCE is UNCHANGED (control — #6617/S30's own fix, must stay working, " +
      "and must NOT start answering Function.prototype)",
    async () => {
      const isInstanceProto = await textOnPackage(PROVIDER, "Object.getPrototypeOf(new NS.PD()) === NS.PD.prototype");
      expect(isInstanceProto).toBe("true");
      const isFnProto = await textOnPackage(PROVIDER, "Object.getPrototypeOf(new NS.PD()) === Function.prototype");
      expect(isFnProto).toBe("false");
    },
  );

  it(
    "a linked provider SUBCLASS is UNCHANGED (control — documented residual: `extends` is not reduced " +
      "here, and this fix must not introduce a NEW wrong `Function.prototype` answer for it)",
    async () => {
      const out = await textOnPackage(PROVIDER, "Object.getPrototypeOf(NS.Sub) === Function.prototype");
      expect(out).toBe("false");
    },
  );

  it("`Object.isExtensible` on the same class object is UNCHANGED (control — #6624/S37)", async () => {
    const out = await textOnPackage(PROVIDER, "Object.isExtensible(NS.PD)");
    expect(out).toBe("true");
  });

  it("a LOCAL (non-linked) plain object's getPrototypeOf is UNCHANGED (control)", async () => {
    const out = await textOnPackage(PROVIDER, "Object.getPrototypeOf({}) === Object.prototype");
    expect(out).toBe("true");
  });

  it(
    "a LOCAL (non-linked) class object read through an `any`-typed indirection is UNCHANGED vs the " +
      "fix's own behavior for the SAME shape (control for the mechanism, not a base/branch diff — " +
      "single-module class objects already reach this arm; see the issue file for what stays a residual)",
    async () => {
      const out = await textOnPackage(
        PROVIDER,
        `(function(){ class Local { m() { return 1; } } ` +
          `function identity(x) { return x; } var D = identity(Local); ` +
          `return Object.getPrototypeOf(D) === Function.prototype; })()`,
      );
      expect(out).toBe("true");
    },
  );
});
