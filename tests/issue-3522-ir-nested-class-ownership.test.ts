// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#3522 nested ordinary class ownership", () => {
  itAnswersAsNode([
    [
      "source",
      `export function run(): number {
  class Calculator {
    value: number;
    constructor(value: number) { this.value = value; }
    add(delta: number): number { return this.value + delta; }
    scale(factor: number): number { return this.value * factor; }
  }
  const calculator = new Calculator(5);
  return calculator.add(2) * 100 + calculator.scale(3);
}`,
      { run: [] },
    ],
    [
      "owner aware call",
      `function seed(value: number): number { return value + 1; }
export function run(): number {
  class Calculator {
    value: number;
    constructor(value: number) { this.value = seed(value); }
    add(delta: number): number { return seed(this.value + delta); }
  }
  return new Calculator(39).add(1);
}`,
      { run: [] },
    ],
    [
      "admitted field call",
      `function seed(value: number): number { return value + 2; }
export function run(): number {
  class Box {
    value = seed(40);
    read(): number { return this.value; }
  }
  return new Box().read();
}`,
      { run: [] },
    ],
    [
      "withdraws the complete nested class component when one body captures its enclosing frame",
      `export function run(): number {
  let offset: number = 1;
  class Calculator {
    value: number;
    constructor(value: number) { this.value = value + offset; }
    scale(factor: number): number { return this.value * factor; }
  }
  return new Calculator(20).scale(2);
}`,
      { run: [] },
    ],
  ]);
});
