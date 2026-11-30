/**
 * #1343 Slice 4 (partial) — TimeClip on Date construction.
 *
 * Per ECMAScript §21.4.1.31 TimeClip: a millisecond timestamp whose magnitude
 * exceeds 8.64e15 (or which is non-finite) yields the Invalid Date sentinel.
 * Without TimeClip, `new Date(8.64e15 + 1).toISOString()` quietly produced a
 * formatted string instead of the spec-mandated RangeError; multi-arg
 * `new Date(Infinity, ...)` saturated through `i64.trunc_sat_f64_s` and built
 * a bogus epoch-relative timestamp.
 *
 * Fix lives in `src/codegen/expressions/new-super.ts` — the two `new Date(...)`
 * codegen paths (1-arg ms, multi-arg y/m/d/h/m/s/ms) now both fold to the
 * `i64.MIN` Invalid sentinel when a non-finite f64 or out-of-range ms shows up.
 * `toISOString` and the runtime `_formatDate` helper then take the RangeError
 * branch (`mode === _DATE_FMT_ISO && invalid`).
 */
import { describe, expect, it } from "vitest";
import { compileToWasm } from "./equivalence/helpers.js";
import { agreesWithNode, runnerOptions, runPrepared } from "./helpers/prepared-node-agreement.js";

describe("issue #1343 Slice 4 — TimeClip on Date construction", () => {
  it("toISOString throws RangeError when 1-arg ms exceeds +8.64e15", async () => {
    const source = `
      export function test(): string {
        const d = new Date(8.64e15 + 1);
        try {
          return d.toISOString();
        } catch (e: any) {
          return "threw: " + (e.name ?? "Error");
        }
      }
    `;
    const exports = await compileToWasm(source);
    expect(exports.test!()).toBe("threw: RangeError");
  });

  it("toISOString throws RangeError when 1-arg ms is below -8.64e15", async () => {
    const source = `
      export function test(): string {
        const d = new Date(-8.64e15 - 1);
        try {
          return d.toISOString();
        } catch (e: any) {
          return "threw: " + (e.name ?? "Error");
        }
      }
    `;
    const exports = await compileToWasm(source);
    expect(exports.test!()).toBe("threw: RangeError");
  });

  it("toISOString throws RangeError when 1-arg ms is +Infinity", async () => {
    const source = `
      export function test(): string {
        const d = new Date(Infinity);
        try {
          return d.toISOString();
        } catch (e: any) {
          return "threw: " + (e.name ?? "Error");
        }
      }
    `;
    const exports = await compileToWasm(source);
    expect(exports.test!()).toBe("threw: RangeError");
  });

  it("toISOString throws RangeError when multi-arg year is Infinity", async () => {
    const source = `
      export function test(): string {
        const d = new Date(Infinity, 1, 70, 0, 0, 0);
        try {
          return d.toISOString();
        } catch (e: any) {
          return "threw: " + (e.name ?? "Error");
        }
      }
    `;
    const exports = await compileToWasm(source);
    expect(exports.test!()).toBe("threw: RangeError");
  });

  it("toISOString throws RangeError when multi-arg year is NaN", async () => {
    const source = `
      export function test(): string {
        const d = new Date(NaN, 1, 1);
        try {
          return d.toISOString();
        } catch (e: any) {
          return "threw: " + (e.name ?? "Error");
        }
      }
    `;
    const exports = await compileToWasm(source);
    expect(exports.test!()).toBe("threw: RangeError");
  });

  it("valid Date still formats correctly post-TimeClip", async () => {
    const source = `
      export function test(): string {
        const d = new Date(1999, 9, 10, 10, 10, 10, 10);
        return d.toISOString();
      }
    `;
    const exports = await compileToWasm(source);
    expect(exports.test!()).toBe("1999-10-10T10:10:10.010Z");
  });

  it("valid 1-arg ms Date still formats correctly post-TimeClip", async () => {
    const source = `
      export function test(): string {
        const d = new Date(0);
        return d.toISOString();
      }
    `;
    const exports = await compileToWasm(source);
    expect(exports.test!()).toBe("1970-01-01T00:00:00.000Z");
  });

  it("normalizes negative zero in both construction and setTime", async () => {
    const exports = await compileToWasm(`
      export function constructed(): number { return new Date(-0.25).getTime(); }
      export function updated(): number { return new Date(1).setTime(-0.25); }
    `);
    expect(exports.constructed!()).toBe(0);
    expect(exports.updated!()).toBe(0);
  });

  it("boundary value 8.64e15 itself is valid", async () => {
    const source = `
      export function test(): string {
        const d = new Date(8.64e15);
        return d.toISOString();
      }
    `;
    const exports = await compileToWasm(source);
    // 8.64e15 ms = Sep 13, 275760 — the +0.. extended-year ISO format.
    // We accept either V8's canonical "+275760-..." form or the runtime's chosen form.
    const out = exports.test!() as string;
    expect(out).toMatch(/^\+275760-09-13T00:00:00\.000Z$/);
  });
});

describe("Prepared Date time values", () => {
  it("constructs calendar dates with ordered coercion and defaults in standalone UTC", async () => {
    const source = `
      var order = "";
      function part(name, lower, value) {
        order += name;
        return { valueOf: function () { order += lower; return value; } };
      }
      var date = new Date(part("Y", "y", 99), part("M", "m", 12), part("D", "d", 1),
        0, 0, 0, 0, part("X", "x", 1));
      var missing = new Date(1970, 0).getTime();
      var explicit = new Date(1970, 0, undefined).getTime();
      var overflow = new Date(275760, 8, 13, 0, 0, 0, 1).getTime();
      if (order !== "YMDXymd" || date.getTime() !== 946684800000 || missing !== 0
           || explicit === explicit || overflow === overflow) throw 1;
    `;
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  }, 240_000);

  it("uses one Date.UTC algorithm for direct and detached calls", async () => {
    await agreesWithNode(
      `
      var order = "";
      function part(name, lower, value) {
        order += name;
        return { valueOf: function () { order += lower; return value; } };
      }
      var rollover = Date.UTC(part("Y", "y", 2024), part("M", "m", -1), part("D", "d", 1));
      var utc = Date.UTC;
      var detached = utc(1970);
      var omitted = utc.call(null, 0);
      var explicit = utc(1970, undefined);
      var large = utc(1970, 0, 1, 80063993375, 29, 1, -288230376151711740);
      var out = order + ":" + rollover + ":" + detached + ":" + omitted + ":" + (explicit !== explicit) + ":" + large;
    `,
      false,
      runnerOptions(),
    );
  }, 240_000);

  it("uses the same slot and clipping for direct and borrowed setTime calls", async () => {
    await agreesWithNode(
      `
      var d = new Date(Infinity);
      var set = Date.prototype.setTime;
      var calls = 0;
      var value = { valueOf: function () { calls++; return "-0.25"; } };
      var rejected = false;
      try { set.call({}, value); } catch (error) { rejected = error instanceof TypeError; }
      var zero = set.call(d, value);
      var saved = d.getTime();
      var failed = false;
      try {
        d.setTime({ valueOf: function () { throw new TypeError("conversion"); } });
      } catch (error) { failed = error instanceof TypeError; }
      var retained = d.valueOf();
      var invalid = d.setTime();
      var stored = d.getTime();
      var out = rejected + ":" + calls + ":" + (1 / zero) + ":" + (1 / saved)
        + ":" + failed + ":" + retained + ":" + (invalid !== invalid) + ":" + (stored !== stored);
    `,
      false,
      runnerOptions(),
    );
  }, 240_000);

  it("keeps the Date slot private and reads it without coercing a copied Date", async () => {
    await agreesWithNode(
      `
      var d = new Date(42.75);
      var get = Date.prototype.getTime;
      var hasOwn = Object.prototype.hasOwnProperty;
      var ownTag = Object.prototype.toString.call(d);
      var value = d.valueOf();
      Object.defineProperty(d, "x", { value: true });
      d.valueOf = function () { throw 1; };
      var copy = new Date(d);
      var bad = new Date(Infinity).getTime();
      var wrong = false;
      try { get.call({}); } catch (error) { wrong = error instanceof TypeError; }
      var out = ownTag + ":" + value + ":" + get.call(copy) + ":" + (copy instanceof Date)
        + ":" + Object.prototype.isPrototypeOf.call(Date.prototype, copy) + ":" + (copy !== d)
        + ":" + hasOwn.call(d, "x") + ":" + hasOwn.call(d, "[[DateValue]]") + ":" + (bad !== bad) + ":" + wrong;
    `,
      false,
      runnerOptions(),
    );
  }, 240_000);
});
