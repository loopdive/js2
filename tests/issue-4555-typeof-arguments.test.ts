// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode, itCompletesAsNode } from "./helpers/answers-as-node.js";

describe("#4555 typeof arguments binding identity (checker oracle)", () => {
  itAnswersAsNode([
    [
      "recognizes the implicit arguments object in direct and comparison forms",
      `function probe() {
  var direct = typeof arguments;
  return (direct === "object" ? 10 : 0) + (typeof arguments === "object" ? 1 : 0);
}
export function test() { return probe(3); }`,
      { test: [] },
    ],
  ]);
});

/** Each script throws when something is wrong. */
const SCRIPTS = {
  "keeps an uninitialized var declaration on the implicit arguments binding": `function probe() {
    var arguments;
    var direct = typeof arguments;
    return (direct === "object" ? 10 : 0) + (typeof arguments === "object" ? 1 : 0);
}
function test() { return probe(3); }
if (!Object.is(Number(test()), 11)) throw new Error("test: " + test());`,
  "observes a later assignment to an otherwise uninitialized arguments var": `function probe() {
    var arguments;
    arguments = 3;
    var direct = typeof arguments;
    return (direct === "number" ? 10 : 0) + (typeof arguments === "number" ? 1 : 0);
}
function test() { return probe(1); }
if (!Object.is(Number(test()), 11)) throw new Error("test: " + test());`,
  "does not mistake an arguments parameter for the implicit object": `function test(arguments) {
    var direct = typeof arguments;
    return (direct === "number" ? 10 : 0) + (typeof arguments === "number" ? 1 : 0);
}
if (!Object.is(Number(test(3)), 11)) throw new Error("test: " + test(3));`,
  "preserves undefined for an omitted optional arguments parameter": `function probe(arguments) {
    var direct = typeof arguments;
    return (direct === "undefined" ? 10 : 0) + (typeof arguments === "undefined" ? 1 : 0);
}
function test() { return probe(); }
if (!Object.is(Number(test()), 11)) throw new Error("test: " + test());`,
  "preserves an arguments parameter captured by an arrow": `function probe(arguments) {
    var read = () => typeof arguments;
    var direct = read();
    return (direct === "number" ? 10 : 0) + (read() === "number" ? 1 : 0);
}
function test(value) { return probe(value); }
if (!Object.is(Number(test(3)), 11)) throw new Error("test: " + test(3));`,
  "preserves an arguments parameter while direct eval reifies the scope": `function probe(arguments) {
    eval("var marker = 1");
    var direct = typeof arguments;
    return marker + (direct === "number" ? 10 : 0) + (typeof arguments === "number" ? 1 : 0);
}
function test(value) { return probe(value); }
if (!Object.is(Number(test(3)), 12)) throw new Error("test: " + test(3));`,
  "keeps the explicit binding in the nested declaration lowering path": `function test(value) {
    function probe(arguments) {
        var direct = typeof arguments;
        return (direct === "number" ? 10 : 0) + (typeof arguments === "number" ? 1 : 0);
    }
    return probe(value);
}
if (!Object.is(Number(test(3)), 11)) throw new Error("test: " + test(3));`,
  "keeps the explicit binding in the function expression lowering path": `var probe = function (arguments) {
    var direct = typeof arguments;
    return (direct === "number" ? 10 : 0) + (typeof arguments === "number" ? 1 : 0);
};
function test(value) { return probe(value); }
if (!Object.is(Number(test(3)), 11)) throw new Error("test: " + test(3));`,
  "keeps the explicit binding in the object method lowering path": `var holder = {
    probe(arguments) {
        var direct = typeof arguments;
        return (direct === "number" ? 10 : 0) + (typeof arguments === "number" ? 1 : 0);
    }
};
function test(value) { return holder.probe(value); }
if (!Object.is(Number(test(3)), 11)) throw new Error("test: " + test(3));`,
  "keeps the explicit binding in the inline function expression lowering path": `function test(value) {
    return (function (arguments) {
        var direct = typeof arguments;
        return (direct === "number" ? 10 : 0) + (typeof arguments === "number" ? 1 : 0);
    })(value);
}
if (!Object.is(Number(test(3)), 11)) throw new Error("test: " + test(3));`,
  "keeps the explicit binding in the constructor function expression lowering path": `function test(value) {
    var result = new (function (arguments) {
        var direct = typeof arguments;
        this.answer = (direct === "number" ? 10 : 0) + (typeof arguments === "number" ? 1 : 0);
    })(value);
    return result.answer;
}
if (!Object.is(Number(test(3)), 11)) throw new Error("test: " + test(3));`,
  "does not mistake an initialized arguments var for the implicit object": `function probe() {
    var arguments = 3;
    var direct = typeof arguments;
    return (direct === "number" ? 10 : 0) + (typeof arguments === "number" ? 1 : 0);
}
function test() { return probe(); }
if (!Object.is(Number(test()), 11)) throw new Error("test: " + test());`,
  "observes a number var initializer after a hoisted arguments function": `function probe() {
    var arguments = 3;
    function arguments() { }
    var direct = typeof arguments;
    return (direct === "number" ? 10 : 0) + (typeof arguments === "number" ? 1 : 0);
}
function test() { return probe(); }
if (!Object.is(Number(test()), 11)) throw new Error("test: " + test());`,
  "observes a bitwise number var initializer after a hoisted arguments function": `function probe() {
    var arguments = 3 | 0;
    function arguments() { }
    var direct = typeof arguments;
    return (direct === "number" ? 10 : 0) + (typeof arguments === "number" ? 1 : 0);
}
function test() { return probe(); }
if (!Object.is(Number(test()), 11)) throw new Error("test: " + test());`,
  "observes a boolean var initializer after a hoisted arguments function": `function probe() {
    var arguments = true;
    function arguments() { }
    var direct = typeof arguments;
    return (direct === "boolean" ? 10 : 0) + (typeof arguments === "boolean" ? 1 : 0);
}
function test() { return probe(); }
if (!Object.is(Number(test()), 11)) throw new Error("test: " + test());`,
  "does not mistake an arguments function binding for the implicit object": `function probe() {
    function arguments() { return 3; }
    var direct = typeof arguments;
    return (direct === "function" ? 10 : 0) + (typeof arguments === "function" ? 1 : 0);
}
function test() { return probe(); }
if (!Object.is(Number(test()), 11)) throw new Error("test: " + test());`,
};

describe("#4555 typeof arguments binding identity (checker oracle) (scripts)", () => {
  itCompletesAsNode(SCRIPTS);
});
