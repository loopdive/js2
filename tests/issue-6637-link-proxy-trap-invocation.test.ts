// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6637: another file reads a Proxy whose traps this one defines.

import { describe, expect, it } from "vitest";
import { exportsOfTwoFiles } from "./helpers/two-files.js";

const PROVIDER = `
  export function readOverflow(o) { return o.overflow; }
  export function readTwo(o) { return o.a + o.b; }
  export function isRelativeToUndefined(o) { return o.relativeTo === undefined ? 1 : 0; }
  export function hasOverflow(o) { return ("overflow" in o) ? 1 : 0; }
`;

const PROVIDER_WITH_OWN_PROXY = `${PROVIDER}
  export function readLocalProxy() {
    const p = new Proxy({ overflow: 11 }, { get(t, k) { return t[k]; } });
    return p.overflow;
  }
`;

const READERS = "readOverflow, readTwo, isRelativeToUndefined, hasOverflow";

const CONSUMER = `
  function namedGetTrap(t, k) { return t[k]; }

  export function objectLiteralTrap() {
    const p = new Proxy({ overflow: 7 }, { get(t, k) { return t[k]; } });
    return readOverflow(p);
  }
  export function namedFunctionTrap() {
    const p = new Proxy({ overflow: 7 }, { get: namedGetTrap });
    return readOverflow(p);
  }
  export function trapCalledOncePerRead() {
    let n = 0;
    const p = new Proxy({ a: 3, b: 4 }, { get(t, k) { n = n + 1; return t[k]; } });
    const v = readTwo(p);
    return v === 7 ? n : -1;
  }
  export function trapSeesTargetAndKey() {
    let ok = 0;
    const target = { overflow: 7 };
    const p = new Proxy(target, {
      get(t, k, r) {
        ok = ok + 8;
        if (t === target) ok = ok + 1;
        if (String(k) === "overflow") ok = ok + 2;
        if (r === p) ok = ok + 4;
        return t[k];
      },
    });
    readOverflow(p);
    return ok;
  }
  export function trapReturnValueIsForwarded() {
    const p = new Proxy({ overflow: 7 }, { get(_t, _k) { return 42; } });
    return readOverflow(p);
  }
  export function undefinedTrapResultSurvives() {
    let n = 0;
    const p = new Proxy({ relativeTo: undefined }, { get(t, k) { n = n + 1; return t[k]; } });
    const v = isRelativeToUndefined(p);
    return v === 1 ? n : -1;
  }
  export function trapThrowPropagates() {
    const p = new Proxy({ overflow: 7 }, { get(_t, _k) { throw new RangeError("boom"); } });
    try { readOverflow(p); return 0; } catch (e) { return e instanceof RangeError ? 1 : 2; }
  }

  export function nonCallableTrapStillThrows() {
    const p = new Proxy({ overflow: 7 }, { get: 1 });
    try { readOverflow(p); return 0; } catch (e) { return e instanceof TypeError ? 1 : 2; }
  }
  export function consumerLocalProxyUnchanged() {
    const p = new Proxy({ overflow: 7 }, { get: namedGetTrap });
    return p.overflow;
  }
  export function plainBagUnchanged() { return readOverflow({ overflow: 7 }); }
  export function hasTrapUnchanged() {
    const p = new Proxy({ overflow: 7 }, {});
    return hasOverflow(p);
  }
  export function emptyHandlerReadForwards() {
    const p = new Proxy({ overflow: 7 }, {});
    return readOverflow(p);
  }
`;

const CONSUMER_OF_BOTH = `${CONSUMER}
  export function otherFilesProxy() { return readLocalProxy(); }
`;

describe("#6637 a Proxy that another file reads", () => {
  it("runs its traps", { timeout: 600_000 }, async () => {
    const ex = await exportsOfTwoFiles(PROVIDER, READERS, CONSUMER);
    expect(ex.objectLiteralTrap()).toBe(7);
    expect(ex.namedFunctionTrap()).toBe(7);
    expect(ex.trapCalledOncePerRead()).toBe(2);
    expect(ex.trapSeesTargetAndKey()).toBe(15);
    expect(ex.trapReturnValueIsForwarded()).toBe(42);
    expect(ex.undefinedTrapResultSurvives()).toBe(1);
    expect(ex.trapThrowPropagates()).toBe(1);
    expect(ex.nonCallableTrapStillThrows()).toBe(1);
    expect(ex.consumerLocalProxyUnchanged()).toBe(7);
    expect(ex.plainBagUnchanged()).toBe(7);
    expect(ex.hasTrapUnchanged()).toBe(1);
    expect(ex.emptyHandlerReadForwards()).toBe(7);
  });

  it("runs the trap when the other file has a Proxy of its own too", async () => {
    const exports = await exportsOfTwoFiles(PROVIDER_WITH_OWN_PROXY, `${READERS}, readLocalProxy`, CONSUMER_OF_BOTH);
    expect(exports.otherFilesProxy!()).toBe(11);
    expect(exports.trapSeesTargetAndKey!()).toBe(15);
  });
});
