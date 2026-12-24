// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8536) Small functions that read and change three arrays a program keeps, for random calls (`array-program.ts`).

import { BY_IN } from "./array-program.js";

/**
 * An action's name and its body. The body has the array `a` that `n` names, the numbers `n` and `m`, and `result`
 * for its answer.
 */
type Actions = Readonly<Record<string, string>>;

/** What nearly every program does, with a `change` of the array in the middle of a walk. */
const BASIC: Actions = {
  fresh: `put(n, make(m));`,
  take: `if (Array.isArray(state.last)) put(n, state.last);`,
  alias: `put(n, pick(m));`,
  read: `result = [a[m % (a.length + 2)], a[a.length - 1], a[a.length]];`,
  write: `if (a.length) a[m % a.length] = value(n);`,
  writeEnd: `a[a.length] = value(m);`,
  writeAnswer: `a[a.length] = a.length; a[0] = a.push(value(m)); a.push(a.pop(), a[0]);`,
  shorter: `a.length = m % (a.length + 1);`,
  empty: `a.length = 0;`,
  push: `result = a.push(value(m));`,
  pop: `result = a.pop();`,
  slice: `result = m % 3 ? a.slice(m % 5 - 2, m % 7 - 2) : a.slice();`,
  concat: `result = m % 2 ? a.concat(pick(m), m, [pick(n + 1)]) : a.concat();`,
  reverse: `result = a.reverse();`,
  map: `result = a.map(function (each, i, all) { return i % 2 ? each : all.length + i; });`,
  forEach: `
    let text = ""; a.forEach(function (each, i, all) { text = text + i + show(each) + (all === a); }); result = text;`,
  reduce: `result = a.reduce(function (text, each, i) { return text + i + show(each); }, "");`,
  forOf: `let text = ""; for (const each of a) text = text + show(each); result = text;`,
  countUp: `
    const b = []; let sum = 0; for (let i = 0; i < m % 30; i++) b[i] = i * n;
    for (let i = 0; i < b.length; i++) sum += b[i]; b.push(sum); result = b;`,
  copyOver: `const b = pick(m); for (let i = 0; i < a.length && i < 9; i++) b[i] = a[i]; result = b === a;`,
  forEachChange: `
    let text = ""; a.forEach(function (each, i) { if (i === n % 3) change(a, m); text = text + i + show(each); });
    result = text;`,
  forOfChange: `
    let text = "", i = 0; for (const each of a) { if (i === n % 3) change(a, m); i = i + 1;
    text = text + show(each); } result = text;`,
  loopChange: `
    let text = ""; for (let i = 0; i < a.length && i < 20; i++) { if (i === n % 3) change(a, m);
    text = text + show(a[i]); a[i] = i; } result = text;`,
};

/** What else a program does with an ordinary array. */
const FURTHER: Actions = {
  readText: `result = a["" + (m % (a.length + 2))];`,
  count: `a[0] = m; a[0]++; a[0] += 5; result = a[0]--;`,
  has: `result = [isIn(a, m % 12), a.hasOwnProperty(m % 12), "length" in a];`,
  pushNothing: `result = a.push();`,
  pushThree: `result = a.push(value(m), value(n), m);`,
  shift: `result = shifted(a);`,
  unshift: `result = unshifted(a, value(m));`,
  splice: `if (a.length) result = spliced(a, m % a.length, m % 2, value(n));`,
  ownShift: `result = a.shift();`,
  ownUnshift: `result = a.unshift(value(m), n);`,
  ownSplice: `result = a.splice(m % 7 - 2, n % 3, value(n));`,
  sort: `if (plain(a)) result = a.sort();`,
  sortDown: `if (alike(a)) result = a.sort(function (x, y) { return y < x ? -1 : y > x ? 1 : 0; });`,
  sortNumbers: `result = numbers(m).sort(function (x, y) { return x - y; });`,
  sortByOne: `
    if (plain(a)) result = a.sort(function (x, y) {
    return (typeof x === "number" ? 1 : 0) - (typeof y === "number" ? 1 : 0); });`,
  indexOf: `result = [a.indexOf(value(m)), a.lastIndexOf(value(m)), a.includes(value(m))];`,
  places: `result = places(a, value(m), n % 7 - 3);`,
  join: `if (plain(a)) result = [a.join(m % 2 ? "-" : undefined), "" + a];`,
  fill: `for (let i = 0; i < a.length; i++) a[i] = value(m);`,
  filter: `result = a.filter(function (each, i) { return typeof each === "number" || i === m % 4; });`,
  reduceOne: `result = a.reduce(function (one, each) { return m % 2 ? one : each; });`,
  reduceRight: `result = a.reduceRight(function (text, each, i) { return text + i + show(each); }, "");`,
  find: `
    result = [a.find(function (each) { return each > 1; }),
    a.findIndex(function (each) { return each === undefined; })];`,
  some: `result = [a.some(function (each) { return each > 2; }), a.every(function (each) { return each !== null; })];`,
  forIn: `let text = ""; for (const key in a) text = text + key + typeof key; result = text;`,
  entries: `let text = ""; for (const each of a.entries()) text = text + each[0] + show(each[1]); result = text;`,
  destructure: `const [one, , ...rest] = a; result = [one, rest];`,
  swap: `if (a.length > 1) [a[0], a[1]] = [a[1], a[0]];`,
  from: `result = listed(a);`,
  keys: `result = Object.keys(a);`,
  describe: `const own = Object.getOwnPropertyDescriptor(a, m % (a.length + 1)); result = own && show(own);`,
  nested: `result = [[a, m], [[n]], a]; result[1][0][1] = m; result[0].push(result[1]);`,
  countText: `
    const b = []; for (let i = 0; i < m % 12; i++) b.push("k" + i); let all = "";
    for (let i = b.length - 1; i >= 0; i--) all += b[i]; b[0] = all; result = b;`,
  grid: `
    const rows = [[], [], []]; for (let i = 0; i < 3; i++) for (let j = 0; j < m % 5; j++) rows[i][j] = i * j;
    rows[1][1]++; result = rows;`,
  stack: `
    const b = [n]; let steps = ""; while (b.length && steps.length < 40) { const top = b.pop();
    steps = steps + top + ","; if (top > 1) b.push(top >> 1, top % 3); } result = steps;`,
  mapChange: `result = a.map(function (each, i) { if (i === n % 3) change(a, m); return each; });`,
  filterChange: `result = a.filter(function (each, i) { if (i === n % 3) change(a, m); return true; });`,
  reduceChange: `
    result = a.reduce(function (text, each, i) { if (i === n % 3) change(a, m); return text + i + show(each); }, "");`,
  reduceRightChange: `
    result = a.reduceRight(function (text, each, i) { if (i === a.length - 1) change(a, m);
    return text + i + show(each); }, "");`,
  someChange: `
    let text = ""; a.some(function (each, i) { if (i === n % 3) change(a, m); text = text + i + show(each);
    return i > 4; }); result = text;`,
  findChange: `
    let text = ""; a.find(function (each, i) { if (i === n % 3) change(a, m); text = text + i + show(each);
    return i > 4; }); result = text;`,
  sortChange: `
    let calls = 0; if (alike(a)) result = a.sort(function (x, y) { if (calls === 0) change(a, m); calls = calls + 1;
    return x < y ? -1 : x > y ? 1 : 0; });`,
  forInChange: `
    let text = ""; for (const key in a) { if (key === "0") a.length = 1; text = text + key; } result = text;`,
  thrownOut: `a.forEach(function (each, i) { a[i] = i; if (i === n % 3) throw "out"; });`,
};

/**
 * What makes an array an unusual one: holes, other attributes, names that are no index. An empty array is never frozen
 * or sealed: V8 leaves its `length` writable when it was sealed before, and calls it frozen when it cannot grow.
 */
const UNUSUAL: Actions = {
  freshHoles: `put(n, holes(m));`,
  writeBehind: `a[a.length + 1 + m % 3] = value(n);`,
  remove: `result = delete a[m % (a.length + 1)];`,
  removeLast: `result = delete a[a.length - 1];`,
  longer: `a.length = a.length + m % 3;`,
  sameLength: `a.length = "" + a.length;`,
  noLength: `a.length = noLength(m);`,
  newArray: `result = m % 2 ? new Array(m % 5) : new Array(value(m), n);`,
  fillNew: `const b = new Array(m % 9); for (let i = 0; i < b.length; i++) b[i] = i; result = b;`,
  fillDown: `const b = []; for (let i = m % 9; i >= 0; i--) b[i] = i; result = b;`,
  refillDown: `for (let i = m % 9; i >= n % 3; i--) a[i] = i % 5 === 4 ? value(m) : i;`,
  fillAny: `for (let i = 0; i < n + 2; i++) a[(m + i * 5) % 11] = i;`,
  readKey: `result = a[key(m)];`,
  writeKey: `a[key(m)] = value(n);`,
  removeKey: `result = delete a[key(m)];`,
  named: `a.x = value(m); result = a.x;`,
  far: `
    const length = a.length, at = m % 2 ? 4294967294 : 1000000; a[at] = n;
    result = [a.length, a[at], Object.keys(a).length, a[at + 1]]; a.length = length;`,
  getter: `
    state.accessor = true; const held = value(n); Object.defineProperty(a, m % (a.length + 2),
    { get: function () { return held; }, enumerable: true, configurable: true });`,
  getterChange: `
    state.accessor = true; Object.defineProperty(a, 0, { get: function () { a.length = 1; return n; }, enumerable: true,
    configurable: true });`,
  setter: `
    state.accessor = true; Object.defineProperty(a, m % (a.length + 2),
    { get: function () { return n; }, set: function (each) { state.set = each; }, enumerable: true,
    configurable: true });`,
  setterOnly: `
    state.accessor = true; Object.defineProperty(a, m % (a.length + 1),
    { set: function (each) { state.set = each; }, enumerable: true, configurable: true });`,
  redefine: `Object.defineProperty(a, m % (a.length + 2), { value: value(n) });`,
  readOnly: `
    Object.defineProperty(a, m % (a.length + 1), { value: n, writable: false, enumerable: true, configurable: true });`,
  hidden: `
    Object.defineProperty(a, m % (a.length + 1), { value: n, writable: true, enumerable: false, configurable: true });`,
  permanent: `
    Object.defineProperty(a, m % (a.length + 1), { value: n, writable: true, enumerable: true, configurable: false });`,
  ordinary: `
    Object.defineProperty(a, m % (a.length + 2), { value: n, writable: true, enumerable: true, configurable: true });`,
  defineLength: `Object.defineProperty(a, "length", { value: m % (a.length + 2) });`,
  lockLength: `Object.defineProperty(a, "length", { writable: false });`,
  freeze: `if (holdsData(a)) result = Object.freeze(a) === a;`,
  seal: `if (holdsData(a)) result = Object.seal(a) === a;`,
  preventExtensions: `if (holdsData(a)) result = Object.preventExtensions(a) === a;`,
  isFrozen: `if (holdsData(a)) result = [Object.isFrozen(a), Object.isSealed(a), Object.isExtensible(a)];`,
  child: `state.child = Object.create(a);`,
  childWrite: `state.child[m % 5] = value(n);`,
  childLength: `state.child.length = m % 5;`,
  reflectSet: `result = Reflect.set(a, m % (a.length + 2), value(n));`,
  reflectDelete: `result = Reflect.deleteProperty(a, m % (a.length + 1));`,
  reflectKeys: `result = Reflect.ownKeys(a);`,
};

/** What moves the elements of an array that nothing has looked into: `shift` with all that meets what it leaves. */
const MOVING: Actions = {
  ownShift: FURTHER.ownShift!,
  ownUnshift: FURTHER.ownUnshift!,
  ownSplice: FURTHER.ownSplice!,
  pushThree: FURTHER.pushThree!,
  longer: UNUSUAL.longer!,
  removeLast: UNUSUAL.removeLast!,
  shiftTwice: `result = [a.shift(), a.shift()];`,
  shiftMost: `let text = ""; while (a.length > m % 4) text = text + glance(a.shift(), 0); result = text;`,
  rotate: `if (a.length) a.push(a.shift());`,
  rotateBack: `if (a.length) a.unshift(a.pop());`,
};

/** An index on the two prototypes every array has, put there and taken away. */
const PROTOTYPES: Actions = {
  prototypeWrite: `if (m % 3) Array.prototype[n % 5] = value(m); else Object.prototype[n % 5] = value(m);`,
  prototypeGetter: `define(m, n, { get: function () { return "got"; }, configurable: true });`,
  prototypeSetter: `
    define(m, n, { get: function () { return "got"; }, set: function (each) { state.set = each; }, enumerable: true,
    configurable: true });`,
  prototypeReadOnly: `define(m, n, { value: m, writable: false, configurable: true });`,
  prototypeRemove: `for (let i = 0; i < 5; i++) { delete Array.prototype[i]; delete Object.prototype[i]; }`,
};

/** Texts and numbers as keys: an index, close to an index, and none. */
const KEYS = [
  ...['"0"', '"1"', '"2"', "2", '"01"', '"1.0"', '" 1"', '"1e0"', '"-0"', "-0", "1.5", "-1", "NaN", '"x"', '""'],
  ...["4294967295", '"4294967295"', "4294967296", '"4294967296"'],
];
const oneOf = (statements: readonly string[]): string =>
  statements.map((statement, index) => `      case ${index}: ${statement} break;`).join("\n");

/** What the bodies call, `kinds` being the ways `change` changes an array. */
const helpers = (kinds: readonly string[]): string => `
  let first = [1, 2, 3], second = ["x", "y"], third = [];
  const state = { last: undefined, set: undefined, key: undefined, accessor: false, child: {} };
  function put(n, a) { if (n % 3 === 0) first = a; else if (n % 3 === 1) second = a; else third = a; }
  function pick(n) {
    const a = n % 3 === 0 ? first : n % 3 === 1 ? second : third;
    if (a.length < 40) return a;
    put(n, [1, 2, 3]);
    return n % 3 === 0 ? first : n % 3 === 1 ? second : third;
  }
  function holdsData(a) {
    if (!state.accessor) for (let i = 0; i < a.length && i < 40; i++) if (a.hasOwnProperty(i)) return true;
    return false;
  }
  function numbers(m) { return m % 2 ? [5, 3, 9, 1, 7, 2, 8, m] : [2.5, -0, m, 0, -1, 2147483648]; }
  function callable() {}
  callable.toString = function () { return "named"; };
  function value(m) {
    switch (m % 18) {
      case 0: return -0;
      case 1: return NaN;
      case 2: return 1.5;
      case 3: return 2147483648;
      case 4: return null;
      case 5: return undefined;
      case 6: return "x";
      case 7: return "" + (m % 5);
      case 8: return { id: m % 4 };
      case 9: return [m % 3, "in"];
      case 10: return callable;
      case 11: return m % 4 === 1;
      case 12: return -m;
    }
    return m % 7;
  }
  function make(m) {
    switch (m % 8) {
      case 0: return [1, 2, 3];
      case 1: return ["x", "y", "z", "x"];
      case 2: return numbers(m >> 3);
      case 3: return [1, "x", null, undefined, { id: 1 }];
      case 4: return [];
      case 5: return [true, false];
      case 6: return [[1], [2, 3], []];
    }
    return [m, value(m)];
  }
  function holes(m) {
    switch (m % 5) {
      case 0: return [1, , 3];
      case 1: return [, "x"];
      case 2: return [1, , ,];
      case 3: return new Array(m % 6);
    }
    return [, , undefined, 1];
  }
  function key(m) {
    switch (m % ${KEYS.length}) {
${oneOf(KEYS.map((key) => `state.key = ${key};`))}
    }
    return state.key;
  }
  function noLength(m) { return m % 4 === 0 ? -1 : m % 4 === 1 ? 1.5 : m % 4 === 2 ? NaN : 4294967296; }
  function plain(a) {
    for (let i = 0; i < a.length; i++) if (typeof a[i] === "object" && a[i] !== null) return false;
    return a.length > 1;
  }
  function alike(a) {
    let kind;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== a[i] || (i > 0 && typeof a[i] !== kind)) return false;
      kind = typeof a[i];
    }
    return a.length > 1 && (kind === "number" || kind === "string");
  }
  function define(m, n, own) {
    if (m % 3) Object.defineProperty(Array.prototype, n % 5, own);
    else if (n % 5 === 0) Object.defineProperty(Object.prototype, "0", own);
    else if (n % 5 === 1) Object.defineProperty(Object.prototype, "1", own);
    else Object.defineProperty(Object.prototype, "3", own);
  }
  function change(a, m) {
    switch (m % ${kinds.length}) {
${oneOf(kinds)}
    }
  }`;
const ORDINARY_CHANGES = [
  "a.push(m);",
  "a.pop();",
  "a.length = 1;",
  "a.length = 0;",
  "a[a.length] = value(m);",
  "a[0] = value(m);",
  "a[a.length - 1] = m;",
];
const UNUSUAL_CHANGES = [
  "delete a[1];",
  "delete a[a.length - 1];",
  "if (holdsData(a)) Object.freeze(a);",
  "a.length = a.length + 2;",
  "a[a.length + 1] = m;",
  "state.accessor = true; Object.defineProperty(a, 2, { get: function () { return m; }, configurable: true });",
];

/** No plain "push": where the source names a built-in outside of a call, the compiler takes it for a use as a value. */
const functionName = (action: string): string => `do_${action}`;

/** What a call answers: all there is to know about the arrays. Asking for attributes ends the dense storage. */
const LOOK_INTO = `
    shown.text = tried(function () { return first; }) + tried(function () { return second; })
      + tried(function () { return third; }) + (first === second) + (second === third) + (first === third)
      + tried(function () { return state; });`;
/** Only what reads answer, so that the arrays stay dense from call to call. */
const GLANCE_AT = `
    shown.text = glance(first, 0) + glance(second, 0) + glance(third, 0) + (first === second) + (second === third)
      + (first === third) + glance(state.last, 0);`;

/** The programs for the random calls: their source, and the functions a round may call. */
const program = (actions: Actions, changes: readonly string[], leave = LOOK_INTO) => ({
  names: Object.keys(actions).map(functionName),
  source: `${BY_IN}${helpers(changes)}
  function glance(value, depth) {
    if (!Array.isArray(value)) return value && typeof value === "object" ? "{" + value.id + "}" : show(value);
    if (depth > 2) return "[" + value.length + "]";
    let text = "[" + value.length + "|";
    for (let i = 0; i <= value.length && i < 60; i++)
      text = text + (i < 12 && !isIn(value, i) ? "-" : "") + glance(value[i], depth + 1) + ",";
    return text + "]";
  }
  function leave() {${leave}
  }
${Object.entries(actions)
  .map(
    ([name, body]) => `  function ${functionName(name)}(n, m) {
    let result;
    try { const a = pick(n); ${body} } catch (error) { result = "throws " + thrown(error); }
    state.last = result;
    leave();
  }`,
  )
  .join("\n")}`,
});
/** The compiler leaves out the checks a program cannot need, so ordinary arrays have a program without the rest. */
export const RANDOM_PROGRAMS = {
  "ordinary arrays": program(BASIC, ORDINARY_CHANGES),
  "arrays nothing looks into": program(
    { ...BASIC, ...MOVING },
    [...ORDINARY_CHANGES, "a.shift();", "a.push(a.shift());"],
    GLANCE_AT,
  ),
  "all arrays": program({ ...BASIC, ...FURTHER, ...UNUSUAL, ...PROTOTYPES }, [...ORDINARY_CHANGES, ...UNUSUAL_CHANGES]),
};
