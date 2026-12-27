//// typed-elements
const words = new Int32Array(4), big = new BigInt64Array(2), reals = new Float32Array([1.5, 2]), wide = Uint32Array.of(5, 4294967295);
words[1] = 7.9; words[2] = "12"; words[9] = 3; big[0] = 5n;
const missing = words[9], last = wide[1], length = words.length + words.byteLength + reals.byteOffset;
const out = [words[1], words[2], missing, big[0], reals[0], last, length, words["1"], words["-0"], words["1.5"], words[-1]];
//// typed-conversions
let ran = 0;
class Money { constructor(v) { this.v = v; } valueOf() { ran += 1; return this.v; } }
const cents = new Int16Array(3), money = new Money(5.5);
cents[0] = money; cents.fill(new Money(3), 1); const others = Int8Array.from([new Money(300)]), more = Uint8Array.of(new Money(-1));
cents.set([new Money(9)], 2); const mapped = cents.map((v) => new Money(v * 2)); const copy = new Float64Array([new Money(0.5)]);
const changed = cents.with(0, new Money(8));
const out = [...cents, others[0], more[0], ...mapped, copy[0], changed[0], ran];
//// typed-callbacks
const given = new Uint8Array([3, 1, 2]);
const sum = given.reduce((all, v) => all + v, 0), text = given.reduce((all, v) => all + v, "");
const found = given.find((v) => v > 5), at = given.findIndex((v) => v === 2), some = given.some((v, i, all) => all[i] !== v);
const odd = given.filter((v) => v & 1), twice = given.map((v) => v * 200), listed = Array.from(given, (v) => v + 0.5);
let seen = 0; given.forEach((v, i) => { seen += v * i; });
given.sort((a, b) => b - a); const back = given.toReversed(), sorted = given.toSorted();
const out = [sum, text, found, at, some, odd.join("-"), odd.length, ...twice, ...listed, seen, ...given, ...back, ...sorted, given.at(-1), given.at(9)];
//// typed-iterators
const bytes = new Uint8ClampedArray([300, -5, 1.5]); let sum = 0; const out = [];
for (const v of bytes) sum += v;
for (const [i, v] of bytes.entries()) out.push(i * v);
for (const i of bytes.keys()) out.push(i);
const [first, , third, fourth] = bytes; const [...rest] = bytes.values();
for (const k in bytes) out.push(k);
out.push(sum, first, third, fourth, ...rest, Math.max(...bytes), String(bytes), bytes.toString().length, Object.keys(bytes).length);
//// typed-buffers
const buffer = new ArrayBuffer(16), words = new Uint32Array(buffer, 4, 2), view = new DataView(buffer);
words[0] = 1; words[1] = -1; view.setFloat32(0, 0.5); view.setBigInt64(8, -3n);
const part = words.subarray(1), copy = words.slice(0, 1), cut = buffer.slice(4, 9), same = words.buffer === buffer;
part[0] = 77;
const out = [words[0], words[1], view.getUint8(4), view.getFloat32(0), view.getBigInt64(8), view.getInt32(12, true), part.length, copy[0], cut.byteLength, same,
  view.byteLength, ArrayBuffer.isView(view), new Uint8Array(cut)[0], new Uint8Array(words.buffer).length, words.buffer.byteLength];
//// typed-subclass
class Point extends Float64Array { constructor(...args) { super(...args); this.name = "p"; } get x() { return this[0]; } sum() { return this.reduce((a, b) => a + b, 0); } }
const point = new Point([1.5, 2]), more = point.map((v) => v * 2), cut = point.subarray(1), from = Point.from([4, "5"]);
point[1] = "7"; point.label = "s";
const out = [point.x, point.sum(), more.name, more.x, cut[0], cut.sum(), from.sum(), from.name, point.label, more.label, more instanceof Point, Point.of(3).x];
//// typed-species
class Odd extends Int32Array { static get [Symbol.species]() { return Float64Array; } }
const odd = new Odd([1, 2, 3]), halves = odd.map((v) => v / 2), kept = odd.filter((v) => v > 1);
const plain = new Int32Array(2); plain.constructor = { [Symbol.species]: Float32Array }; const other = plain.map(() => 0.5);
const out = [halves[0], kept.length, kept[0], other[0], odd.with(0, 1.5)[0], odd.toReversed()[0]];
//// typed-shrinks
const buffer = new ArrayBuffer(8, { maxByteLength: 16 }), bytes = new Uint8Array(buffer), out = [];
bytes.fill(5); bytes.forEach((v, i) => { if (i === 1) buffer.resize(2); out.push(v, typeof v); });
out.push(bytes.length, bytes[5], buffer.byteLength); buffer.resize(12); out.push(bytes.length, bytes[1], bytes[5], bytes.reduce((a, b) => a + b));
//// typed-shrinks-in-a-map
const buffer = new ArrayBuffer(8, { maxByteLength: 16 }), bytes = new Uint8Array(buffer), out = [];
bytes[0] = 9; const kinds = bytes.map((v, i) => { if (i === 0) buffer.resize(1); out.push(typeof v); return v; });
out.push(kinds.length, bytes.length, bytes.find((v) => v === undefined), bytes.indexOf(undefined));
//// typed-moved
const buffer = new ArrayBuffer(4), bytes = new Uint8Array(buffer), out = [];
bytes[1] = 6; const moved = buffer.transfer(); out.push(bytes.length, bytes[1], moved.byteLength, new Uint8Array(moved)[1]);
const again = new Uint8Array([1, 2]); again.every((v, i) => { if (i === 0) again.buffer.transfer(); out.push(typeof v); return true; });
//// typed-moved-while-found
const again = new Uint8Array([1, 2]), out = [];
const found = again.findLast((v, i) => { if (i === 1) structuredClone(again.buffer, { transfer: [again.buffer] }); out.push(typeof v); return v === undefined; });
out.push(typeof found, again.length);
//// typed-as-objects
const bytes = new Uint8Array(2); bytes.tag = "t"; bytes[7] = 1;
Object.assign(bytes, { 0: "6", more: 1 }); Reflect.set(bytes, 1, { valueOf() { return 8; } });
const kind = Object.prototype.toString.call(bytes), generic = Array.prototype.map.call(bytes, (v) => "s" + v), slot = Object.getOwnPropertyDescriptor(bytes, 0).value;
const out = [bytes.tag, bytes[7], bytes.length, bytes[0], bytes[1], bytes.more, kind, generic.join(), slot, 0 in bytes, 7 in bytes, bytes.hasOwnProperty(1),
  bytes.BYTES_PER_ELEMENT, Uint8Array.BYTES_PER_ELEMENT, bytes[Symbol.toStringTag], bytes.constructor.name, Object.entries(bytes).length];
//// typed-inherited-index
Object.prototype[5] = "found"; const bytes = new Uint8Array(2), list = [1]; const out = [bytes[5], list[5], bytes.at(1)]; delete Object.prototype[5];
//// typed-methods-of-all
const shared = Object.getPrototypeOf(Int8Array); shared.prototype.total = function () { let sum = 0; for (let i = 0; i < this.length; i++) sum += this[i]; return sum; };
const { map } = shared.prototype; const out = [new Int8Array([1, 2]).total(), new Float64Array([0.5]).total(), map.call(new Uint8Array([4]), (v) => v + 1)[0], shared.name];
delete shared.prototype.total;
//// typed-either
function pick(n) { return n > 1 ? new Int32Array([1, 2]) : [0.5, "s"]; }
const a = pick(1), b = pick(2), out = []; for (const list of [a, b]) for (let i = 0; i < 3; i++) out.push(list[i], typeof list[i]);
function put(list, v) { list[0] = v; return list[0]; } out.push(put(a, "text"), put(b, "12"), put(b, 2.5));
//// typed-unknown-keys
const bytes = new Uint8Array(3), names = ["0", "length", "x"], out = []; bytes.x = "x"; bytes[names[0]] = "4"; bytes[names[2]] = "y";
for (const name of names) out.push(bytes[name], typeof bytes[name]); bytes[names[0] + ""] = true; out.push(bytes[0], bytes.x);
//// typed-shared
const shared = new SharedArrayBuffer(8), words = new Int32Array(shared); Atomics.store(words, 0, 5); Atomics.add(words, 0, 2);
const out = [words[0], Atomics.load(words, 0), Atomics.exchange(words, 1, 3), words[1], shared.byteLength, words.length];
//// typed-of-typed
const reals = new Float64Array([1.5, -1, NaN]), words = new Int32Array(reals), wide = new Uint32Array(words), fromSet = new Int8Array(new Set([1, "2"])), like = new Int8Array({ length: 2, 0: "3" });
reals.set(words, 1 - 1); wide.copyWithin(0, 1); const out = [...words, ...wide, ...reals, ...fromSet, ...like, new Int8Array().length, new Int8Array(null).length, new Int8Array("3").length];
//// typed-either-constructor
const pick = (Kind) => new Kind([1.5, 2]); const make = (whole) => new (whole ? Int32Array : Float32Array)([1.5]);
const out = [pick(Int8Array)[0], pick(Float64Array)[0], pick(Array)[0].length, make(true)[0], make(false)[0], make(false).map((v) => v)[0]];
//// typed-in-arrays
class List extends Array {} const bytes = new Uint8Array([4, 5]), set = new Set([6]), own = List.of(7, 8);
function all() { return [].concat(arguments, 1); } const joined = [1].concat(bytes, set, own, [9]), flat = [bytes, [set], own].flat(), spread = [...bytes, ...set, ...own];
const out = [joined.length, typeof joined[1], typeof joined[2], joined[3], joined[1][1], flat.length, typeof flat[0], typeof flat[1], flat[2], ...spread, typeof all(2)[0], all(3)[1]];
//// typed-defined
let ran = 0; const words = new Int32Array(2); Object.defineProperty(words, 0, { value: { valueOf() { ran += 1; return 4.5; } }, writable: true, enumerable: true, configurable: true });
Array.prototype.fill.call(words, { valueOf() { ran += 10; return 6; } }, 1); const { set } = Int32Array.prototype; set.call(words, { length: 1, get 0() { ran += 100; return "3"; } });
const out = [words[0], words[1], ran, Object.isFrozen(words), Object.keys(words).join()];
//// typed-tagged-buffers
class Tagged extends ArrayBuffer { constructor(n) { super(n); this.tag = "t"; } } const own = new Tagged(8), plain = new ArrayBuffer(4); plain.note = 5;
const cut = own.slice(0, 4), a = new Uint8Array(own), b = new DataView(plain), c = new Uint8Array(2); c.buffer.late = true;
const out = [cut.tag, cut.byteLength, a.buffer.tag, b.buffer.note, a.buffer === own, c.buffer.late, a.subarray(1).buffer.tag, c.buffer.byteLength];
//// typed-shrinks-by-name
const buffer = new ArrayBuffer(8, { maxByteLength: 16 }), bytes = new Uint8Array(buffer), names = ["resize", "slice"], out = [];
bytes.forEach((v, i) => { if (i === 0) buffer[names[0]](1); out.push(typeof v); });
//// typed-old-class
function Bytes(n) { return Reflect.construct(Uint8Array, [n], Bytes); } Bytes.prototype = Object.create(Uint8Array.prototype); Bytes.prototype.first = function () { return this[0]; };
const bytes = new Bytes(2); bytes[0] = "9"; const out = [bytes.first(), bytes.length, bytes[1], bytes[5], bytes instanceof Bytes];
//// arrays-taken-apart
class List extends Array {}
const own = new List();
own.push(3);
const once = [[[1]], "s"].flat(),
  kept = [[2], "s"].flat(0),
  all = [[[4]], own].flat(Infinity),
  mapped = [5].flatMap((v) => [[v]]);
const heir = Object.create([6]),
  joined = [].concat(heir, own, [[7]]);
const out = [once[0][0], once[1], kept[0][0], all[0], all[1], mapped[0][0], typeof joined[0], joined[1], joined[2][0]];
//// typed-from-getters
let seen = 1;
const late = {
  get length() {
    seen = 0.5;
    return 1;
  },
  get 0() {
    seen = "s";
    return {
      valueOf() {
        seen = [seen, typeof seen];
        return 7;
      },
    };
  },
};
const before = seen,
  bytes = new Uint8Array(late),
  after = seen.length;
const buffer = new ArrayBuffer(2, {
  get maxByteLength() {
    seen = true;
    return 4;
  },
});
const out = [before, bytes[0], after, seen, buffer.maxByteLength, Int8Array.from(late).length, seen.length];
//// typed-replaced-constructors
class Odd extends Int32Array {}
Odd.prototype.constructor = Float64Array;
const own = new Int32Array(2),
  named = new Int32Array(1),
  heir = new Odd(1);
own.constructor = Float32Array;
named.constructor = globalThis["Float" + "64Array"];
Object.defineProperty(Int16Array, Symbol.species, { value: Float64Array });
const half = () => 0.5;
const out = [own.map(half)[0], named.map(half)[0], heir.map(half)[0], new Int16Array(1).map(half)[0]];
//// typed-borrowed
class Tagged extends ArrayBuffer {}
const cut = new Tagged(8).slice(0, 4),
  shared = Object.getPrototypeOf(Int8Array.prototype);
const back = shared.toReversed.call(JSON.parse("[1]").map(() => new Int8Array([1, 2]))[0]);
const out = [ArrayBuffer.prototype.transfer.call(cut).byteLength, back[0], shared.with.call(back, 0, 9)[0]];
//// arrays-not-spreadable
const list = [1, 2];
list[Symbol.isConcatSpreadable] = false;
const like = { length: 1, 0: "x", [Symbol.isConcatSpreadable]: true };
const joined = [].concat(list, like),
  flat = [[1, [2]], [3]],
  all = flat.flat(Infinity),
  once = flat.flat(1),
  twice = flat.flat(2);
const out = [joined.length, typeof joined[0], joined[1], all.length, all[1], once[0], once[1][0], twice[1]];
//// typed-replaced-iterator
Int8Array.prototype[Symbol.iterator] = function* () {
  yield "a";
};
const words = new Int8Array([1]);
let word = 0;
for (const each of words) word = each;
const [first] = words;
const out = [word, first, words[0], new Uint8Array([2])[0]];
delete Int8Array.prototype[Symbol.iterator];
//// typed-several-views
class Named extends DataView { constructor(buffer, name) { super(buffer); this.name = name; } first() { return this.getInt8(0); } }
const small = new DataView(new ArrayBuffer(1)), large = new DataView(new SharedArrayBuffer(8)), named = new Named(large.buffer, null);
large.setInt8(0, 3); small.name = "s"; large.name = 4; large.buffer.mark = true; const before = small.name; delete small.name;
Object.setPrototypeOf(small, { kind: "own", getInt8() { return "none"; } });
const out = [before, small.name, large.name, named.name, named.first(), small.kind, large.kind, small.getInt8(0), large.getInt8(0),
  small.buffer, large.buffer.mark, small instanceof DataView, new ArrayBuffer(2).mark];
//// typed-buffer-with-then
const quick = new ArrayBuffer(1), plain = new ArrayBuffer(8), odd = { then: {} }; quick.then = (settle) => settle(1);
const make = (isQuick) => { const made = { v: 1 }; if (isQuick) made.then = (settle) => settle("s"); return made; };
const thenable = make(true), other = make(false);
const run = async () => [await quick, await plain, await odd, await thenable, await other];
const out = []; run().then(([a, b, c, d, e]) => { out.push(a, b, c, d, e); });
