// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it, vi, afterEach } from "vitest";
import { agreesWithNode, runnerOptions, freshRealmOut } from "./helpers/prepared-node-agreement.js";
afterEach(() => vi.restoreAllMocks());

it(
  "exposes parser functions without a global parser read",
  () =>
    agreesWithNode(`var out = typeof Number.parseInt + ':' + Number.parseFloat.name + ':' + Number.parseInt.length;`),
  120000,
);

it(
  "shares initial values while keeping the Number and global properties independent",
  () =>
    agreesWithNode(
      `
var n = Number, g = globalThis, f = n.parseFloat;
var d = Object.getOwnPropertyDescriptor(n, "parseInt");
var out = "" + d.enumerable + d.configurable + d.writable + (d.value === parseInt) + (f === parseFloat);
n.parseInt = 17;
out += (d.value === parseInt);
out += n.parseInt;
delete n.parseInt;
out += typeof n.parseInt;
g.parseFloat = 42;
out += (f === n.parseFloat);
out += g.parseFloat;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  120000,
);
