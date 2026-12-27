# Code from texts that only run time knows

js2 compiles JavaScript ahead of time, and that includes the texts of `eval` and `Function` it can work out. A text that
nobody knows before the program runs (`eval(userInput)`) needs something that runs JavaScript from its source. For that js2
puts [QuickJS](https://github.com/quickjs-ng/quickjs) into the module. It does so on demand: a program without such a call
contains nothing of it. `--no-quickjs` leaves it out in any case, and such a call then throws an `EvalError`.

```js
export function calculate(formula, x) {
  return new Function("x", `return ${formula}`)(x);
}
```

## What the code sees

- **Global variables and objects** are the program's, for reading and writing. A `var` or a function of the text is there
  for the program afterwards.
- **Local variables**, by a direct `eval`: it reads and writes those of the function around it, also later from a function
  that it made. `const`s stay constant. `Function` and an indirect `eval` see global variables only, as the language wants.
- **Objects** are the same on both sides, not copies. A property that one side sets the other one sees, `===` holds,
  methods, getters, proxies and callbacks work both ways, a class of the text can extend one of the program, and errors
  and promises pass through.
- **Built-ins** such as `Math` and `JSON` are QuickJS's own. An object is an instance of its class on both sides: a `Map`
  of the program is an `instanceof Map` in a text.

## Limits

- A variable that a direct `eval` declares in a function with `var` is gone after the call. In JavaScript the function
  could go on to use it. In strict code, so in every module, it is gone there too.
- Of the globals that js2 adds to the language (`setTimeout`, `URL`, `TextDecoder` and the like) a text finds those that
  the program itself names. `console` is always there, `Atomics` never.
- What a program changes in the built-ins (`Array.prototype.last = …`, `Date = FakeDate`) does not reach the arrays and
  dates that a text makes. `--freeze-built-ins` does not freeze those of QuickJS.
- The program holds the objects that it got from a text until it ends. In the other direction they are freed.
- `import()` and `import` in a text do not work.
- Code from a text is interpreted, about as fast as in QuickJS elsewhere, and each step from one side to the other takes
  some microseconds. Do large loops on one side.

It is no sandbox: the code can do what the program can do.

## How it works

`eval(text)` becomes a call of a library in js2's own JavaScript (`src/stdlib/run-time-code/`), half of which is compiled
into the program and half of which runs in QuickJS. Each side has a proxy for every object of the other one that it got.
The finished module gets the code, the memory and the table of QuickJS (`src/compiler/joined-engine.ts`). How QuickJS is
compiled: `scripts/quickjs/README.md`.
