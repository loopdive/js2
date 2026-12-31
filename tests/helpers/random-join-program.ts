// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9709) Random functions of `? :`, `&&`, `||` and `??` over numbers and instances that can be absent. */
export function randomJoinProgram(seed: number): string {
  let state = seed * 2654435761 + 1;
  const random = (count: number): number => {
    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 3266489917) | 0;
    return (((state >>> 8) ^ (state >>> 20)) & 0xfffff) % count;
  };
  const pick = <T>(from: readonly T[]): T => from[random(from.length)]!;
  // What stands for no instance decides how a struct holds it, so a program has one value for that, or both.
  const nothing = pick([["null"], ["undefined"], ["null", "undefined"]]);
  const holdsText = random(4) === 0;
  const number = (depth: number): string => {
    const leaf = [`a[${random(6)}]`, "x", "p.x", "Fixed.half", "Fixed.zero", pick(["0", "-0", "2.5", "NaN", "7"])];
    if (depth === 0) return pick(leaf);
    const [one, other] = [number(depth - 1), number(depth - 1)];
    return pick([
      () => `(${test(depth - 1)} ? ${one} : ${other})`,
      () => `(${one} ${pick(["||", "&&", "??"])} ${other})`,
      () => `(${one} ${pick(["+", "*", "-"])} ${other})`,
      () => `parseInt(${one})`,
      () => `(${instance(depth - 1)} || p).x`,
      () => pick(leaf),
    ])();
  };
  const instance = (depth: number): string => {
    if (depth === 0) return pick(["p", "q", "p.next", "q.next"]);
    const [one, other] = [instance(depth - 1), pick([instance(depth - 1), pick(nothing)])];
    return pick([
      `(${test(depth - 1)} ? ${one} : ${other})`,
      `(${one} ${pick(["||", "&&", "??"])} ${other})`,
      `(p.next = ${one})`,
      `new P(${number(depth - 1)})`,
    ]);
  };
  const test = (depth: number): string => {
    const value = pick([number, instance])(depth);
    return pick([
      `${number(depth)} < ${number(depth)}`,
      `${value} ${pick(["===", "!==", "==", "!="])} ${pick(["undefined", "null"])}`,
      `${instance(depth)} === ${instance(depth)}`,
      value,
    ]);
  };
  const functions = Array.from({ length: 5 }, (_, index) => {
    const result = pick([number, instance]);
    return `function f${index}(a, p, q, x) {
  var u = ${number(2)}, v = ${instance(2)};
  if (${test(1)}) { show(u); u = ${number(1)}; }
  show(u); show(v); ${pick(["Fixed.half = x || 1;", "p.x = u;", "v = p.next;", ""])}
  return ${result(3)};
}`;
  });
  return `var out = [];
function P(x) { this.x = x; this.next = ${nothing[0]}; }
function Fixed() {} Fixed.half = 0.5; Fixed.zero = 0;
function show(v) { out.push(v instanceof P ? "P" + String(v.x) : typeof v === "number" && v === 0 ? String(1 / v) : typeof v + v); }
${functions.join("\n")}
function test() {
  var a = [1, 0, 2.5${holdsText ? `, "s"` : ""}], p = new P(1), q = new P(${pick(["2", "-0.5"])});
  q.next = p; ${nothing.length > 1 ? "p.next = undefined;" : ""}
  ${functions.map((_, index) => `show(f${index}(a, p, q, 3)); show(f${index}(a, q, p, a[${random(5)}]));`).join("\n  ")}
  return out.join();
}`;
}
