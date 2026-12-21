// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
afterEach(() => vi.restoreAllMocks());

it(
  "preserves global function identity and descriptors across object environments",
  () =>
    agreesWithNode(
      `
var out = "", a = parseInt, b = parseFloat, c = eval, d = isFinite, f = isNaN;
out += a === parseInt;
out += a !== b;
out += typeof c;
out += c === eval;
out += d !== f;
out += a.name + a.length + b.name + b.length + c.name + c.length + d.name + d.length + f.name + f.length;
out += Object.getPrototypeOf(a) === Function.prototype;
var scope = {parseInt: 42, isFinite: 17};
with (scope) { out += parseInt; out += isFinite; out += b === parseFloat; }
out += parseInt === a;
out += globalThis.parseInt === a;
var g = globalThis;
g.parseInt = 87;
out += parseInt;
delete g.parseInt;
out += typeof parseInt;
try { out += parseInt; } catch (e) { out += e.name; }
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "retains local shadowing",
  () =>
    agreesWithNode(
      `
var out = "";
function local(parseInt) { return parseInt; }
out += local(13);
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "retains direct number parser calls",
  () =>
    agreesWithNode(
      `
var out = "";
out += parseFloat("3.5");
out += parseInt("19", 10);

`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "recognizes global function properties without a constructor reference",
  () =>
    agreesWithNode(
      `var g = globalThis, f = g["parseInt"];
var out = typeof f + ":" + f.name + ":" + f.length;`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  120000,
);
