// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { RealmMethod } from "./realm-method.js";

/** Console methods served by the native output providers and existing host adapters. */
export const CONSOLE_METHODS = ["log", "warn", "error", "info", "debug"] as const;
export const CONSOLE_METHOD_NAMES: ReadonlySet<string> = new Set(CONSOLE_METHODS);

/** Output is native. Demanded realm libraries install createTask and assert before user code runs. */
export const CONSOLE_OBJECT = Object.freeze({
  name: "console",
  methods: [
    ...CONSOLE_METHODS.map((name): RealmMethod => [name, 0, ["Formatter"]]),
    ["createTask", 0, ["OrdinaryObjectCreate"]],
    ["assert", 0, ["ToBoolean", "Call"]],
  ],
  nativeMethods: CONSOLE_METHODS,
  // Other host members must still abort on read instead of answering undefined.
  identityOnly: [...CONSOLE_METHODS, "createTask", "assert"],
  enumerable: true,
  tagged: true,
} as const);

/** Symbolic native-console callable ABI, shared by the IR producer and provider. */
export const IR_CONSOLE_SINK_APPEND_FN = "__ir_console_sink_append";
export const IR_CONSOLE_STDERR_APPEND_FN = "__ir_console_stderr_append";
export const IR_CONSOLE_FORMAT_VALUE_FN = "__ir_console_format_value";

/** The directives node's `util.format` replaces; any other `%` prints as it is. */
export const FORMAT_DIRECTIVES: readonly string[] = ["%s", "%d", "%i", "%f", "%j", "%o", "%O", "%c", "%%"];

export const holdsFormatDirective = (text: string): boolean =>
  FORMAT_DIRECTIVES.some((directive) => text.includes(directive));

/** (#9664) The key of the function that shows the console structs, in the object that such a call has for its `this`. */
export const STRUCT_VIEW = "js2:structs";
