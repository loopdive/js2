// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The programs that several tests of the census of values analyse. Each is driven by `run(2)`.

export const CONSTRUCTORS = `
function Point(x, y) { this.x = x; this.y = y; }
Point.prototype.norm = function () { return this.x * this.x + this.y * this.y; };
function Circle(center, radius) { this.center = center; this.radius = radius; }
Circle.prototype.area = function () { return 3 * this.radius * this.radius; };
function sum(points) {
  var total = 0;
  for (var i = 0; i < points.length; i++) total += points[i].norm();
  return total;
}
export function run(reps: number): number {
  var points = [new Point(1, 2), new Point(3, 4)];
  var circle = new Circle(points[0], 2);
  var total = 0;
  for (var r = 0; r < reps; r++) total += sum(points) + circle.area() + (circle instanceof Circle ? 1 : 0);
  return total;
}
`;

/**
 * Classes whose facts state what the constructors of `CONSTRUCTORS` do not: a property that a call defines, a call of
 * `super`, a declared field, an array in a field, a getter and a setter, a pattern, an object literal, and a text that
 * `+` makes of an instance.
 */
export const CLASSES = `
class Base { constructor(id) { Object.defineProperty(this, "id", { value: id }); } }
class Vec extends Base {
  count = 0;
  constructor(x, y) { super(x + y); this.x = x; this.y = y; this.items = [1, 2, 3]; }
  get len() { return this.x + this.y; }
  set len(v) { this.x = v; }
  sum() { return this.x + this.y; }
  toString() { return "v" + this.x; }
}
function make(a, b) { return { a: a, b: b }; }
export function run(reps: number): number {
  var v = new Vec(1, 2), w = new Vec(3, 4);
  var total = 0;
  for (var r = 0; r < reps; r++) {
    var pair = make(r, r + 1);
    var { x, y } = w;
    total += v.len + w.sum() + pair.a + pair.b + v.items[r % 3] + x + y + v.id + v.count;
    v.len = r;
    total += ("" + v).length;
  }
  return total;
}
`;

/** A constructor that hands its object to another one through `call`. */
export const BY_CALL = `
function Shape(name) { this.name = name; }
function Square(name, side) { Shape.call(this, name); this.side = side; }
Square.prototype.area = function () { return this.side * this.side; };
export function run(reps: number): number {
  var shapes = [new Square("a", 2), new Square("b", 3)];
  var total = 0;
  for (var r = 0; r < reps; r++) for (var i = 0; i < shapes.length; i++) total += shapes[i].area() + shapes[i].name.length;
  return total;
}
`;

/**
 * A struct, an object that stays general (the loop over its names), a global with a kept property, a key that is one
 * of two names, a key that is any name, a call that a text answers too, and a test of instances.
 */
export const PARTS = `
function Point(x, y) { this.x = x; this.y = y; }
Point.prototype.toString = function () { return "p" + this.x; };
function Loose(v) { this.v = v; }
var Settings = {};
Settings.slop = 0.5;
function get(o, k) { return o[k]; }
function any(v, n) { return v[n]; }
export function run(reps: number): number {
  var p = new Point(1, 2), list = [1, 2, 3], loose = new Loose(4);
  var values = [p, "text"];
  var total = 0;
  for (var name in loose) total += name.length;
  for (var r = 0; r < reps; r++) {
    total += get(p, "x") + get(p, "y") + any(list, r % 3) + any(p, r % 2 ? "x" : "y");
    total += values[r % 2].toString().length + Settings.slop + (p instanceof Point ? 1 : 0);
  }
  return total;
}
`;

/** Classes as Prototype.js makes them: the constructor of each is one function of the helper, with a body for each call. */
export const RAY = `
var Class = { create: function () { return function () { this.initialize.apply(this, arguments); }; } };
var Geo = {};
Geo.P = Class.create();
Geo.P.prototype = {
  initialize: function (x, y) { this.x = x ? x : 0; this.y = y ? y : 0; },
  dot: function (o) { return this.x * o.x + this.y * o.y; },
  add: function (a, b) { return new Geo.P(a.x + b.x, a.y + b.y); },
  toString: function () { return "(" + this.x + "," + this.y + ")"; } };
Geo.R = Class.create();
Geo.R.prototype = {
  initialize: function (from, to) { this.from = from; this.to = to; },
  at: function (n) { return Geo.P.prototype.add(this.from, this.to).x * n; } };
export function run(reps: number): number {
  var r = new Geo.R(new Geo.P(1, 2), new Geo.P(3.5)), p = r.from, total = 0;
  for (var i = 0; i < reps; i++) total += r.at(2) + p.dot(r.to) + r.to.y + ("" + p).length + Geo.P.prototype.dot.call(p, r.to);
  return total;
}
`;

/** Arrays of instances: one that holds nothing else, one that also holds null, and the first again in a field. */
export const INSTANCES = `
function Point(x, y) { this.x = x; this.y = y; }
function Box(list) { this.list = list; }
export function run(reps: number): number {
  var points = [new Point(1, 2), new Point(3, 4)];
  var box = new Box(points), mixed = [new Point(5, 6), null];
  var total = 0;
  for (var r = 0; r < reps; r++) {
    var p = points[r % 2], q = mixed[r % 2];
    total += p.x + p.y + box.list[0].x + (q ? q.x : 0);
  }
  return total;
}
`;
