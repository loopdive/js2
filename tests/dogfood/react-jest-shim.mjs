// What React's tests take from Jest beyond `UPSTREAM_TEST_SHIM`, and from `scripts/jest/setupTests.js` of React's
// repository, in plain JavaScript: the same source runs in Node and compiled by js2.

/** Modules of Node and of Jest that React's test tools use to word their messages, and little else. */
export const STAND_INS = {
  chalk: `const same = (text) => String(text);
module.exports = { dim: same, red: same, green: same, yellow: same, gray: same, bold: same };`,
  "jest-diff": `exports.diff = (expected, actual) => "expected " + __jestText(expected) + "\\nreceived " + __jestText(actual);`,
  "jest-matcher-utils": `exports.printReceived = __jestText;
exports.printExpected = __jestText;`,
  "@jest/expect-utils": `exports.equals = __upstreamSame;`,
  "node:worker_threads": `exports.MessageChannel = __nodeMessageChannel;`,
  // The server's build for Node writes into streams, which the tests of this suite only read out again.
  stream: `class Stream {
  constructor(options) { this.options = options; this.listeners = {}; }
  on(name, listener) { (this.listeners[name] ??= []).push(listener); return this; }
  once(name, listener) { return this.on(name, listener); }
  removeListener(name, listener) { this.listeners[name] = (this.listeners[name] ?? []).filter((of) => of !== listener); return this; }
  emit(name, ...args) { for (const listener of (this.listeners[name] ?? []).slice()) listener.apply(this, args); }
  destroy(error) { this.destroyed = true; if (error) this.emit("error", error); this.emit("close"); return this; }
  setEncoding() {}
}
/** Node's bytes read as text. */
const textOf = (chunk) => (typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
class Writable extends Stream {
  cork() {}
  uncork() {}
  write(chunk, encoding, callback) {
    this._write(textOf(chunk), encoding, callback ?? (() => {}));
    return true;
  }
  end(chunk) {
    if (chunk !== undefined) this.write(chunk);
    queueMicrotask(() => { this.emit("finish"); this.emit("end"); this.emit("close"); });
  }
}
class PassThrough extends Writable {
  _write(chunk, encoding, callback) {
    this.emit("data", chunk);
    callback();
  }
}
/** Asks for its text once somebody listens to "data". */
class Readable extends Stream {
  on(name, listener) {
    super.on(name, listener);
    if (name === "data") queueMicrotask(() => this.options.read.call(this));
    return this;
  }
  push(chunk) {
    if (chunk === null) queueMicrotask(() => { this.emit("end"); this.emit("close"); });
    else this.emit("data", textOf(chunk));
    return true;
  }
  pipe(target) {
    this.on("data", (chunk) => target.write(chunk));
    this.on("end", () => target.end());
    return target;
  }
}
module.exports = { Readable, Writable, PassThrough };`,
  crypto: `module.exports = {};`,
  async_hooks: `exports.AsyncLocalStorage = class {
  getStore() { return this.store; }
  run(store, callback, ...args) {
    const outer = this.store;
    this.store = store;
    try { return callback(...args); } finally { this.store = outer; }
  }
};`,
  util: `exports.format = __jestFormat;
exports.TextEncoder = TextEncoder;
exports.TextDecoder = TextDecoder;`,
  path: `exports.sep = "/";
exports.join = (...parts) => parts.join("/");
exports.resolve = exports.join;`,
  // Only the simulated browser events need these. They reach into jsdom's own modules, which no page gives away.
  ...Object.fromEntries(
    [
      "domexception/webidl2js-wrapper",
      "jsdom/lib/jsdom/living/helpers/node",
      "jsdom/lib/jsdom/living/helpers/runtime-script-errors",
      "jsdom/lib/jsdom/living/helpers/shadow-dom",
    ].map((name) => [name, `module.exports = {};`]),
  ),
};

/** Begins the name of a test that React expects to fail in this build. */
export const GATED = "[GATED, SHOULD FAIL] ";

export const REACT_JEST_SHIM = String.raw`
function __jestText(value) {
  if (typeof value === "string") return value;
  try { return JSON.stringify(value, null, 2) ?? String(value); } catch { return String(value); }
}

/** Node's util.format, for the placeholders that React uses. */
function __jestFormat(format, ...args) {
  let next = 0;
  const text = typeof format === "string"
    ? format.replace(/%[%sdifoOjc]/g, (placeholder) => {
        if (placeholder === "%%") return "%";
        if (next >= args.length) return placeholder;
        const value = args[next++];
        if (placeholder === "%c") return "";
        return placeholder === "%d" || placeholder === "%i" ? String(Number(value)) : __jestShown(value);
      })
    : __jestShown(format);
  return [text, ...args.slice(next).map(__jestShown)].join(" ");
}
const __jestShown = (value) =>
  value instanceof Error ? String(value.stack) : typeof value === "object" && value !== null ? __jestText(value) : String(value);

const __nodeMessageChannel = MessageChannel;

/** The modules of the program by their paths: how each names the others, and the function that runs it. */
const __jestModules = {};
let __jestCache = new Map();
/** What stands for a module, by its path or, where the program has no such module, by its name. */
let __jestMocks = new Map();

function __jestRun(id) {
  const known = __jestCache.get(id);
  if (known !== undefined) return known.exports;
  const module = { exports: {} };
  __jestCache.set(id, module);
  const { names, factory } = __jestModules[id];
  try {
    factory.call(module.exports, module, module.exports, __jestRequireOf(names), "/" + id.slice(0, id.lastIndexOf("/")), __reactError);
  } catch (error) {
    __jestCache.delete(id);
    throw error;
  }
  return module.exports;
}
function __jestRequireId(id) {
  const mock = __jestMocks.get(id);
  if (mock === undefined) return __jestRun(id);
  const key = "mock:" + id;
  let module = __jestCache.get(key);
  if (module === undefined) {
    module = { exports: mock() };
    __jestCache.set(key, module);
  }
  return module.exports;
}
let __jestNames = {};
function __jestRequireOf(names) {
  return function require(name) {
    const id = Object.hasOwn(names, name) ? names[name] : undefined;
    if (id !== undefined) return __jestRequireId(id);
    if (__jestMocks.has(name)) return __jestRequireId(name);
    throw new Error("Cannot find module '" + name + "'");
  };
}
const __jestMock = (id, factory) => void __jestMocks.set(id, factory);

function __jestIsolateModules(callback) {
  const outer = __jestCache;
  __jestCache = new Map();
  try { return callback(); } finally { __jestCache = outer; }
}

Object.assign(jest, {
  mock: (name, factory) => { __jestMock(__jestNames[name] ?? name, factory); return jest; },
  doMock: (name, factory) => { __jestMock(__jestNames[name] ?? name, factory); return jest; },
  unmock: (name) => { __jestMocks.delete(__jestNames[name] ?? name); return jest; },
  requireActual: (name) => __jestRun(__jestNames[name] ?? name),
  resetModules: () => { __jestCache = new Map(); return jest; },
  isolateModules: __jestIsolateModules,
  isMockFunction: (value) => value === setTimeout ? __upstreamFakeTimers !== null : value?.mock !== undefined,
  isEnvironmentTornDown: () => false,
  runAllTicks: () => {},
  setTimeout: () => jest,
});

/** How many assertions the running test must make, where it says so. */
let __jestExpected;
expect.assertions = (count) => { __jestExpected = count; };
function __jestCheckAssertions() {
  const expected = __jestExpected;
  __jestExpected = undefined;
  if (expected !== undefined && expected !== __upstreamAssertion)
    throw new Error("expected " + expected + " assertions, not " + __upstreamAssertion);
}

/** What the modules know as "Error". A production build throws numbers, which React's tests turn into texts again. */
let __reactError = Error;
function __reactErrors(codes) {
  const decoded = (message) => {
    const found = /react\.dev\/errors\/(\d+)?\??([^\s]*)/.exec(message);
    if (found === null || codes[found[1]] === undefined) return message;
    const args = found[2].split("&").filter((arg) => arg.startsWith("args[]=")).map((arg) => decodeURIComponent(arg.slice(7)));
    let next = 0;
    return codes[found[1]].replace(/%s/g, () => args[next++]);
  };
  const decode = (error) => {
    error.message = decoded(error.message);
    return error;
  };
  return new Proxy(Error, {
    apply: (target, self, args) => decode(Reflect.apply(target, self, args)),
    construct: (target, args, newTarget) => decode(Reflect.construct(target, args, newTarget)),
  });
}

const __testFlags = {
  build: __reactBuild,
  __DEV__: __reactBuild === "development",
  channel: "stable", modern: false, classic: false, experimental: false, stable: true, source: false,
  www: false, fb: false, variant: false, persistent: false,
  enableActivity: true, enableSuspenseList: false, enableLegacyHidden: false, enableSuspendingDuringWorkLoop: false,
  shouldUseFizzExternalRuntime: false, enableUseSyncExternalStoreShim: true,
  enableUseJSStackToTrackPassiveDurations: false,
  FIXME: false, TODO: false,
};
function gate(condition) {
  return typeof condition === "string" ? __testFlags[condition] : condition(__testFlags);
}
globalThis.gate = gate;

const __devOnly = (isDev) => (isDev === (__reactBuild === "development") ? jest.spyOn : jest.fn);
const spyOnDev = __devOnly(true);
const spyOnProd = __devOnly(false);
const spyOnDevAndProd = jest.spyOn;

/** What the console and the flags of React's repository add to each test. */
function __reactSetup(consoleMock, featureFlags) {
  Object.assign(__testFlags, __jestRun(featureFlags), { __DEV__: __reactBuild === "development" });
  jest.useFakeTimers();
  const { patchConsoleMethods, resetAllUnexpectedConsoleCalls, assertConsoleLogsCleared } = __jestRun(consoleMock);
  patchConsoleMethods({ includeLog: true });
  beforeEach(() => { __jestExpected = undefined; });
  beforeEach(resetAllUnexpectedConsoleCalls);
  afterEach(__jestCheckAssertions);
  afterEach(assertConsoleLogsCleared);
  globalThis.__assertConsoleLogsCleared = assertConsoleLogsCleared;
  globalThis.__resetAllUnexpectedConsoleCalls = resetAllUnexpectedConsoleCalls;
}

/** A test whose condition does not hold must fail. */
function _test_gate(condition, name, callback) {
  if (gate(condition)) return test(name, callback);
  test("${GATED}" + name, async () => {
    let didError = false;
    const onError = () => { didError = true; };
    if (typeof window === "object") window.addEventListener("error", onError);
    try {
      await callback();
      globalThis.__assertConsoleLogsCleared();
    } catch {
      didError = true;
    }
    globalThis.__resetAllUnexpectedConsoleCalls();
    if (typeof window === "object") window.removeEventListener("error", onError);
    if (!didError) throw new Error("Gated test was expected to fail, but it passed.");
  });
}

const __jestGlobals = (names) => names.map((name) => [name, Object.hasOwn(globalThis, name), globalThis[name]]);
function __jestSetGlobals(globals) {
  for (const [name, isSet, value] of globals) {
    if (!isSet) delete globalThis[name];
    else if (globalThis[name] !== value) globalThis[name] = value;
  }
}

/**
 * Runs the test files of the program. Each has modules, mocks, a clock and those of the globals that it sets of its own.
 * The name of a test begins with its file.
 */
function __jestRunFiles(ids, globals) {
  const commonMocks = __jestMocks;
  const commonGlobals = __jestGlobals(globals);
  for (const id of ids) {
    const mocks = new Map(commonMocks);
    let own = commonGlobals;
    const begin = () => {
      __jestNames = __jestModules[id].names;
      __jestMocks = mocks;
      __jestCache = new Map();
      __jestSetGlobals(own);
      jest.useRealTimers();
      jest.useFakeTimers();
    };
    const first = __upstreamTests.length;
    describe(id, () => {
      beforeAll(begin);
      // Only the tests after it have a hook.
      afterAll(() => __jestSetGlobals(commonGlobals));
      begin();
      try { __jestRun(id); } catch (error) { test("the file loads", () => { throw error; }); }
      own = __jestGlobals(globals);
    });
    __jestSetGlobals(commonGlobals);
    __jestMocks = commonMocks;
    for (const registered of __upstreamTests.slice(first)) registered.name = id + " > " + registered.name;
  }
}
`;
