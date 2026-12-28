// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10383. A receiver without the field still needs its own lookup after the shared test.
import { describe, expect, it } from "vitest";
import { laneOptions } from "./helpers/backend-parity.js";
import { answerAndTextOf, checkLiterals, engineAnswerOf, run } from "./helpers/sealed-programs.js";

const mixed = `
function A(x) { this.a = 10; this.value = x; }
function B(x) { this.value = x; this.b = 20; }
class C {
  constructor() { this.calls = 0; this.n = 7; }
  get value() { this.calls++; return this.n; }
  set value(x) { this.calls++; this.n = x + 3; }
}
function update(row, delta) { row.value += delta; }
function test() {
  var a = new A(1), b = new B(2.5), c = new C(), log = [];
  var rows = [a, b, c, a];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    update(row, i + 1);
    log.push(row.value, row instanceof A, row instanceof B, row instanceof C);
  }
  return log.concat([a.value, b.value, c.n, c.calls, a.a, b.b]).join();
}`;

const crossing = `
function A() { this.a = 1; this.b = 2; }
function B() { this.a = 3; this.c = 4; }
function C() { this.c = 5; this.b = 6; }
function D() { this.d = 7; }
D.prototype.a = 8;
function test() {
  var log = [], rows = [new A(), new B(), new C(), new D(), null];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    try { log.push(row.a, row.b, row.c, row.d); }
    catch (e) { log.push(e instanceof TypeError); }
  }
  return log.join();
}`;

describe("partial families of sealed receivers", { timeout: 120_000 }, () => {
  it("uses one field for the rows that have it and looks up missing values", async () => {
    const source = `
      function read(row) { return row.value; }
      function test() {
        var table = [{a:1, value:2}, {value:3, b:0}, {c:1}, {a:9, value:7}, {d:1, value:8}, {e:0}];
        var log = [];
        for (var i = 0; i < table.length; i++) log.push(read(table[i]));
        return log.join();
      }`;
    const { answer, text } = await answerAndTextOf(source, "read");
    expect(answer).toBe(engineAnswerOf(source));
    expect(text.match(/ref\.test/g)).toHaveLength(1);
    // One shared field and the prototype on a miss.
    expect(text.match(/struct\.get/g)).toHaveLength(2);
  });

  it("keeps a known receiver for reads and writes to a field shared at another site", async () => {
    const source = `
      function bump(a) {
        for (var i = 1; i <= 2; i++) a.k += i * a.side;
        return a.k + a.side;
      }
      function test() {
        var a = {k:1, side:4}, rows = [a, {k:2, other:7}, {a:5}], log = [];
        for (var i = 0; i < rows.length; i++) log.push(rows[i].k);
        log.push(bump(a), a.k);
        return log.join();
      }`;
    const { answer, text } = await answerAndTextOf(source, "bump");
    expect(answer).toBe(engineAnswerOf(source));
    // Both k and side are available through a's own type, including the store.
    const writes = text.match(/struct\.set (\d+)/);
    expect(writes).toBeTruthy();
    const reads = Array.from(text.matchAll(/struct\.get (\d+)/g), ([, shape]) => shape);
    expect(new Set(reads)).toEqual(new Set([writes![1]]));
  });

  it("keeps a deep sequence of optional fields within the engine subtype limit", async () => {
    const keys = Array.from({ length: 68 }, (_, i) => "k" + i);
    const rows = keys.map(
      (_, i) =>
        "{" +
        keys
          .slice(0, i + 1)
          .map((key, j) => key + ":" + (i + j))
          .join() +
        "}",
    );
    const source = `
      function test() {
        var rows = [${rows.join()}], total = 0;
        for (var i = 0; i < rows.length; i++) {
          var row = rows[i];
          ${keys.map((key) => "total += row." + key + " || 0;").join("\n")}
        }
        return total;
      }`;
    await checkLiterals(source, rows);
  });

  it("preserves incompatible field types and distinguishes null from missing", async () => {
    const rows = ["{k:1,a:2}", "{k:'x',b:3}", "{k:null,c:4}", "{d:5}"];
    const source = `
      function test() {
        var rows = [${rows.join()}], log = [];
        for (var i = 0; i < rows.length; i++) {
          var value = rows[i].k;
          log.push(typeof value, value === null, value === undefined, value);
        }
        return log.join();
      }`;
    await checkLiterals(source, rows);
  });

  for (const backend of ["wasmgc", "linear"] as const) {
    it(`keeps getter, setter, alias and constructor identity on ${backend}`, async () => {
      const { answer, sealed } = await run(mixed, "real", laneOptions(backend));
      expect(answer).toBe(engineAnswerOf(mixed));
      expect(sealed).toEqual(["A", "B", "C"]);
    });

    it(`resolves overlapping sets of keys and inherited fields on ${backend}`, async () => {
      const { answer, sealed } = await run(crossing, "real", laneOptions(backend));
      expect(answer).toBe(engineAnswerOf(crossing));
      expect(sealed).toEqual(["A", "B", "C", "D"]);
    });
  }
});
