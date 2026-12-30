// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8433) A top-level `let` or `const` whose value the checker cannot type holds the dynamic value: TypeScript's lib knows
// neither of the properties below. A type name nothing declares is a contract, not such a value.
import { expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SOURCE = `
function* g() { yield 1; }
var log = [];
Object.prototype.extra = 7;
Object.prototype.answer = function (x) { return x; };
`;

it("is reassigned, read in a function and returned as in node", async () => {
  await agreesWithNode(
    `${SOURCE}
let first = g().extra;
log.push(first);
first = g().answer("text");
log.push(first);
const second = g().answer({ v: 5 });
function read() { return first; }
function member() { return second.v; }
function store(value) { first = value; }
log.push(read(), member());
store(true);
log.push(read(), typeof first);
first = g().absent;
log.push(typeof read());
var out = log.join();`,
    true,
    runnerOptions(),
    // The reference script installs a function on Object.prototype. Keep it out of the compiler.
    freshRealmOut,
  );
}, 600_000);

// `let u;` has an evolving type, which is again another `any`.
it("a let without a typed initializer takes a store out of a function, a callback and a catch as in node", async () => {
  await agreesWithNode(
    `var log = [];
let empty; let absent = null; let list = []; let first, second; let caught;
function set(value) { empty = value; absent = value; list = value; }
function chain(value) { first = second = value; return first; }
function read() { return typeof empty + empty; }
log.push(read());
set(3); log.push(read(), absent, list);
set("s"); log.push(read(), chain({ v: 4 }).v, second.v);
[7].forEach(function (value) { empty = value; }); log.push(read());
try { throw 8; } catch (error) { caught = error; } log.push(caught);
var out = log.join();`,
    true,
    runnerOptions(),
  );
}, 600_000);

it("a binding annotated with an undeclared type", async () => {
  const source = `${SOURCE}let first: Missing = (g() as any).extra; first = (g() as any).answer(1);`;
  expect(await runPrepared(source, { ...runnerOptions(), fileName: "test.ts" })).toBe("returned");
}, 60_000);
