// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) `process` and `node:fs` for a WASI command: the modules of `src/stdlib/system` with what a program uses of them. */
import { ITERATION } from "../node-library/provided-modules.js";
import { HOST_AREA } from "../runtime/platform/wasi/host-area.js";
import { LOADER_EXPORT } from "../shared/contracts/cjs-loader-abi.js";
import { VALUE_BRIDGE_PREFIX } from "../shared/contracts/value-bridge-abi.js";
import {
  ENDING,
  ENVIRONMENT,
  EXIT_COMMAND,
  FILES,
  INPUT,
  MEMORY,
  OUTPUT,
  PLACES,
  STREAMS,
  TEXT,
} from "../stdlib/generated/system-library.js";

interface Member {
  /** The parts that its code needs. */
  readonly parts: readonly string[];
  /** The member in an object literal. */
  readonly code: string;
}

/** What the parts that talk to the system share. */
const CORE = [MEMORY, TEXT];
const STATUS = [MEMORY, EXIT_COMMAND, ENDING];
/** Every part, behind those it uses while it starts. */
const PARTS = [...CORE, STREAMS, PLACES, FILES, ENVIRONMENT, EXIT_COMMAND, ENDING, OUTPUT, INPUT];

const PROCESS_MEMBERS: Readonly<Record<string, Member>> = {
  argv: { parts: [...CORE, ENVIRONMENT], code: "get argv() { return programArguments(); }" },
  env: { parts: [...CORE, ENVIRONMENT], code: "get env() { return commandEnvironment; }" },
  exit: { parts: STATUS, code: "exit" },
  exitCode: {
    parts: STATUS,
    code: "get exitCode() { return exitCode(); }, set exitCode(code) { setExitCode(code); }",
  },
  stdin: { parts: [...CORE, STREAMS, INPUT], code: "stdin: new Input()" },
  stdout: { parts: [...CORE, STREAMS, OUTPUT], code: "stdout: new Output(1)" },
  stderr: { parts: [...CORE, STREAMS, OUTPUT], code: "stderr: new Output(2)" },
  nextTick: {
    parts: [],
    code: "nextTick(callback, ...args) { Promise.resolve().then(() => { callback(...args); }); }",
  },
  platform: { parts: [], code: 'platform: "wasi"' },
  cwd: { parts: [...CORE, ENVIRONMENT], code: "cwd() { return commandDirectory; }" },
};

const OUTPUT_MEMBERS: ReadonlySet<string> = new Set(["fd", "write"]);
/** Of the standard streams: what `Output` and `Input` (`src/stdlib/system`) have of Node's. */
export const STREAM_MEMBERS: Readonly<Record<string, ReadonlySet<string>>> = {
  // prettier-ignore
  stdin: new Set([
    "addListener", "destroy", "fd", "isPaused", "off", "on", "once", "pause", "read", "readableEnded",
    "removeAllListeners", "removeListener", "resume", "setEncoding", ITERATION,
  ]),
  stdout: OUTPUT_MEMBERS,
  stderr: OUTPUT_MEMBERS,
};

const FILE_FUNCTIONS = [
  "appendFileSync",
  "closeSync",
  "existsSync",
  "openSync",
  "readFileSync",
  "readSync",
  "writeFileSync",
  "writeSync",
];

/** The members of each module that a command has. */
export const SYSTEM_MODULES = {
  process: Object.keys(PROCESS_MEMBERS),
  fs: FILE_FUNCTIONS,
} as const satisfies Record<string, readonly string[]>;
export type SystemModule = keyof typeof SYSTEM_MODULES;

export const PROCESS = `${VALUE_BRIDGE_PREFIX}process`;
// The bootstrap accessor is enumerable and non-configurable. The constructor names its receiver on failure.
const LOCK_EXIT_CODE = `Object.setPrototypeOf(${PROCESS}, (function process() {}).prototype);
Object.defineProperty(${PROCESS}, "exitCode", { configurable: false });\n`;
export const systemFile = (module: SystemModule | "system"): string => `${VALUE_BRIDGE_PREFIX}node_${module}.js`;

const listed = (names: Iterable<string>): string => [...names].join(", ");

/** The texts of the modules and of what they share, for a program that uses these members of them. */
export function systemTexts(
  used: Readonly<Record<SystemModule, ReadonlySet<string>>>,
  loaders: ReadonlySet<SystemModule>,
  evaluation = false,
): Readonly<Record<SystemModule | "system", string>> {
  // Snapshot launch metadata before exposing the mutable environment to guest code.
  const cwd = used.process.has("cwd");
  const directory = !cwd
    ? ""
    : evaluation
      ? `const evalRecord = programEnvironment().JS2_WASI_EVAL;\nconst commandDirectory = evalRecord === undefined ? "/" : JSON.parse(evalRecord).cwd;\n`
      : `const commandDirectory = programEnvironment().JS2_WASI_CWD ?? "/";\n`;
  const environment = used.process.has("env")
    ? `const commandEnvironment = programEnvironment();
if (commandEnvironment.JS2_WASI_EXEC_PATH) {
  delete commandEnvironment.JS2_WASI_EXEC_PATH;
  delete commandEnvironment.JS2_WASI_SPAWN_FD;
  delete commandEnvironment.JS2_WASI_EXEC_ARGV;
  delete commandEnvironment.JS2_WASI_TOTAL_MEMORY;
  delete commandEnvironment.JS2_WASI_CWD;
  delete commandEnvironment.JS2_WASI_TCP_FD;
  delete commandEnvironment.JS2_WASI_IPC_FD;
  delete commandEnvironment.JS2_WASI_PIPES;
}
`
    : "";
  const members = [...used.process].map((name) => PROCESS_MEMBERS[name]!);
  const needed = new Set(members.flatMap(({ parts }) => parts));
  if (used.fs.size > 0) for (const part of [...CORE, STREAMS, PLACES, FILES]) needed.add(part);
  const from = `from "${systemFile("system")}";\n`;
  const functions = listed(used.fs);
  const loader = (id: SystemModule, value: string) =>
    loaders.has(id) ? `export function ${LOADER_EXPORT}() { return ${value}; }\n` : "";
  return {
    system: `const [SHARED, SHARED_SIZE] = [${HOST_AREA.system.start}, ${HOST_AREA.system.size}];
${PARTS.filter((part) => needed.has(part)).join("")}
${directory}${environment}const ${PROCESS} = { ${listed(members.map(({ code }) => code))} };
${used.process.has("exitCode") ? LOCK_EXIT_CODE : ""}export { ${listed([PROCESS, ...used.fs])} };
`,
    process: `import { ${PROCESS} } ${from}export { ${PROCESS} as default };
${[...used.process].map((name) => `export const ${name} = ${PROCESS}.${name};\n`).join("")}${loader("process", PROCESS)}`,
    fs: `import { ${functions} } ${from}export { ${functions} };
const all = { ${functions} };
export { all as default };
${loader("fs", "all")}`,
  };
}
