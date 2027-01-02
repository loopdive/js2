// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11118: `delete value[key]` answers as in the JS engine where the value is a primitive. */
import { it } from "vitest";
import { agrees } from "./helpers/sealed-programs.js";

const KEYS = `["length", 0, "0", 2, 3, "3", -1, 1.5, "01", Symbol.iterator, Symbol("q"), null, undefined, true, 1n, [0],
  { toString() { calls++; return "1"; } }, { toString() { calls++; return "9"; } },
  { toString() { throw new RangeError("no key"); } }]`;
const SOURCE = `
let calls = 0;
function sloppy(base, key) { return delete base[key]; }
function strict(base, key) { "use strict"; return delete base[key]; }
function known(base) { return [delete base[Symbol.iterator], delete base.length, delete base[1]].join(); }
function pop(from, key) { const value = from[key]; delete from[key]; return value; }
function test() {
  const answers = [];
  for (const base of ["abc", "", 7, true, 10n, Symbol("s"), { length: 1, 0: 2 }, null, undefined])
    for (const remove of [sloppy, strict])
      for (const key of ${KEYS}) {
        try { answers.push(remove(base, key)); } catch (error) { answers.push(error.name); }
      }
  return [answers.join(), calls, known("abc"), known(5), pop(true, "a"), pop("abc", "b"), pop({ a: 1 }, "a")].join(" ");
}`;

it("answers for primitives, an object, null and undefined", async () => {
  await agrees(SOURCE);
});
