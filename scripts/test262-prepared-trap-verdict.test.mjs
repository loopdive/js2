// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7354 U0: a Wasm trap is never the expected throw of a runtime-negative row, and a trap out of the async drain after
// the completion marker fails the row.
// #7354 X: a thrown value matches by its read kind only, never by its message, and never when the reader could not
// read it.
// #7453: an opaque payload's kind is the module's kind export, never its rendered text.
import assert from "node:assert/strict";
import test from "node:test";
import { readThrownValue, renderHostError } from "./lib/wasm-exn-render.mjs";
import { asyncRowVerdict, runtimeNegativeThrowAccepted } from "./test262-runtime-verdict.mjs";

// Hand-encoded (this CI step installs no packages) so the trap carries real frame names:
//   (module
//     (tag $t (export "__exn_tag") (param externref))
//     (func $Test262Error (export "trapInTest262Error") unreachable)
//     (func $assertThrows (export "trapUnderAssert") call $Test262Error)
//     (func (export "throwPayload") (param externref) local.get 0 throw $t))
const sized = (bytes) => (assert.ok(bytes.length < 128), [bytes.length, ...bytes]);
const name = (text) => sized([...Buffer.from(text)]);
const vec = (items) => [items.length, ...items.flat()];
const section = (id, bytes) => [id, ...sized(bytes)];
const bytes = new Uint8Array([
  ...[0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00],
  ...section(
    1,
    vec([
      [0x60, 1, 0x6f, 0],
      [0x60, 0, 0],
    ]),
  ),
  ...section(3, vec([[1], [1], [0]])),
  ...section(13, vec([[0, 0]])),
  ...section(
    7,
    vec([
      [...name("__exn_tag"), 4, 0],
      [...name("trapInTest262Error"), 0, 0],
      [...name("trapUnderAssert"), 0, 1],
      [...name("throwPayload"), 0, 2],
    ]),
  ),
  ...section(10, vec([sized([0, 0x00, 0x0b]), sized([0, 0x10, 0, 0x0b]), sized([0, 0x20, 0, 0x08, 0, 0x0b])])),
  ...section(0, [
    ...name("name"),
    1,
    ...sized(
      vec([
        [0, ...name("Test262Error")],
        [1, ...name("assertThrows")],
      ]),
    ),
  ]),
]);
const { instance } = await WebAssembly.instantiate(bytes);

function caught(run) {
  try {
    run();
  } catch (err) {
    return err;
  }
  assert.fail("expected a throw");
}

// Every lane reads a thrown value through the one shared reader; a host error's text is `renderHostError`'s.
const render = (err) => readThrownValue(err).text;
const accepted = (err, inst, expectedErrorType) =>
  runtimeNegativeThrowAccepted(err, readThrownValue(err, { instance: inst ?? undefined }), expectedErrorType);

const trapInTest262Error = caught(() => instance.exports.trapInTest262Error());
const trapUnderAssert = caught(() => instance.exports.trapUnderAssert());
const expectedThrow = caught(() => instance.exports.throwPayload({ name: "Test262Error" }));
const otherThrow = caught(() => instance.exports.throwPayload({ name: "TypeError" }));

test("the trap renders its frames, so a name match sees the expected type", () => {
  assert.ok(trapInTest262Error instanceof WebAssembly.RuntimeError);
  assert.equal(render(trapUnderAssert), "unreachable [in Test262Error() ← assertThrows]");
});

test("#7354 U: a trap whose top frame is an abort-body function names it and its refusal", () => {
  const table = [{ name: "Test262Error", detail: "RegExp literal has no provider" }];
  assert.equal(
    renderHostError(trapUnderAssert, table),
    "aborted in unlowerable unit Test262Error: RegExp literal has no provider [in Test262Error() ← assertThrows]",
  );
  // Only the top frame is the abort: a listed caller is not.
  const caller = [{ name: "assertThrows", detail: "d" }];
  assert.equal(renderHostError(trapUnderAssert, caller), "unreachable [in Test262Error() ← assertThrows]");
  // An abort is still a trap: it never counts as the expected throw.
  assert.equal(
    runtimeNegativeThrowAccepted(
      trapUnderAssert,
      readThrownValue(trapUnderAssert, { instance, abortBodies: table }),
      "Test262Error",
    ),
    false,
  );
});

test("a trap in a function named Test262Error", () => {
  for (const inst of [null, instance]) {
    assert.equal(accepted(trapInTest262Error, inst, "Test262Error"), false);
    assert.equal(accepted(trapUnderAssert, inst, "Test262Error"), false);
  }
});

test("a trap with no expected type", () => {
  assert.equal(accepted(trapInTest262Error, instance, undefined), false);
});

test("a real throw of the expected type passes", () => {
  assert.ok(expectedThrow instanceof WebAssembly.Exception);
  assert.equal(accepted(expectedThrow, instance, "Test262Error"), true);
  class Test262Error extends Error {}
  assert.equal(accepted(new Test262Error("x"), null, "Test262Error"), true);
});

test("a real throw of another type fails", () => {
  assert.equal(accepted(otherThrow, instance, "Test262Error"), false);
  assert.equal(accepted(new TypeError("x"), null, "Test262Error"), false);
});

test("an async drain that traps after the completion marker", () => {
  for (const drainError of [trapInTest262Error, expectedThrow])
    assert.equal(asyncRowVerdict({ completed: true, drainError }), "threw-after-completion");
});

test("the other async outcomes", () => {
  assert.equal(asyncRowVerdict({ completed: true, drainError: null }), "pass");
  assert.equal(asyncRowVerdict({ completed: false, drainError: trapInTest262Error }), "no-completion");
  assert.equal(
    asyncRowVerdict({ failureMarker: "Test262:AsyncTestFailure:x", completed: true, drainError: null }),
    "failure-marker",
  );
});

const TYPES = ["TypeError", "Test262Error", "ReferenceError", "SyntaxError", "RangeError"];
const throwing = (payload) => caught(() => instance.exports.throwPayload(payload));

test("an unread thrown value matches no expected type", () => {
  const unread = [
    // The Prepared artifact: an instance that exports no tag.
    [throwing("x"), { exports: {} }],
    // A payload the instance's tag does not carry.
    [new WebAssembly.Exception(new WebAssembly.Tag({ parameters: ["externref"] }), ["x"]), instance],
    // No instance (a throw during instantiate), and a null payload (null guard, TDZ or `throw null`).
    [throwing("x"), null],
    [throwing(null), instance],
  ];
  for (const type of TYPES) for (const [err, inst] of unread) assert.equal(accepted(err, inst, type), false, type);
});

test("a read value matches by its kind, never by its message", () => {
  for (const type of TYPES) {
    const other = type === "TypeError" ? "RangeError" : "TypeError";
    assert.equal(accepted(throwing({ name: type, message: "m" }), instance, type), true, type);
    assert.equal(accepted(throwing({ name: other, message: type }), instance, type), false, type);
    assert.equal(accepted(throwing(new Error(`${type}: x`)), instance, type), false, type);
    assert.equal(accepted(throwing(`${type}: x`), instance, type), false, type);
    assert.equal(accepted(throwing(1), instance, type), false, type);
  }
  class Test262Error {
    constructor(message) {
      this.message = message;
    }
  }
  assert.equal(accepted(throwing(new Test262Error("TypeError")), instance, "TypeError"), false);
  assert.equal(accepted(throwing(new Test262Error("x")), instance, "Test262Error"), true);
  assert.equal(accepted(new RangeError("not a TypeError"), null, "TypeError"), false);
});

test("a thrown constructor is not an instance of it", () => {
  for (const type of TYPES) {
    const ctor = { TypeError, RangeError, ReferenceError, SyntaxError }[type] ?? class Test262Error {};
    assert.equal(accepted(throwing(ctor), instance, type), false, type);
    assert.equal(accepted(ctor, null, type), false, type);
  }
});

test("a trap matches no expected type", () => {
  for (const type of TYPES) assert.equal(accepted(trapInTest262Error, instance, type), false, type);
});

// #7453: an opaque (WasmGC) payload's kind is what the module's `__exn_render_kind` answers, never its rendered
// text split at ": ". The module is modelled in JS: each payload is a null-prototype object (no host-readable
// `name` or `constructor`, like a WasmGC ref) that the exports render and classify.
function opaqueModule({ kindExport = true } = {}) {
  const tag = new WebAssembly.Tag({ parameters: ["externref"] });
  const rows = new WeakMap();
  let buffer = "";
  const exports = {
    __exn_tag: tag,
    __exn_render_prepare: (payload) => ((buffer = rows.get(payload).text), buffer.length),
    __exn_render_char: (i) => buffer.charCodeAt(i),
    ...(kindExport
      ? {
          __exn_render_kind: (payload) =>
            rows.get(payload).kind === undefined ? -1 : ((buffer = rows.get(payload).kind), buffer.length),
        }
      : {}),
  };
  const thrown = (text, kind) => {
    const payload = Object.create(null);
    rows.set(payload, { text, kind });
    return new WebAssembly.Exception(tag, [payload]);
  };
  return { instance: { exports }, thrown };
}

test("an opaque payload's kind is the module's kind export, never its rendered text (#7453)", () => {
  const { instance: inst, thrown } = opaqueModule();
  // `throw "TypeError: x"` and an object whose toString returns that text: no kind.
  assert.equal(accepted(thrown("TypeError: x"), inst, "TypeError"), false);
  // A real TypeError, and a Test262Error whose message names a TypeError.
  assert.equal(accepted(thrown("TypeError: x", "TypeError"), inst, "TypeError"), true);
  assert.equal(accepted(thrown("Test262Error: TypeError", "Test262Error"), inst, "TypeError"), false);
  assert.equal(accepted(thrown("Test262Error: TypeError", "Test262Error"), inst, "Test262Error"), true);
  // A module without the kind export: the kind was not read.
  const bare = opaqueModule({ kindExport: false });
  assert.equal(accepted(bare.thrown("TypeError: x", "TypeError"), bare.instance, "TypeError"), false);
  assert.equal(readThrownValue(bare.thrown("TypeError: x"), { instance: bare.instance }).text, "TypeError: x");
});
