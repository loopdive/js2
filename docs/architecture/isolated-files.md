# Isolated files

`compileIsolated` (`src/isolate/`) compiles a program to one Wasm module in which every **box** has its own memory, table,
globals, exception tag and JavaScript built-ins. A box is one file, or with `boxOf: packageOf` one npm package, with the
app as a box of its own. What a box imports from another becomes a call through a small channel. This page says what that
protects, what it relies on and what it leaves open. No outside audit has been done.

One box per package costs less and works for more code: its files share functions, classes and regular expressions, which
cannot cross between boxes, and may import each other. One box per file also separates the files of a package.

## What is promised

Code inside the module cannot break out: not from one box into another, and not from the module to the host. The code can
be hostile, down to the bytes of its box.

The JavaScript host around the module is outside this promise. It creates the instance, sees every value that goes in or
comes out, and could replace the module, so nothing inside can protect itself from it. After an export has thrown anything, the host must not use that instance any
more: the channel may hold a message that was never meant for the host.

## How it is built

1. Each box is compiled **alone** by the Prepared path (Linear backend). For what it imports it sees stand-ins.
2. The optimizer runs on each compiled box **alone**.
3. The linker joins them. Every index is decoded and mapped, so a box's code keeps naming its own memory.
4. `checkContainment` reads the **finished bytes**. Nothing changes them afterwards. V8 may still inline calls between
   the files while it runs the module, which is why no build step has to do it.

## What the check proves

An index in Wasm is a constant in the code, not a value that a program computes. So one pass over the code is enough:

- Every type, function, table, memory, global, tag, element segment and data segment belongs to exactly one box, to the
  channel or to the bridge. The only addition is a start function that does nothing but call the start function of each box.
- A box's functions, globals, tables and data name only what belongs to the same box. The exceptions are the four
  functions of the channel (`begin`, `put`, `end`, `take`) and, for each import in its source, one function of the bridge.
  Those are looked up in the module that owns them, not where the compiled code says that its import leads.
- Only numbers cross. No function that crosses takes or returns a reference.
- The module has no import. There is no network, file system, clock or environment to reach.
- The host sees functions of the box with the entry file only, and no memory.

An instruction, a section or a type the decoder does not know stops the build.

The **bridge** (`src/isolate/bridge.ts`) has a function for each call between boxes. It turns an exception that leaves a
box into a trap, which no Wasm code can catch. Without it, an exception could stop the box in the middle halfway through
its work while the box behind it goes on.

## What a box can still do

- **See what it is handed.** A tampered `isLuhnNumber` sees the card number that it is asked to check.
- **Lie.** It can return a wrong result, and its result can carry what it was handed. [Contracts](#contracts) bound that.
- **Call what it imports**, with any arguments. A package may import any file of another package by its name, as in
  Node, internal ones too; `package.json` is not read. It cannot import a file of the app: a relative path that leaves
  the package is refused.
- **Stop or starve the program:** an endless loop, memory until the engine refuses, a trap that ends the whole call.
  After that the host has to throw the instance away.
- **Measure time**, if the host gives it a clock, and use what shared caches of the processor reveal.

## What has to be right

| Trusted | Why |
|---|---|
| The WebAssembly engine | It enforces memory bounds and types |
| `src/link/` | It reports which index range belongs to which box, and it does the check |
| `src/isolate/channel.ts`, `bridge.ts` | The channel is the only shared state, the bridge the only way to call |
| The host | It decides which imports to give (today none) and instantiates the checked bytes |

The compiler and the optimizer do **not** have to be right to keep a box out of another's memory: they run on one box at a
time, before the check. A bug in them can break the box it happens in. The same holds for the codec
(`src/isolate/membrane.ts`), which is compiled into each box: it protects its own box from strange input and from others
that would write into its messages.

## Channel

The channel holds one message, a list of numbers in its own memory. `begin` starts it, `put` appends, `end` completes it,
`take` reads the next number of a complete message. Every other order stops the program: a message cannot be begun while
another is open or has not been read to its end. So no box can add to, replace or read what others exchange, whatever its
code does.

Reading a value can run code: a getter of an object that is passed may call another box, which uses the same channel. So
a box builds its message in its own memory first, and takes a whole message before it looks at it. If the box has
replaced built-ins that this code uses with functions that call other boxes, the channel stops the program.

Values are copied: numbers, strings, booleans, `null`, `undefined`, `Uint8Array` (if a file of the program names it),
arrays and plain objects. Functions, class instances and regular expressions throw a `TypeError`. A proxy or an object
with getters is read once and arrives as a plain object. A property named `__proto__` is refused. An error arrives with its
name and message. A function with any number of parameters takes at most eight arguments from another box, more throw.

So a program differs from ordinary JavaScript where boxes share an object and change it, or pass callbacks. Boxes that
import each other in a circle are refused, because one could be entered again in the middle of a call.

## Boxes in one memory

`keepObjectsApart` (`src/isolate/merged/`, #9655) is for a program that is compiled as a whole, where a call to a package
costs nothing and objects are shared. It works on the sources, before they are compiled with `freezeBuiltIns` and
`guardKeys`, and sees to it that no box changes an object that another box made:

| What the program shows | What happens |
|---|---|
| No box changes an object of another | The object is shared |
| A box changes it, and the one that made it has passed or returned it as the last thing it does with it | The object belongs to the other box from then on |
| A box changes it, and the one that made it uses it again | The other box gets a copy at the call. With `refusesCopies` this is an error |
| A copy is not possible: a function, an instance of a class, a Map, or an object that comes on another way than an argument or a result | An error, with file and line |

An example, where `describe` of the package sets `order.price`: the app reads the price afterwards, so
`describe(order)` becomes `describe(copy(order))`.

The proof comes from the object-flow analysis with `BoxAudit` (`src/ir/analysis/object-flow/box-audit.ts`). An object
belongs to the box that makes it and to the boxes of its classes: where a class of the app extends one of the package,
the package may change its instances. The memory behind an `ArrayBuffer`, a typed array or a `DataView` belongs to its
maker only, whatever its class, and reading `buffer` or making a view of a buffer counts as a change of it. A value
without known objects belongs to every box whose code had it, and to all boxes where the analysis does not follow where it comes from. A
function of the language counts as changing what it gets, unless a list says that it does not. So does storing an object of
another box in a value that is not known, such as the result of `JSON.parse`. So what the analysis does
not know leads to a copy or an error. After the copies are in, the analysis runs again: what is still changed by another
box is an error.

What it does not protect against: a mistake in the analysis, in the rule for handing over (`handover.ts`), in the list of
harmless functions, or in the compiler. Boxes with a memory each do not depend on any of these.

Limits:

- **A copy changes what a program does that means to be changed.** Where a package fills or sorts a list of the app in
  place, or lends the app's callback an object to change, the change stays in the copy and the app does not see it. The
  result lists all copies; with `refusesCopies` each is an error instead.
- A copy holds plain data: numbers, strings, booleans, bigints, arrays, plain objects and typed arrays. A function, an
  instance of a class or a Map is an error at compile time where the program shows it, and otherwise a `TypeError` when
  the copy is made. So are an object without a prototype, one with properties under symbols, and an array with holes or
  with properties besides its elements. A copy is another object: `===` and the keys of a WeakMap tell them apart.
- An error where a box takes values from an iterator of another box, matches with its regular expression (which keeps
  `lastIndex`), or makes a view of a buffer that the other box has handed over by itself.
- An anonymous default export gets the name `js2$default`, which its property `name` shows.
- An error where the analysis does not follow a value that a box changes: through a proxy, a reviver or replacer of JSON,
  a function reached through a namespace (`import * as name`), or a function of the other box that is called by
  one of the language, as in `list.forEach(describe)`. A namespace cannot go to another box.
- The box that made an object may still change it, and those that read it see that.
- A name on the global object is not an object of a box: where two boxes give `globalThis.n` a number, each changes that
  of the other. An object there is guarded like any other.
- At most 24 boxes.

## Contracts

Walls do not help against a wrong answer. `withContracts` (`src/isolate/contracts/`, #9671) lets the app state what it
accepts from a package. The contract is a declaration file, the form in which a package describes its types anyway, so
both sides can compile against it. What types cannot say stands behind `@ensures`, over `result`, the parameters and what
the contract imports:

```ts
import { count } from "./payments.js";
/** @ensures result >= 0 && result <= count() * 1000 */
export function total(): number;
```

The app's imports of the package then lead to a generated module, which calls the package and checks what comes back. It is
source of the app's box, so contracts work with `compileIsolated` and with `keepObjectsApart`; run `withContracts` first
and pass its `files` and `boxOf` on. What breaks the contract becomes a `TypeError` in the app that names the function and the place in its result.

- A list or an object is **built anew** with the properties that the type names, and each is read once. So the package can
  change neither what was checked nor what the app got.
- A condition holds only if it is `true`. It may test, but not assign. It cannot use another function of a package that has a
  contract.
- What cannot be checked is an error: a name that the app imports and the contract does not mention, `import()` in a file of
  the app, another file of the same package without a contract, an `@ensures` that belongs to no function, and a contract
  that no file is bound by, for example because the app and the package share a box. With `import * as name`, a function
  that the contract does not mention is missing when the program runs.
- A contract can name numbers, strings, booleans, bigints, `null`, `undefined`, literals, lists, objects, and unions with at
  most one list and one object. Other types, functions among them, are an error with file and line.

What a contract does not do:

- **It bounds a lie and does not find the truth.** A total that is one too high passes the condition above.
- It passes on the arguments that it names, and no others. It does not check them, nor what the package passes to a callback of the app.
- An error that the package throws goes to the app as it is.
- It binds the files on the contract's side of `node_modules`. Another package that uses the same package has none, and what
  the app gets through it is not checked.
- A package that never answers breaks no contract.
