// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itCompletesAsNode } from "./helpers/answers-as-node.js";

/** Each script throws when something is wrong. */
const SCRIPTS = {
  "routes own-property reads and lexical fallthroughs in a closed literal scope": `
function run() {
  var outside = 7;
  var total = 0;
  with ({ a: 3, b: 4 }) {
    total = a + b + outside;
  }
  return total;
}
if (run() !== 14) throw new Error("run");
`,
  "writes bare identifiers back to the proven with object field": `
function run() {
  var result = 0;
  with ({ a: 1 }) {
    a = a + 9;
    result = a;
  }
  return result;
}
if (run() !== 10) throw new Error("run");
`,
  "routes Object.freeze literal heads as closed read-only scopes": `
function run() {
  var outside = 5;
  var result = 0;
  with (Object.freeze({ a: 11, b: 13 })) {
    result = a + b + outside;
  }
  return result;
}
if (run() !== 29) throw new Error("run");
`,
  "routes Object.seal literal heads as closed writable scopes": `
function run() {
  var result = 0;
  with (Object.seal({ a: 2 })) {
    a = a + 6;
    result = a;
  }
  return result;
}
if (run() !== 8) throw new Error("run");
`,
  "a write through a frozen with-object binding is a silent sloppy no-op": `
function run() {
  var o = Object.freeze({ a: 1 });
  with (o) {
    a = 2;
  }
  return o.a;
}
if (run() !== 1) throw new Error("run");
`,
  "resolves nested literal with scopes innermost first": `
function run() {
  var result = 0;
  with ({ a: 1, b: 10 }) {
    with ({ a: 2 }) {
      result = a + b;
    }
  }
  return result;
}
if (run() !== 12) throw new Error("run");
`,
  "keeps declarations inside the body lexical instead of rewriting them": `
function run() {
  var result = 0;
  with ({ a: 1 }) {
    let a = 5;
    result = a;
  }
  return result;
}
if (run() !== 5) throw new Error("run");
`,
  "resolves names through an opaque (non-literal) with target": `
function run() {
  var obj = JSON.parse('{"value": 9}');
  var result = 0;
  with (obj) {
    result = value;
  }
  return result;
}
if (run() !== 9) throw new Error("run");
`,
  "finds the names that the object inherits": `
var result = 0;
with ({ a: 1 }) {
  result = toString;
}
if (result !== Object.prototype.toString) throw new Error("toString");
`,
};

describe("#1387 with statement", () => {
  itCompletesAsNode(SCRIPTS);
});
