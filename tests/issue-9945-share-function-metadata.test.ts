// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { compileDeferredModule } from "./helpers/prepared-node-agreement.js";
import { BACKENDS } from "./helpers/neutral-programs.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

it("keeps each closure's identity, captures and lazily created properties separate", async () => {
  await printsAsNode(
    `
function make(n) { return function add(x) { return n + x; }; }
var a = make(10), b = make(20);
print((a !== b) + ":" + a(1) + ":" + b(2));
Object.defineProperty(a, "name", { value: "changed" });
Object.defineProperty(a, "length", { value: 7 });
a.prototype.mark = 42;
print(a.name + ":" + a.length + ":" + a.prototype.mark);
// First property access on b, after a has acquired and changed its own object.
print(b.name + ":" + b.length + ":" + b.prototype.mark);
print((a.prototype !== b.prototype) + ":" + (a.prototype.constructor === a) + ":" + (b.prototype.constructor === b));
print(a.toString());
print(b.toString());
`,
    BACKENDS,
  );
}, 180_000);

it("shares an immutable descriptor in a compiled closure factory", async () => {
  const { wat } = await compileDeferredModule(
    `
function make(n: number) { return function add(x: number) { return n + x; }; }
export function use(n:number):number { const f=make(n); return f.length+f(n); }
`,
    { emitWat: true },
  );
  expect(wat).toMatch(/\(global \$__function_metadata_\d+ \(ref \d+\) \([^\n]*struct\.new /);
}, 180000);
