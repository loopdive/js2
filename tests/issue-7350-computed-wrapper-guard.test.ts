// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it(
  "allows computed access on ordinary objects when the realm holds String.prototype",
  () =>
    agreesWithNode(
      `
function change(object, key) {
  var read = object[key];
  object[key] = 2;
  var written = object[key];
  return read + ":" + written + ":" + delete object[key];
}
var object = { field: 1 };
var out = " x ".trim() + ":" + change(object, "field") + ":" + object.field;
`,
      true,
      runnerOptions(),
    ),
  300_000,
);

it(
  "writes and deletes only configurable stored String indices",
  () =>
    agreesWithNode(
      `function change(object, key) { object[key] = "x"; return delete object[key]; }
var s = new String("abc");
s[0] = "x";
var out = s[0] + "|" + delete s[0] + "|" + change(s, "1") + "|" + s[1] + "|" + change(s, "5") + "|" + typeof s[5];`,
      true,
      runnerOptions(),
    ),
  300_000,
);

it(
  "allows constant index reads, writes and deletes without virtual String indices",
  () =>
    agreesWithNode(
      `function change(object) {
  var read = object[1];
  object[1] = 7;
  var written = object[1];
  return read + ":" + written + ":" + delete object[1] + ":" + typeof object[1];
}
var array = [0, 3];
var object = { 1: 4 };
var empty = new String("");
var out = change(array) + "|" + change(object) + "|" + change(empty);`,
      true,
      runnerOptions(),
    ),
  300_000,
);

it(
  "reads virtual UTF-16 indices before continuing up the prototype chain",
  () =>
    agreesWithNode(
      `function read(receiver, key) { return receiver[key]; }
var wrapped = new String("a😀");
var inherited = Object.create(wrapped);
String.prototype[5] = "parent";
var out = (wrapped[1] === "\\uD83D") + "|" + (read(wrapped, 2) === "\\uDE00") + "|" +
  inherited[0] + "|" + wrapped[5] + "|" + typeof read(wrapped, -1) + "|" + typeof wrapped[6];`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  300_000,
);

it(
  "reads primitive String indices and length before inherited properties",
  () =>
    agreesWithNode(
      `function read(receiver, key) { return receiver[key]; }
var text = String("a😀");
String.prototype[0] = "shadowed";
String.prototype[5] = "parent";
String.prototype["01"] = "named";
var out = text[0] + "|" + (read(text, 1) === "\\uD83D") + "|" + (text[2] === "\\uDE00") + "|" +
  read(text, "length") + "|" + read(text, 5) + "|" + read(text, "01") + "|" +
  typeof read(text, -1) + "|" + typeof text[6] + "|" + typeof read(text, 4294967295);`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  300_000,
);

it(
  "throws TypeError for strict writes and deletes on virtual String indices",
  () =>
    agreesWithNode(
      `function write(object, key) { "use strict"; object[key] = "x"; }
function drop(object, key) { "use strict"; return delete object[key]; }
var s = new String("abc");
var out = "";
try { write(s, "1"); } catch (e) { out += e instanceof TypeError; }
try { drop(s, "1"); } catch (e) { out += "|" + (e instanceof TypeError); }
out += "|" + s[1];`,
      true,
      runnerOptions(),
    ),
  300_000,
);

it(
  "freezes and seals a String object whose virtual indices are already frozen",
  () =>
    agreesWithNode(
      `var names = Object.getOwnPropertyNames([]);
var s = new String("ab"), t = new String("cd");
Object.freeze(s);
Object.seal(t);
var out = Object.isFrozen(s) + "|" + Object.isSealed(t) + "|" + Object.isFrozen(t) + "|" + s[0] + t[1] + names.length;`,
      true,
      runnerOptions(),
    ),
  300_000,
);

it(
  "aborts a computed string key on a string that may name a member the realm did not hold",
  () =>
    abortsAtRunTime(
      `function kind(s, k) { return typeof s[k]; }
var out = kind("abc", "0") + kind("abc", "charAt");`,
      runnerOptions(),
    ),
  300_000,
);
