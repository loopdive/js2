// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #6628 — a Proxy trap and a callback of a program run also when the program
// gets an object with functions from another module.
import { describe, expect, it } from "vitest";
import { programOnPackage } from "./helpers/program-on-package.js";

const PROVIDER = "export const NS = Object.freeze({ noop() { return 1; } });";

describe("#6628 — a local closure must not be routed to the linked peer's apply terminal", () => {
  it("fix-witness: S40's 9-line Proxy get-trap repro (base tree: -2, fixed: 1)", async () => {
    const body = `
      var options = new Proxy({ overflow: "reject" }, {
        get(target, key, receiver) { return target[key]; },
      });
      export function probeToString() {
        var v = String(options.overflow);
        return v === "reject" ? 1 : -2;
      }
    `;
    const exports = await programOnPackage(PROVIDER, body);
    expect(exports.probeToString!()).toBe(1);
  });

  it("fix-witness: a get trap that NEVER reads target/key still actually RUNS (base tree: trap never invoked, side effect count stays 0)", async () => {
    const body = `
      var count = 0;
      var options = new Proxy({ overflow: "reject" }, {
        get(target, key, receiver) { count = count + 1; return "TRAP_RAN"; },
      });
      export function probe() { var v = options.overflow; return count; }
    `;
    const exports = await programOnPackage(PROVIDER, body);
    expect(exports.probe!()).toBe(1);
  });

  it("fix-witness: the trap's own return value (not the peer's null) reaches the caller (base tree: dereferencing a null pointer on .length)", async () => {
    const body = `
      var options = new Proxy({ overflow: "reject" }, {
        get(target, key, receiver) { return "TRAP_RAN"; },
      });
      export function probe() {
        var v = options.overflow;
        return typeof v === "string" ? v.length : -99;
      }
    `;
    const exports = await programOnPackage(PROVIDER, body);
    expect(exports.probe!()).toBe(8); // "TRAP_RAN".length
  });

  it("control: a linked consumer with NO Proxy/dynamic closure call at all is unaffected", async () => {
    const body = `
      export function probe() { return 1 + 41; }
    `;
    const exports = await programOnPackage(PROVIDER, body);
    expect(exports.probe!()).toBe(42);
  });

  it("control: a linked consumer's OWN dynamic .map(fn) callback (a different __apply_closure caller) also actually runs", async () => {
    const body = `
      export function probe() {
        var a = [1, 2, 3];
        var b = a.map(function (x) { return x * 2; });
        return b[0] + b[1] + b[2];
      }
    `;
    const exports = await programOnPackage(PROVIDER, body);
    expect(exports.probe!()).toBe(12);
  });

  it("control: a Proxy handler with NO get trap still forwards to the target correctly (trap-absent path unaffected)", async () => {
    const body = `
      var options = new Proxy({ overflow: "reject" }, {});
      export function probe() {
        return options.overflow === "reject" ? 1 : -2;
      }
    `;
    const exports = await programOnPackage(PROVIDER, body);
    expect(exports.probe!()).toBe(1);
  });
});
