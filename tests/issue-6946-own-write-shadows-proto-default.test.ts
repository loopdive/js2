// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6946: a property that an instance writes itself hides the one its prototype has, read before or not.
import { describe, expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const CASES: Record<string, string> = {
  readBeforeOwnWrite: `function T() { }
T.prototype.v = null;
T.prototype.set = function (x) { this.v = x; };
export function main() {
  var t = new T();
  var before = t.v;
  t.set(5);
  return before + "," + t.v + "," + t.hasOwnProperty("v");
}`,
  readThroughMethod: `function T() { }
T.prototype.v = null;
T.prototype.set = function (x) { this.v = x; };
T.prototype.get = function () { return this.v; };
export function main() {
  var t = new T();
  var a = t.get();
  t.set(5);
  return a + "," + t.get() + "," + t.v + "," + t.hasOwnProperty("v");
}`,
  splayIsEmpty: `function T() { }
T.prototype.v = null;
T.prototype.set = function (x) { this.v = x; };
T.prototype.isEmpty = function () { return !this.v; };
function U() { this.v = null; }
U.prototype.set = function (x) { this.v = x; };
export function main() {
  var t = new T(); var e0 = t.isEmpty(); t.set(5);
  var u = new U(); u.set(7);
  return e0 + "," + t.v + "," + t.isEmpty() + "," + u.v;
}`,
  noPriorRead: `function T() { }
T.prototype.v = null;
T.prototype.set = function (x) { this.v = x; };
export function main() {
  var t = new T();
  t.set(5);
  var k = Object.keys(t);
  return t.v + "," + t.v + "," + t.hasOwnProperty("v") + "," + k.join("") + "," + (t.v === 5);
}`,
  otherInstanceKeepsDefault: `function T() { }
T.prototype.v = 3;
function put(o, k, val) { o[k] = val; }
export function main() {
  var t = new T();
  var u = new T();
  var a = t.v + u.v;
  put(t, "v", 4);
  return a + "," + t.v + "," + u.v + "," + t.v + "," + u.v;
}`,
  splayTree: `function SplayTree() {};
SplayTree.prototype.root_ = null;
SplayTree.prototype.isEmpty = function() { return !this.root_; };
SplayTree.prototype.insert = function(key, value) {
  if (this.isEmpty()) { this.root_ = new SplayTreeNode(key, value); return; }
  var node = new SplayTreeNode(key, value);
  if (key > this.root_.key) { node.left = this.root_; } else { node.right = this.root_; }
  this.root_ = node;
};
SplayTree.prototype.find = function(key) {
  if (this.isEmpty()) return null;
  return this.root_.key == key ? this.root_ : null;
};
function SplayTreeNode(key, value) { this.key = key; this.value = value; }
SplayTreeNode.prototype.left = null;
SplayTreeNode.prototype.right = null;
export function main() {
  var t = new SplayTree();
  var e0 = t.isEmpty();
  t.insert(0.5, "a");
  var n = t.find(0.5);
  var r = t.root_;
  return e0 + "," + t.isEmpty() + "," + (r ? r.key : "noroot") + "," + (n ? n.value : "null");
}`,
};

describe("#6946 an own write hides the prototype's default", () => {
  it.each(Object.entries(CASES))("%s answers as Node", async (_, source) => {
    const exports = await js2Exports(source, { allowJs: true, skipSemanticDiagnostics: true });
    expect(exports.main!()).toBe(nodeExports(source).main!());
  });
});
