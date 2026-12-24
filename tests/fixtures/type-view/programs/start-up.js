//// a helper that gives each class its parent
Object.defineProperty(Object.prototype, "inheritsFrom", {
  configurable: true,
  value: function (above) {
    function Between() {}
    Between.prototype = above.prototype;
    this.prototype = new Between();
    this.above = above;
  },
});
function Base(size) {
  this.size = size;
}
Base.prototype.grow = function () {
  this.size = this.size + 1;
  return this;
};
function Named(name) {
  Named.above.call(this, 1);
  this.name = name;
}
Named.inheritsFrom(Base);
function Listed(list) {
  Listed.above.call(this, 2);
  this.list = list;
}
Listed.inheritsFrom(Base);
var named = new Named("n").grow();
var listed = new Listed([1]).grow();
[named.name, named.list, listed.list, listed.name, named.size, named.above, Named.above];

//// a helper that makes constructors
var Class = {
  create: function () {
    return function () {
      this.initialize.apply(this, arguments);
    };
  },
};
Object.extend = function (into, from) {
  for (var key in from) into[key] = from[key];
  return into;
};
var Point = Class.create();
Point.prototype = {
  initialize: function (x, y) {
    this.x = x;
    this.y = y;
  },
};
var Label = Class.create();
Label.prototype = Object.extend(new Point(1), {
  initialize: function (text, at) {
    this.text = text;
    this.at = at;
  },
});
var point = new Point(1, "2");
var label = new Label("a", point);
[point.x, point.y, point.text, label.text, label.at, label.x, label.y, label.at.y];

//// called at the start, later and from a loop
function box(value) {
  var held = value;
  return {
    get: function () {
      return held;
    },
    set: function (next) {
      held = next;
    },
  };
}
var number = box(1);
var text = box("a");
function later() {
  return box(null);
}
var none = later();
var each = [];
for (var i = 0; i < 2; i++) each[i] = box(i ? true : undefined);
text.set(text);
[number.get(), text.get(), none.get(), each[0].get(), each[1].get()];

//// a helper that keeps what it was given
var seen = [];
var last;
function register(value) {
  last = value;
  seen.push(value);
  register.count = (register.count || 0) + 1;
  arguments[0] = "changed";
  return value;
}
var one = register(1);
var two = register("b");
var three = register(null);
[one, two, three, last, seen[0], seen[2], register.count];

//// a helper that calls itself and the other helpers
function nest(depth, value) {
  if (depth === 0) return { value: value };
  return { inner: nest(depth - 1, value), value: depth };
}
var a = nest(2, "s");
var b = nest(0, true);
[a.value, a.inner.value, a.inner.inner.value, b.value, b.inner];

//// arguments that are handed on
function show(a, b, c) {
  return [a, b, c];
}
function pass() {
  return show.apply(null, arguments);
}
function change(a) {
  arguments[1] = "x";
  a = true;
  arguments.length = 3;
  return show.apply(null, arguments);
}
function grown() {
  Array.prototype.push.call(arguments, "new");
  return Reflect.apply(show, null, arguments);
}
class Pair {
  constructor(a, b) {
    this.a = a;
    this.b = b;
  }
}
function make() {
  return Reflect.construct(Pair, arguments);
}
var p = pass(1, "2");
var q = pass();
var r = change(1, 2);
var s = grown(1);
var m = make(1, "b");
var n = make(null);
[p[0], p[1], p[2], q[0], r[0], r[1], r[2], s[0], s[1], m.a, m.b, n.a, n.b];

//// what a file adds to built-in objects
var own = Array.prototype.join;
var target = {};
Math.half = function (x) {
  return x / 2;
};
Array.prototype.join = function (by) {
  return typeof by;
};
Object.prototype.get = function () {
  return "from a getter";
};
Object.defineProperty(target, "later", { enumerable: true });
delete Object.prototype.get;
var halved = Math.half(3);
var joined = String([1]);
var results = [halved, joined, "" + [2], [1].join(1), target.later];
Array.prototype.join = own;
delete Math.half;
[results[0], results[1], results[4], halved, joined, target.later];

//// what runs before a var has its value
function early() {
  return first;
}
function later() {
  return first;
}
function both() {
  return second;
}
var before = [early(), both()];
var first = 1;
var after = [later(), both()];
var second = "s";
var here = second,
  same = [1].map(function () {
    return own;
  }),
  own = 2,
  own2 = own;
var own3 = own;
[before[0], after[0], after[1], both(), here, same[0], own2, own3];

//// what others may call before
var calls = [];
var lazy = {
  toString: function () {
    calls.push(third);
    return "";
  },
  get held() {
    return third;
  },
};
var spelled = "" + lazy + lazy.held;
var sorted = [2, 1].sort(function (a, b) {
  calls.push(fourth);
  return a - b;
});
var third = 3;
var fourth = "4";
sorted.sort(function (a, b) {
  return fourth === "4" ? a - b : 0;
});
[calls[0], calls[1], third, fourth, lazy.held];

//// a var that another function sets, and one in a block
function set() {
  fifth = "early";
}
set();
var fifth = 5;
if (fifth === 5) var sixth = 6;
for (var i = 0; i < 2; i++) {
  var seventh = i === 1 ? eighth : null;
  var eighth = i;
}
[fifth, sixth, seventh, eighth];

//// namespace in parts
if (typeof App == "undefined") var App = {};
if (typeof App.Shapes == "undefined") App.Shapes = {};
App.Shapes.Dot = function (x) {
  this.x = x;
};
if (typeof App == "undefined") var App = {};
if ("undefined" === typeof App.Shapes) {
  App.Shapes = { lost: true };
}
App.Shapes.Dot.prototype.move = function () {
  return new App.Shapes.Dot(this.x + 1);
};
var dot = new App.Shapes.Dot(1).move();
[dot.x, dot.move, App.Shapes, App.Shapes.lost];

//// namespace that is there already
var App = {};
if (!App.parts) App.parts = { first: 1 };
if (!App.parts) App.parts = { second: 2 };
App.count = 0;
if (!App.count) App.count = "none";
App.later = undefined;
if (typeof App.later == "undefined") App.later = App.missing;
[App.parts.first, App.parts.second, App.count, App.later];

//// namespace read before its statement
function early() {
  return App;
}
var before = early();
var name = typeof Late;
if (typeof App == "undefined") var App = { made: before };
if (!Late) var Late = [early(), readLate()];
function readLate() {
  return Late;
}
var after = early();
[before, after, App.made, Late, name];

//// namespace with a parent
var Base = { shared: { from: "base" } };
var App = Object.create(Base);
if (!App.shared) App.shared = { from: 1 };
var first = App.shared.from;
delete Base.shared;
var gone = App.shared;
var other = { __proto__: { part: 1 } };
if (typeof other.part == "undefined") other.part = "own";
Object.setPrototypeOf(other, null);
[first, gone, other.part];

//// namespace with accessors and locks
var App = {
  get part() {
    return calls++ ? undefined : 1;
  },
};
var calls = 0;
if (typeof App.part == "undefined") App.part = {};
var locked = Object.freeze({});
if (!locked.part) locked.part = {};
var removed = {};
if (!removed.part) removed.part = {};
delete removed.part;
[App.part, locked.part, removed.part];

//// namespace in one of two objects
var one = {},
  two = {};
var App = Math.random() < 2 ? one : two;
if (!App.part) App.part = { is: 1 };
var swapped = {};
if (!swapped.part) swapped.part = ((swapped = {}), 1);
[one.part, two.part, swapped.part];

//// polyfill of a global name
if (typeof JSON == "undefined") var JSON = { stringify: 1 };
if (!Array) var Array = "none";
var text = JSON.stringify;
[text, Array, JSON];
export {};

//// namespace under __proto__
var App = {};
if (!App.__proto__.part) App.__proto__ = { part: 1 };
if (typeof App.__proto__ == "undefined") App.__proto__ = { part: "s" };
var Plain = {};
Plain.__proto__ = { part: 2 };
[App.part, Plain.part];

//// polyfill of a built-in that not every engine has
if (typeof Math.f16round == "undefined")
  Math.f16round = function (x) {
    return String(x);
  };
if (!Array.prototype.at)
  Array.prototype.at = function (index) {
    return this[index];
  };
var rounded = Math.f16round(1);
[typeof rounded, [1].at(0)];

//// namespace with a parent that has Infinity
var Base = {},
  n = 1 / 0;
Base[n] = 5;
var App = { __proto__: Base };
if (!App.Infinity) App.Infinity = "s";
[App.Infinity];
