// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8436) A top-level `let` or `const` without an annotation whose initializer is a dynamic value holds that value, whatever
// type the checker gives it: the boolean, number or string a realm method returns is a dynamic value.
import { expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("the result of a realm method keeps its kind when read, returned, updated and passed on, as in node", async () => {
  await agreesWithNode(
    `
var log = [];
const has = new Set([1, 2]).has(2);
const missing = new Map().has("k");
const index = "abcabc".indexOf("c");
const part = "abcabc".substring(1, 3);
const utc = Date.UTC(1970, 0, 2);
let count = "abc".indexOf("b");
let text = "abc".substring(1);
function read() { return [typeof has, has, missing, index, part, utc].join("/"); }
function negate() { return !has; }
function next() { count += 1; count++; text += "!"; return count; }
function pass(value) { return typeof value + value; }
log.push(read(), negate(), next(), text, typeof count, pass(has), pass(index), pass(part));
log.push(has === true, missing === false, index + 1, has ? "yes" : "no", missing ? "yes" : "no");
var out = log.join();`,
    true,
    runnerOptions(),
  );
}, 600_000);

it("a read before the declaration is a ReferenceError, as in node", async () => {
  await agreesWithNode(
    `
var log = [];
function early() { return has; }
try { early(); } catch (error) { log.push(error.name); }
const has = new Set([1]).has(1);
log.push(early());
var out = log.join();`,
    true,
    runnerOptions(),
  );
}, 600_000);

it("an object the realm did not type, and a conversion's number, are held as before", async () => {
  await agreesWithNode(
    `
var log = [];
function* g() { yield 1; }
const iterator = g();
let half = Math.floor(5 / 2), parsed = parseInt("12"), empty = null, unset;
half++; half = Math.max(half, parsed);
function read() { return iterator.next().value + half; }
log.push(read(), typeof half, empty, unset);
var out = log.join();`,
    true,
    runnerOptions(),
  );
}, 600_000);

// A conversion's result stays the dynamic value: these readers have no typed operand yet.
it("the result of a conversion is read as before", async () => {
  await agreesWithNode(
    `
var log = [];
let number = Number("4"), flag = Boolean(1), text = String(12345), real = parseFloat("2.5"), none = isNaN(4);
const escaped = escape("a b");
function num(v) { return Number(v); }
function str(v) { return String(v); }
function read() { return text + escaped; }
log.push(JSON.stringify(number), JSON.stringify(flag), JSON.stringify(num("3")), read(), text.length);
log.push([5, 6][num("1")], str("abc")[1], real.hasOwnProperty("x"), number.missing);
log.push(Object.prototype.toString.call(real));
try { throw none; } catch (error) { log.push(typeof error); }
var out = log.join();`,
    true,
    runnerOptions(),
  );
}, 600_000);

it("a binding that only holds numbers keeps an f64 global", async () => {
  const storage = async (source: string) => {
    const { wat } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
    return wat?.match(/\(global \$n \(mut ([^)]+)/)?.[1];
  };
  const directEval = `function never() { eval("0"); }`;
  for (const store of ["let n = 0; n++;", "let n = 0; n = Math.floor(n / 2);", `let n = 0; n++; ${directEval}`])
    expect(await storage(store)).toBe("f64");
  // The dynamic value's slot, whichever reference type the module holds it in.
  expect(await storage("let n = 'abc'.indexOf('c'); n++;")).toMatch(/^(any|eq|extern)ref$/);
}, 600_000);

it("an annotated binding is a contract and stays refused", async () => {
  const source = `const has: boolean = (new Set([1]) as any).has(1); function read() { return has; } read();`;
  expect(await refusal(source, { ...runnerOptions(), fileName: "test.ts" })).toContain(
    "local 'has' annotated as i32 but initializer is dynamic",
  );
}, 60_000);

it("a bitwise operator on a dynamic operand that is a BigInt answers as in node", async () => {
  await agreesWithNode(
    `
var log = [];
let big = [5n][0], other = [6n][0], one = 1;
log.push(big ^ other, big | 6n, big << [1n][0], ~big);
for (const mixed of [() => one ^ big, () => big >> one, () => big >>> [1n][0]])
  try { log.push(mixed()); } catch (error) { log.push(error.name); }
big ^= [3n][0];
log.push(big);
var out = log.join();`,
    true,
    runnerOptions(),
  );
}, 600_000);
