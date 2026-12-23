// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8536) Short programs on one array each (`array-program.ts`): one for each way an array stops being an ordinary
// one, and one for each thing a program does with an ordinary array.
import { BY_IN, BY_OWN } from "./array-program.js";

/** The name of a case and the body of a function that returns what to compare. */
type Cases = Readonly<Record<string, string>>;

/** The number of ways `after` goes on: what it does first meets the array just as the case left it. */
export const WAYS = 4;

/** What every case may call. `after` puts the array through every common operation. */
const HELPERS = `
  const held = { text: "", n: undefined, way: 0 };
  function after(a) {
    held.text = show(a);
    const add = function (work) { held.text = held.text + "\\n" + tried(work); };
    add(function () {
      if (held.way === 1) return a.pop();
      if (held.way === 2) a.length = a.length - 1;
      if (held.way === 3) a[a.length] = 5;
      return a;
    });
    add(function () { return a.push(30); });
    add(function () { return [a[0], a[1], a[2], a[a.length], a.length]; });
    add(function () { a[1] = 20; return a; });
    add(function () { return a.push(31, 32); });
    add(function () { return a.pop(); });
    add(function () { a[a.length] = 40; return a; });
    add(function () { return [a.indexOf(20), a.includes(undefined), a.lastIndexOf(40)]; });
    add(function () { let all = ""; for (const each of a) all = all + show(each); return all; });
    add(function () { let all = ""; a.forEach(function (each, i) { all = all + i + show(each); }); return all; });
    add(function () { return a.map(function (each) { return each; }); });
    add(function () { return a.slice(1); });
    add(function () { return a.concat([50], a); });
    add(function () { return a.reverse(); });
    add(function () { return shifted(a); });
    add(function () { return unshifted(a, 60); });
    add(function () { return spliced(a, 1, 1, 70); });
    add(function () { return a.unshift(61, 62); });
    add(function () { return a.shift(); });
    add(function () { return a.splice(1, 1, 71, 72); });
    add(function () { delete a[1]; return a; });
    add(function () { return a.sort(byText); });
    add(function () { a.length = 2; return a; });
    add(function () { a.length = 0; a[0] = 1; return a; });
    return held.text;
  }
  function byText(x, y) { const one = show(x), other = show(y); return one < other ? -1 : one > other ? 1 : 0; }
  function emptied(a, i) { if (i === 1) a.length = 0; return i; }
  function sliced(a, from, to) { return a.slice(from, to); }
  function List() {}
`;

/** `a` is `[1, 2, 3]`, and the case ends with `after(a)`. */
const LEAVING: Cases = {
  "nothing happens to it": ``,
  "a write behind the end": `a[5] = 6;`,
  "a write one behind the end": `a[4] = 5;`,
  "a write behind the end by a text": `a["4"] = 5;`,
  "delete inside": `delete a[1];`,
  "delete of the first": `delete a[0];`,
  "delete of the last": `delete a[2];`,
  "delete by a text": `delete a["1"];`,
  "delete of all": `delete a[0]; delete a[1]; delete a[2];`,
  "a hole that is filled again": `delete a[1]; a[1] = "again";`,
  "a longer length": `a.length = 5;`,
  "a longer length by one": `a.length++;`,
  "a longer length that is filled up": `a.length = 5; a[3] = 4; a[4] = 5;`,
  "a shorter, then a longer length": `a.length = 1; a.length = 3;`,
  "a length by a text": `a.length = "4";`,
  "a getter on an index": `
    Object.defineProperty(a, 1, { get: function () { return "got"; }, enumerable: true, configurable: true });`,
  "a getter on the first index": `
    Object.defineProperty(a, 0, { get: function () { return "got"; }, enumerable: true, configurable: true });`,
  "a getter at the end": `
    Object.defineProperty(a, 3, { get: function () { return "got"; }, enumerable: true, configurable: true });`,
  "a getter behind the end": `
    Object.defineProperty(a, 5, { get: function () { return "got"; }, enumerable: true, configurable: true });`,
  "a getter that counts": `
    held.n = 0; Object.defineProperty(a, 1, { get: function () { held.n = held.n + 1; return held.n; },
    enumerable: true, configurable: true });`,
  "a getter and a setter": `
    held.n = 0; Object.defineProperty(a, 1, { get: function () { return held.n; },
    set: function (to) { held.n = [to]; }, enumerable: true, configurable: true });`,
  "a setter alone": `
    held.n = 0; Object.defineProperty(a, 1, { set: function (to) { held.n = to; }, enumerable: true,
    configurable: true });`,
  "a getter for good": `Object.defineProperty(a, 1, { get: function () { return "got"; } });`,
  "a getter that is a value again": `
    Object.defineProperty(a, 1, { get: function () { return "got"; }, configurable: true });
    Object.defineProperty(a, 1, { value: 7, writable: true, enumerable: true });`,
  "an index that cannot be written": `Object.defineProperty(a, 1, { writable: false });`,
  "a last index that cannot be written": `Object.defineProperty(a, 2, { writable: false });`,
  "an index that is not listed": `Object.defineProperty(a, 1, { enumerable: false });`,
  "an index that stays": `Object.defineProperty(a, 1, { configurable: false });`,
  "a last index that stays": `Object.defineProperty(a, 2, { configurable: false });`,
  "a new index at the end by its value alone": `Object.defineProperty(a, 3, { value: 4 });`,
  "a new index behind the end": `
    Object.defineProperty(a, 4, { value: 4, writable: true, enumerable: true, configurable: true });`,
  "several indexes at once": `Object.defineProperties(a, { 1: { value: 5 }, 3: { value: 6, writable: true } });`,
  "a length that cannot be written": `Object.defineProperty(a, "length", { writable: false });`,
  "a shorter length that cannot be written": `Object.defineProperty(a, "length", { value: 1, writable: false });`,
  "a length defined shorter": `Object.defineProperty(a, "length", { value: 1 });`,
  "a length defined longer": `Object.defineProperty(a, "length", { value: 4 });`,
  freezing: `Object.freeze(a);`,
  sealing: `Object.seal(a);`,
  "preventing extensions": `Object.preventExtensions(a);`,
  "preventing extensions of a shorter one": `a.length = 1; Object.preventExtensions(a);`,
  "names that are close to an index": `
    a["01"] = 1; a["1.0"] = 2; a["-0"] = 3; a[1.5] = 4; a[-1] = 5; a[NaN] = 6; a[""] = 7; a[" 1"] = 8;`,
  "a named property": `a.x = "x"; a.y = [a]; a.x = "z"; delete a.y;`,
  "a named property, then a hole": `a.x = "x"; a[5] = 5; a[4] = 4;`,
  "numbers above the last index": `a[4294967295] = 1; a[4294967296] = 2;`,
  "texts above the last index": `a["4294967295"] = 1; a["4294967296"] = 2;`,
  "the last index there is, then a shorter length": `a[4294967294] = 1; a.length = 3;`,
  "a far index, then a shorter length": `a[1000000] = 1; a.length = 4;`,
};

/** Arrays with holes, arrays that refuse a change, and keys and descriptors no ordinary array has. */
const UNUSUAL: Cases = {
  ...Object.fromEntries(
    Object.entries(LEAVING).map(([name, body]) => [name, `const a = [1, 2, 3]; ${body} return after(a);`]),
  ),
  "a literal with a hole": `return after([1, , 3]);`,
  "a literal that starts with a hole": `return after([, 2, 3]);`,
  "a literal that ends with holes": `return after([1, , ,]);`,
  "a new array of a length": `return after(new Array(3));`,
  "a new array of a length, filled up": `
    const a = new Array(5); for (let i = 0; i < 5; i++) a[i] = i * 2; return after(a);`,
  "a new array of a length, filled from the end": `
    const a = new Array(5); for (let i = 4; i >= 0; i--) a[i] = i; return after(a);`,
  "a new array of a length, pushed to": `const a = new Array(2); a.push(1); return after(a);`,
  "a slice of holes": `return after([1, , 3, , 5].slice(1, 4));`,
  "concat of holes": `return after([1, , 3].concat([, 5], [, ,]));`,
  "map of holes": `return after([1, , 3].map(function (each) { return each; }));`,
  "filter of holes": `return after([1, , 3].filter(function () { return true; }));`,
  "Array.from of holes": `return after(listed([1, , 3]));`,
  "sort of holes": `return after([3, , undefined, 1].sort());`,
  "reverse of holes": `return after([1, , 3, 4].reverse());`,
  "pop of a hole": `const a = [1, , ,]; return [a.pop(), a, a.pop(), a.pop(), a.pop(), a];`,
  "walks over holes": `
    const a = [, 1, , undefined, ,]; let text = ""; for (const each of a) text = text + show(each);
    for (const key in a) text = text + key; return [text, a.join("-"),
    a.some(function (each) { return each === undefined; }), a.every(function (each) { return each === 1; }),
    a.findIndex(function (each) { return each === undefined; })];`,
  "functions over holes": `
    const a = [, 1, , undefined, ,]; let text = ""; a.forEach(function (each, i) { text = text + i + show(each); });
    return [text, a.map(function (each, i) { return i; }), a.filter(function () { return true; }),
    a.reduce(function (sum, each) { return sum + "," + each; }),
    a.reduceRight(function (sum, each) { return sum + "," + each; }), a.indexOf(undefined), a.includes(undefined),
    a.lastIndexOf(undefined)];`,
  "reduce with nothing to start from": `
    return [tried(function () { return [].reduce(function (x, y) { return x; }); }),
    tried(function () { return [, ,].reduce(function (x, y) { return x; }); }),
    [, 5, ,].reduce(function (x, y) { return 0; })];`,
  "lengths that are none": `
    const a = [1, 2]; let text = "";
    for (const n of [-1, 1.5, NaN, 4294967296, "x", undefined]) text = text + tried(function () { a.length = n;
    return a; }); return text;`,
  "lengths of a new array that are none": `
    let text = ""; for (const n of [-1, 1.5, NaN, 4294967296]) text = text + tried(function () {
    return new Array(n); }); return [text, new Array("3"), new Array(null), new Array(3, 4)];`,
  "a length that is an object": `
    const a = [1, 2, 3], late = {}; late.valueOf = function () { return 1; }; a.length = late; return after(a);`,
  "a length defined as a getter": `
    const a = [1, 2]; return [tried(function () {
    return Object.defineProperty(a, "length", { get: function () { return 1; } }); }),
    tried(function () { return Object.defineProperty(a, "length", { enumerable: true }); }),
    tried(function () { return Object.defineProperty(a, "length", { configurable: true }); }),
    tried(function () { return Object.defineProperty(a, "length", { value: -1 }); }), a];`,
  "a shorter length stops at an index that stays": `
    const a = [1, 2, 3, 4, 5]; Object.defineProperty(a, 2, { configurable: false });
    return [tried(function () { a.length = 1; }), after(a)];`,
  "delete of the length": `const a = [1]; return [tried(function () { return delete a.length; }), a];`,
  "indexes at the end of the numbers of an array and beyond, with no element": `
    const answers = [];
    for (const a of [[], new Array(3)]) {
      for (const i of [0, 4294967294, 4294967295, 4294967296, 9007199254740991]) {
        answers.push(delete a[i], i in a, a[i]);
      }
      for (const i of [4294967295, 4294967296, 9007199254740991]) { a[i] = i; answers.push(a[i], delete a[i], i in a); }
      answers.push(after(a));
    }
    return answers;`,
  "delete of what is not there": `
    const a = [1, 2]; return [delete a[2], delete a[9], delete a.x, delete a["01"], delete a[-1], after(a)];`,
  "a write to a frozen one": `
    const a = Object.freeze([3, 1, 2]); return [tried(function () { a[0] = 1; }), tried(function () { a[3] = 1; }),
    tried(function () { a.length = 3; }), tried(function () { a.length = 0; }),
    tried(function () { return a.push(); }), tried(function () { return a.push(1); }),
    tried(function () { return a.pop(); }), tried(function () { return a.sort(); }),
    tried(function () { return a.reverse(); }), tried(function () { delete a[0]; }),
    tried(function () { return delete a[7]; }), tried(function () { a.x = 1; }), a];`,
  "an empty frozen one": `
    const a = Object.freeze([]); return [Object.isFrozen(a), Object.isFrozen([]),
    Object.isFrozen(Object.preventExtensions([1])), Object.isSealed(Object.preventExtensions([1])), after(a)];`,
  "what is asked of a frozen one": `
    const a = Object.freeze([1, [2]]); a[1][0] = 5; a[1].push(6);
    return [Object.isFrozen(a), Object.isSealed(a), Object.isExtensible(a), a.slice().push(7), a.concat(8),
    a.map(function (each) { return each; }), a];`,
  "a sealed one is frozen when its indexes cannot be written": `
    const a = Object.seal([1]); const before = Object.isFrozen(a); Object.defineProperty(a, 0, { writable: false });
    Object.defineProperty(a, "length", { writable: false }); return [before, Object.isFrozen(a), a];`,
  "the order of the keys": `
    const a = []; a.b = 1; a[2] = "2"; a.a = 2; a[0] = "0"; a["10"] = "10"; a[1] = "1"; delete a[0]; a[0] = "new";
    let text = ""; for (const key in a) text = text + key + ",";
    return [text, Object.keys(a), Reflect.ownKeys(a), Object.getOwnPropertyNames(a), a];`,
  "an index defined as a write does it": `
    const a = [1, 2]; Object.defineProperty(a, 1, { value: 5, writable: true, enumerable: true, configurable: true });
    Object.defineProperty(a, 2, { value: 6, writable: true, enumerable: true, configurable: true });
    Object.defineProperty(a, 0, { value: 7 }); Object.defineProperty(a, 0, {}); return after(a);`,
  "an index that stays, defined again": `
    const a = [1, 2]; Object.defineProperty(a, 1, { value: 5, configurable: false, writable: false });
    return [tried(function () { return Object.defineProperty(a, 1, { value: 6 }); }),
    tried(function () { return Object.defineProperty(a, 1, { value: 5 }); }),
    tried(function () { return Object.defineProperty(a, 1, { enumerable: false }); }), a];`,
  "an index defined on one that cannot grow": `
    const a = Object.preventExtensions([1]);
    return [tried(function () { return Object.defineProperty(a, 1, { value: 6 }); }),
    tried(function () { return Object.defineProperty(a, 0, { value: 6 }); }), a];`,
  Reflect: `
    const a = [1, 2]; const answers = [Reflect.set(a, 2, 3), Reflect.set(a, "length", 2),
    Reflect.deleteProperty(a, 0), Reflect.ownKeys(a), Reflect.get(a, 1)]; Object.freeze(a);
    return [answers, Reflect.set(a, 1, 9), Reflect.set(a, 5, 9), Reflect.deleteProperty(a, 1), a];`,
  "the last index there is": `
    const a = [1]; a[4294967294] = 2; const seen = [a.length, a[4294967294], a[4294967293], Object.keys(a)];
    const more = tried(function () { return a.push(3); }); const all = [a.length, Object.keys(a)]; a.length = 1;
    return [seen, more, all, after(a)];`,
  "a far index stays a single one": `
    const a = [1]; a[3000000] = 2; a[2999999] = 3;
    const seen = [a.length, a[3000000], a[1], Object.keys(a), a.indexOf(2, 2999998)]; a.length = 3000000;
    return [seen, a.length, a[2999999], a.pop(), a.length, Object.keys(a)];`,
  "a new array of a great length": `
    const a = new Array(4000000); a[7] = 1; return [a.length, a[7], a[8], Object.keys(a), a.pop(), a.length];`,
  "one array under two names": `
    const a = [1, 2, 3], b = a; b.push(4); a.length = 2; b[2] = "b"; Object.freeze(b);
    return [a === b, tried(function () { a[0] = 9; }), a, b];`,
  "a frozen prototype of an object": `
    const a = Object.freeze([1, 2]), child = Object.create(a);
    return [tried(function () { child[0] = 5; }), tried(function () { child.length = 5; }),
    tried(function () { child[2] = 5; return child; }), a];`,
  "a prototype with a setter": `
    const a = [1, 2]; Object.defineProperty(a, 0,
    { get: function () { return this === a ? "a" : "child"; }, set: function (to) { held.n = [to, this === a]; },
    configurable: true }); const child = Object.create(a); child[0] = 5; const one = held.n; a[0] = 6;
    return [one, held.n, child[0], a[0], child.hasOwnProperty(0), child];`,
  "a delete in for..of": `
    const a = [1, 2, 3]; let text = ""; for (const each of a) { text = text + show(each);
    if (each === 1) delete a[1]; } return [text, a];`,
  "a delete and a write in map": `
    const a = [1, 2, 3, 4]; return [a.map(function (each, i) { if (i === 0) { delete a[1]; a.length = 3;
    a.push("new"); } return each; }), a];`,
  "a freeze in forEach": `
    const a = [1, 2, 3]; return [tried(function () { a.forEach(function (each, i) { a[i] = freezeSecond(a, i); }); }),
    a];`,
  "a getter put there in filter": `
    const a = [1, 2, 3]; return [a.filter(function (each, i) {
    if (i === 0) Object.defineProperty(a, 2, { get: function () { return "got"; }, configurable: true });
    return true; }), a];`,
  "a freeze in sort": `
    const a = [3, 1, 2]; return [tried(function () {
    return a.sort(function (x, y) { Object.freeze(a); return x - y; }); }), a];`,
  "a call in a loop freezes it": `
    const a = [1, 2, 3]; return [tried(function () { for (let i = 0; i < a.length; i++) { freezeSecond(a, i);
    a[i] = i * 10; } }), a];`,
};

/** What stays an ordinary array, also when it changes in the middle of a walk or has more than one name. */
const ORDINARY: Cases = {
  "an empty array filled from the end": `const a = []; for (let i = 3; i >= 0; i--) a[i] = i; return after(a);`,
  "a length that is null, true and a text": `
    const a = [1, 2, 3]; a.length = "2"; const one = show(a); a.length = true; const two = show(a); a.length = null;
    return [one, two, a];`,
  "the keys of an ordinary one": `
    const a = ["x", "y"]; a.push("z"); let text = ""; for (const key in a) text = text + key + typeof key;
    return [text, Object.keys(a), Reflect.ownKeys(a), Object.keys([])];`,
  "minus zero is the first index": `const a = [1, 2]; a[-0] = 9; return [a[-0], a[0], a["-0"], after(a)];`,
  "texts are indexes too": `
    const a = [1, 2]; a["1"] = 9; a["2"] = 10; a["0"] = "x";
    return [a["1"], a[2], "1" in a, "01" in a, 2 in a, 3 in a, after(a)];`,
  "reads of names that are no index": `
    const a = [1, 2, 3]; return [a["01"], a["1.0"], a[1.5], a[-1], a["-1"], a[NaN], a[4294967295], a[4294967296],
    a["4294967295"], a[""], a[" 1"], a[undefined], a[null], a[true]];`,
  "a descriptor": `
    const a = [1, 2]; const own = Object.getOwnPropertyDescriptor(a, 1); own.value = 9;
    const length = Object.getOwnPropertyDescriptor(a, "length");
    return [own, length, Object.getOwnPropertyDescriptor(a, 2), Object.getOwnPropertyDescriptor(a, "x"), a];`,
  "one array in two others": `
    const inner = [1], a = [inner, inner], b = [a, inner]; a[0].push(2); b[1][0] = "x"; b[0][1] = 5;
    return [a, b, inner];`,
  "an array that holds itself": `
    const a = [1]; a.push(a); a[2] = [a]; return [a[1] === a, a[1][1][2][0].length, a.indexOf(a), a];`,
  "copies share nothing": `
    const a = [1, 2, 3], copies = [a.slice(), a.concat(), listed(a), a.map(function (each) { return each; }),
    a.filter(function () { return true; })]; a[0] = "a"; copies[0][1] = "s"; copies[1].push("c");
    copies[2].length = 1; copies[3].pop(); a.push(4); copies[4][3] = "f"; return [a, copies];`,
  "a prototype of an object": `
    const a = [1, 2, 3], child = Object.create(a); child[0] = 5; child.length = 9; a.push(4); a[1] = "new";
    child[7] = 7; let text = ""; for (const key in child) text = text + key;
    return [text, child[1], child[3], child.length, 1 in child, child.hasOwnProperty(1), child.hasOwnProperty(0),
    Array.isArray(child), child, after(a)];`,
  "a prototype of a function's objects": `
    List.prototype = ["p", "q"]; const list = new List(); const before = [list[1], list.length]; list[1] = "own";
    List.prototype.push("r"); return [before, list[1], list[2], list.length, list, List.prototype];`,
  "names on it": `
    const a = [1, 2]; a.x = 1; a.push(3); a.length = 1; a.y = 2; a.x++;
    return [a.x, a.y, a.z, "x" in a, Object.keys(a), a.slice(), after(a)];`,
  "growing by push": `
    const a = []; let sum = 0; for (let i = 0; i < 1000; i++) sum = sum + a.push(i * 2);
    for (let i = 0; i < a.length; i++) sum = sum + a[i]; return [sum, a.length, a[0], a[999], a[1000], 11 in a];`,
  "growing by a write at the end": `
    const a = []; for (let i = 0; i < 1000; i++) a[i] = i; for (let i = 0; i < 10; i++) a[a.length] = "x" + i;
    return [a.length, a[0], a[999], a[1009], a[1010], a.indexOf(500), a.indexOf("x9")];`,
  "a stack": `
    const a = [5]; let text = ""; while (a.length) { const top = a.pop(); text = text + top;
    if (top > 0) a.push(top - 1, top >> 1); } return [text, a.pop(), a.length, after(a)];`,
  "a queue": `
    const a = []; let text = ""; for (let i = 0; i < 20; i++) { a.push(i, "x" + i); text = text + shifted(a); }
    return [text, a];`,
  "shift on arrays nothing has looked into": `
    const queue = [], mixed = [1, undefined, "x", null, 5, 6], short = [1, 2, 3], walked = [1, 2, 3, 4, 5];
    let text = ""; for (let i = 0; i < 40; i++) { queue.push(i, "x" + i); text = text + queue.shift(); }
    while (mixed.length) text = text + mixed.shift(); text = text + mixed.shift() + mixed.length;
    text = text + short.shift() + short[0] + short[1] + short[2] + (2 in short) + short.length; short.length = 3;
    text = text + short[2] + (2 in short) + short.push(4) + short.shift() + short[2];
    for (const each of walked) { text = text + each; if (each < 4) walked.shift(); }
    const seen = []; walked.push(6, 7, 8); walked.forEach(function (each) { seen.push(each); walked.shift(); });
    return [text, queue, mixed, short, walked, seen];`,
  "a push of nothing and of many": `
    const a = [1]; return [a.push(), a.push(2, "x", null, undefined, [3], NaN, -0), a.push([4], [5]), a];`,
  "a push of what a pop answers": `
    const a = [1, 2, 3]; a.push(a.pop(), a.pop()); a.push(a.push(9)); a[a.length] = a.length; a[a.length] = a.pop();
    return after(a);`,
  "a pop of the only one and of none": `
    const a = [1]; return [a.pop(), a.length, a.pop(), a.length, a[0], 0 in a, a.push("x"), a];`,
  "a pop leaves nothing behind": `
    const a = [1, 2, 3]; a.pop(); const gone = [a[2], 2 in a, a.length]; a.length = 3;
    return [gone, a[2], 2 in a, after(a)];`,
  "a shorter length leaves nothing behind": `
    const a = [1, 2, 3, 4]; a.length = 1; const gone = [a[1], 1 in a, a[3]]; a.push("x");
    return [gone, a[1], a[2], 2 in a, after(a)];`,
  "a length of zero": `
    const a = [1, 2, 3]; a.length = 0; const gone = [a[0], 0 in a, a.pop(), a.join()]; a.push("x"); a[1] = "y";
    return [gone, after(a)];`,
  "the same length": `const a = [1, 2, 3]; a.length = 3; a.length = a.length; return after(a);`,
  "a slice": `
    const a = [1, 2, 3, 4, 5]; const all = [a.slice(), a.slice(1)];
    for (let from = -7; from < 7; from = from + 2) for (let to = -6; to < 8; to = to + 3) all.push(sliced(a, from,
    to)); all.push(sliced(a, 1.7, NaN), sliced(a, undefined, undefined), a); return all;`,
  concat: `const a = [1, 2]; return [a.concat(), a.concat([3, [4]], 5, [], undefined), a.concat(a, a), a];`,
  reverse: `
    const lists = [[], [1], [1, 2], [1, 2, 3], ["x", undefined, null, 4]]; for (const a of lists) a.reverse();
    return lists;`,
  "sort by text": `
    const lists = [[10, 9, 1, "1", -0, 0, undefined, null, true, "b", "a", NaN], [3, 20, 100], [],
    ["b", "B", "a", ""]]; for (const a of lists) a.sort(); return lists;`,
  "sort by a function": `
    const a = [5, 1, 4, 1.5, -0, 0, 3, -7, undefined, 2147483648];
    return [a.sort(function (x, y) { return x - y; }), a.sort(function (x, y) { return y - x; }) === a, a];`,
  "a sort keeps the order of equals": `
    const a = []; for (let i = 0; i < 40; i++) a.push({ key: i * 7 % 5, at: i });
    a.sort(function (x, y) { return x.key - y.key; }); let text = "";
    for (let i = 0; i < a.length; i++) text = text + a[i].key + ":" + a[i].at + " "; return text;`,
  "a search": `
    const a = [1, NaN, -0, "1", null, undefined, 1, "x"]; let text = "";
    for (const each of [1, NaN, 0, "1", null, undefined, 7, "x", a]) {
    text = text + show(a.indexOf(each)) + show(a.lastIndexOf(each)) + show(a.includes(each));
    for (let from = -9; from < 10; from = from + 3) text = text + show(places(a, each, from)); } return text;`,
  "a join": `
    const lists = [[1, null, undefined, "x", [2, [3]], true, -0, NaN], [], [[]], [1]]; let text = "";
    for (const a of lists) text = text + show(a.join()) + show(a.join("")) + show("" + a); return text;`,
  "a walk with a function": `
    const a = [1, 2, 3], self = { all: "" };
    a.forEach(function (each, i, all) { this.all = this.all + each + i + (all === a); }, self);
    return [self.all, a.map(function (each, i) { return each + ":" + i; }),
    a.filter(function (each) { return each % 2; }), a.reduce(function (sum, each) { return sum - each; }),
    a.reduceRight(function (sum, each) { return sum - each; }),
    a.reduce(function (sum, each) { return sum - each; }, 10), a.find(function (each) { return each > 1; }),
    a.find(function (each) { return each > 5; }), a.findIndex(function (each) { return each > 5; }),
    a.some(function (each) { return each > 2; }), a.every(function (each) { return each > 2; }),
    [].some(function () { return true; }), [].every(function () { return false; })];`,
  destructuring: `
    const a = [1, 2, 3]; const [x, , z, w = "w", ...none] = a; const [p, ...rest] = a; [a[0], a[2]] = [a[2], a[0]];
    rest.push(9); const { 1: one, length } = a; return [x, z, w, none, p, rest, one, length, a];`,
  "the iterators": `
    const a = ["x", "y"], all = []; for (const i of a.keys()) all.push(i);
    for (const each of a.entries()) all.push(each); return all;`,
  "the constructors": `
    return [new Array(), new Array(2), new Array("2"), new Array(1, 2), Array(1, 2), Array.of(7),
    Array.from("ab"), listed({ length: 2, 0: "x" }), Array.isArray([]), Array.isArray({ length: 0 }),
    Array.isArray(Array.prototype)];`,
  "arrays that built-ins make": `
    const lists = ["b,a".split(","), Object.keys({ x: 1, y: 2 }), Reflect.ownKeys([1]),
    Object.getOwnPropertyNames([1])]; let text = "";
    for (let i = 0; i < lists.length; i++) { lists[i].push("new"); lists[i][0] = 1; text = text + after(lists[i]); }
    return text;`,
  "every kind of value": `
    const a = [1, -0, NaN, 2147483648, -2147483649, 1.5, "", "text", null, undefined, true, { x: 1 }, [2], List];
    a[0] = "now a text"; a[7] = 7; a[13] = -0; return after(a);`,
  "numbers, then something else": `
    const a = [1, 2, 3]; a[1] = 1.5; a[2] = "text"; a.push({ x: 1 }); a[0] = undefined; let text = "";
    for (let i = 0; i < a.length; i++) text = text + show(a[i]); return [text, a];`,
  "rows and columns": `
    const rows = []; for (let i = 0; i < 4; i++) { const row = []; for (let j = 0; j < 4; j++) row[j] = i * j;
    rows[i] = row; } for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) rows[i][j] += rows[j][i];
    rows[1].length = 2; rows[2] = rows[1]; rows[2][0]--; return rows;`,
  "updates of an element": `
    const a = [1, "x", 3]; const seen = [a[0]++, ++a[0], a[1] += 1, a[2]--, a[2] *= 3, a[3]++, a[4] = a[9]];
    return [seen, a];`,
  "a crossing out": `
    const a = [], primes = []; for (let i = 0; i < 100; i++) a[i] = true;
    for (let i = 2; i < 100; i++) if (a[i]) { primes.push(i); for (let j = i * i; j < 100; j += i) a[j] = false; }
    return [primes, a.length];`,
  "a push in for..of": `
    const a = [1, 2]; let text = ""; for (const each of a) { text = text + each;
    if (a.length < 6) a.push(each * 10); } return [text, a];`,
  "a shorter length in for..of": `
    const a = [1, 2, 3, 4]; let text = ""; for (const each of a) { text = text + each; if (each === 2) a.length = 1; }
    return [text, a];`,
  "a shorter length in for..in": `
    const a = [1, 2, 3]; a.x = 1; let text = "";
    for (const key in a) { text = text + key; if (key === "0") a.length = 2; } return [text, a];`,
  "a push in forEach": `
    const a = [1, 2]; let text = ""; a.forEach(function (each) { text = text + each; a.push(each); });
    return [text, a];`,
  "a shorter length in forEach": `
    const a = [1, 2, 3, 4]; let text = ""; a.forEach(function (each) { text = text + each; a.pop(); });
    return [text, a];`,
  "a write further on in forEach": `
    const a = [1, 2, 3]; let text = ""; a.forEach(function (each, i) { text = text + show(each);
    if (i < 2) a[i + 1] = "w" + i; }); return [text, a];`,
  "a push in reduce": `
    const a = [1, 2, 3]; return [a.reduce(function (sum, each) { a.push(each); return sum + each; }), a,
    a.reduceRight(function (sum, each) { a.length = 2; return sum + "," + each; }), a];`,
  "a change in find and some": `
    const a = [1, 2, 3, 4]; let text = ""; a.find(function (each) { text = text + show(each); a.length = 2;
    return false; }); a.some(function (each) { text = text + show(each); a.push(5); return false; });
    return [text, a];`,
  "a push in sort": `
    const a = [3, 1, 2]; held.n = 0; a.sort(function (x, y) { if (held.n === 0) a.push("new"); held.n = 1;
    return x - y; }); return a;`,
  "a shorter length in sort": `const a = [3, 1, 2]; a.sort(function (x, y) { a.length = 0; return x - y; }); return a;`,
  "a sort that throws": `
    const a = [3, 1, 2]; return [tried(function () { return a.sort(function () { throw "out"; }); }), a];`,
  "a call in a loop empties it": `
    const a = [1, 2, 3], b = [7, 8, 9]; let text = "";
    for (let i = 0; i < 3; i++) { text = text + show(a[i]); emptied(a, i); b[i] = show(a[i]); } return [text, a, b];`,
  "a loop that counts down over a shorter one": `
    const a = [1, 2, 3, 4]; let text = ""; for (let i = a.length - 1; i >= 0; i--) { text = text + show(a[i]);
    if (i === 3) a.length = 2; } return [text, a];`,
  "a loop over one that grows": `
    const a = [1]; for (let i = 0; i < a.length && a.length < 50; i++) { a.push(a[i] + 1); a[a.length] = a[i]; }
    return a;`,
  "a loop over two names": `
    const a = [1, 2, 3, 4], b = a; for (let i = 1; i < a.length; i++) b[i] = b[i] + a[i - 1];
    for (let i = 0; i < a.length; i++) if (i === 2) b.length = 3; return a;`,
  "a write whose value changes the array": `
    const a = [1, 2, 3]; a[2] = a.length = 1; const one = show(a); a[0] = a.pop(); const two = show(a);
    a[a.length] = a.push("x"); return [one, two, a];`,
  "a write whose value gives the name to another": `
    let a = [1, 2]; const b = a; a[0] = (a = ["new"], 9); return [a, b];`,
  "a key that changes the array": `
    const a = [1, 2, 3], key = {}; key.toString = function () { a.length = 1; return "1"; }; const read = a[key];
    a.push(2, 3); a[key] = "by key"; return [read, a];`,
  "a start that changes the array": `
    const a = [1, 2, 3], start = {}; start.valueOf = function () { a.length = 1; return 0; };
    const found = a.indexOf(3, start); a.push(2, 3); return [found, a.slice(start, 3), a];`,
};

/** An index on a prototype while `a` has none there. Each case takes it away again. */
const PROTOTYPES: Cases = {
  "an index on Array.prototype": `
    Array.prototype[1] = "p"; Array.prototype[4] = "end"; const a = [1, , 3];
    const seen = [a[1], a[4], 1 in a, a.hasOwnProperty(1), a.length, a.indexOf("p"), a.join(), a.slice(),
    a.concat([, 5]), a.map(function (each) { return each; }), a.pop(), a.pop(), a.pop(), a.pop(), a[1]];
    const text = after([1, 2, 3]) + after([1, , 3]); delete Array.prototype[1]; delete Array.prototype[4];
    return [seen, text, a, [1, , 3]];`,
  "one key that names an element and an index of the prototype": `
    const key = "1"; Array.prototype[key] = "p"; let text = "";
    for (let round = 0; round < 3; round++) text = text + show([1, , 3][key]) + show([4][key]) + show([4, 5][key]);
    delete Array.prototype[key]; return text;`,
  "an index on Object.prototype": `
    Object.prototype[1] = "p"; const a = [1, , 3];
    const seen = [a[1], 1 in a, a.hasOwnProperty(1), a.indexOf("p"), a.slice(), {}[1], [][1]];
    const text = after([1, 2, 3]) + after([1, , 3]); delete Object.prototype[1]; return [seen, text, a[1], a];`,
  "a setter on Array.prototype": `
    held.n = undefined; Object.defineProperty(Array.prototype, 3,
    { get: function () { return "got"; }, set: function (to) { held.n = [held.n, to, this.length]; },
    configurable: true }); const a = [1, 2, 3]; a[3] = 4; const one = show(a); const two = a.push("x", "y");
    const literal = [1, 2, 3, 4, 5]; const text = after([1, 2, 3]); delete Array.prototype[3];
    return [one, two, held.n, literal, text, a, after(a)];`,
  "a getter alone on Array.prototype": `
    Object.defineProperty(Array.prototype, 3, { get: function () { return "got"; }, configurable: true });
    const a = [1, 2, 3]; const seen = [a[3], tried(function () { a[3] = 4; }),
    tried(function () { return a.push(4); }), a, after([1, 2, 3])]; delete Array.prototype[3];
    return [seen, a.push(5), a];`,
  "an index of Array.prototype that cannot be written": `
    Object.defineProperty(Array.prototype, 3, { value: "p", writable: false, configurable: true });
    const a = [1, 2, 3]; const seen = [a[3], tried(function () { a[3] = 4; }),
    tried(function () { return a.push(4); }), a, after([1, 2, 3])]; delete Array.prototype[3];
    return [seen, a.push(5), a];`,
  "a setter on Object.prototype": `
    held.n = undefined; Object.defineProperty(Object.prototype, "3",
    { get: function () { return "got"; }, set: function (to) { held.n = [held.n, to]; }, configurable: true });
    const a = [1, 2, 3]; a[3] = 4; const two = a.push("x"); const text = after([1, 2, 3]);
    delete Object.prototype["3"]; return [two, held.n, text, a];`,
  "an index on a prototype in the middle of a walk": `
    const a = [1, 2, , 4]; let text = ""; a.forEach(function (each, i) { text = text + i + show(each);
    if (i === 0) { Array.prototype[2] = "p"; delete a[1]; } if (i === 2) delete Array.prototype[2]; });
    return [text, a];`,
  "an index on a prototype put there by a call in a loop": `
    const a = [1, 2, 3]; let text = ""; for (let i = 0; i < 5; i++) { if (i === 2) { Array.prototype[1] = "p";
    delete a[1]; } text = text + show(a[i]) + show(a[1]); } delete Array.prototype[1]; return [text, a];`,
};

/** Array methods called on something else than their array, and the names the methods themselves ask an array for. */
const BORROWED: Cases = {
  "methods by call and apply": `
    const a = [1, 2]; return [Array.prototype.push.call(a, 3), Array.prototype.pop.call(a),
    Array.prototype.slice.call(a, 1), a.push.apply(a, [3, , 5]), after(a)];`,
  "methods held as values": `
    const a = [1, 2], push = a.push, find = a.indexOf; return [push.call(a, 9), find.call(a, 9), a];`,
  "methods on an object with a length": `
    const o = { length: 2, 0: "x", 1: "y" };
    return [Array.prototype.push.call(o, 3), Array.prototype.slice.call(o), Array.prototype.join.call(o),
    Array.prototype.map.call(o, function (each) { return each; }), Array.prototype.reverse.call(o),
    Array.prototype.pop.call(o), o];`,
  "the arguments of a call": `return manyArguments(1, 2, 3);`,
  "a constructor on it": `
    const a = [1, , 3]; a.constructor = undefined;
    return [a.slice(), a.map(function (each) { return each; }), a.concat([1]), after(a)];`,
  "one that concat does not spread": `
    const a = [1, 2]; a[Symbol.isConcatSpreadable] = false; return [[0].concat(a), a.concat([3]), after(a)];`,
  "an iterator of its own": `
    const a = [1, 2]; a[Symbol.iterator] = function () { return [7, 8].values(); }; let text = "";
    for (const each of a) text = text + each; const [one] = a; return [text, one, listed(a), after(a)];`,
  "another iterator of all arrays": `
    const old = Array.prototype[Symbol.iterator];
    Array.prototype[Symbol.iterator] = function () { return { next: function () { return { done: true }; } }; };
    const a = [1, 2]; let text = ""; for (const each of a) text = text + each; const [one] = a;
    Array.prototype[Symbol.iterator] = old; return [text, one, after(a)];`,
  "another push of all arrays": `
    const old = Array.prototype.push; Array.prototype.push = function () { return "mine"; };
    const a = [1], answer = a.push(5); Array.prototype.push = old; return [answer, a.push(6), a];`,
  "a push of its own": `const a = [1]; a.push = function (each) { return each + this.length; }; return [a.push(5), a];`,
  "an iterator while the array changes": `
    const a = [1, 2, 3], all = a.values(), seen = [all.next()]; a.push(4); seen.push(all.next()); a.length = 0;
    seen.push(all.next()); a.push(1, 2, 3, 4); seen.push(all.next()); return seen;`,
  "an array as a text and a number": `
    const a = [1, 2]; return [a == "1,2", a == a, [] + [], [3] * 2, +[], +[5], a > [1, 1], String([1, [2]]),
    Object(a) === a, a.valueOf() === a];`,
};

/** The program of `cases` and their names: `run` answers the case of a number, `after` going on in the given way. */
const program = (cases: Cases, helpers = "", isIn = BY_IN) => ({
  names: Object.keys(cases),
  source: `${isIn}${HELPERS}${helpers}
${Object.values(cases)
  .map((body, index) => `  function case${index}() { ${body} }`)
  .join("\n")}
  function run(n, way) {
    held.way = way;
    shown.text = tried(function () {
      switch (n) {
${Object.keys(cases)
  .map((_, index) => `        case ${index}: return case${index}();`)
  .join("\n")}
      }
    });
  }`,
});

/** The compiler leaves out the checks a program cannot need, so ordinary arrays have a program without the rest. */
export const CASE_PROGRAMS = {
  "an unusual array": program(UNUSUAL, `  function freezeSecond(a, i) { if (i === 1) Object.freeze(a); return i; }`),
  "an ordinary array": program(ORDINARY),
  "an index on a prototype": program(PROTOTYPES),
  "a borrowed method": program(
    BORROWED,
    `  function manyArguments() {
    const a = Array.prototype.slice.call(arguments);
    a.push(arguments.length);
    arguments[0] = 9;
    return [a, arguments[0], arguments.length];
  }`,
    BY_OWN,
  ),
};
