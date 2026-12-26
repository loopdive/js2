// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9646) Random functions that use a few names for values of many types, under all kinds of control flow. */

export function randomStoreProgram(seed: number): string {
  let state = seed * 2654435761 + 1;
  const random = (count: number): number => {
    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 3266489917) | 0;
    return ((state >>> 8) ^ (state >>> 20)) % count;
  };
  const pick = <T>(from: readonly T[]): T => from[random(from.length)]!;
  const NAMES = ["a", "b", "c"];
  let count = 0;

  const value = (): string =>
    pick(["1", "0", "2.5", "'t'", "''", "undefined", "null", "true", "new P(1)", "new Q('q')", "{ k: 1 }", ...NAMES]);
  const test = (): string => {
    const name = pick(NAMES);
    const simple = pick([
      `typeof ${name} === "${pick(["number", "string", "object", "undefined", "boolean"])}"`,
      `typeof ${name} !== "${pick(["number", "string", "object", "undefined"])}"`,
      `${name} ${pick(["===", "!==", "==", "!="])} ${pick(["undefined", "null", "1", "'t'"])}`,
      name,
      `!${name}`,
      `(${name} = ${value()})`,
      "chance()",
      "chance()",
    ]);
    return random(4) === 0 ? `${simple} ${pick(["&&", "||"])} ${test()}` : simple;
  };
  const expression = (): string =>
    pick([value, value, () => `(${test()} ? ${value()} : ${value()})`, () => `(${test()} && ${value()})`])();
  const store = (): string => {
    const name = pick(NAMES);
    return pick([
      `${name} = ${expression()};`,
      `${name} = ${expression()};`,
      `${name} ${pick(["||=", "&&=", "??=", "+="])} ${value()};`,
      `${name}++;`,
      `[${name}] = [${value()}];`,
      `for (${name} of [1, "o", new P(2)]) if (chance()) break;`,
      `for (${name} in { x: 1 }) see(${name});`,
      `if (${name} === undefined) ${name} = ${value()};`,
    ]);
  };
  const block = (depth: number, exits: readonly string[]): string => {
    const lines: string[] = [];
    for (let left = 1 + random(3); left > 0; left--) lines.push(statement(depth, exits));
    return `{ ${lines.join(" ")} }`;
  };
  const loopOf = (depth: number, exits: readonly string[]): string => {
    const [label, turn] = [`l${++count}`, `i${count}`];
    const inner = [...exits, "break;", "continue;", `break ${label};`, `continue ${label};`];
    const body = block(depth - 1, inner);
    return pick([
      `${label}: for (var ${turn} = 0; ${turn} < 3; ${turn}++) ${body}`,
      `var ${turn} = 0; ${label}: while (${turn}++ < 3 && (${test()})) ${body}`,
      `var ${turn} = 0; ${label}: do ${body} while (${turn}++ < 2 && (${test()}));`,
    ]);
  };
  const statement = (depth: number, exits: readonly string[]): string => {
    const shown = `see(${pick(NAMES)});`;
    if (depth === 0) return random(2) ? shown : store();
    const inner = (): string => block(depth - 1, exits);
    return pick([
      () => shown,
      () => shown,
      store,
      store,
      () => `if (${test()}) ${inner()}`,
      () => `if (${test()}) ${inner()} else ${inner()}`,
      () => loopOf(depth, exits),
      () =>
        `switch (${pick([...NAMES.map((name) => `typeof ${name}`), "turn()"])}) { case "number": case 1: ${block(depth - 1, [...exits, "break;"])} ${pick(["", "break;"])} ${pick(["", `default: ${store()}`])} case "string": case 2: ${inner()} }`,
      () =>
        `try { ${statement(depth - 1, exits)} if (chance()) throw ${value()}; ${store()} } catch (e) { see(e); ${shown} ${store()} }`,
      () => `try ${inner()} finally ${block(0, exits)}`,
      () => `later.push(function () { ${shown} ${pick(["", store()])} });`,
      () => `if (chance()) ${pick([...exits, "return a;", "return;"])}`,
      () => `{ let ${pick(NAMES)} = ${value().replace(/^[abc]$/, "3")}; ${statement(depth - 1, exits)} ${shown} }`,
      () => `if (later.length) later.pop()();`,
    ])();
  };
  const fn = (name: string): string => {
    const lines: string[] = [];
    for (let left = 5 + random(5); left > 0; left--) lines.push(statement(3, []));
    return `function ${name}(a, b) { if (a === undefined) a = 0; ${pick(["", "var c;", `var c = ${value()};`])} ${lines.join("\n  ")}\n  ${pick(["", "var c;"])} see(a); see(b); see(c); }`;
  };
  return `var c = "top", rest = ${seed + 7}, later = [];
function P(x) { this.x = x; } function Q(s) { this.s = s; }
function turn() { rest = (rest * 75 + 74) % 65537; return rest % 3; }
function chance() { return turn() === 0; }
function see(v) { return v; }
${fn("f")}
${fn("g")}
for (var round = 0; round < 12; round++) { try { f(round % 4 ? round : undefined, new P(round)); } catch (e) {} try { g("s", round % 2 ? null : 1); } catch (e) {} while (later.length) later.pop()(); }
`;
}
