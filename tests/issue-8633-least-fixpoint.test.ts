// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8633) The least fixpoint of yes/no questions: each row is a graph whose key answers "yes" if it is a source or if a
// key it reads does.
import { describe, expect, it } from "vitest";
import { leastFixpoint, leastFixpointOfQuestions } from "../src/ir/analysis/least-fixpoint.js";

type Graph = Readonly<Record<string, string>>;

const reads = (graph: Graph, sources: string, ask: (key: string) => boolean) => (key: string) =>
  sources.includes(key) || [...graph[key]!].some(ask);

const answers = (graph: Graph, sources: string, order: string): string => {
  const solved: (key: string) => boolean = leastFixpoint(reads(graph, sources, (key) => solved(key)));
  for (const key of order) solved(key);
  return Object.keys(graph)
    .filter((key) => solved(key))
    .join("");
};

describe("#8633 — leastFixpoint", () => {
  it.each<[string, Graph, string, string]>([
    ["a cycle without a source", { a: "b", b: "a" }, "", ""],
    ["a key that reads itself", { a: "a" }, "", ""],
    ["a source outside of the cycle", { a: "b", b: "ac", c: "" }, "c", "abc"],
    ["a source inside of the cycle", { a: "b", b: "c", c: "a" }, "b", "abc"],
    ["a late yes, read as no by two keys", { a: "bc", b: "a", c: "d", d: "e", e: "" }, "e", "abcde"],
    ["two cycles, one with a source", { a: "b", b: "a", c: "da", d: "c" }, "d", "cd"],
  ])("%s, whichever key is asked first", (_, graph, sources, yes) => {
    const keys = Object.keys(graph);
    for (const first of keys) expect(answers(graph, sources, first)).toBe(yes);
    expect(answers(graph, sources, keys.reverse().join(""))).toBe(yes);
  });

  it("nests no call along a chain", () => {
    const solved: (key: number) => boolean = leastFixpoint((key: number) => key === 100_000 || solved(key + 1));
    expect(solved(0)).toBe(true);
  });

  it("answers again after a question that threw", () => {
    let broken = true;
    const solved: (key: string) => boolean = leastFixpoint((key: string) => {
      if (key === "a") return solved("b");
      if (broken) throw new Error("broken");
      return true;
    });
    expect(() => solved("a")).toThrow("broken");
    broken = false;
    expect(solved("a")).toBe(true);
  });

  it("answers questions with keys of their own that ask one another", () => {
    const solved = leastFixpointOfQuestions();
    const isEven: (n: number) => boolean = solved((n: number) => n === 0 || isOdd(String(n - 1)));
    const isOdd: (n: string) => boolean = solved((n: string) => n !== "0" && isEven(Number(n) - 1));
    expect([isEven(8), isOdd("7"), isEven(7), isOdd("8")]).toEqual([true, true, false, false]);
  });
});
