// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
export const STREAM_ITER = "--experimental-stream-iter";

/** Node command line arguments whose effects the CommonJS environment can supply. */
const SWITCHES = new Set([
  "--warnings",
  "--deprecation",
  "--trace-warnings",
  "--trace-deprecation",
  "--throw-deprecation",
  "--pending-deprecation",
  "--expose-internals",
  STREAM_ITER,
  // js2 speaks no TLS before 1.2.
  "--tls-min-v1.2",
  "--tls-min-v1.3",
  "--tls-max-v1.2",
  "--tls-max-v1.3",
]);
const REJECTION_MODES = new Set(["none", "warn", "strict", "throw", "warn-with-error-code"]);
type Values = Record<string, boolean | string | string[]>;

export interface StartupOptions {
  /** Node exposes the original spelling, ordering and duplicates to the program. */
  readonly execArgv: readonly string[];
  /** Node's own modules read a separate snapshot, even after a program changes process.execArgv. */
  readonly values: Readonly<Values>;
}

/** Split off the arguments we cannot honor. They must never appear to have taken effect. */
export function startupOptions(args: readonly string[]): { startup: StartupOptions; unsupported: string[] } {
  const execArgv: string[] = [];
  const unsupported: string[] = [];
  const values: Values = {};
  const disabled: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {
      unsupported.push(...args.slice(i));
      break;
    }
    if (!arg.startsWith("--")) {
      unsupported.push(arg);
      continue;
    }
    const equals = arg.indexOf("=");
    const name = (equals < 0 ? arg : arg.slice(0, equals)).replaceAll("_", "-");
    // Node aliases the old experimental switch to --require-module.
    // Only disabling synchronous ES loads is implemented by this runner.
    if (name === "--no-require-module" || name === "--no-experimental-require-module") {
      values["--require-module"] = false;
      execArgv.push(arg);
      continue;
    }
    const positive = name.replace(/^--no-/, "--");
    // Node normalizes underscores after the two dashes. A boolean's spelling alone sets its value,
    // even for --no-warnings=false. Only the options below take a separate argument.
    if (SWITCHES.has(positive)) {
      values[positive] = name === positive;
      execArgv.push(arg);
      continue;
    }
    if (name === "--disable-warning" || name === "--unhandled-rejections") {
      const value = equals < 0 ? args[i + 1] : arg.slice(equals + 1);
      if (
        value &&
        (equals >= 0 || !value.startsWith("-")) &&
        (name === "--disable-warning" || REJECTION_MODES.has(value))
      ) {
        if (name === "--disable-warning") disabled.push(value);
        else values[name] = value;
        execArgv.push(arg);
        if (equals < 0) execArgv.push(args[++i]!);
        continue;
      }
    }
    unsupported.push(arg);
  }
  if (disabled.length > 0) values["--disable-warning"] = disabled;
  return { startup: { execArgv, values }, unsupported };
}
