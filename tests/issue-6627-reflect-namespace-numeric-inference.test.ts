// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6627: what `Reflect.get` answers keeps its type, whatever it is.

import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";

async function run(body: string, fns: string[]): Promise<Record<string, unknown>> {
  const exports = await js2Exports(body, { allowJs: true, skipSemanticDiagnostics: true });
  return Object.fromEntries(fns.map((name) => [name, exports[name]!()]));
}

describe("#6627 — Reflect.X(...) must not seed the numericFunctions name-keyed oracle", () => {
  it("fix-witness: a `get` trap's local, defined from Reflect.get, keeps its string identity through a struct-typed caller local (base tree: WASM validation trap)", async () => {
    const out = await run(
      `
      export function probe() {
        var h = {
          get(target, key, receiver) {
            var result = Reflect.get(target, key, receiver);
            return result;
          }
        };
        var target = { overflow: "reject" };
        var v = h.get(target, "overflow", target);
        return typeof v === "string" ? v.length : -99;
      }
      `,
      ["probe"],
    );
    expect(out.probe).toBe(6); // "reject".length
  });

  it("fix-witness twin: a Proxy get trap (arbitrary arity/shape) whose body routes the read through a local before returning (base tree: dereferencing a null pointer)", async () => {
    const out = await run(
      `
      export function probe() {
        var options = new Proxy({ overflow: "reject" }, {
          get(target, key, receiver) {
            var result = Reflect.get(target, key, receiver);
            return result;
          }
        });
        var v = options.overflow;
        return typeof v === "string" ? v.length : -99;
      }
      `,
      ["probe"],
    );
    expect(out.probe).toBe(6);
  });

  it("control: a method literally named `get` that does NOT call Reflect.X still dispatches (unaffected, unchanged both trees)", async () => {
    const out = await run(
      `
      export function probe() {
        var h = {
          get(target, key) {
            var result = target[key];
            return result;
          }
        };
        var target = { overflow: "reject" };
        var v = h.get(target, "overflow");
        return typeof v === "string" ? v.length : -99;
      }
      `,
      ["probe"],
    );
    expect(out.probe).toBe(6);
  });

  it("control: a genuinely NUMERIC user method literally named `get` is still narrowed to f64 (the oracle's positive case, unaffected)", async () => {
    const out = await run(
      `
      export function probe() {
        var h = {
          get(key) {
            var result = key;
            return result;
          }
        };
        var v = h.get(7);
        return v + 1;
      }
      `,
      ["probe"],
    );
    expect(out.probe).toBe(8);
  });

  it("control: Math/Date's own explicit numeric arms are unaffected by the new namespace exclusion", async () => {
    const out = await run(
      `
      export function probe() {
        var v = Math.max(3, 9);
        return v + 1;
      }
      `,
      ["probe"],
    );
    expect(out.probe).toBe(10);
  });
});
