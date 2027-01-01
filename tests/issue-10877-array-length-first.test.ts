// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10877: a read of `length` asks a dense array before the other kinds of objects. Every other value has to answer as
// before, and a loop over a string keeps its version for strings, without that question.
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { nodeOut } from "./helpers/node-out.js";
import { runWasiModule } from "./helpers/wasi-command.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const source = `
var out = "", log = [];
function put(v) { out += String(v) + ";"; }
function len(v) { return v.length; }
function count(v) { var n = 0; for (var i = 0; i < v.length; i++) n++; return n; }
function hash(s) { let h = 7; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h; }
for (const v of ["text", "", { length: 2, charCodeAt(i) { return i; } }]) put(hash(v));
const handler = { get(t, k, r) { log.push(String(k)); return k === "length" ? 2 : Reflect.get(t, k, r); } };
class List extends Array {}
const holes = [1, , 3]; const long = []; long.length = 5; const far = []; far[70000] = 1;
const shrunk = [1, 2, 3]; shrunk.length = 1; const frozen = Object.freeze([1, 2]);
const fixed = [1, 2, 3]; Object.defineProperty(fixed, "length", { writable: false });
const bare = Object.setPrototypeOf([1, 2], null);
const values = [[], [1, 2], holes, long, far, shrunk, frozen, fixed, bare, List.from([1, 2, 3]), "text", "", new String("four"),
  { length: 7 }, { length: "3" }, { get length() { return 4; } }, { x: 1 }, Object.create([1, 2, 3]), new Uint8Array(6),
  function (a, b) {}, new Proxy([1, 2, 3], handler), new Proxy([1, 2, 3], {}), 5, true, 5n, Symbol.iterator,
  (function () { return arguments; })(1, 2)];
for (const v of values) { put(len(v)); put(len(v) + 1); if (v !== far) put(count(v)); }
for (const v of [null, undefined]) try { len(v); } catch (e) { put(e.name); }
const grows = [1]; for (let i = 0; i < grows.length && i < 9; i++) { grows.push(i); put(len(grows)); }
put(log.join());
`;

it.each(["wasi", "linear"] as const)("answers as node and asks the array first on %s", async (target) => {
  const options = { target, environment: "wasi", ir: true, fileName: "input.js", emitWat: true } as const;
  await yieldToRpc();
  const { wat, binary, errors } = await compile(`${source}console.log(out);`, options);
  expect(errors.filter((e) => e.severity === "error")).toEqual([]);
  expect(await runWasiModule(binary, { args: [] })).toEqual({ out: `${nodeOut(source)}\n`, err: "", status: 0 });
  const asked = watCallTargets(wat, watFunction(wat, "count")).filter((name) => /object|proxy|read/.test(name));
  expect(asked[0], asked.join()).toMatch(/dense-length/);
  const forStrings = watFunctionNames(wat).find((name) => /^hash.*\$guessed$/.test(name))!;
  expect(watCallTargets(wat, watFunction(wat, forStrings)).join()).not.toMatch(/dense-length/);
});
