// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9315) The options of `lockdown`, under the names and defaults of Endo's package `ses`. */
import { contains, ownKeys, stringify, toText } from "./realm.js";

interface Choice {
  /** What js2 does, the default first. */
  readonly values: readonly string[];
  /** What `ses` knows beside that. */
  readonly refused?: readonly string[];
}

/** Several describe what js2 does not have, such as stack frames or node's domains: there every value means the same. */
const CHOICES: Readonly<Record<string, Choice>> = {
  regExpTaming: { values: ["safe", "unsafe"] },
  localeTaming: { values: ["safe", "unsafe"] },
  consoleTaming: { values: ["safe", "unsafe"] },
  errorTaming: { values: ["safe", "unsafe", "unsafe-debug"] },
  errorTrapping: { values: ["platform", "none"], refused: ["report", "abort", "exit"] },
  unhandledRejectionTrapping: { values: ["report", "none"] },
  overrideTaming: { values: ["moderate", "min", "severe"] },
  stackFiltering: { values: ["concise", "omit-frames", "shorten-paths", "verbose"] },
  domainTaming: { values: ["safe", "unsafe"] },
  evalTaming: { values: ["safe-eval", "unsafe-eval", "no-eval"] },
  reporting: { values: ["platform", "console", "none"] },
  legacyRegeneratorRuntimeTaming: { values: ["safe"], refused: ["unsafe-ignore"] },
  __hardenTaming__: { values: ["safe"], refused: ["unsafe"] },
  urlBlobTaming: { values: ["retain", "remove"] },
};
/** Without a meaning in `ses` too, or only for its own reports. */
const IGNORED = ["dateTaming", "mathTaming", "overrideDebug"];

const OPTION_NAMES = Object.keys(CHOICES);

export type Options = Readonly<Record<string, string>>;

export function readOptions(given: Readonly<Record<string, unknown>>): Options {
  const keys = ownKeys(given);
  for (let index = 0; index < keys.length; index++) {
    const name = keys[index]!;
    if (!contains(OPTION_NAMES, name) && !contains(IGNORED, name))
      throw new Error(`lockdown(): non supported option ${stringify([toText(name)])}`);
  }
  const options: Record<string, string> = {};
  for (let index = 0; index < OPTION_NAMES.length; index++) {
    const name = OPTION_NAMES[index]!;
    const { values, refused = [] } = CHOICES[name]!;
    const value = given[name] === undefined ? values[0]! : given[name];
    if (contains(refused, value)) throw new Error(`lockdown(): js2 does not support ${name} ${stringify(value)}`);
    if (!contains(values, value)) throw new Error(`lockdown(): ${stringify(value)} is no value of ${name}`);
    options[name] = value as string;
  }
  return options;
}
