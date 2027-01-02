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
  for the program afterwards. In a script that includes its `let`s, `const`s and classes.
- **Local variables**, by a direct `eval`: it reads and writes those of the function around it, also later from a function
  that it made. `const`s stay constant. `Function` and an indirect `eval` see global variables only, as the language wants.
- **Objects** are the same on both sides, not copies. A property that one side sets the other one sees, `===` holds,
  methods, getters, proxies and callbacks work both ways, a class of the text can extend one of the program, and errors
  and promises pass through.
- **Built-ins** such as `Math` and `JSON` are QuickJS's own. An object is an instance of its class on both sides: a `Map`
  of the program is an `instanceof Map` in a text.

## Limits

What a direct `eval` finds around it:

- A variable or function that its text declares in a function is gone after the call. In JavaScript the function could go
  on to use it. In strict code, so in every module, it is gone there too.
- `super`, private names (`this.#name`) and `new.target` do not work in the text, and it does not see the object of a
  `with` statement around the call.
- In strict code a text gets a copy of `arguments`.

What any text finds of a script:

- Its `let`s, `const`s and classes are there as members of `globalThis` too. One with the name of a built-in
  (`let Map = …`) is not there: the text finds the built-in.
- A text cannot declare a function with the name of a function or `var` of the script. That throws a `TypeError`.
- `Object.getOwnPropertyDescriptor(globalThis, …)` says of each global of the program that it is configurable.

Objects:

- A constructor of a built-in class does not see the inside of an object from the other side. `new Date(date)` goes by the
  date's text and loses the milliseconds, `new Uint8Array(buffer)` is empty and `new DataView(buffer)` throws. Their
  methods work: write `new Date(date.getTime())`, or make the view on the side of the buffer.
  `Object.prototype.toString.call(date)` answers `[object Object]`.
- What the program adds to a built-in prototype (`Array.prototype.last = …`) is there for the objects of a text too, when
  the program reads it and when the next text runs. Only the next text brings it to a function from an earlier text, and
  where it hides another built-in (`Map.prototype.toString = …` hides the one of `Object.prototype`).
  Each side keeps its own of everything else: a built-in method or value that the program replaces
  (`Array.prototype.sort = …`, `Date = FakeDate`), additions to `Object`, `Array` and the other functions themselves, to
  `%TypedArray%.prototype`, another prototype of a prototype, and what a text changes in its built-ins.
  `--freeze-built-ins` does not freeze the built-ins of QuickJS.
- The program holds the objects that it got from a text until it ends. In the other direction they are freed.

Everything else:

- Of the globals that js2 adds to the language (`setTimeout`, `URL`, `TextDecoder` and the like) a text finds those that
  the program itself names. `console` is always there, `Atomics` never.
- `Function` brings QuickJS where the program calls it, extends it or stores it in a variable that it does more with than
  compare (`value instanceof AsyncFunction`) or ask for its type. As a member of a list or a
  record (`{ type: Function }`), as an argument, and as the `constructor` of some function in a variable it does not: a
  call of that with a text throws an error.
- `import()` and `import` in a text do not work.
- Calls that go back and forth between a function of the program and one of a text can nest some 50 times. Then they throw
  a `RangeError`.
- Code from a text is interpreted, and each step from one side to the other takes up to 0.1 ms. Do large loops on one
  side.
- A program with QuickJS asks its host for the time (the import `env.__date_now`), as every program with `Date` does.

It is no sandbox: the code can do what the program can do.

## How it works

`eval(text)` becomes a call of a library in js2's own JavaScript (`src/stdlib/run-time-code/`), half of which is compiled
into the program and half of which runs in QuickJS. Each side has a proxy for every object of the other one that it got.
The finished module gets the code, the memory and the table of QuickJS (`src/compiler/joined-engine.ts`). How QuickJS is
compiled: `scripts/quickjs/README.md`.
