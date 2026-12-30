// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

type Serialized<T> = {
  [K in keyof T]: T[K] extends (...args: infer Args) => infer R
    ? (...args: Args) => Promise<Awaited<R>>
    : K extends "objects"
      ? Serialized<T[K]>
      : T[K];
};

/**
 * Bind once per jco instance. While JSPI suspends a call, the component still owns
 * its scratch arena and current task. Even a synchronous export must wait its turn.
 * Independent instances can run concurrently.
 */
export function bindComponentJspi<T extends object>(instance: T): Serialized<T> {
  let tail = Promise.resolve();
  function bind(exports: object): object {
    const entries = Object.entries(exports).map(([name, value]) => {
      if (name === "objects" && value && typeof value === "object") return [name, bind(value)];
      // Resource constructors belong to the instance. Only queue WIT functions.
      if (typeof value !== "function" || /^[A-Z]/.test(name)) return [name, value];
      return [
        name,
        (...args: unknown[]) => {
          const call = tail.then(() => Reflect.apply(value, exports, args));
          tail = call.then(
            () => undefined,
            () => undefined,
          );
          return call;
        },
      ];
    });
    return Object.fromEntries(entries);
  }
  return bind(instance) as Serialized<T>;
}
