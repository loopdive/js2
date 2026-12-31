// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6943: `new object.member(...)` for a function that the member holds.
import { describe, expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const CASES: Record<string, string> = {
  // .tmp/sp6.js — function receiver (the splay shape)
  functionReceiver: `function T() { }
T.Node = function (k) { this.key = k; };
export function main() { var n = new T.Node(0.5); return n.key + "," + (n.key == 0.5); }`,
  // .tmp/sp5.js — object receiver
  objectReceiver: `var T = {};
T.Node = function (k) { this.key = k; };
export function main() { var n = new T.Node(0.5); return n.key + "," + (n.key == 0.5); }`,
  // .tmp/sp4.js — aliased identifier
  aliasedIdentifier: `function T() { }
T.Node = function (k) { this.key = k; };
var N = T.Node;
export function main() { var n = new N(0.5); return n.key + "," + (n.key == 0.5); }`,
  // .tmp/sp8.js — `new` inside a helper + element-access callee
  helperAndElementAccess: `var T = {};
T.Node = function (k) { this.key = k; };
function mk() { return new T.Node(0.5); }
export function main() { var n = mk(); var m = new T["Node"](0.25); return n.key + "," + m.key; }`,
  // object-literal property initializer + instanceof
  objectLiteralProperty: `var o = { F: function (k) { this.k = k; } };
export function main() { var x = new o.F(3); return x.k + "," + (x instanceof o.F); }`,
  // the member ctor's prototype reached through a binding (same identity)
  prototypeIdentity: `function T() {} T.Node = function (k) { this.key = k; };
export function main() { var p = T.Node.prototype; p.get = function () { return this.key; }; var n = new T.Node(7); return (Object.getPrototypeOf(n) === p) + "," + n.get(); }`,
};

// §13.3.5.1 step 5: IsConstructor(constructor) is false → TypeError. These
// member values are NOT admitted by the new arm and keep the throwing path.
const NEGATIVE: Record<string, string> = {
  arrowMember: `function T() {} T.Node = () => {};
export function main() { try { new T.Node(); } catch (e) { return e instanceof TypeError ? "TE" : "other"; } return "noerr"; }`,
  generatorMember: `var o = {}; o.m = function* () {};
export function main() { try { new o.m(); } catch (e) { return e instanceof TypeError ? "TE" : "other"; } return "noerr"; }`,
  methodMember: `var o = { m() {} };
export function main() { try { new o.m(); } catch (e) { return e instanceof TypeError ? "TE" : "other"; } return "noerr"; }`,
  builtinStatic: `export function main() { try { new Math.abs(); } catch (e) { return e instanceof TypeError ? "TE" : "other"; } return "noerr"; }`,
};

describe("#6943 new <obj>.<prop>(…)", () => {
  it.each(Object.entries({ ...CASES, ...NEGATIVE }))("%s answers as Node", async (_, source) => {
    const exports = await js2Exports(source, { allowJs: true, skipSemanticDiagnostics: true });
    expect(exports.main!()).toBe(nodeExports(source).main!());
  });
});
