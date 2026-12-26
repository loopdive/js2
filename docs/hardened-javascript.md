# `lockdown` and `harden`

js2 has two functions of [Hardened JavaScript](https://hardenedjs.org), under the names and options of Endo's npm
package [`ses`](https://github.com/endojs/endo/tree/master/packages/ses):

- `lockdown()` freezes the built-ins (`Array.prototype`, `Object.prototype`, `Math` and all others) when the program
  calls it. Before that, a program can still install its polyfills.
- `harden(value)` freezes a value, all that its properties lead to, and its prototypes, and returns it.

```js
import "ses";

lockdown();

export const api = harden({
  limits: { items: 10 },
  list() {
    return ["a", "b"];
  },
});
```

```bash
js2wasm main.js --ir
```

You need `--ir` (from JavaScript: `{ ir: true }`). Both memory models have the functions, WasmGC and `--target linear`.
js2 brings them itself: the npm package does not have to be installed, and one that is installed is not read. A program
without the import gets nothing of this.

We compared about 130 small cases with `ses` 2.4.1 in Node. Nobody outside the project has reviewed this: use it to keep
modules from changing each other's objects by mistake, not as the only barrier against hostile code.

## What js2 does not have

Each of these gives an error that says so, when the program is compiled or when it reaches the call.

- `Compartment`, `assert`, `repairIntrinsics` and `hardenIntrinsics`, and the other modules of the package, such as
  `ses/compartment`. Only `ses` and `ses/lockdown` can be imported.
- `eval` and `Function` after a `lockdown()` with the default options. A program that uses one of them has to call
  `lockdown({ evalTaming: "unsafe-eval" })`.
- The values `"report"`, `"abort"` and `"exit"` of `errorTrapping`, `"unsafe-ignore"` of
  `legacyRegeneratorRuntimeTaming` and `"unsafe"` of `__hardenTaming__`.
- `import("ses")` and `require("ses")`, also where `require` is a function of the program: write the statement `import "ses"`. Spell the names of the functions, too:
  `globalThis["lock" + "down"]` is `undefined`.
- `lockdown` together with the option `--freeze-built-ins`, which freezes everything earlier.

An option that `ses` does not know, or an unknown value of one, is an error too.

`lockdown()` throws, as in `ses`, where the program has changed the built-ins in a way that it cannot repair: another
prototype, a method replaced by something that is no function, an addition that cannot be deleted.

On linear memory, a large program that uses nearly all built-ins can fail to compile ("param count … exceeds internal
limit"). That is a limit of this memory model, with and without `lockdown`.

## What is different

- **More programs keep working.** With `o.toString = f` or `o.constructor = C` an object gets a property of its own,
  although the built-in it inherits from is frozen. `ses` allows this for a chosen list of names, which `overrideTaming`
  changes. Here it works for every name and the option has no effect. Objects that you harden yourself behave as in
  `ses`: such an assignment fails on every object below them.
- **Less is removed.** `lockdown` takes away what the program added to the built-ins, `RegExp.prototype.compile` and
  `RegExp.$1` with its relatives. `ses` also removes built-ins that are too new for its list, and what a program added to
  its own replacement of a built-in. Here that stays, frozen.
- `Date.prototype.constructor` and `RegExp.prototype.constructor` stay `Date` and `RegExp`. `ses` puts a `Date` without
  the current time in this place, for code in other compartments.
- `Object[Symbol.for("harden")]` is not set. Endo's package `@endo/harden` finds the global `harden` instead.
- `error.stack` stays the error's name and message, which is all that js2 ever puts there. `ses` makes it empty.
- The list of removed properties, on the error output, has other words. `reporting: "none"` turns it off.
- `consoleTaming`, `stackFiltering`, `domainTaming`, `urlBlobTaming` and `unhandledRejectionTrapping` are accepted
  without an effect, since js2 has nothing that they could change. A rejected promise that nobody handles is not reported.
- After a `lockdown()` that has thrown because of a changed built-in, the program can repair it and call `lockdown()`
  again. In `ses` it cannot. The console counts as a built-in here.
- Environment variables such as `LOCKDOWN_ERROR_TAMING` are not read.
- Messages of errors differ in their words, not in their classes.

As in `ses`, the global object itself stays open: a program can add globals and set `globalThis.Map` to something else. The contents of a hardened `Map`, `Set` or
typed array can still change. `harden(globalThis)` is not supported.
