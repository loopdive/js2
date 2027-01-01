// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9582: functions that return each other's results give them in one typed form. Strict code gives up its frame for a call
// that it returns (§15.10), so the recursions here are deeper than any stack.
import { describe, expect, it } from "vitest";
import { checkModules, compiled, directCalls, engineAnswerOf, run } from "./helpers/sealed-programs.js";

const DEPTH = 200_000;
/** One sealed constructor, without which a program has no bodies for direct calls. */
const NODE = `"use strict"; function Node(id, next) { this.id = id; this.next = next; }`;

/** Methods of two classes that return each other's result, and at the end `last`. */
const bouncing = (last: string, others = "", text = "typeof result + result"): string => `${NODE}
  function Ping(peer) { this.peer = peer; this.steps = 0; }
  function Pong() { this.peer = null; this.steps = 0; }
  Ping.prototype.go = function (n, node) { this.steps++; ${others} return this.peer.go(n - 1, node); };
  Pong.prototype.go = function (n, node) { this.steps++; if (n <= 0) return ${last}; return this.peer.go(n - 1, node); };
  function test() { var pong = new Pong(), ping = new Ping(pong); pong.peer = ping; var result = ping.go(DEPTH, new Node(7, null));
    return ${text} + "," + ping.steps; }`;
const ID = `(result === null ? "null" : result === undefined ? "undefined" : result.id)`;

const RESULTS: readonly (readonly [string, string, string?, string?])[] = [
  ["a number", `node.id * 0.5`],
  ["an integer", `node.id`],
  ["a Boolean", `node.id > 3`],
  ["a text", `"end" + node.id`],
  ["an instance", `node`, ``, ID],
  ["an instance or null", `node`, `if (n < -5) return null;`, ID],
  ["an instance or undefined", `node`, `if (n < -5) return undefined;`, ID],
  ["an instance, null or undefined", `node.next`, `if (n < -5) return n < -9 ? undefined : node;`, ID],
  ["a number or nothing", `node.id`, `if (n < -5) return;`],
  ["a number or null", `node.id`, `if (n < -5) return null;`],
  ["a number of an array or undefined", `[1.5, node.id][n + 1]`, `if (n < -5) return undefined;`],
  ["values of two types", `node`, `if (n < -5) return 1;`, "result.id"],
];

/** Node has no proper tail calls, so its answer is that of a short recursion. */
async function agreesAtAnyDepth(source: string): Promise<void> {
  const at = (depth: number): string => source.replaceAll("DEPTH", String(depth));
  const expected = engineAnswerOf(at(101));
  expect((await run(at(101))).answer).toBe(expected);
  const { answer: deep, sealed } = await run(at(DEPTH + 1));
  expect(sealed).toEqual(expect.arrayContaining(source.includes("Ping") ? ["Ping", "Pong"] : ["Walk"]));
  expect(directCalls().length).toBeGreaterThan(0);
  expect(deep.split(",")[0]).toBe(expected.split(",")[0]);
}

describe("#9582 typed results in chains of returned calls", { timeout: 240_000 }, () => {
  it.each(RESULTS)("gives %s without a stack", (_, last, others, text) =>
    agreesAtAnyDepth(bouncing(last, others, text)),
  );

  it("gives it through a condition and operators", () =>
    agreesAtAnyDepth(`${NODE}
      function Walk() { this.steps = 0; }
      Walk.prototype.one = function (n, node) { return n <= 0 ? node : (this.steps++, this.two(n - 1, node)); };
      Walk.prototype.two = function (n, node) { return n < 0 || this.one(n - 1, node); };
      function test() { var walk = new Walk(); return typeof walk.one(DEPTH - 1, new Node(3, null)) + "," + walk.steps; }`));

  it("gives an integer that is one of several values", () =>
    agreesAtAnyDepth(`${NODE}
      function Walk(own) { this.own = own; this.steps = 0; }
      Walk.prototype.one = function (n) { this.steps++; return this.own ?? this.two(n - 1); };
      Walk.prototype.two = function (n) { return n <= 0 ? this.steps & 0 : this.one(n - 1); };
      function test() { var walk = new Walk(undefined), result = walk.one(DEPTH); return typeof result + result + "," + walk.steps + new Walk(5).one(3); }`));

  it("keeps the general form where one of them returns a call of an unknown function", async () => {
    const source = `${NODE}
      function Walk(steps) { this.steps = steps; }
      Walk.prototype.go = function (n, node) { if (n <= 0) return node; return this.steps[n % 2](this, n - 1, node); };
      function test() { var step = function (walk, n, node) { return walk.go(n, node); };
        return "" + new Walk([step, function (walk, n, node) { return n; }]).go(8, new Node(4, null)).id + new Walk([step, step]).go(9, new Node(4, null)).id; }`;
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });

  it("has the type of the result", async () => {
    const { wat } = await compiled(bouncing("node", "", "result.id").replaceAll("DEPTH", "9"), "real", true);
    const bodies = wat.split("\n").filter((line) => /^ {2}\(func .*__closure_\d+ \(param \(ref/.test(line));
    expect(bodies.map((line) => /\(result \(ref null \d+\)\)/.test(line))).toEqual([true, true]);
  });

  it("does so in modules", () =>
    checkModules(
      {
        "node.mjs": `export class Node { constructor(id) { this.id = id; } first(n) { return n > 0 ? this.second(n - 1) : this.self(); }
          second(n) { return this.first(n); } self() { return this; } }`,
        "main.mjs": `import { Node } from "./node.mjs"; export function test() { return "" + new Node(5).first(7).id; }`,
      },
      ["Node"],
    ));
});
