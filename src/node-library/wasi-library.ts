// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * js2's part of Node for a WASI command: `runtime/wasi/` in place of the parts of the same name, which reach the host by
 * the binding `wasi`. That one is the library of `process` and `node:fs` of a command (`src/stdlib/system`).
 */
import { HOST_AREA } from "../runtime/platform/wasi/host-area.js";
import { WASI } from "../runtime/platform/wasi/system-calls.js";
import { HOST_CALL_PARAMETERS, hostModule } from "../shared/contracts/system-calls.js";
import { VALUE_BRIDGE_PREFIX } from "../shared/contracts/value-bridge-abi.js";
import { ENVIRONMENT, EXIT_COMMAND, MEMORY, PLACES, STREAMS, TEXT } from "../stdlib/generated/system-library.js";
import type { LibraryFiles } from "./library-file.js";

/**
 * Each call of WASI as a function of its own: only a call by the name itself reaches the host. `calls` has them once more
 * for `fs`, which hands some on as values.
 */
const CALLS = Object.entries(HOST_CALL_PARAMETERS).filter(([name]) => hostModule(name) === WASI);
const CALL_NAMES = CALLS.map(([name]) => name).join(", ");
const FUNCTIONS = CALLS.map(([name, types]) => {
  const parameters = types.map((_, index) => `p${index}`).join(", ");
  return `const ${name} = (${parameters}) => ${VALUE_BRIDGE_PREFIX}${name}(${parameters});\n`;
});

const BINDING = `const [SHARED, SHARED_SIZE] = [${HOST_AREA.system.start}, ${HOST_AREA.system.size}];
${MEMORY}${TEXT}${STREAMS}${PLACES}${ENVIRONMENT}${EXIT_COMMAND}
${FUNCTIONS.join("")}const calls = { ${CALL_NAMES} };
const load = (address) => ${VALUE_BRIDGE_PREFIX}load(address);
const loadWord = (address) => ${VALUE_BRIDGE_PREFIX}load_word(address);
const [WAITS, MOST_WAITS] = [${HOST_AREA.waits.start}, ${HOST_AREA.waits.most}];
module.exports = { calls, ${CALL_NAMES}, load, loadWord, WORDS, BYTES, BYTES_SIZE, WAITS, MOST_WAITS, loadBytes, storeNumber, storeBytes,
loadText, storeText, ERROR, check, locate, storePath, readBytes, writeBytes, textAt, decode, encode, Buffer,
programArguments, programEnvironment, exitCommand,
CREATE, DIRECTORY_ONLY, EXCLUSIVE, TRUNCATE, APPEND, MAY_READ, MAY_WRITE, MAY_ASK };
`;

export const WASI_PARTS = "wasi/";

/** The texts of `runtime(name)` for a command, where `text(name)` are js2's parts by name. */
export const wasiRuntime =
  (text: LibraryFiles["runtime"]): LibraryFiles["runtime"] =>
  (name) =>
    name === "bindings/wasi" ? BINDING : (text(`${WASI_PARTS}${name}`) ?? text(name));
