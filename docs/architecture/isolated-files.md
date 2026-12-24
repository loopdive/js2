# Isolated files

`compileIsolated` (`src/isolate/`) compiles a program to one Wasm module in which every file, each file of an npm package
included, has its own memory, table, globals, exception tag and JavaScript built-ins. What a file imports from another
becomes a call through a small channel. This page says what that protects, what it relies on and what it leaves open.

## How it is built

1. Each file is compiled **alone** by the Prepared path (Linear backend). For the files it imports it sees stand-ins.
2. The optimizer runs on each compiled file **alone**.
3. The linker joins them. Every index is decoded and mapped, so a file's code keeps naming its own memory.
4. `checkContainment` reads the **finished bytes**. Nothing changes them afterwards. V8 may still inline calls between
   the files while it runs the module, which is why no build step has to do it.

## What the check proves

An index in Wasm is a constant in the code, not a value that a program computes. So one pass over the code is enough:

- A file's functions, globals, tables and data name only what belongs to the same file. The exceptions are the three
  functions of the channel (`begin`, `put`, `take`) and the functions of the files it imports in its source.
- Only numbers cross. No function that crosses takes or returns a reference.
- The module has no import. There is no network, file system, clock or environment to reach.
- The host sees functions of the entry file only, and no memory.

An instruction, a section or a type the decoder does not know stops the build.

## What a file can still do

- **See what it is handed.** A tampered `isLuhnNumber` sees the card number that it is asked to check.
- **Lie.** It can return a wrong result, and its result can carry what it was handed.
- **Call the files it imports**, with any arguments.
- **Stop or starve the program:** an endless loop, memory until the engine refuses, a trap that ends the whole call.
  After a trap the instance should be thrown away.
- **Measure time**, if the host gives it a clock, and use what shared caches of the processor reveal.

## What has to be right

| Trusted | Why |
|---|---|
| The WebAssembly engine | It enforces memory bounds and types |
| `src/link/` | It reports which index range belongs to which file, and it does the check |
| `src/isolate/channel.ts` | Three functions that are the only shared state |
| The host | It decides which imports to give (today none) and instantiates the checked bytes |

The compiler and the optimizer do **not** have to be right for isolation: they run on one file at a time, before the
check. A bug in them can break the file it happens in. The same holds for the codec (`src/isolate/membrane.ts`), which is
compiled into each file: it protects its own file from strange input, not the others from its file.

## Channel

The channel is a list of numbers in its own memory. `begin` empties it, `put` appends, `take` reads the next one. `take`
stops the program at the end of the list. A caller always calls `begin` first, so a file cannot read what others
exchanged before.

Values are copied: numbers, strings, booleans, `null`, `undefined`, `Uint8Array`, arrays and plain objects. Functions, class
instances, regular expressions and proxies throw a `TypeError`. A property named `__proto__` is refused. An error arrives
with its name and message.

So a program differs from ordinary JavaScript where files share an object and change it, or pass callbacks. Files that
import each other in a circle are refused, because one could be entered again in the middle of a call.
