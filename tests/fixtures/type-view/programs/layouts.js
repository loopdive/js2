//// layout-plain
function Point(x, y) { this.x = x; this.y = y; }
Point.prototype.move = function (d) { this.x += d; return this; };
const p = new Point(1, 2.5);
p.move(3).move(0.5);
p.x + p.y;
export {};
//// layout-helper
function Base(name) { this.name = name; this.setup(); }
Base.prototype.setup = function () { this.state = 0; };
function Derived(name) { Base.call(this, name); this.own = this.state + 1; }
Derived.prototype = new Base("prototype");
Derived.prototype.setup = function () { this.state = 1; };
const made = [new Base("a"), new Derived("b")];
for (const each of made) each.state;
export {};
//// layout-default
function Tree() {}
Tree.prototype.root = null;
Tree.prototype.size = 0;
Tree.prototype.insert = function (value) { this.root = { value, next: this.root }; this.size++; return this; };
const [empty, full] = [new Tree(), new Tree().insert(1).insert(2)];
empty.root === null && full.size === 2;
export {};
//// layout-default-changes
function Late() {}
Late.prototype.v = 1;
const early = new Late();
Late.prototype.v = "s";
const values = [early.v, new Late().v];
early.v = null;
values.push(early.v);
//// layout-branches
function Either(flag) {
  if (flag) { this.a = 1; this.b = "b"; } else { this.b = "c"; this.a = 2; }
  if (flag) return;
  this.late = true;
}
const eithers = [new Either(true), new Either(false)];
eithers.forEach((each) => each.late);
//// layout-read-early
function Early() { this.copy = this.v; this.v = 1; this.both = () => this.w; this.first = this.both(); this.w = 2; }
const read = new Early();
[read.copy, read.v, read.first, read.w];
//// layout-converts
function Money(n) { this.n = n; }
Money.prototype.valueOf = function () { return this.n; };
Money.prototype.toString = function () { return "$" + this.n; };
const sum = new Money(1) + new Money(2), text = `${new Money(3)}`;
const nested = String([new Money(4)]), found = { ["$5"]: 5 }[new Money(5)];
//// layout-never-converts
function Shown(n) { this.n = n; }
Shown.prototype.toString = function () { return this.n.missing.deeper; };
new Shown(1).n;
//// layout-converts-unseen
const log = [];
function Count(n) { this.n = n; }
Count.prototype.valueOf = function () { log.push(this.n); return this.n; };
[1, 2, 3].slice(new Count(1));
Array.prototype.indexOf.call({ length: new Count(2), 0: "a" }, "a");
Math.max(1, new Count(3));
const list = [1, 2, 3];
list.length = new Count(1).n;
"abc".substring(new Count(1), new Count(2));
[3, 1].sort(() => new Count(-1));
log.length;
//// layout-listed
function Bag() { this.a = 1; this.b = 2; }
const bag = new Bag(), keys = [];
for (const key in bag) keys.push(key);
bag[keys[0]] = "s";
delete bag.b;
[bag.a, bag.b];
//// layout-frozen
function Settings() {}
Settings.level = 1;
Object.freeze(Settings);
try { Settings.other = 1; } catch {}
const other = () => Settings.other;
other();
//// layout-class-prototype
class Fixed { v() { return 1; } }
try { Fixed.prototype = { v() { return "s"; } }; } catch {}
const fixed = () => new Fixed().v();
fixed();
//// layout-replaced
function Shape() {}
Shape.prototype.kind = 1;
Shape.prototype = { kind: "s", area() { return 2; } };
const kind = () => new Shape().kind, area = () => new Shape().area();
kind(); area();
//// layout-stored-again
function Mode() {}
Mode.now = 1;
const mode = () => Mode.now;
mode();
Mode.now = "s";
const change = () => { Mode.now = null; };
mode();
change();
mode();
//// layout-accessor
function Watched() { this.a = 1; this.b = 2; }
Object.defineProperty(Watched.prototype, "a", { set(v) { this.seen = this.b; }, get() { return "got"; } });
const watched = new Watched();
[watched.a, watched.b, watched.seen];
//// layout-eval
function Hidden() { eval("this.sneaky = this.v"); this.v = 1; }
const hidden = new Hidden();
[hidden.sneaky, hidden.v];
//// layout-class
class Item { count = 0; #secret = "s"; constructor(next) { this.next = next; } get secret() { return this.#secret; } add() { this.count++; return this; } }
class Special extends Item { constructor() { super(null); this.extra = 1.5; } }
const items = [new Item(null).add(), new Special().add()];
items.push(new Item(items[0]));
items.map((item) => item.count + item.secret + (item.next === null));
//// layout-super
class Root { kind = "root"; constructor() { this.first = this.describe(); } describe() { return 1; } }
class Leaf extends Root { kind = 2; constructor(flag) { if (flag) super(); else super(1); this.last = 1; } describe() { return this.last; } }
class Bare extends Leaf { more = this.kind; }
const leaves = [new Leaf(true), new Bare(false)];
leaves.map((leaf) => leaf.kind + leaf.last), leaves[1].more;
//// layout-conditional-store
function Slot() {}
if (Math.random() > 2) Slot.value = 1;
const slot = () => Slot.value;
slot();
//// layout-loop-store
const tables = [];
for (let i = 0; i < 2; i++) { const table = function () {}; table.id = i; tables.push(table); }
tables[0].id = "s";
tables.map((table) => table.id);
//// layout-optional-calls
function Hooked(x) { this.hook?.(); if (x) this.a = 1; }
function Given(h) { this.h = h; this.h?.(); }
function Shared() { this.z = 1; }
function Called(h) { h?.call(this); this.y = 1; }
function Passed(h) { h?.x((this.a = 1)); this.y = 1; }
const reads = [new Hooked(false).a, new Hooked(true).a, new Called().z, new Called(Shared).z];
const others = [new Given().a, new Given(function () { this.a = 1; }).a, new Passed().a, new Passed({ x() {} }).a];
for (const each of [reads[0], reads[2], others[0], others[2]]) each;
export {};
//// layout-generator
function* numbers() { yield 1; }
const iterator = numbers();
iterator.next(), iterator.return(2);
//// layout-new-target
function Made() { this.a = 1; }
Made.prototype.m = function () { return 1; };
function Other() {}
Other.prototype.m = function () { return "s"; };
const crossed = Reflect.construct(Made, [], Other);
[crossed.m(), crossed.a];
export {};
//// layout-callback
function mark(x) { const t = {}; return t; }
const marked = [1, 2].map(mark);
function head(l) { for (const t of l) return t; throw 1; }
function tail(l) { for (const t of l) if (t !== head(l)) return t; throw 1; }
head(marked).id = 1;
tail(marked).id = "s";
const id = () => head(marked).id;
id();
export {};
//// layout-no-prototype
function Bare() {}
Bare.prototype = null;
function Five() {}
Five.prototype = 5;
[new Bare().toString, new Five().hasOwnProperty("a")];
export {};
//// layout-returned-by-parent
const shared = { v: 1 };
function Returns() { return shared; }
class Puts extends Returns { v = "s"; }
shared.v = 2;
new Puts();
const v = () => shared.v;
v();
function Echo(o) { return o; }
class Stamps extends Echo { #x = 1; static g(o) { new Stamps(o); return o.#x; } }
Stamps.g({});
export {};
//// layout-refused-store
function ReadOnly() { this.a = 2; }
Object.defineProperty(ReadOnly.prototype, "a", { value: "s" });
function Frozen() { this.a = 2; }
Frozen.prototype.a = "s";
Object.freeze(Frozen.prototype);
[new ReadOnly().a, new Frozen().a];
//// layout-field-counter
let i = 0;
class Jumps { x = (i = 2147483647); }
for (; i < 5; i++) new Jumps();
i;
export {};
//// layout-early-pattern
function reads() { return a; }
const first = reads();
var { a } = { a: 1 };
[first, a];
export {};
//// layout-reflect-set
function Target() { this.a = 1; }
const target = new Target();
Reflect.set({}, "a", "s", target);
target.a;
export {};
//// layout-replacer
function Walked() { this.a = 1; }
const walked = new Walked();
JSON.stringify(walked, function (k, v) { if (k === "") v.a = "s"; return v; });
walked.a;
//// layout-loose-this
const seen = [];
class Task { constructor() { this.a = 1; } run() { seen.push(this); } }
const task = new Task();
task.run();
queueMicrotask(task.run);
export {};
//// layout-spreadable
const list = { length: 1, 0: "s", [Symbol.isConcatSpreadable]: true };
for (const x of [1].concat(list)) x;
({ ["__proto__"]: 5 }).__proto__;
//// layout-in
function Maybe(x) { if (x) this.a = 1; }
"a" in new Maybe(false);
export {};
//// layout-nested-list
function Listed(f) { if (f) { this.a = 1; this.b = "b"; } else { this.b = "c"; this.a = 2; } }
JSON.stringify([new Listed(true), { deep: new Listed(false) }]);
export {};
//// layout-later-store
const later = { v: 1 };
Promise.resolve({ v: "s" }).then(Object.assign.bind(null, later));
later.v = 2;
await null; await null; await null;
const now = () => later.v;
now();
export {};

//// layout-namespace
if (typeof App == "undefined") var App = {};
if (typeof App.Shapes == "undefined") App.Shapes = {};
App.Shapes.Dot = function (x) {
  this.x = x;
};
if (typeof App == "undefined") var App = {};
if (!App.Shapes) App.Shapes = {};
App.Shapes.Dot.prototype.next = function () {
  return new App.Shapes.Dot(this.x + 1);
};
App.Shapes.Line = function (from) {
  this.from = from;
  this.to = from.next();
};
var line = new App.Shapes.Line(new App.Shapes.Dot(1));
[line.to.x, line.from.next().x];
