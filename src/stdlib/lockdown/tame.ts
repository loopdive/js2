// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9315) What `lockdown` changes of the built-ins before it freezes them. */
import { BUILT_INS, contains, defineProperty, deleteProperty, getOwnPropertyDescriptor } from "./realm.js";
import { holdersOf, keysOf, toText } from "./realm.js";

/** The value of the property `key` that `object` has itself; undefined for an accessor. */
const ownValue = (object: object, key: PropertyKey): unknown => getOwnPropertyDescriptor(object, key)?.value;

/** How a message calls a built-in: `Array.prototype`, `Math`, `parseInt`. */
function nameOf({ object, keys }: (typeof BUILT_INS)[number]): string {
  if (typeof object === "function") return object.name;
  const maker = keys.includes("constructor") ? ownValue(object, "constructor") : undefined;
  if (typeof maker === "function") return `${maker.name}.prototype`;
  return String((keys.includes(Symbol.toStringTag) && ownValue(object, Symbol.toStringTag)) || "a built-in object");
}
const BUILT_IN_NAMES = BUILT_INS.map(nameOf);

/** Takes the properties away that the program has added. One that it has replaced stays, and is frozen like the rest. */
export function removeAdditions(report: (line: string) => void): void {
  for (let at = 0; at < BUILT_INS.length; at++) {
    const { object, keys } = BUILT_INS[at]!;
    const now = keysOf(object);
    for (let index = 0; index < now.length; index++) {
      const key = now[index]!;
      if (contains(keys, key)) continue;
      deleteProperty(object, key);
      report(`lockdown: removed ${BUILT_IN_NAMES[at]}.${toText(key)}, which is not a built-in`);
    }
  }
}

interface Change {
  readonly holder: object;
  readonly key: PropertyKey;
  /** Without one the property goes. */
  readonly value?: unknown;
}

function make(changes: readonly Change[]): void {
  for (let index = 0; index < changes.length; index++) {
    const { holder, key, value } = changes[index]!;
    if (value === undefined) deleteProperty(holder, key);
    else defineProperty(holder, key, { value });
  }
}

const { localeCompare, toString: numberToString } = {
  localeCompare(this: unknown, that: unknown): number {
    if (this === null || this === undefined)
      throw new TypeError('Cannot localeCompare with null or undefined "this" value');
    const own = `${this}`;
    const other = `${that}`;
    return own < other ? -1 : own > other ? 1 : 0;
  },
  toString(this: unknown): string {
    return `${this}`;
  },
};

/**
 * The methods that depend on the locale become those that do not. Their names are spelled out: the compiler leaves a
 * method out that no code names.
 */
const LOCALE_METHODS: readonly Change[] = [
  ...(
    [
      ["toLocaleString", "toString"],
      ["toLocaleDateString", "toDateString"],
      ["toLocaleTimeString", "toTimeString"],
      ["toLocaleLowerCase", "toLowerCase"],
      ["toLocaleUpperCase", "toUpperCase"],
    ] as const
  ).flatMap((names) =>
    holdersOf(names[0]).map((holder) => ({ holder, key: names[0], value: ownValue(holder, names[1]) })),
  ),
  ...holdersOf("localeCompare").map((holder) => ({ holder, key: "localeCompare", value: localeCompare })),
  // Without the radix that `toString` of a number takes.
  ...holdersOf("toPrecision").map((holder) => ({ holder, key: "toLocaleString", value: numberToString })),
];
export const tameLocale = (): void => make(LOCALE_METHODS);

/** `compile` would change a frozen regular expression, and `RegExp.$1` tells what other code has matched. */
const REGEXP_LEFTOVERS: readonly Change[] = [
  ...holdersOf("compile").map((holder) => ({ holder, key: "compile" })),
  ...BUILT_INS.filter(({ keys }) => keys.includes("lastMatch")).flatMap(({ object: holder, keys }) =>
    keys
      .filter((key) => /^(\$.|input|lastMatch|lastParen|leftContext|rightContext)$/.test(toText(key)))
      .map((key) => ({ holder, key })),
  ),
];
export const tameRegExp = (): void => make(REGEXP_LEFTOVERS);

/** `(() => {}).constructor("code")` makes no function any more. */
const FUNCTION_CONSTRUCTORS: readonly Change[] = holdersOf("constructor").flatMap((holder) => {
  const maker = ownValue(holder, "constructor");
  if (typeof maker !== "function") return [];
  if (!["Function", "GeneratorFunction", "AsyncFunction", "AsyncGeneratorFunction"].includes(maker.name)) return [];
  // biome-ignore lint/complexity/useArrowFunction: `new` of it has to reach this error too.
  const inert = function (): never {
    throw new TypeError("Function.prototype.constructor is not a valid constructor.");
  };
  defineProperty(inert, "name", { value: maker.name });
  defineProperty(inert, "prototype", { value: holder, writable: false });
  return [{ holder, key: "constructor", value: inert }];
});
export const tameFunctionConstructors = (): void => make(FUNCTION_CONSTRUCTORS);
