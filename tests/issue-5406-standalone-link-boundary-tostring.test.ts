// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { programOnPackage } from "./helpers/program-on-package.js";

// Every probe answers a NUMBER: a standalone module's string is a WasmGC array
// the host cannot decode, so a string-returning export reads as `undefined` and
// would assert nothing. The comparison against the expected tag therefore
// happens INSIDE the module.
const PROVIDER = `
  class Box { constructor(v) { this.v = v; } }
  export const NS = Object.freeze({
    __proto__: null,
    ok() { return 7; },
    mk() { return new Box(5); },
    mkPlain() { return { a: 1 }; },
    mkArr() { return [1, 2]; },
    mkErr() { return new RangeError("x"); },
    mkDate() { return new Date(0); },
    mkMap() { return new Map(); },
    mkWrapper() { return new Number(5); },
    boom() { throw new RangeError("x"); },
    boomType() { throw new TypeError("t"); },
    boomPlain() { throw new Error("e"); },
  });`;

describe("#5406 a value that crossed a standalone link boundary", () => {
  it("answers Object.prototype.toString, and keeps the loud refusal for exotics it cannot tag", async () => {
    const ex = await programOnPackage(
      PROVIDER,
      `
        function opaque(v) { return v; }
        // 0 = threw · 1 = the expected tag · 2 = some other string
        function eq(v, want) { let s; try { s = Object.prototype.toString.call(v); } catch (e) { return 0; }
          return s === want ? 1 : 2; }
        export function ok() { return NS.ok(); }
        export function provClass() { return eq(NS.mk(), "[object Object]"); }
        export function provPlain() { return eq(NS.mkPlain(), "[object Object]"); }
        export function provError() { return eq(NS.mkErr(), "[object Error]"); }
        export function provArray() { return eq(NS.mkArr(), "[object Array]"); }
        export function provWrapper() { return eq(NS.mkWrapper(), "[object Number]"); }
        export function ownClass() { return eq(opaque({ a: 1, b: 2 }), "[object Object]"); }
        export function ownArray() { return eq(opaque([1, 2]), "[object Array]"); }
        export function ownNull() { return eq(opaque(null), "[object Null]"); }
        export function ownUndefined() { return eq(opaque(undefined), "[object Undefined]"); }
        // A carrier whose §20.1.3.6 tag is NOT the step-13 default must never be
        // defaulted to [object Object]. It refused loudly until #6674 taught
        // the provider's terminal its own Date / Map carriers.
        export function provDate() { return eq(NS.mkDate(), "[object Date]"); }
        export function provMap() { return eq(NS.mkMap(), "[object Map]"); }
      `,
    );
    expect({
      ok: ex.ok(),
      provClass: ex.provClass(),
      provPlain: ex.provPlain(),
      provError: ex.provError(),
      provArray: ex.provArray(),
      provWrapper: ex.provWrapper(),
      ownClass: ex.ownClass(),
      ownArray: ex.ownArray(),
      ownNull: ex.ownNull(),
      ownUndefined: ex.ownUndefined(),
      provDate: ex.provDate(),
      provMap: ex.provMap(),
    }).toEqual({
      ok: 7,
      provClass: 1,
      provPlain: 1,
      provError: 1,
      provArray: 1,
      provWrapper: 1,
      ownClass: 1,
      ownArray: 1,
      ownNull: 1,
      ownUndefined: 1,
      provDate: 1,
      provMap: 1,
    });
  });

  it("carries a provider-thrown error's CLASS, constructor identity, name and message", async () => {
    const ex = await programOnPackage(
      PROVIDER,
      `
      export function ok() { return NS.ok(); }
      export function isRangeError() { try { NS.boom(); return 0; }
        catch (e) { return (e instanceof RangeError) ? 1 : (e instanceof Error) ? 2 : 3; } }
      export function ctorIdentity() { try { NS.boom(); return 0; }
        catch (e) { return e.constructor === RangeError ? 1 : e.constructor === undefined ? 2 : 3; } }
      export function errName() { try { NS.boom(); return 0; }
        catch (e) { const n = e.name; return n === undefined ? 2 : n === "RangeError" ? 1 : 3; } }
      export function errMessage() { try { NS.boom(); return 0; }
        catch (e) { const m = e.message; return m === undefined ? 2 : m === "x" ? 1 : 3; } }
      export function isTypeError() { try { NS.boomType(); return 0; }
        catch (e) { return (e instanceof TypeError) ? 1 : (e instanceof Error) ? 2 : 3; } }
      export function plainIsNotRange() { try { NS.boomPlain(); return 0; }
        catch (e) { return (e instanceof RangeError) ? 9 : (e instanceof Error) ? 1 : 3; } }
      export function stringOfError() { try { NS.boom(); return 0; }
        catch (e) { try { return typeof String(e) === "string" ? 1 : 2; } catch (x) { return 3; } }  }
    `,
    );
    expect({
      ok: ex.ok(),
      isRangeError: ex.isRangeError(),
      ctorIdentity: ex.ctorIdentity(),
      errName: ex.errName(),
      errMessage: ex.errMessage(),
      isTypeError: ex.isTypeError(),
      plainIsNotRange: ex.plainIsNotRange(),
      stringOfError: ex.stringOfError(),
    }).toEqual({
      ok: 7,
      isRangeError: 1,
      ctorIdentity: 1,
      errName: 1,
      errMessage: 1,
      isTypeError: 1,
      plainIsNotRange: 1,
      stringOfError: 1,
    });
  });

  it.todo("`e.constructor.name` answers the spec name in a single standalone module (#5406 residual)");
});
