// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8624) Bodies of functions that call string methods, by what they show. A program is a group of them, since what the
// compiler knows about String.prototype and about the names of members holds for a whole program.

type Bodies = Readonly<Record<string, string>>;

/** A number that depends on a value and its type. */
export const HASH = `function h(v) {
  var t = typeof v + ":" + String(v), n = 7;
  for (var i = 0; i < t.length; i++) n = (n * 31 + t.charCodeAt(i)) % 1000003;
  return n;
}
`;

/**
 * Methods that only strings have, no operator that compares, and a counter of numbers as the answer: a comparison in the
 * module would be a method's.
 */
export const DIRECT_CALLS: Bodies = {
  "a string of the source": `var s = "héllo", n = 0, c = 0; for (var i = 0; i < 5; i++) n = n + s.charCodeAt(i); if (n > 600) c = c + 1; return c;`,
  "strings out of a table": `var a = ["abc", "déf", "漢字", ""], n = 0, c = 0; for (var i = 0; i < 8; i++) { var s = a[i % 4]; n = n + s.substring(1).length; if (s.startsWith("d")) c = c + 5; if (!s.endsWith("c")) c = c + 9; } if (n > 9) c = c + 100; return c;`,
  "strings out of a table, by an index that is stored": `var a = ["abc", "déf", "漢字"], n = 0, c = 0; for (var i = 0; i < 3; i = i + 1) { n = n + a[i].charCodeAt(0) + a[i].charCodeAt(1); if (a[i].startsWith("d")) c = c + 5; } if (n > 9) c = c + 100; return c;`,
  "the parts of a string": `var q = "a,bb,,漢".split(","), n = 0, c = 0; for (var i = 0; i < 4; i++) { n = n + 1; if (q[i].endsWith("漢")) n = n + q[i].charCodeAt(0); else c = c + 1; } if (n > 28450) c = c + 10; return c;`,
  "a string or a number": `var a = ["5", 5], n = 0, c = 0; for (var i = 0; i < 2; i++) { try { n = n + a[i].charCodeAt(0); } catch (e) { c = c + 10; } } if (n > 52) c = c + 1; return c;`,
};

/** In a module that finds what String.prototype holds under a name when it runs. */
export const LOOKUP = "js.object.try-read-string-prototype-data";

/** Programs that change a method: each is a program of its own. */
export const CHANGED_METHODS: Bodies = {
  "before the calls": `String.prototype.charCodeAt = function () { return "p"; }; var a = ["ab"]; return h(a[0].charCodeAt(0));`,
  "between the calls": `var a = ["ab", "cd"]; var r = ""; for (var i = 0; i < 2; i++) { r = r + a[i].charCodeAt(0); String.prototype.charCodeAt = function () { return "p"; }; } return h(r);`,
  "after the calls": `var a = ["ab"]; var r = ""; r = r + a[0].charCodeAt(0); String.prototype.charCodeAt = function () { return "p"; }; return h(r);`,
  "by a delete in parentheses": `var a = ["abc", "bcd"]; var f = [function () { return "f"; }]; var r = f[0](); delete (String.prototype.indexOf); for (var i = 0; i < 2; i++) { try { r = r + a[i].indexOf("b"); } catch (e) { r = r + (e instanceof TypeError ? "T" : "?"); } } return h(r);`,
  "by a getter that sees the prototype as this": `var a = ["abc", "bcd"]; var r = ""; Object.defineProperty(Object.prototype, "me", { get: function () { this.indexOf = function () { return "x"; }; return 1; }, configurable: true }); r = r + String.prototype.me; for (var i = 0; i < 2; i++) r = r + a[i].indexOf("b"); return h(r);`,
  "by a method of the constructor": `String.patch = function () { this.prototype.indexOf = function () { return "x"; }; }; String.patch(); var a = ["abc", "bcd"]; var r = ""; for (var i = 0; i < 2; i++) r = r + a[i].indexOf("b"); return h(r);`,
  "through the constructor's valueOf": `String.valueOf().prototype.indexOf = function () { return "x"; }; var a = ["abc", "bcd"]; var r = ""; for (var i = 0; i < 2; i++) r = r + a[i].indexOf("b"); return h(r);`,
  "by a method of every function": `Function.prototype.patch = function () { this.prototype.indexOf = function () { return "x"; }; }; String.patch(); var a = ["abc", "bcd"]; var r = ""; for (var i = 0; i < 2; i++) r = r + a[i].indexOf("b"); return h(r);`,
  "by a getter of every function": `Object.defineProperty(Function.prototype, "p", { get: function () { this.prototype.indexOf = function () { return "x"; }; return ""; }, configurable: true }); var z = String.p; var a = ["abc", "bcd"]; var r = ""; for (var i = 0; i < 2; i++) r = r + a[i].indexOf("b"); return h(r);`,
  "by a method of the constructor with a number as its name": `String[0] = function () { this.prototype.indexOf = function () { return "x"; }; }; String[0](); var a = ["abc", "bcd"]; var r = ""; for (var i = 0; i < 2; i++) r = r + a[i].indexOf("b"); return h(r);`,
  "by a class that is asked about the constructor": `class K { static [Symbol.hasInstance](v) { v.prototype.indexOf = function () { return "x"; }; return true; } } var z = String instanceof K; var a = ["abc", "bcd"]; var r = ""; for (var i = 0; i < 2; i++) r = r + a[i].indexOf("b"); return h(r);`,
  "by a replaced array method that gets the constructor": `Array[0] = function () { this.prototype["m" + "ap"] = function (c) { c.prototype.indexOf = function () { return "x"; }; return []; }; }; Array[0](); Array.prototype.map.call([1], String); var a = ["abc", "bcd"]; var r = ""; for (var i = 0; i < 2; i++) r = r + a[i].indexOf("b"); return h(r);`,
  "by a callback behind a spread": `Array.prototype.forEach.call(...[[1], function () { this.prototype.indexOf = function () { return "x"; }; }], String); var a = ["abc", "bcd"]; var r = ""; for (var i = 0; i < 2; i++) r = r + a[i].indexOf("b"); return h(r);`,
  "in an argument's conversion": `var o = { valueOf: function () { String.prototype.charCodeAt = function () { return "late"; }; return 1; } }; var a = ["abc"]; var r = ""; for (var i = 0; i < 2; i++) r = r + a[0].charCodeAt(o); return h(r);`,
};

/** Programs in which not every receiver is a string. */
export const OTHER_RECEIVERS: Readonly<Record<string, Bodies>> = {
  "arrays, and values without the method": {
    "an array with the method": `var a = ["abcb", ["a", "b"], "b", [1, 2, "b"]]; var n = 0; for (var i = 0; i < 4; i++) { n = n * 10 + a[i].indexOf("b"); if (a[i].includes("b")) n = n + 1; } return n;`,
    "an array that answers an array": `var a = ["abc", ["a", "b"]]; var r = ""; for (var i = 0; i < 2; i++) r = r + a[i].concat("x").length + a[i].slice(1); return h(r);`,
    "values without the method": `var a = ["abc", 5, null, undefined, {}, [1], true]; var r = ""; for (var i = 0; i < a.length; i++) { try { r = r + a[i].charCodeAt(0); } catch (e) { r = r + (e instanceof TypeError ? "T" : "?"); } } return h(r);`,
    "an array only, beside a string": `var a = ["x"]; var r = ""; for (var i = 0; i < 2; i++) r = r + [1, 2, "b"].indexOf("b") + ["a"].concat(a[0]).length + a[0].indexOf("x"); return h(r);`,
    "null, before the arguments run": `var a = [null, "ab"]; var log = ""; function f() { log = log + "f"; return 0; } for (var i = 0; i < 2; i++) { try { a[i].charCodeAt(f()); } catch (e) { log = log + "T"; } } return h(log);`,
    "an object without the method, after the arguments run": `var a = [{}, "ab"]; var log = ""; function f() { log = log + "f"; return 0; } for (var i = 0; i < 2; i++) { try { a[i].charCodeAt(f()); } catch (e) { log = log + "T"; } } return h(log);`,
  },
  "objects with a method of that name": {
    "an object with the method": `var o = { charCodeAt: function (i) { return "x" + i; }, indexOf: function () { return true; }, includes: function () { return ""; } }; var a = ["abc", o]; var r = ""; for (var i = 0; i < 2; i++) { r = r + a[i].charCodeAt(1) + a[i].indexOf("c") + a[i].includes("a"); if (a[i].includes("a")) r = r + "!"; } return h(r);`,
    "an object only, beside a string": `var o = { indexOf: function () { return 5; } }, a = ["x"]; var r = "" + a[0].indexOf("x"); for (var i = 0; i < 2; i++) r = r + o.indexOf("b"); return h(r);`,
    "an object that holds the realm's method": `var s = ["", 1][0], o = { charCodeAt: s.charCodeAt, toString: function () { return "zy"; } }; var a = ["ab", o]; var n = 0; for (var i = 0; i < 2; i++) n = n * 1000 + a[i].charCodeAt(1); return n;`,
    "a getter, read once and before the arguments": `var log = ""; var o = { get indexOf() { log = log + "r"; return function () { log = log + "c"; return 3; }; } }; var a = ["ab", o]; var n = 0; for (var i = 0; i < 2; i++) n = n * 10 + a[i].indexOf((log = log + "a", "b")); return h(log + n);`,
  },
  "an object that gets the method by a computed key": {
    "an object that gets the method by a computed key": `var o = {}, k = ["char", "CodeAt"].join(""); o[k] = function () { return "str"; }; var a = ["abc", o]; var r = 0; for (var i = 0; i < 2; i++) r = r + a[i].charCodeAt(0); return h(r);`,
    "an object that gets the method by a computed defineProperty": `var o = {}, k = ["index", "Of"].join(""); Object.defineProperty(o, k, { get: function () { return function () { return "str"; }; } }); var a = ["abc", o]; var r = 0; for (var i = 0; i < 2; i++) r = r + a[i].indexOf("b"); return h(r);`,
  },
  "String objects": {
    "a String object with an own method": `var s = new String("abcabc"); s.indexOf = function () { return 77; }; var a = ["abcabc", s]; var r = ""; for (var i = 0; i < 2; i++) r = r + a[i].indexOf("c") + a[i].charAt(2) + a[i].lastIndexOf("b"); return h(r);`,
    "an heir of String.prototype": `var o = Object.create(String.prototype); o.toString = function () { return "heir"; }; var a = ["ab", o]; var r = ""; for (var i = 0; i < 2; i++) r = r + a[i].charCodeAt(0) + a[i].substring(1) + a[i].includes("e"); return h(r);`,
  },
  "a String object that Object.assign makes": {
    "a String object that Object.assign makes": `var a = ["qqb", Object.assign("qqb", {})]; var r = ""; for (var i = 0; i < 2; i++) r = r + a[i].charCodeAt(0) + a[i].indexOf("b") + a[i].trim(); return h(r + Object.assign("qqb", {}).charCodeAt(1));`,
  },
  "a String object, with methods the program holds no value of": {
    "a String object": `var a = ["  abc ", new String(" de  ")]; var r = ""; for (var i = 0; i < 2; i++) r = r + a[i].trim() + a[i].charCodeAt(2) + a[i].endsWith("  "); return h(r);`,
  },
  "a regular expression as the argument": {
    "a regular expression as the argument": `var a = ["abc"], q = ["b", /b/, "z"]; var r = ""; for (var i = 0; i < 3; i++) { try { if (a[0].includes(q[i])) r = r + "1"; else r = r + "0"; } catch (e) { r = r + (e instanceof TypeError ? "T" : "?"); } } return h(r);`,
  },
  "a proxy": {
    "a proxy": `var q = new Proxy({}, { get: function (t, k) { return function () { return "proxy " + String(k); }; } }); var a = ["ab", q]; var r = ""; for (var i = 0; i < 2; i++) { r = r + a[i].charCodeAt(0); if (a[i].includes("z")) r = r + "!"; } return h(r);`,
  },
  "a method on Object.prototype": {
    "a method on Object.prototype": `Object.prototype.charCodeAt = function () { return "o"; }; var a = ["ab", {}, 5]; var r = ""; for (var i = 0; i < 3; i++) r = r + a[i].charCodeAt(0); return h(r);`,
  },
};

export const ARGUMENTS: Bodies = {
  "odd positions": `var ps = [undefined, NaN, -1, -0, 0, 1.9, 2, 5, 1e10, Infinity, -Infinity, null, true, "1", "x"], a = ["abcab", "äöü漢ä"]; var r = ""; for (var j = 0; j < 2; j++) for (var i = 0; i < ps.length; i++) { var s = a[j], q = ps[i]; r = r + s.charCodeAt(q) + s.charAt(q) + s.substring(q) + s.substring(1, q) + s.slice(q) + s.slice(0, q) + s.substr(q, 2) + s.substr(1, q) + s.indexOf("a", q) + s.lastIndexOf("a", q) + s.includes("b", q) + s.startsWith("b", q) + s.endsWith("b", q) + ";"; } return h(r);`,
  "missing arguments": `var a = ["undefined!", "abc"]; var r = ""; for (var i = 0; i < 2; i++) { var s = a[i]; r = r + s.indexOf() + s.includes() + s.startsWith() + s.endsWith() + s.lastIndexOf() + s.charAt() + s.charCodeAt() + s.substring() + s.slice() + s.substr() + s.concat() + ";"; } return h(r);`,
  "too many arguments": `var log = ""; function f(x) { log = log + x; return x; } var a = ["abc"]; var r = a[0].charCodeAt(1, f(2), f(3)) + a[0].trim(f(4)); return h(r + log);`,
  "arguments that run code": `var log = ""; var o = { toString: function () { log = log + "s"; return "b"; }, valueOf: function () { log = log + "v"; return 1; } }; var a = ["abcb"]; var r = a[0].indexOf(o, o) + a[0].includes(o) + a[0].substring(o) + a[0].charAt(o) + a[0].concat(o, o); return h(r + log);`,
  "an argument that throws": `var o = { valueOf: function () { throw new RangeError("no"); } }; var a = ["abc"]; var r = ""; try { r = r + a[0].charCodeAt(o); } catch (e) { r = r + (e instanceof RangeError); } return h(r);`,
  "an argument that stores the receiver's variable": `var s = "hello"; var n = s.indexOf((s = "b", "l")); return n * 10 + s.length;`,
  "ropes of both encodings": `var s = ""; for (var i = 0; i < 300; i++) s = s + "ab" + i; var t = s + "漢" + s; var n = 0; for (var j = 0; j < t.length; j += 37) n = (n * 31 + t.charCodeAt(j)) % 1000003; return n + t.indexOf("漢") + t.lastIndexOf("ab7") + h(t.substring(890, 1000)) + (t.endsWith("299") ? 1 : 0);`,
};

export const ANSWERS: Bodies = {
  "a sum past the end": `var a = ["he"]; var n = 0, m = 0; for (var i = 0; i < 4; i++) { var c = a[0].charCodeAt(i); n = n + c; if (c === c) m = m + c; } return h(n) + m;`,
  "a sum that becomes a string": `var a = ["hello"]; var n = 0; for (var i = 0; i < 5; i++) { n = n + a[0].charCodeAt(i); if (i === 3) n = n + "x"; } return h(n);`,
  "a sum with values of any type": `var a = ["ab", 1, "x"]; var n = 0; for (var i = 0; i < 4; i++) { n = n + a[0].charCodeAt(1); n = n + a[1 + (i % 2)]; } return h(n);`,
  "a length that is no number": `var a = [{ length: "x" }, "abc"]; var r = ""; for (var i = 0; i < 2; i++) { var m = a[i].length; r = r + typeof m + m + a[1].indexOf("c"); } return h(r);`,
  "a sum in a closure's variable": `var s = ["hello"][0]; var n = 0; var f = function () { return n; }; for (var i = 0; i < 5; i++) n = n + s.charCodeAt(i); return f() + n;`,
  "a variable that is not stored": `var a = ["hello"]; if (a.length > 5) { var q = a[0].indexOf("b"); } return h(q);`,
  "a variable that is read before its store": `var a = ["hello"]; var r = ""; for (var i = 0; i < 3; i++) { r = r + typeof c + c; if (i === 0) { var c = a[0].indexOf("l"); } } return h(r);`,
  "a variable without a value in one round": `var a = ["hello"]; var r = ""; for (var i = 0; i < 3; i++) { let c; if (i !== 1) c = a[0].indexOf("l"); r = r + c; } return h(r);`,
  "a variable of a number, then a string": `var a = ["hello"]; var r = ""; for (var i = 0; i < 3; i++) switch (i) { case 0: var z = a[0].charCodeAt(0); break; case 1: r = r + z; z = "s"; break; default: r = r + z; } return h(r);`,
  "a number in the variable of a catch": `var a = ["hello"]; var n = 0; for (var i = 0; i < 2; i++) { try { throw i + 5; } catch (e) { n = n + e; e = a[0].indexOf("l"); n = n + e; } } return h(n);`,
  "a Boolean that is kept": `var a = ["hello", "x"]; var r = ""; for (var i = 0; i < 2; i++) { var b = a[i].includes("l"); for (var j = 0; j < 2; j++) if (b) r = r + "1"; if (!b) r = r + b; r = r + (b === true); } return h(r);`,
  "Booleans in conditions": `var a = ["hello", "x", "lx"]; var n = 0; for (var i = 0; i < 3; i++) { n = n * 2 + (a[i].includes("l") && a[i].endsWith("x") ? 1 : 0); n = n * 2 + (a[i].startsWith("x") || a[i].includes("e") ? 1 : 0); while (a[i].startsWith("h")) { a[i] = a[i].substring(1); n = n + 1; } } return n;`,
  "numbers in conditions": `var a = ["lhello"]; var n = 0; if (a[0].indexOf("l")) n = 1; if (a[0].indexOf("z")) n = n + 2; if (a[0].charCodeAt(99)) n = n + 4; if (!a[0].charAt(99)) n = n + 8; return n;`,
  comparisons: `var a = ["hello"]; var n = 0; if (a[0].indexOf("l") === 2) n = 1; if (a[0].indexOf("z") < 0) n = n + 2; if (a[0].indexOf("l") >= "2") n = n + 4; if (a[0].charCodeAt(0) == "104") n = n + 8; if (a[0].charCodeAt(9) !== a[0].charCodeAt(9)) n = n + 16; if (a[0].charAt(1) === "e") n = n + 32; return n;`,
  "a chain": `var a = ["  Hello World  "]; return h(a[0].trim().toLowerCase().substring(1, 8).concat("!").repeat(2).toUpperCase()) + a[0].trim().indexOf("W");`,
};
