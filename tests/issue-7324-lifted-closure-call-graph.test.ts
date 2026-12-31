// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itCompletesAsNode } from "./helpers/answers-as-node.js";

/** Each script throws when something is wrong. */
const SCRIPTS = {
  "module-init: var holding a number": `function assert(v) {}
assert.throws = function (C, f) { try { f(); } catch (e) { return; } };
var getter = 3; assert.throws(TypeError, function () { getter(); });`,
  "module-init: let holding a number": `function assert(v) {}
assert.throws = function (C, f) { try { f(); } catch (e) { return; } };
let getter = 3; assert.throws(TypeError, function () { getter(); });`,
  "module-init: an ambient function": `function assert(v) {}
assert.throws = function (C, f) { try { f(); } catch (e) { return; } };
assert.throws(SyntaxError, function () { RegExp("(?-m:a)"); });`,
  "module-init: an unclaimed function declaration": `function assert(v) {}
assert.throws = function (C, f) { try { f(); } catch (e) { return; } };
function f({ w: { x } = undefined }) {}
assert.throws(TypeError, function () { f(); });`,
  "module-init: a claimed function declaration": `function assert(v) {}
assert.throws = function (C, f) { try { f(); } catch (e) { return; } };
function getter() { return 1; }
assert.throws(TypeError, function () { getter(); });`,
  "module-init: the closure's own parameter": `function assert(v) {}
assert.throws = function (C, f) { try { f(); } catch (e) { return; } };
assert.throws(TypeError, function (g) { if (g) g(); });`,
  "module-init: an uninitialized script var": `function assert(v) {}
assert.throws = function (C, f) { try { f(); } catch (e) { return; } };
var getter; assert.throws(TypeError, function () { getter(); });`,
};

describe("#7324 calls inside a lifted closure", () => {
  itCompletesAsNode(SCRIPTS);
});
