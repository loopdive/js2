# What each npm package can reach

js2 compiles the source of every npm package that a program uses, so it can read what that code asks for. It lists for
each package the network, files, environment, global variables and built-ins that its code reaches, and it can stop a
build when that list grows, for example after an update.

```bash
js2wasm main.js --reach                        # shows the list, builds nothing
js2wasm main.js --accept-reach js2-reach.json  # writes it to a file, to be kept with the source
js2wasm main.js --check-reach js2-reach.json   # builds, or stops where a package reaches more than the file says
```

```text
some-client 2.1.0
  network: fetch
  environment: process.env
  built-ins: changes Array.prototype.last
some-template 1.4.2
  unknown: runs a text as code (lib/compile.js:80 and 2 more)
some-padding 1.0.0: nothing outside itself
```

**A package with an `unknown` line can reach anything.** js2 says so where it cannot tell: `eval`, a module or a property
whose name is made at run time, a built-in object handed to other code, or a package too large to follow.

From JavaScript: `packageReach(entryFile, options)` gives the list, and `reachGrowth(accepted, now)` what is new in it.

## When the build stops

- A package reaches something that the file does not list for it, or has its first `unknown`.
- A new package reaches something.
- The code of a package has changed that has a line behind which anything can be: `unknown`, `code`, `other`, `document`, or a
  global name that js2 does not know. js2 cannot tell whether such a package reaches more than before, so every update of
  it has to be accepted again.

An update that reaches the same or less goes through, and so does a new package that reaches nothing. A list made
with `--guard-keys` counts only for builds with it. A newer js2 can find more in the same code.

## What the list says

| Kind | Examples |
| --- | --- |
| `network` | `fetch`, `WebSocket`, `node:http`, `navigator` |
| `files`, `storage` | `node:fs`; `localStorage`, `indexedDB` |
| `environment` | `process.env`, `process.argv`, `node:os` |
| `programs` | `node:child_process`, `Worker`, `process.exit` |
| `code` | `eval`, `WebAssembly`, `node:module`: ways to run code that is not in the package |
| `web page`, `input and output` | `document`; `console` |
| `globals` | a global name that js2 does not know, or one that the package sets |
| `built-ins` | a change of an object that all code shares, such as `Array.prototype` |
| `packages` | another package that it loads, which has its own entry |

- Names count wherever the text has them, also in code that never runs. Values are followed: `const g = globalThis; g.fetch()`
  is listed as `fetch`.
- Each package is judged by itself, as if any code could call it with anything. So an update of one package never changes the
  entry of another.
- What only computes is not listed: `Math`, timers, `URL`, `node:path`, `crypto`.
- Only files that are part of the program count. A second version of a package in another package's folder is listed as
  `a/node_modules/b`. Several versions under one name share an entry.
- Of a Python file, the list has the modules that it imports and the built-in functions that lead outside, such as `open`
  and `eval`. js2 does not compile most of these yet. `unknown` stands where the code reads what Python keeps in names
  like `__globals__`.
- A TypeScript file is judged by the JavaScript it becomes: `declare const fetch` hides nothing. For such a file, `unknown` names
  the file without a line.

With `--guard-keys`, a key made at run time cannot lead to a built-in, so fewer packages have an `unknown`.

## What it does not cover

The list is strong evidence for honest code: it shows what an update brings in. It is not a proof against code that
was written to deceive it, and nothing holds a package to its list while the program runs. What the finished program
as a whole can ask its host for is the imports of its module.

- **Install scripts.** npm runs them before js2 sees anything. Use `npm install --ignore-scripts`.
- **What other code hands to a package.** `log(fetch)` lets `log` use the network. `fetch` is in the entry of the package that
  names it, or in your own code, and not in that of `log`.
- **More of the same.** A package that lists `network: fetch` may send other data to another server after an update.
- **A sloppy function that is called without an object.** Its `this` is the global object. js2 lists the names of the host that it
  uses there, such as `this.fetch`, but takes other names, also `this.top` and `this.open`, for properties of the object
  that the author meant.
- **A text for a timer.** In a web page, `setTimeout(text)` runs the text. js2 does not list that where the text comes from
  outside the package.
- **Your own code**, which includes linked packages of a workspace outside `node_modules`.
- **Another build.** Other options, such as `--target` or `--define`, can choose other files of a package. Check with the
  options that you build with.
- Endless loops, memory, and the time and random numbers that a package reads.
