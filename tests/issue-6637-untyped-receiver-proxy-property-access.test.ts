// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6637: untyped functions read, write and list the properties of a Proxy.

import { describe, expect, it } from "vitest";
import { exportsOfTwoFiles } from "./helpers/two-files.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#6637 a function of another file", () => {
  it("reads a property of a Proxy", async () => {
    const provider = "export function readOverflow(o) { return o.overflow; }";
    const main = "export function main() { return readOverflow(new Proxy({ overflow: 1 }, {})); }";
    expect((await exportsOfTwoFiles(provider, "readOverflow", main)).main!()).toBe(1);
  });
});

describe("#6637 untyped-receiver Proxy property access (single module)", () => {
  itAnswersAsNode([
    [
      "read: untyped fn reading an empty-handler Proxy sees the target's field",
      `function readOverflow(o) { return o.overflow; }
export function main() {
  const options = new Proxy({ overflow: 1 }, {});
  return readOverflow(options) === 1 ? 1 : 2;
}`,
      { main: [] },
    ],
    [
      "read: untyped fn reading a Proxy with a real get trap runs the trap (not the target field)",
      `let trapCalls = 0;
function readOverflow(o) { return o.overflow; }
export function main() {
  trapCalls = 0;
  const options = new Proxy({ overflow: 1 }, { get(t, k) { trapCalls++; return 99; } });
  const v = readOverflow(options);
  return v === 99 && trapCalls === 1 ? 1 : 0;
}`,
      { main: [] },
    ],
    [
      "write: untyped fn writing through a Proxy with a real set trap runs the trap",
      `let setCalls = 0;
let lastValue = 0;
function writeOverflow(o) { o.overflow = 5; }
export function main() {
  setCalls = 0;
  lastValue = 0;
  const options = new Proxy({ overflow: 1 }, {
    set(t, k, v) { setCalls++; lastValue = v; return true; },
  });
  writeOverflow(options);
  return setCalls === 1 && lastValue === 5 ? 1 : 0;
}`,
      { main: [] },
    ],
    [
      "`in`: untyped fn testing membership through a has trap",
      `function hasOverflow(o) { return "overflow" in o ? 1 : 0; }
export function main() {
  const options = new Proxy({}, { has(t, k) { return k === "overflow"; } });
  return hasOverflow(options);
}`,
      { main: [] },
    ],
    [
      "Object.keys: untyped fn enumerating through an ownKeys trap",
      `function keyCount(o) { return Object.keys(o).length; }
export function main() {
  const options = new Proxy(
    { overflow: 1, extra: 2 },
    {
      ownKeys(t) { return ["overflow"]; },
      getOwnPropertyDescriptor(t, k) {
        return { value: t[k], writable: true, enumerable: true, configurable: true };
      },
    },
  );
  return keyCount(options);
}`,
      { main: [] },
    ],
    [
      "Object.isExtensible: untyped fn through an empty-handler Proxy forwards to the target",
      `function extensible(o) { return Object.isExtensible(o) ? 1 : 0; }
export function main() {
  const options = new Proxy({}, {});
  return extensible(options);
}`,
      { main: [] },
    ],
    [
      "untyped receiver that IS genuinely null still throws",
      `function readOverflow(o) { return o.overflow; }
export function main() {
  try {
    readOverflow(null);
    return 0;
  } catch (e) {
    return 1;
  }
}`,
      { main: [] },
    ],
    [
      "untyped receiver holding a plain object still answers correctly",
      `function readOverflow(o) { return o.overflow; }
export function main() {
  return readOverflow({ overflow: 1 }) === 1 ? 1 : 0;
}`,
      { main: [] },
    ],
    [
      "untyped receiver holding a class instance still answers correctly",
      `class C { constructor() { this.overflow = 1; } }
function readOverflow(o) { return o.overflow; }
export function main() {
  return readOverflow(new C()) === 1 ? 1 : 0;
}`,
      { main: [] },
    ],
    [
      "untyped receiver holding an array still answers correctly",
      `function readLength(o) { return o.length; }
export function main() {
  return readLength([1, 2, 3]) === 3 ? 1 : 0;
}`,
      { main: [] },
    ],
    [
      "statically-typed direct Proxy property read is unchanged",
      `export function main() {
  const options = new Proxy({ overflow: 1 }, {});
  return options.overflow === 1 ? 1 : 0;
}`,
      { main: [] },
    ],
    [
      "a Proxy binding escaping to a TYPED (non-any) call keeps working (#2615 class unaffected)",
      `export function main() {
  const options = new Proxy({ overflow: 1 }, {});
  // Object.getPrototypeOf is a well-known Object.* static — already on
  // the consumesExternrefCarrier allowlist, unaffected by this fix.
  const proto = Object.getPrototypeOf(options);
  return proto !== undefined ? 1 : 0;
}`,
      { main: [] },
    ],
  ]);
});
