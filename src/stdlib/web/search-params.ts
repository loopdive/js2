// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9351) `URLSearchParams` (URL Standard §6.2). */
import { escapeForm, unescapeForm } from "./percent-encoding.js";
import { argumentCount, isObject, pairsOf, text } from "./values.js";

type Pair = [string, string];

export const serializeForm = (pairs: readonly Pair[]): string =>
  pairs.map(([name, value]) => `${escapeForm(name)}=${escapeForm(value)}`).join("&");

export function parseForm(input: string): Pair[] {
  const pairs: Pair[] = [];
  for (const part of input.split("&")) {
    if (part === "") continue;
    const equals = part.indexOf("=");
    const name = equals < 0 ? part : part.slice(0, equals);
    pairs.push([unescapeForm(name), equals < 0 ? "" : unescapeForm(part.slice(equals + 1))]);
  }
  return pairs;
}

/** Sets what a change of the parameters of a URL does to it. */
export let onChange: (params: URLSearchParams, listener: (pairs: readonly Pair[]) => void) => void;
/** Replaces the parameters of a URL whose query changed. */
export let replacePairs: (params: URLSearchParams, query: string) => void;

class URLSearchParams {
  #pairs: Pair[] = [];
  #changed: ((pairs: readonly Pair[]) => void) | undefined;

  static {
    onChange = (params, listener) => {
      params.#changed = listener;
    };
    replacePairs = (params, query) => {
      params.#pairs = parseForm(query);
    };
  }

  constructor(init: unknown = undefined) {
    if (isObject(init))
      this.#pairs = pairsOf(init, "Each query pair must be an iterable [name, value] tuple").map(
        ([name, value]): Pair => [text(name), text(value)],
      );
    else if (init !== undefined) this.#pairs = parseForm(text(init).replace(/^\?/, ""));
  }

  get size(): number {
    return this.#pairs.length;
  }

  append(name: string, value: string): void {
    argumentCount(arguments, 2, 'The "name" and "value" arguments must be specified');
    this.#pairs.push([text(name), text(value)]);
    this.#changed?.(this.#pairs);
  }

  delete(name: string, value: string | undefined = undefined): void {
    argumentCount(arguments, 1, 'The "name" argument must be specified');
    const key = text(name);
    const only = value === undefined ? undefined : text(value);
    this.#pairs = this.#pairs.filter((pair) => pair[0] !== key || (only !== undefined && pair[1] !== only));
    this.#changed?.(this.#pairs);
  }

  get(name: string): string | null {
    argumentCount(arguments, 1, 'The "name" argument must be specified');
    const key = text(name);
    const pair = this.#pairs.find((candidate) => candidate[0] === key);
    return pair === undefined ? null : pair[1];
  }

  getAll(name: string): string[] {
    argumentCount(arguments, 1, 'The "name" argument must be specified');
    const key = text(name);
    return this.#pairs.filter((pair) => pair[0] === key).map((pair) => pair[1]);
  }

  has(name: string, value: string | undefined = undefined): boolean {
    argumentCount(arguments, 1, 'The "name" argument must be specified');
    const key = text(name);
    const only = value === undefined ? undefined : text(value);
    return this.#pairs.some((pair) => pair[0] === key && (only === undefined || pair[1] === only));
  }

  set(name: string, value: string): void {
    argumentCount(arguments, 2, 'The "name" and "value" arguments must be specified');
    const key = text(name);
    const first = this.#pairs.find((pair) => pair[0] === key);
    if (first === undefined) this.#pairs.push([key, text(value)]);
    else {
      first[1] = text(value);
      this.#pairs = this.#pairs.filter((pair) => pair === first || pair[0] !== key);
    }
    this.#changed?.(this.#pairs);
  }

  sort(): void {
    this.#pairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    this.#changed?.(this.#pairs);
  }

  forEach(callback: (value: string, name: string, params: URLSearchParams) => void, receiver?: unknown): void {
    if (typeof callback !== "function") throw new TypeError('The "callback" argument must be of type function.');
    for (let index = 0; index < this.#pairs.length; index++) {
      const [name, value] = this.#pairs[index]!;
      Reflect.apply(callback, receiver, [value, name, this]);
    }
  }

  *entries(): Generator<Pair> {
    for (let index = 0; index < this.#pairs.length; index++) yield [...this.#pairs[index]!];
  }

  *keys(): Generator<string> {
    for (let index = 0; index < this.#pairs.length; index++) yield this.#pairs[index]![0];
  }

  *values(): Generator<string> {
    for (let index = 0; index < this.#pairs.length; index++) yield this.#pairs[index]![1];
  }

  toString(): string {
    return serializeForm(this.#pairs);
  }
}

export { URLSearchParams };
