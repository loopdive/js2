// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10049) Random functions that store in and read one local `r` in every kind of statement. Each store gives a number of
 * its own, and each read reports what it found, so that a run shows which stores a read can find.
 */

/** Which of `count` things a program does next. */
export type Choose = (count: number) => number;

export function seeded(seed: number): Choose {
  let state = seed >>> 0;
  return (count) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * count);
  };
}

/** `kind`: how the function declares `r`. With `hasFunctions`, functions in it use `r` too. */
export function randomFunction(pick: Choose, kind: "parameter" | "var" | "let", hasFunctions: boolean): string {
  let stores = 0;
  let reads = 0;
  let names = 0;
  const id = () => String(++stores);
  const read = () => `see(${++reads}, r)`;
  const one = (...each: (() => string)[]): string => each[pick(each.length)]!();

  const expression = (depth: number): string =>
    depth === 0
      ? one(read, id, () => `(r = ${id()})`)
      : one(
          read,
          () => `(r = ${id()})`,
          () => `(r += 0, ${expression(depth - 1)})`,
          () => `(r ${one(...["&&=", "||=", "??="].map((operator) => () => operator))} ${id()})`,
          () => `(chance() ? ${expression(depth - 1)} : ${expression(depth - 1)})`,
          () => `(chance() && ${expression(depth - 1)}, ${read()})`,
          () => `(${expression(depth - 1)}, ${expression(depth - 1)})`,
          () => `box[${expression(depth - 1)}]`,
          () => `(box[${expression(depth - 1)}] = ${expression(depth - 1)})`,
          () => `maybe()?.[${expression(depth - 1)}]`,
          () => `([r] = [${id()}])`,
          () => `({ key: r = ${id()} } = maybe() ?? {})`,
          () =>
            `(r ${one(
              () => "||=",
              () => "??=",
            )} (${expression(depth - 1)}, ${id()}))`,
          () => `((r) = (${expression(depth - 1)}, ${id()}))`,
          () => `([box.a = ${expression(depth - 1)}, box[${expression(depth - 1)}]] = [maybe(), 1])`,
          () => `([[box.a = ${expression(depth - 1)}] = (${expression(depth - 1)}, [])] = maybe() ? [[1]] : [])`,
          () =>
            `({ [${expression(depth - 1)}]: { [${expression(depth - 1)}]: box.b } = (${expression(depth - 1)}, {}) } = maybe() ? box : {})`,
          () => `({ r = (${expression(depth - 1)}, ${id()}) } = {})`,
          () => `(typeof ${expression(depth - 1)}, delete box[${expression(depth - 1)}])`,
          () => `new (class { constructor(a, b) {} })(${expression(depth - 1)}, ${expression(depth - 1)})`,
          () => (hasFunctions ? `call(() => { ${block(depth - 1, [], [])} })` : read()),
        );

  /** `ends`, `turns`: the labels that `break` and `continue` can name here, and "" where they need none. */
  const block = (depth: number, ends: readonly string[], turns: readonly string[]): string =>
    Array.from({ length: 1 + pick(3) }, () => statement(depth, ends, turns)).join(" ");

  const statement = (depth: number, ends: readonly string[], turns: readonly string[]): string => {
    const store = () => `r = ${id()};`;
    const use = () => `${expression(1)};`;
    const jump = () => {
      const target = one(
        ...ends.map((label) => () => `break ${label};`),
        ...turns.map((l) => () => `continue ${l};`),
        () => "return;",
        () => "throw 0;",
      );
      return `if (chance()) { ${pick(2) ? store() : ""} ${target} }`;
    };
    if (depth === 0) return one(store, use, use, jump);
    const label = `l${++names}`;
    const inner = () => block(depth - 1, ends, turns);
    const loop = () => block(depth - 1, [...ends, "", label], [...turns, "", label]);
    const isLabeled = pick(2) === 0;
    const head = isLabeled ? `${label}: ` : "";
    const body = () => (isLabeled ? loop() : block(depth - 1, [...ends, ""], [...turns, ""]));
    return one(
      store,
      use,
      jump,
      () => `if (${expression(1)}, chance()) { ${inner()} } else { ${inner()} }`,
      () => `${head}while (${expression(1)}, chance()) { ${body()} }`,
      () => `${head}do { ${body()} } while (${expression(1)}, chance());`,
      () => `${head}for (${expression(1)}; ${expression(1)}, chance(); ${expression(1)}) { ${body()} }`,
      () => `${head}for (;;) { if (!chance()) break; ${body()} }`,
      () => `${head}for (r of numbers(${id()})) { ${body()} }`,
      () => `${head}for (box[${expression(1)}] in maybe()) { ${body()} }`,
      () => `${label}: { ${block(depth - 1, [...ends, label], turns)} }`,
      () => {
        const clauses = Array.from(
          { length: 1 + pick(3) },
          (_, index) =>
            `${index === 1 && pick(2) ? "default" : `case (${expression(1)}, ${pick(3)})`}: ${block(depth - 1, [...ends, ""], turns)}`,
        );
        return `switch (${expression(1)}, choice()) { ${clauses.join(" ")} }`;
      },
      () => `try { ${inner()} } catch { ${inner()} }`,
      () =>
        `{ let { a: { [${expression(1)}]: z } = (${expression(1)}, {}), [${expression(1)}]: y = ${expression(1)} } = maybe() ?? {}; }`,
      () => `${head}for (const { a = ${expression(1)} } of [box, {}]) { ${body()} }`,
      () => `${head}for ([box[${expression(1)}] = ${expression(1)}] of [[], [1]]) { ${body()} }`,
      () => `try { ${inner()} } finally { ${inner()} }`,
      () => `try { ${inner()} } catch { ${inner()} } finally { ${inner()} }`,
      () =>
        hasFunctions ? `call(${label}); function ${label}() { ${block(depth - 1, [], [])} }` : `fail(); ${read()};`,
    );
  };

  const body = block(3, [], []);
  if (kind === "parameter")
    return `function f(r, a = ${expression(1)}, { b = ${expression(1)} } = (${expression(1)}, {})) { ${body} ${read()}; }`;
  if (kind === "var") return `function f() { ${read()}; ${body} ${read()}; var r; }`;
  return `function f() { while (chance()) { let r; ${body} ${read()}; } }`;
}

/** Runs the function `text` and gives each read, by its number, with what it found: the number of a store, or NaN. */
export function readsOf(text: string, pick: Choose): readonly (readonly [read: number, store: number])[] {
  const found: (readonly [number, number])[] = [];
  let left = 300;
  const chance = (): boolean => --left > 0 && pick(2) === 0;
  const fail = (): void => {
    if (chance()) throw new Error("wanted");
  };
  const world = {
    chance,
    fail,
    choice: () => pick(3),
    maybe: () => (chance() ? {} : undefined),
    numbers: (store: number) => (chance() ? [store, store] : chance() ? [store] : []),
    call: (run: () => void) => chance() && run(),
    box: {},
    see: (read: number, value: unknown) => {
      found.push([read, Number(value)]);
      fail();
      return value;
    },
  };
  try {
    new Function(...Object.keys(world), `${text} f(undefined, ...(chance() ? [1] : []));`)(...Object.values(world));
  } catch (error) {
    if (error !== 0 && (error as Error).message !== "wanted") throw error;
  }
  return found;
}

/**
 * A program whose `test()` runs `count` such functions. Each second store gives an object of its own class instead of its
 * number, and some reads use the object.
 */
export function randomProgram(seed: number, count: number): string {
  const pick = seeded(seed);
  const functions = Array.from({ length: count }, (_, index) => {
    const text = randomFunction(pick, (["parameter", "var", "let"] as const)[pick(3)]!, pick(4) === 0);
    return text
      .replace("function f(", `function f${index}(`)
      .replace(/(?<=r (?:&&=|\|\|=|\?\?=|=) |\[r\] = \[|numbers\()\d+/g, (store) =>
        Number(store) % 2 === 0 ? `new ${"PQ"[pick(2)]}(${store})` : store,
      )
      .replace(/see\((\d+), r\)/g, (read, id) =>
        pick(2) === 0 ? `(r instanceof P ? see(${id}, r.n) : ${read})` : read,
      );
  });
  return `
function P(n) { this.n = n; }
function Q(n) { this.n = n; this.next = null; }
P.prototype.valueOf = function () { return this.n; };
var state = 1, left = 0, log = "", box = {};
function pick(count) { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 4294967296) * count); }
function chance() { return --left > 0 && pick(2) === 0; }
function fail() { if (chance()) throw 1; }
function choice() { return pick(3); }
function maybe() { return chance() ? {} : undefined; }
function numbers(value) { return chance() ? [value, value] : chance() ? [value] : []; }
function call(run) { if (chance()) run(); }
function see(read, value) { log += read + (value instanceof P ? "P" + value.n : value instanceof Q ? "Q" + value.n : String(value)) + " "; fail(); return value; }
${functions.join("\n")}
var all = [${functions.map((_, index) => `f${index}`).join()}];
function test() {
  for (var turn = 0; turn < 6; turn++)
    for (var i = 0; i < all.length; i++) {
      left = 60;
      log += "\\n" + i + ": ";
      try { if (chance()) all[i](undefined, 1); else all[i](); } catch (error) { log += error === 0 || error === 1 ? "thrown" : error.name; }
    }
  return log;
}`;
}
