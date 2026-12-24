// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The `process` that Node's own modules see. The build names `cwd`: a js2 program has no working directory. What js2
// lacks of Node 24's `process` is declared below; a program's own files never get this object.
let nextTick;
const process = {
  platform: "linux",
  arch: "x64",
  version: "v24.24.0",
  // js2 has none of the other two. Node has no such key then either, but the build asks for a word on each one read.
  versions: { node: "24.24.0", amaro: undefined, openssl: undefined },
  features: {},
  env: {},
  noDeprecation: undefined,
  throwDeprecation: undefined,
  traceDeprecation: undefined,
  traceProcessWarnings: undefined,
  release: { name: "node" },
  // js2 has no process id.
  pid: 0,
  argv0: undefined,
  // No exit listener runs, so no code runs while the program ends.
  _exiting: false,
  cwd: () => cwd,
  // js2 has no such streams; Node's modules ask whether one is a terminal, to color their messages.
  stderr: { isTTY: false, columns: undefined },
  stdout: { isTTY: false, columns: undefined },
  nextTick(...args) {
    nextTick ??= requireBuiltin("internal/process/task_queues").setupTaskQueue().nextTick;
    nextTick(...args);
  },
  emitWarning(...args) {
    requireBuiltin("internal/process/warning").emitWarning(...args);
  },
};
module.exports = process;

// Node's `process` is an EventEmitter from the start (`setupProcessObject`, `setupWarningHandler`). This one becomes one
// when its first listener or event comes, so that a program without any does not load `events`.
// prettier-ignore
const LISTENER_METHODS = [
  "addListener", "emit", "eventNames", "getMaxListeners", "listenerCount", "listeners", "off", "on", "once",
  "prependListener", "prependOnceListener", "rawListeners", "removeAllListeners", "removeListener", "setMaxListeners",
];
function becomeEmitter() {
  for (const name of LISTENER_METHODS) delete process[name];
  const EventEmitter = requireBuiltin("events");
  Object.setPrototypeOf(process, EventEmitter.prototype);
  EventEmitter.call(process);
  process.on("warning", requireBuiltin("internal/process/warning").onWarning);
}
for (const name of LISTENER_METHODS)
  process[name] = (...args) => {
    becomeEmitter();
    return process[name](...args);
  };

// prettier-ignore
absentValues(process, [
  "_eval", "_preload_modules", "allowedNodeEnvironmentFlags", "argv", "config", "debugPort", "domain", "execArgv",
  "execPath", "exitCode", "finalization", "moduleLoadList", "ppid", "report", "sourceMapsEnabled", "stdin", "title",
]);
// prettier-ignore
absentValues(process.features, [
  "cached_builtins", "debug", "inspector", "ipv6", "openssl_is_boringssl", "quic", "require_module", "tls", "tls_alpn",
  "tls_ocsp", "tls_sni", "typescript", "uv",
], "features.");
// prettier-ignore
absent(process, [
  "_debugEnd", "_debugProcess", "_fatalException", "_getActiveHandles", "_getActiveRequests", "_kill",
  "_linkedBinding", "_rawDebug", "_startProfilerIdleNotifier", "_stopProfilerIdleNotifier", "_tickCallback", "abort",
  "availableMemory", "binding", "chdir", "constrainedMemory", "cpuUsage", "dlopen", "execve", "exit",
  "getActiveResourcesInfo", "getBuiltinModule", "getegid", "geteuid", "getgid", "getgroups", "getuid",
  "hasUncaughtExceptionCaptureCallback", "hrtime", "initgroups", "kill", "loadEnvFile", "memoryUsage", "openStdin",
  "reallyExit", "ref", "resourceUsage", "setSourceMapsEnabled", "setUncaughtExceptionCaptureCallback", "setegid",
  "seteuid", "setgid", "setgroups", "setuid", "threadCpuUsage", "umask", "unref", "uptime",
]);
for (const stream of [process.stderr, process.stdout]) absent(stream, ["getColorDepth", "hasColors", "write"]);
