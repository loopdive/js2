// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#6835 standalone borrowed find miss respects the undefined regime", () => {
  itAnswersAsNode([
    [
      "own getter and one callback retain the original miss reproduction",
      `function run(TA) { 
  const a = new TA([1, 2, 3]);
  let hits = 0, calls = 0;
  Object.defineProperty(a, "length", {
    configurable: true, get: function () { hits++; return 1; }
  });
  const result = Array.prototype.find.call(a, function (value) {
    calls++; return value === 3;
  });
  return hits * 100 + calls * 10 + (result === undefined ? 1 : 0);
 } export function probe() { return run(Float64Array); }`,
      { probe: [] },
    ],
    [
      "empty and nonempty misses return the lane's undefined",
      `function run(TA) { 
      const a = new TA([]), b = new TA([1, 2, 3]);
      let calls = 0;
      const empty = Array.prototype.find.call(a, function () { calls++; return true; });
      const missing = Array.prototype.find.call(b, function () { calls++; return false; });
      return calls === 3 && empty === undefined && missing === undefined ? 1 : 0;
     } export function probe() { return run(Float64Array); }`,
      { probe: [] },
    ],
    [
      "ordinary array-like getter miss preserves length and callback effects",
      `export function probe() { 
      const a = { 0: 7, 1: 9 };
      let gets = 0, calls = 0;
      Object.defineProperty(a, "length", { get: function () { gets++; return 2; } });
      const result = Array.prototype.find.call(a, function () { calls++; return false; });
      return gets === 1 && calls === 2 && result === undefined ? 1 : 0;
     }`,
      { probe: [] },
    ],
    [
      "ordinary absent index is visited in order with undefined and receiver identity",
      `export function probe() { 
      const a = { 0: 7 }; let gets = 0, calls = 0, order = 0, valid = 1;
      Object.defineProperty(a, "length", { get: function () { gets++; return 2; } });
      const result = Array.prototype.find.call(a, function (value, index, receiver) {
        calls++; order = order * 10 + index;
        if (receiver !== a || (index === 0 ? value !== 7 : value !== undefined)) valid = 0;
        return false;
      });
      return gets === 1 && calls === 2 && order === 1 && valid === 1 &&
        !(1 in a) && result === undefined ? 1 : 0;
     }`,
      { probe: [] },
    ],
    [
      "ordinary absent index can successfully match undefined",
      `export function probe() { 
      const a = { 0: 7 }; let calls = 0, order = 0, valid = 1;
      Object.defineProperty(a, "length", { get: function () { return 2; } });
      const result = Array.prototype.find.call(a, function (value, index, receiver) {
        calls++; order = order * 10 + index;
        if (receiver !== a || (index === 0 ? value !== 7 : value !== undefined)) valid = 0;
        return index === 1 && value === undefined;
      });
      return calls === 2 && order === 1 && valid === 1 && !(1 in a) &&
        result === undefined ? 1 : 0;
     }`,
      { probe: [] },
    ],
    [
      "borrowed findIndex successfully visits the ordinary absent index",
      `export function probe() { 
      const a = { 0: 7 }; let calls = 0, order = 0, valid = 1;
      Object.defineProperty(a, "length", { get: function () { return 2; } });
      const result = Array.prototype.findIndex.call(a, function (value, index, receiver) {
        calls++; order = order * 10 + index;
        if (receiver !== a || (index === 0 ? value !== 7 : value !== undefined)) valid = 0;
        return index === 1 && value === undefined;
      });
      return calls === 2 && order === 1 && valid === 1 && !(1 in a) && result === 1 ? 1 : 0;
     }`,
      { probe: [] },
    ],
    [
      "class array-like empty receiver does not invoke its predicate",
      `class Receiver { constructor() { this.length = 0; } }
     function run(Ctor) {
       const a = new Ctor(); let calls = 0;
       const result = Array.prototype.find.call(a, function () { calls++; return true; });
       return calls === 0 && result === undefined ? 1 : 0;
     } export function probe() { return run(Receiver); }`,
      { probe: [] },
    ],
    [
      "successful null is the actual null value",
      `export function probe() { 
      const a = { length: 1, 0: null };
      return Array.prototype.find.call(a, function () { return true; });
     }`,
      { probe: [] },
    ],
    [
      "successful explicit undefined retains its value",
      `export function probe() { 
      const a = { length: 1, 0: undefined }; let calls = 0;
      const result = Array.prototype.find.call(a, function (value) {
        calls++; return value === undefined;
      });
      return calls === 1 && result === undefined ? 1 : 0;
     }`,
      { probe: [] },
    ],
    [
      "successful legitimate NaN is not a miss",
      `export function probe() { 
      const a = { length: 1, 0: NaN }; let calls = 0;
      const result = Array.prototype.find.call(a, function (value) { calls++; return value !== value; });
      return calls === 1 && typeof result === "number" && result !== result ? 1 : 0;
     }`,
      { probe: [] },
    ],
    [
      "successful finite value and first match are unchanged",
      `function run(TA) { 
      const a = new TA([5, 7, 9]); let calls = 0;
      const result = Array.prototype.find.call(a, function (value) { calls++; return value > 5; });
      return calls === 2 && result === 7 ? 1 : 0;
     } export function probe() { return run(Float64Array); }`,
      { probe: [] },
    ],
    [
      "successful object retains identity",
      `export function probe() { 
      const marker = { token: 7 }, a = { length: 1, 0: marker };
      const result = Array.prototype.find.call(a, function (value) { return value === marker; });
      return result === marker ? 1 : 0;
     }`,
      { probe: [] },
    ],
    [
      "callback value, index, receiver and thisArg remain intact",
      `function run(TA) { 
      const a = new TA([5, 7, 9]), context = { token: 11 };
      let calls = 0, order = 0, valid = 1;
      const result = Array.prototype.find.call(a, function (value, index, receiver) {
        calls++; order = order * 10 + index;
        if (value !== index * 2 + 5 || receiver !== a || this !== context) valid = 0;
        return index === 1;
      }, context);
      return calls === 2 && order === 1 && valid === 1 && result === 7 ? 1 : 0;
     } export function probe() { return run(Float64Array); }`,
      { probe: [] },
    ],
    [
      "length snapshot and live mutation return the visited value",
      `function run(TA) { 
      const a = new TA([1, 2, 3]); let calls = 0;
      const result = Array.prototype.find.call(a, function (value, index) {
        calls++;
        if (index === 0) a[1] = 7;
        if (index === 1) { a[1] = 9; return value === 7; }
        return false;
      });
      return calls === 2 && a[1] === 9 && result === 7 ? 1 : 0;
     } export function probe() { return run(Float64Array); }`,
      { probe: [] },
    ],
    [
      "predicate abrupt completion is preserved",
      `function run(TA) { 
      const a = new TA([1, 2, 3]); let calls = 0;
      try { Array.prototype.find.call(a, function () { calls++; throw 71; }); }
      catch (error) { return error === 71 && calls === 1 ? 1 : 0; }
      return 0;
     } export function probe() { return run(Float64Array); }`,
      { probe: [] },
    ],
    [
      "throwing length getter precedes any predicate",
      `function run(TA) { 
      const a = new TA([1, 2, 3]); let calls = 0, gets = 0;
      Object.defineProperty(a, "length", { get: function () { gets++; throw 72; } });
      try { Array.prototype.find.call(a, function () { calls++; return false; }); }
      catch (error) { return error === 72 && gets === 1 && calls === 0 ? 1 : 0; }
      return 0;
     } export function probe() { return run(Float64Array); }`,
      { probe: [] },
    ],
    [
      "later abrupt argument is evaluated before reading length",
      `function run(TA) { 
      const a = new TA([1, 2, 3]); let gets = 0, extra = 0, calls = 0;
      Object.defineProperty(a, "length", { get: function () { gets++; return 1; } });
      function abrupt() { extra++; throw 73; }
      try { Array.prototype.find.call(a, function () { calls++; return false; }, {}, abrupt()); }
      catch (error) { return error === 73 && gets === 0 && calls === 0 && extra === 1 ? 1 : 0; }
      return 0;
     } export function probe() { return run(Float64Array); }`,
      { probe: [] },
    ],
    [
      "first-class borrowed find remains a positive control",
      `function run(TA) { 
      const a = new TA([1, 2, 3]); let calls = 0;
      const fn = Array.prototype.find;
      const result = fn.call(a, function () { calls++; return false; });
      return calls === 3 && result === undefined ? 1 : 0;
     } export function probe() { return run(Float64Array); }`,
      { probe: [] },
    ],
    [
      "borrowed findIndex miss remains minus one",
      `function run(TA) { 
      const a = new TA([1, 2, 3]); let gets = 0, calls = 0;
      Object.defineProperty(a, "length", { get: function () { gets++; return 1; } });
      const result = Array.prototype.findIndex.call(a, function (value) { calls++; return value === 3; });
      return gets === 1 && calls === 1 && result === -1 ? 1 : 0;
     } export function probe() { return run(Float64Array); }`,
      { probe: [] },
    ],
    [
      "typeof undefined positive control",
      `export function probe() { return typeof undefined === "undefined" ? 1 : 0; }`,
      { probe: [] },
    ],
    [
      "undefined/null positive control",
      "export function probe() { return undefined === null ? 1 : 0; }",
      { probe: [] },
    ],
    [
      "unpassed argument positive control",
      "function run(value) { return value === undefined ? 1 : 0; } export function probe() { return run(); }",
      { probe: [] },
    ],
  ]);
});
