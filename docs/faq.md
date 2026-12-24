# FAQ

## Why is a language superset or subset insufficient?

**js2** is in the direct ahead-of-time compilation category. It compiles
JavaScript and TypeScript source to WebAssembly GC without embedding a
JavaScript interpreter or a full JavaScript engine in the output module.

- **Bundled interpreters** package a JavaScript interpreter into the Wasm module
  and run the user's program inside it. That can provide broad compatibility,
  but each deployed module pays the interpreter/runtime cost.
- **Bundled engines** inherit mature JavaScript engine semantics, but also
  inherit the size, startup, integration, sandboxing, and runtime code-generation
  tradeoffs of shipping an engine.
- **Subsets, supersets, and new languages** make compilation easier by changing
  the semantic contract: unsupported dynamic JavaScript is excluded, custom APIs
  are introduced, or the language is designed around Wasm from the start.
- **Direct AOT compilation to WasmGC** keeps JavaScript semantics as the target
  and uses WasmGC as the object and heap model where those semantics can be
  represented directly.

That is the `js2` direction: ECMAScript compatibility stays the north star.
TypeScript syntax is accepted as input, but TypeScript annotations are not
treated as proof that JavaScript runtime behavior has changed.

## What about the dynamic parts of JavaScript?

Yes. `js2` is still an active compiler effort, so compatibility is incomplete
today, but the project is driven by ECMAScript semantics and Test262
conformance rather than by defining a permanent JavaScript-like subset.

Some dynamic features require guards, boxed representations, host fallbacks, or
separately compiled units. The goal is to isolate those costs to the regions
that need them instead of forcing all code through a bundled runtime.

## Does js2 trust TypeScript types?

No. TypeScript annotations can help seed analysis, but they are not ground truth.
JavaScript semantics still win.

`js2` specializes only where whole-program analysis proves useful invariants.
At dynamic or untyped boundaries, the compiler inserts guards, normalizes
values, falls back to dynamic representations, or delegates to host imports when
needed.

The new compiler path (the IR) goes further: there a declared type is only a
hint. A program whose types are wrong at run time does what its JavaScript does,
with no error and no conversion. For example, `f("5" as any)` with
`function f(x: number) { return x + 1; }` answers `"51"`. What the compiler relies
on for speed is what it proves from the values. Only the functions the entry
module exports keep their types, because the host calls them by those.

On that path the option `trustTypes` (off by default) lets the compiler believe
the types of fields, methods and functions. Class-based programs get up to 45 %
smaller and sometimes a little faster; a program that mixes a trusted number with
untrusted ones can also grow. A value that came through `any`, an
assertion (`as`, `!`), an element read, an optional or a deleted field is not
trusted: its type stays a hint. If TypeScript reports an error in any file of the
program, or a comment such as `@ts-ignore` silences one, no field or method is
trusted.

What TypeScript accepts without any of these can still be wrong, and then the
program silently computes with another value than JavaScript would, for example
`NaN` instead of `undefined`. The known cases:

- a field is read before its constructor stores it, for example by a method that
  the base class calls from its own constructor, or by an earlier initializer
- a field or a method parameter holds an object of a wider type (`{}` for
  `{ x: number }`), or `{ x: 1, ...other }` takes another `x`
- a class only declares the field: `declare x: number`, or an interface of the
  same name
- a property that is added to a function is read before it is stored
- a method claims `this is …` about its object
- a method runs on an object that got it by a spread: `{ ...other }`

### The one opt-in exception: `type i32 = number`

Declaring `type i32 = number` and annotating a binding, parameter, field or
return type with `i32` asks for a Wasm `i32` slot instead of an `f64`. That
changes observable behaviour on purpose, and the rule is the same one `x | 0`
follows (ECMAScript ToInt32):

| value stored into an `i32` | result |
| --- | --- |
| `2 ** 31`, `4294967297` | wraps modulo 2^32: `-2147483648`, `1` |
| `1.9`, `-1.9` | truncates toward zero: `1`, `-1` |
| `NaN`, `Infinity`, `-Infinity` | `0` (so an `i32` division by zero is `0`) |
| `-0` | `+0` |

On the current default path, arithmetic between two `i32` operands stays in i32 and wraps on overflow. Plain
`number` bindings keep full IEEE-754 semantics.

The new compiler path (the IR) takes `i8`, `u8`, `i16`, `u16`, `i32`, `u32`,
`f32` and `f64` as aliases of `number`, and `i64` and `u64` as aliases of
`bigint`. There a value is converted when it is stored, and arithmetic stays
JavaScript's until then: `a * b` of two `i32` is a `number`, and `const c: i32 =
a * b` means `(a * b) | 0`. A program so means the same as with the conversions
written out, and can be tested that way in Node. A use that cannot be converted,
such as an optional parameter or a destructuring assignment into an `i32`, is a
compile error. A store that names no field is not converted: through a computed
key (`p[k] = v`), a value of type `any` or `Object.assign`.

## Why do you not implement your own GC in linear memory?

Without WasmGC, a JavaScript compiler usually needs a custom object heap in
linear memory or a bundled runtime that manages its own objects. WasmGC gives
the compiler host-managed structs, arrays, references, and function references
that can represent many JavaScript object shapes more directly.

That makes `js2` a WasmGC-native compiler, not just a JavaScript engine packaged
for Wasm.

## Does "no bundled runtime" mean no helper code at all?

No. Real JavaScript semantics still require helpers for builtins, coercions,
interop, dynamic values, and host boundaries. The distinction is that `js2` does
not ship a fixed interpreter or engine whose cost is paid by every program.

The compiler should emit or retain only the support code the compiled program
needs, and it should compile away static cases whenever possible.

## Can js2 share infrastructure with other Wasm languages or compilers?

Yes, especially at the boundaries that are not unique to JavaScript:

- WasmGC host interop,
- Web API and WebIDL/WIT binding experiments,
- string and byte-buffer bridges,
- map, set, array, and regex implementation techniques,
- binary-size benchmarks,
- runtime compatibility tests across Wasm hosts.

The semantic layer remains separate. JavaScript builtins must follow ECMAScript
behavior, including details such as coercion, insertion order, `SameValueZero`,
property descriptors, prototypes, and observable error behavior.
