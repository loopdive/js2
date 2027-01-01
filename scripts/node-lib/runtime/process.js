// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The `process` that Node's own modules see. The build names `cwd`: a js2 program has no working directory. What js2
// lacks of Node 24's `process` is declared below. A CommonJS program (`commonjs.js`) gets this object as its `process`.
let nextTick;
// Node's `process` is an EventEmitter from the start (`setupProcessObject`, `setupWarningHandler`), and so are its outputs.
// Here each becomes one when its first listener or event comes, so that a program without any does not load `events`.
const firstCalls = {};
const emitters = new Set();
function becomeEmitter(object) {
  if (emitters.has(object)) return;
  emitters.add(object);
  // A program can have put its own function in the place of one, which calls that one.
  for (const name of Object.keys(firstCalls)) if (object[name] === firstCalls[name]) delete object[name];
  const EventEmitter = requireBuiltin("events");
  Object.setPrototypeOf(object === process ? Process.prototype : object, EventEmitter.prototype);
  EventEmitter.call(object);
  // --no-warnings suppresses the default reporter. User listeners still receive the event.
  if (object === process && requireBuiltin.library.optionValues?.["--warnings"] !== false)
    process.on("warning", requireBuiltin("internal/process/warning").onWarning);
}
function firstCall(name) {
  return (firstCalls[name] = function (...args) {
    becomeEmitter(this);
    return Reflect.apply(requireBuiltin("events").prototype[name], this, args);
  });
}

const arch = "x64";
const abi = 137;
const node = "24.24.0";
const version = "v" + node;
const download = `https://nodejs.org/download/release/${version}/node-${version}`;

// As in Node's bootstrap, freeze the whole configuration, including its children.
// These describe the guest, independently of the machine running the compiler.
const config = Object.freeze({
  target_defaults: Object.freeze({ default_configuration: "Release" }),
  variables: Object.freeze({
    asan: 0,
    host_arch: arch,
    target_arch: arch,
    node_module_version: abi,
    shlib_suffix: "so." + abi,
    node_builtin_shareable_builtins: Object.freeze([]),
    node_shared: false,
    node_shared_openssl: false,
    node_use_amaro: false,
    node_use_node_code_cache: false,
    node_use_node_snapshot: false,
    node_use_quic: false,
    node_without_node_options: true,
    icu_small: false,
    v8_enable_i18n_support: 0,
    v8_enable_pointer_compression: 0,
    v8_enable_sandbox: 0,
  }),
});

// Node's metadata fields are read-only but configurable. The objects can still gain new keys.
function readOnly(object, names = Object.keys(object)) {
  for (const name of names) Object.defineProperty(object, name, { __proto__: null, writable: false });
  return object;
}

// Each member for itself: a program holds of Node's files what the members ask for that it reads (`outline.ts`).
module.exports = {
  platform: "linux",
  arch,
  version,
  config,
  release: readOnly({
    name: "node",
    lts: "Krypton",
    sourceUrl: download + ".tar.gz",
    headersUrl: download + "-headers.tar.gz",
  }),
  versions: readOnly({
    node,
    amaro: undefined,
    modules: String(abi),
    v8: "13.6.233.17-node.66",
    // The crypto implementation targets this OpenSSL API only in programs that include it.
    openssl: (requireBuiltin.library.bindings?.crypto || requireBuiltin.library.builtins?.crypto) && "3.5.10",
    sqlite: undefined,
  }),
  // Node 24 says true for `ipv6` and `uv` whatever it was built with; the others name what js2 lacks.
  features: {
    inspector: false,
    debug: false,
    uv: true,
    ipv6: true,
    openssl_is_boringssl: false,
    quic: false,
    tls_alpn: false,
    tls_sni: false,
    tls_ocsp: false,
    tls: false,
    cached_builtins: false,
    require_module: false,
    typescript: false,
  },
  env: {},
  noDeprecation: undefined,
  noProcessWarnings: undefined,
  throwDeprecation: undefined,
  traceDeprecation: undefined,
  traceProcessWarnings: undefined,
  // js2 has no process id: that of the first process of a system stands for it.
  pid: 1,
  argv0: "node",
  // The guest Linux installation has its own prefix. Never expose the compiler's executable.
  execPath: "/usr/bin/node",
  _eval: undefined,
  // No other process started this one, and no option limits it.
  channel: undefined,
  connected: undefined,
  disconnect: undefined,
  permission: undefined,
  send: undefined,
  argv: [],
  execArgv: [],
  exitCode: undefined,
  // The module `domain` sets it.
  domain: undefined,
  // `entry.js` sets it.
  _exiting: false,
  cwd: () => cwd,
  // Its only user is root (`bindings/fs/files.js`).
  getuid: () => 0,
  geteuid: () => 0,
  getgid: () => 0,
  getegid: () => 0,
  getgroups: () => [0],
  get hrtime() {
    const { hrtime, hrtimeBigInt } = requireBuiltin("internal/process/per_thread");
    hrtime.bigint = hrtimeBigInt;
    return hrtime;
  },
  uptime: () => requireBuiltin.library.internalBinding("process_methods").uptime(),
  hasUncaughtExceptionCaptureCallback() {
    const state = requireBuiltin.library.exceptionHandlerState;
    return state !== undefined && state.captureFn !== null;
  },
  setUncaughtExceptionCaptureCallback(fn) {
    if (fn !== null && typeof fn !== "function") {
      const { ERR_INVALID_ARG_TYPE } = requireBuiltin("internal/errors").codes;
      throw new ERR_INVALID_ARG_TYPE("fn", ["Function", "null"], fn);
    }
    // Node calls the callback on this private receiver. js2 has no diagnostic reports.
    const state = (requireBuiltin.library.exceptionHandlerState ??= { captureFn: null, reportFlag: false });
    if (fn !== null && state.captureFn !== null) {
      const { ERR_UNCAUGHT_EXCEPTION_CAPTURE_ALREADY_SET } = requireBuiltin("internal/errors").codes;
      throw new ERR_UNCAUGHT_EXCEPTION_CAPTURE_ALREADY_SET();
    }
    state.captureFn = fn;
  },
  nextTick(...args) {
    nextTick ??= requireBuiltin("internal/process/task_queues").setupTaskQueue().nextTick;
    nextTick(...args);
  },
  emitWarning(...args) {
    requireBuiltin("internal/process/warning").emitWarning(...args);
  },
  addListener: firstCall("addListener"),
  emit: firstCall("emit"),
  eventNames: firstCall("eventNames"),
  getMaxListeners: firstCall("getMaxListeners"),
  listenerCount: firstCall("listenerCount"),
  listeners: firstCall("listeners"),
  off: firstCall("off"),
  on: firstCall("on"),
  once: firstCall("once"),
  prependListener: firstCall("prependListener"),
  prependOnceListener: firstCall("prependOnceListener"),
  rawListeners: firstCall("rawListeners"),
  removeAllListeners: firstCall("removeAllListeners"),
  removeListener: firstCall("removeListener"),
  setMaxListeners: firstCall("setMaxListeners"),
  // Only a WASI command has streams behind these (`wasi/process/output.js`); Node's modules ask whether one is a terminal,
  // to color their messages, and `console` by `_write` whether it is a stream. They have those of the methods above that the program holds (`module-files.ts`).
  stderr: { isTTY: false, columns: undefined, _write: undefined, ...firstCalls },
  stdout: { isTTY: false, columns: undefined, _write: undefined, ...firstCalls },
};
const process = readOnly(module.exports, ["platform", "arch", "version", "versions", "config", "release"]);
// The compiler adds the modules that the program names in a call of it (`src/node-library/module-files.ts`).
process.getBuiltinModule = function getBuiltinModule(id) {
  return requireBuiltin.library.internalBinding("modules/get-builtin").getBuiltinModule(id);
};

// Node's process keeps its own constructor above EventEmitter, even after listeners are installed.
const Process = function process() {};
Object.setPrototypeOf(process, Process.prototype);
Object.defineProperty(process, Symbol.toStringTag, { value: "process", configurable: true });

// prettier-ignore
absentValues(process, [
  "_preload_modules", "allowedNodeEnvironmentFlags", "debugPort",
  "finalization", "moduleLoadList", "ppid", "report", "sourceMapsEnabled", "stdin", "title",
]);
// prettier-ignore
absentValues(process.versions, [
  "acorn", "ada", "ares", "brotli", "cldr", "icu", "llhttp", "merve", "napi", "nbytes", "ncrypto", "nghttp2",
  "nghttp3", "ngtcp2", "simdjson", "simdutf", "tz", "undici", "unicode", "uv", "uvwasi", "zlib", "zstd",
], "versions.");
// `entry.js` gives a CommonJS program its `exit` and its `umask`, `printed.js` its outputs a `write`.
// prettier-ignore
absent(process, [
  "_debugEnd", "_debugProcess", "_fatalException", "_getActiveHandles", "_getActiveRequests", "_kill",
  "_linkedBinding", "_rawDebug", "_startProfilerIdleNotifier", "_stopProfilerIdleNotifier", "_tickCallback", "abort",
  "availableMemory", "binding", "chdir", "constrainedMemory", "cpuUsage", "dlopen", "execve", "exit",
  "getActiveResourcesInfo", "initgroups", "kill", "loadEnvFile", "memoryUsage", "openStdin",
  "reallyExit", "ref", "resourceUsage", "setSourceMapsEnabled", "setegid",
  "seteuid", "setgid", "setgroups", "setuid", "threadCpuUsage", "umask", "unref",
]);
for (const stream of [process.stderr, process.stdout]) absent(stream, ["getColorDepth", "hasColors", "write"]);
