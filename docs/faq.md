# FAQ

## Why is a language superset or subset insufficient?

**js2** compiles JavaScript and TypeScript ahead of time. The `js2` command
defaults to a native executable with linear memory. The `js2wasm` command and
the library API default to WasmGC. Both backends aim to preserve ECMAScript behaviour.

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

The compiler uses checks and dynamic representations when it cannot prove the
type or layout of a value. The [compiler tour](compiler.md#how-values-reach-memory)
uses one property read to illustrate why a known field position does not
guarantee a known field value.

js2 compiles `eval` and `new Function` ahead of time where it can work out the
string, including [sets of possible strings](../tests/issue-9378-texts-passed-to-eval.test.ts).
A string that only run time knows brings QuickJS into the module, which
interprets it ([limits](run-time-code.md)). A successful build can still
contain operations that throw when reached.

## Does js2 trust TypeScript types?

On the default IR path the checker reads the TypeScript source before
[conversion to JavaScript](../src/ir-option/javascript-program.ts). A type
annotation alone cannot justify changing an internal operation. For example,
when `f(x: number)` returns `x + 1`, the internal call `f("5" as any)` should
produce `"51"`. Export signatures also describe the calling convention, so a
host invoking a raw numeric export can see different conversions. Use the
[loader](getting-started.md#pass-strings-arrays-and-objects) for data values.

### Opting into numeric conversions with `type i32 = number`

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

On the legacy direct path, arithmetic between two `i32` operands stays in i32 and wraps on overflow. Plain
`number` bindings keep full IEEE-754 semantics.

The default IR path takes `i8`, `u8`, `i16`, `u16`, `i32`, `u32`,
`f32` and `f64` as aliases of `number`, and `i64` and `u64` as aliases of
`bigint`. There a value is converted when it is stored, and arithmetic stays
JavaScript's until then: `a * b` of two `i32` is a `number`, and `const c: i32 =
a * b` means `(a * b) | 0`. A program so means the same as with the conversions
written out, and can be tested that way in Node. A use that cannot be converted,
such as an optional parameter or a destructuring assignment into an `i32`, is a
compile error. A store that names no field is not converted: through a computed
key (`p[k] = v`), a value of type `any` or `Object.assign`.

## How does linear memory differ from WasmGC?

With WasmGC, the engine manages structs, arrays and references. With linear
memory, the compiler implements object layout and access through addresses.
The [same neutral field read](architecture/neutral-object-operations.md)
can become a `struct.get` instruction or a memory load. Both backends are
available on the [default compiler path](compiler.md#output-and-execution).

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
