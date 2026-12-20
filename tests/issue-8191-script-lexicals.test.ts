// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("resolves a script lexical over the ambient declaration while retaining local shadows", async () => {
  await agreesWithNode(
    `
let length = "outer";
class C {
  read({length: z}) { return length + z; }
  shadow(length) { return length; }
}
var c = new C();
var out = c.read({length:"!"}) + "|" + c.shadow("inner") + "|" + ({length:7}).length;
`,
    true,
    runnerOptions(),
  );
}, 180000);

it("initializes bare let at the declaration and retains the temporal dead zone", async () => {
  await agreesWithNode(
    `
var out = "";
try { out += typeof x; } catch (e) { out += e instanceof ReferenceError; }
try { x = 4; } catch (e) { out += e instanceof ReferenceError; }
let x;
out += "|" + x;
x = 5;
out += "|" + x;
`,
    true,
    runnerOptions(),
  );
}, 180000);
