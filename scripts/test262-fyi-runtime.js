// Host globals supplied to the unmodified test262 harness by the js2wasm lane.
// Keep this file plain JavaScript: test262-fyi/data prepends it verbatim before
// harness/assert.js, harness/sta.js, optional includes, and the raw test body.
//
// (#7172) `print` shows the string value of its argument (test262 INTERPRETING.md). Handing `console.log` the string
// also keeps the library that prints objects out of every test: with it, a test compiles about ten times slower.
var print = function (value) {
  console.log("" + value);
};

var $262 = {
  global: globalThis,
  // (#9722) The object with the [[IsHTMLDDA]] internal slot: a call of it without
  // arguments, or with an empty string, answers null. Where the program reads it,
  // the standalone compiler has the private entry give the slot to the realm's one
  // function, and folds the `typeof` (`src/ir/realm/undefined-emulation-entry.ts`).
  // A getter: a program that does not read it carries nothing of it. An arrow
  // function has no `prototype`, as the object has none.
  get IsHTMLDDA() {
    return typeof __js2wasm_emulates_undefined === "function" ? __js2wasm_emulates_undefined(() => null) : () => null;
  },
  // createRealm's comments stand here, outside its body: a program holds the
  // source text of every function it keeps (Function.prototype.toString).
  //
  // (#4634) A realm must expose error constructors with DISTINCT function
  // identity so the same-realm harness tests (assert-throws-same-realm,
  // asyncHelpers-throwsAsync-same-realm) can observe that a foreign
  // instance does not satisfy `assert.throws(TypeError, ...)`. The ctors
  // are minted via an anonymous factory (`mkerr`) ON PURPOSE: a function
  // expression literally named `TypeError` in this prelude shadows the
  // builtin in the compiler's name-keyed fnctor machinery for EVERY test
  // module (the 2026-08-23 merge_group park, 367 js-host regressions) —
  // never name these after builtins.
  //
  // (#8781) Where the program calls `$262.createRealm`, the standalone
  // compiler has the private entry answer a copy of its realm's global
  // object and folds the `typeof` (`src/ir/realm/realm-entry.ts`). A program
  // that never calls it, like the ordinary host lane, keeps the stand-in:
  // a global that forwards the builtins the cross-realm corpus reads
  // (`.global.Array` / `.global.Proxy` / `.global.eval`) from the real
  // global, and overrides ONLY the error constructors with distinct
  // identities. Copied via `globalThis.<name>` member reads — the same
  // read path `global: globalThis` used to serve — never bare-identifier
  // value reads, whose standalone lowering differs per builtin.
  //
  // A host defines `$262` in each realm, so the copy's global object holds the
  // new realm's: `other.$262.detachArrayBuffer(buffer)`.
  //
  // (#6651 U1) The `Object` forward was held back after the 2026-08-23
  // PR #4794 merge_group park (js-host `dynamic-import/assignment-
  // expression/import-meta.js` lost its TypeError). Lane S1 re-measured
  // 2026-09-26: that row passes WITH the forward on current main, and the
  // 196-row cross-realm bucket changed 0 host statuses. U1 re-checked the
  // row on both lanes before re-adding it.
  createRealm: function () {
    var mkerr = function () {
      return function (msg) {
        this.message = msg;
      };
    };
    var realmGlobal =
      typeof __js2wasm_create_realm === "function"
        ? __js2wasm_create_realm()
        : {
            Array: globalThis.Array,
            ArrayBuffer: globalThis.ArrayBuffer,
            Boolean: globalThis.Boolean,
            DataView: globalThis.DataView,
            Date: globalThis.Date,
            Function: globalThis.Function,
            Iterator: globalThis.Iterator,
            Map: globalThis.Map,
            Math: globalThis.Math,
            Number: globalThis.Number,
            Object: globalThis.Object,
            Promise: globalThis.Promise,
            Proxy: globalThis.Proxy,
            RegExp: globalThis.RegExp,
            Set: globalThis.Set,
            String: globalThis.String,
            Symbol: globalThis.Symbol,
            WeakMap: globalThis.WeakMap,
            WeakSet: globalThis.WeakSet,
            eval: globalThis.eval,
            parseInt: globalThis.parseInt,
            Error: mkerr(),
            TypeError: mkerr(),
            RangeError: mkerr(),
            SyntaxError: mkerr(),
            ReferenceError: mkerr(),
            EvalError: mkerr(),
            URIError: mkerr(),
          };
    var realm = {
      global: realmGlobal,
      IsHTMLDDA: $262.IsHTMLDDA,
      createRealm: $262.createRealm,
      evalScript:
        typeof __js2wasm_create_realm === "function"
          ? function (sourceText) {
              return realmGlobal.eval(sourceText);
            }
          : $262.evalScript,
      gc: $262.gc,
      detachArrayBuffer: $262.detachArrayBuffer,
    };
    if (typeof __js2wasm_create_realm === "function") realmGlobal.$262 = realm;
    return realm;
  },
  evalScript: function (sourceText) {
    try {
      return __js2wasm_global_script_eval(sourceText);
    } catch (error) {
      // The standalone compiler recognizes the private host entry above. The
      // ordinary host lane has no such import, so preserve its native-eval
      // fallback without swallowing a ReferenceError thrown by the script.
      if (
        error instanceof ReferenceError &&
        typeof error.message === "string" &&
        error.message.indexOf("__js2wasm_global_script_eval") !== -1
      ) {
        return eval(sourceText);
      }
      throw error;
    }
  },
  gc: function () {},
  detachArrayBuffer: function (buffer) {
    // The Prepared compiler recognizes the private entry below as DetachArrayBuffer. The legacy pipeline has no such
    // entry: its native ArrayBuffer representation observes the marker as a detached backing store
    // (`tryCompileStandaloneDetachedWrite`). `structuredClone` must not be named here: every test would then get the
    // part of the web library that defines it (#9703).
    try {
      __js2wasm_detach_array_buffer(buffer);
    } catch (error) {
      if (
        !(error instanceof ReferenceError) ||
        typeof error.message !== "string" ||
        error.message.indexOf("__js2wasm_detach_array_buffer") === -1
      ) {
        throw error;
      }
      buffer.__detached__ = true;
    }
  },
};
