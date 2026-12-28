// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { asValueId } from "../src/ir/core/nodes.js";
import { KindGraph } from "../src/ir/program/prepared-kind-graph.js";

const number = (n: number) => ({ kinds: ["number"] as const, bounds: { min: n, max: n } });

it("requeues a recursive return when a later argument widens it, including an edge to value zero", () => {
  const graph = new KindGraph(["number", "string"]);
  graph.seed(0, number(3));
  graph.seed(512, number(11));
  graph.join(255);
  graph.join(256);
  graph.edge(0, 255);
  graph.edge(255, 256);
  graph.edge(256, 0);
  graph.edge(512, 256);
  const lookup = graph.solve();
  for (const id of [0, 255, 256]) {
    expect(lookup(0).kindsOf(asValueId(id))).toEqual(["number"]);
    expect(lookup(0).boundsOf(asValueId(id))).toEqual({ min: 3, max: 11 });
  }
  expect(lookup(512).boundsOf(asValueId(0))).toEqual({ min: 11, max: 11 });
});

it("keeps all filtered successors and treats unseeded joins differently from external inputs", () => {
  const admitted = ["number", "string", "boolean"] as const;
  const graph = new KindGraph(admitted);
  graph.join(1);
  graph.edge(1, 2);
  graph.seed(2, number(7));
  graph.edge(3, 0);
  graph.edge(3, 4, (kind) => kind === "boolean");
  graph.edge(3, 5, (kind) => kind === "string");
  graph.edge(3, 2, () => false);
  graph.join(0);
  graph.edge(0, 6);
  graph.seed(6, number(9));
  const result = graph.solve()(0);
  expect(result.kindsOf(asValueId(4))).toEqual(["boolean"]);
  expect(result.kindsOf(asValueId(5))).toEqual(["string"]);
  expect(result.boundsOf(asValueId(2))).toEqual({ min: 7, max: 7 });
  // Unfiltered edges keep the source order. A widening union uses KIND_ORDER.
  expect(result.kindsOf(asValueId(0))).toEqual(admitted);
  expect(result.kindsOf(asValueId(6))).toEqual(["string", "number", "boolean"]);
  expect(result.boundsOf(asValueId(6))).toBeUndefined();
});

it("keeps string type defaults separate from sources and body-local refinements", () => {
  const graph = new KindGraph(["number", "string"]);
  const offset = 1_000_000;
  graph.stringType(offset);
  graph.stringType(offset + 1);
  graph.join(offset + 1);
  graph.edge(offset + 1, 0);
  graph.seed(0, number(4));
  graph.seed(1, { kinds: ["string"], bounds: { min: 5, max: 5 } });
  graph.edge(1, offset + 1);
  graph.edge(offset, 2);
  const lookup = graph.solve();
  const body = lookup(offset);
  const local = asValueId(1);
  expect(lookup(0).kindsOf(asValueId(2))).toEqual(["string"]);
  expect(lookup(0).boundsOf(asValueId(0))).toBeUndefined();
  expect(body.boundsOf(local)).toEqual({ min: 5, max: 5 });
  body.learn(local, ["number"]);
  expect(body.kindsOf(local)).toEqual(["number"]);
  expect(body.boundsOf(local)).toBeUndefined();
  expect(lookup(offset).boundsOf(local)).toEqual({ min: 5, max: 5 });
});
