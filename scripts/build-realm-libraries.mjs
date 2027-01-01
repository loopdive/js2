// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7172) Writes the realm libraries that the compiler ships as JavaScript texts, `src/stdlib/generated/`: the modules of
// the folders in `LIBRARIES` without types, imports, exports and comments. `--check` only says whether the files are current.
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { writeGenerated } from "./lib/generated-library.mjs";
import { linkedModule, SHARED_MODULES, TEMPORAL_MODULES } from "./lib/temporal-library.mjs";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const OWNERS = { system: "wasi/stdlib", "worker-threads": "node/stdlib" };

const declaredNames = (statement) =>
  ts.isVariableStatement(statement)
    ? statement.declarationList.declarations.map(({ name }) => name.text)
    : ts.isFunctionDeclaration(statement)
      ? [statement.name.text]
      : [undefined];

/** (#9628) What `own` uses of the text `shared`, whose functions and constants serve several libraries. */
function usedBy(own, shared) {
  const names = (shared + own).match(/[\w$]+/g) ?? [];
  const isUsed = (name) => name === undefined || names.indexOf(name) !== names.lastIndexOf(name);
  const { statements } = ts.createSourceFile("shared.js", shared, ts.ScriptTarget.ESNext, false);
  const used = statements.filter((statement) => declaredNames(statement).some(isUsed));
  if (used.length === statements.length) return shared;
  return usedBy(own, used.map(({ pos, end }) => `${shared.slice(pos, end).trimStart()}\n`).join(""));
}

/** The text of `modules`, of which those of `shared/` come first. */
function linkedPart(library, modules) {
  const isShared = (module) => module.startsWith("../shared/");
  const source = (module) => {
    if (module.startsWith("../")) return module.slice(3);
    const owner = OWNERS[library];
    return owner ? `../${owner}/${library}/${module}` : `${library}/${module}`;
  };
  const textOf = (names) => names.map((module) => linkedModule(source(module))).join("");
  const own = textOf(modules.filter((module) => !isShared(module)));
  return usedBy(own, textOf(modules.filter(isShared))) + own;
}

/** Each library: its modules by the constant that holds their text, a module after those it uses while it starts. */
const LIBRARIES = {
  console: {
    CONSOLE_TASKS: ["tasks"],
    CONSOLE_ASSERT: ["assert"],
    CONSOLE_INSPECTION: [
      ...[
        "text",
        "layout",
        "built-ins",
        "class-name",
        "class-prefix",
        "structs",
        "printer",
        "primitive",
        "function-text",
        "inspect",
      ],
      ...["error-kind", "opaque-kinds"],
    ],
    CONSOLE_CUSTOM_TEXTS: ["custom-text"],
    CONSOLE_COLLECTIONS: ["collection-kinds"],
    CONSOLE_DATES: ["date-kind"],
    CONSOLE_REGEXPS: ["regexp-kind"],
    CONSOLE_BINARIES: ["binary-kinds"],
    CONSOLE_WRAPPERS: ["wrapper-kinds"],
    CONSOLE_OUTPUT: ["writes-itself", "json", "format", "index"],
  },
  iterator: {
    JOINT_ITERATION: [...SHARED_MODULES.map((module) => `../${module}`), ...["records", "joint-iteration"]],
  },
  "run-time-code": {
    RUN_TIME_CODE: ["wire", "membrane", "host", "globals"],
    RUN_TIME_CODE_REFUSED: ["refused", "globals"],
    // The engine runs it, not the program.
    GUEST: ["wire", "membrane", "guest"],
  },
  "shadow-realm": {
    SHADOW_REALM: [...SHARED_MODULES.map((module) => `../${module}`), "index"],
  },
  timers: {
    TIMERS: ["index"],
    PERFORMANCE: ["performance"],
    TIME_ORIGIN: ["time-origin"],
    MICROTASKS: ["microtasks"],
  },
  encoding: {
    TEXT_DECODER: ["utf8", "decoder"],
    TEXT_ENCODER: ["utf8", "encoder"],
  },
  web: {
    WEB_VALUES: ["values"],
    WEB_URLS: ["percent-encoding", "domain", "url-host", "url-record", "search-params", "url"],
    WEB_UTF8: ["../encoding/utf8", "utf8-text"],
    WEB_HEADERS: ["headers"],
    WEB_EXCEPTION: ["dom-exception"],
    WEB_BASE64: ["base64"],
    WEB_CLONE: ["cloneable", "structured-clone"],
    WEB_EVENTS: ["events"],
    WEB_EVENT_HANDLERS: ["event-handler"],
    WEB_ABORT: ["abort"],
    WEB_STREAM_QUEUE: ["stream-queue"],
    WEB_STREAMS: ["pipe", "streams"],
    WEB_WRITABLE_STREAMS: ["writable-streams"],
    WEB_PORTS: ["message-port"],
    WEB_BLOBS: ["blob"],
    WEB_FORMS: ["form-data"],
    WEB_CRYPTO: [
      ...["random", "equal-bytes", "block-hasher", "constants", "sha1", "sha256", "hmac"].map(
        (name) => `../cryptography/${name}`,
      ),
      "crypto",
    ],
    WEB_MESSAGES: ["body", "request", "response"],
    WEB_FETCH: ["fetch"],
    WEB_NODE_BLOBS: ["../../node/stdlib/web/node-blob"],
    WEB_BLOB_FETCH: ["../../node/stdlib/web/blob-fetch"],
    WEB_HTTP_FETCH: ["../../node/stdlib/web/http-fetch"],
  },
  "worker-threads": {
    WORKER_THREADS: [
      ...["../web/values", "../web/cloneable"],
      ...["message-bytes", "message-values", "channel", "emitter", "index"],
    ],
  },
  lockdown: { LOCKDOWN: ["realm", "harden", "options", "tame", "index"] },
  system: {
    MEMORY: ["memory"],
    TEXT: ["../encoding/utf8", "text-coding"],
    STREAMS: ["streams"],
    PLACES: ["places"],
    FILES: ["files"],
    ENVIRONMENT: ["environment"],
    EXIT_COMMAND: ["exit-command"],
    ENDING: ["ending"],
    OUTPUT: ["output"],
    INPUT: ["input"],
  },
  temporal: { TEMPORAL: TEMPORAL_MODULES.map((name) => `../${name}`) },
  webgpu: {
    WEBGPU: ["request", "values", "errors", "buffer", "pipelines", "commands", "device"],
  },
};

/**
 * `text` for a file that TypeScript checks: there an empty array holds `never` and an absent field stays `undefined`,
 * while an element of `Array()` is of any type.
 */
const checkable = (text) =>
  text.replace(/= \[\]/g, "= Array()").replace(/(: |return )undefined(?=[,;])/g, "$1Array()[0]");

function generatedFile(library, parts) {
  const root = OWNERS[library] ?? "stdlib";
  const constants = Object.entries(parts).map(([name, modules]) => {
    const linked = linkedPart(library, modules);
    return `export const ${name} = ${JSON.stringify(name.startsWith("ORDINARY_") ? checkable(linked) : linked)};\n`;
  });
  const text = `// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Generated from src/${root}/${library} by scripts/build-realm-libraries.mjs. Do not edit.
${constants.join("")}`;
  return { path: join(SRC, root, "generated", `${library}-library.ts`), text };
}

const files = Object.entries(LIBRARIES).map((entry) => generatedFile(...entry));
await writeGenerated(files, "scripts/build-realm-libraries.mjs");
