// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6973: methods called on a field of `this`, one that hides the prototype's, and an array read with an untyped key.
import { expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const SOURCE = `
function Coll() { this.elms = new Array(); }
Coll.prototype.add = function (e) { this.elms.push(e); };
Coll.prototype.size = function () { return this.elms.length; };
Coll.prototype.at = function (index) { return this.elms[index]; };
function Holder() { this.v = new Coll(); }
Holder.prototype.add = function (e) { this.v.add(e); };
Holder.prototype.size = function () { return this.v.size(); };
Holder.prototype.at = function (i) { return this.v.at(i); };
Holder.prototype.drop = function () { this.v = null; };
function Twice() { this.n = 1; }
Twice.prototype.val = function () { return 1; };
Twice.prototype.val = function () { return 2; };
function TwiceHolder() { this.t = new Twice(); }
TwiceHolder.prototype.get = function () { return this.t.val(); };
export function t_holder() {
  var h = new Holder();
  h.add(10); h.add(20); h.add(30);
  var r = h.size() * 1000 + h.at(1);
  h.v.size = function () { return 7; };
  return r + h.size() * 10000;
}
export function t_null_field() {
  var h = new Holder();
  h.drop();
  try { h.size(); return 0; } catch (e) { return e instanceof TypeError ? 1 : 2; }
}
export function t_rewritten_proto() { return new TwiceHolder().get(); }
export function t_keys() {
  var c = new Coll(); c.add(1); c.add(2); c.add(3);
  c.elms.foo = 9;
  var out = [c.at(0), c.at("1"), c.at(2), c.at(-1), c.at("foo"), c.at({ toString: function () { return "2"; } }), c.at("length"), c.at(-0), c.at(7)];
  var n = 0;
  for (var i = 0; i < out.length; i++) n = n * 10 + (out[i] === undefined ? 0 : out[i]);
  return n;
}
export function t_loop() {
  var h = new Holder();
  for (var i = 0; i < 50; i++) h.add(i);
  var s = 0;
  for (var k = 0; k < h.size(); k++) s += h.at(k);
  return s;
}
`;

const node = nodeExports(SOURCE);

it.each(Object.keys(node))("%s answers what Node answers", async (name) => {
  const js2 = await js2Exports(SOURCE, { fileName: "probe.js", allowJs: true, skipSemanticDiagnostics: true });
  expect(js2[name]!()).toBe(node[name]!());
});
