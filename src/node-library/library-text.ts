// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Node's own modules as program text: what `cut-files.ts` leaves of each file of `lib/`, in the function Node wraps it
 * in, behind a loader and js2's own bindings (`scripts/node-lib/runtime/`). The text is one expression, a `require` for
 * those modules.
 */
import { type CutLibrary, cutFiles, type OwnPart } from "./cut-files.js";
import type { LazyExports, LibraryFile, LibraryFiles, Mentions } from "./library-file.js";
import { GET_BUILTIN, PROCESS, RUNS_TEXT } from "./module-names.js";
import { type ModuleUses, outlineOf } from "./outline.js";
import { primordialsText } from "./primordials.js";

/** The parameters of the function around each file of `lib/` (`BuiltinLoader::LookupAndCompile`). */
export const LIBRARY_PARAMETERS = "exports, require, module, process, internalBinding, primordials";

export const wrap = (parameters: string, body: string): string => `function (${parameters}) {\n${body}\n}`;

/** The files Node runs for each context, before its loader, and what they get. */
const PER_CONTEXT = "internal/per_context/";
const PER_CONTEXT_PARAMETERS = "exports, primordials, privateSymbols, perIsolateSymbols";

/** The file `id` of `lib/` as the function Node makes of it, for each context called as every other. */
export const wrapLibraryFile = (text: string, id = ""): string =>
  id.startsWith(PER_CONTEXT)
    ? wrap(
        LIBRARY_PARAMETERS,
        `(${wrap(PER_CONTEXT_PARAMETERS, text)})(exports, primordials, internalBinding("util").privateSymbols, internalBinding("symbols"));`,
      )
    : wrap(LIBRARY_PARAMETERS, text);

/** What `runtime/<name>.js` exports, as an expression. */
export const own = (library: LibraryFiles, name: string): string =>
  `(${wrap("module", `${library.runtime(name)}\nreturn module.exports;`)})({ exports: {} })`;

export const table = (entries: readonly (readonly [string, string])[]): string =>
  `{\n${entries.map(([key, value]) => `${JSON.stringify(key)}: ${value}`).join(",\n")}\n}`;

/** js2's binding `name`, or undefined when there is none. */
export const bindingSource = (library: LibraryFiles, name: string): string | undefined =>
  library.runtime(`bindings/${name}`);

/** The parameters of the function around each part of js2's own: a binding, or a file that stands for one of `lib/`. */
export const PART_PARAMETERS = "module, absent, absentValues, requireBuiltin";

/** By this module a program asks for any binding by its name. */
const BINDINGS_MODULE = "internal/test/binding";

/** What `process.emitWarning` loads: for a public module that calls it, and for the functions `util` deprecates. */
const WARNINGS = ["internal/process/warning", "internal/process/task_queues", "internal/console/global", "events"];

/** What `process` loads at the first use of its members. */
const processParts = (mentions: Mentions): readonly string[] =>
  mentions("hrtime") ? [...WARNINGS, "internal/process/per_thread"] : WARNINGS;

/** By a file of `lib/`: those that ordinary calls of it load at their first use (`util.isDeepStrictEqual`). */
const FIRST_USE: ReadonlyMap<string, readonly string[]> = new Map([
  ["util", ["internal/util/comparisons", ...WARNINGS]],
  ["assert", ["internal/util/comparisons"]],
  ["internal/console/constructor", ["internal/util/colors", ...WARNINGS]],
  ["domain", ["internal/promise_hooks"]],
  ["internal/fs/glob", ["internal/deps/minimatch/index"]],
  // The files of the algorithms whose keys js2 can make.
  [
    "internal/crypto/webcrypto",
    ["webidl", "mac", "aes", "chacha20_poly1305", "hkdf", "pbkdf2"].map((name) => `internal/crypto/${name}`),
  ],
  // UTF-16, in a Node without ICU.
  ["internal/encoding", ["string_decoder"]],
  ["internal/abort_controller", ["internal/per_context/domexception"]],
  ["internal/perf/usertiming", ["internal/per_context/domexception"]],
  // The binding that runs texts as modules does.
  ["internal/modules/cjs/loader", ["path", "internal/validators"]],
  // `process` becomes an emitter when it loads.
  ["internal/process/promises", WARNINGS],
  ["internal/streams/end-of-stream", ["async_hooks"]],
  ["internal/timers", ["internal/perf/utils", "internal/process/task_queues"]],
  // Every error with a code: `path.join(1)`.
  ["internal/errors", ["internal/v8/startup_snapshot"]],
  // It asks of every object whether it is a URL.
  ["internal/util/inspect", ["internal/url"]],
  ["events", ["internal/events/symbols"]],
  // A subscriber that throws does so behind the others.
  ["diagnostics_channel", ["internal/process/task_queues"]],
  // `AsyncContextFrame.enabled`
  ["internal/async_local_storage/async_context_frame", ["internal/options"]],
  // Each test asks for them; its results go through the reporter that Node takes without an option.
  [
    "internal/test_runner/harness",
    [
      "internal/async_local_storage/async_context_frame",
      "internal/process/per_thread",
      "internal/test_runner/assert",
      "internal/test_runner/reporter/spec",
      "internal/test_runner/snapshot",
    ],
  ],
  ["net", ["dns"]],
  ["dgram", ["cluster", "dns"]],
  ["internal/readline/interface", ["internal/readline/emitKeypressEvents"]],
  // It warns when it loads.
  [BINDINGS_MODULE, WARNINGS],
]);

const WEB_ADAPTERS: LazyExports = { name: "internal/webstreams/adapters", members: ["fromWeb", "toWeb"] };

/** By a file of `lib/`: the modules behind getters and functions of its exports, in a program that names one of these. */
const FIRST_USE_OF: ReadonlyMap<string, readonly LazyExports[]> = new Map([
  [
    "internal/blob",
    [
      { name: "internal/webstreams/readablestream", members: ["stream", "textStream"] },
      { name: "internal/webstreams/encoding", members: ["textStream"] },
      { name: "internal/per_context/domexception", members: ["openAsBlob"] },
    ],
  ],
  [
    "internal/url",
    [
      { name: "internal/blob", members: ["createObjectURL"] },
      { name: "internal/crypto/random", members: ["createObjectURL"] },
    ],
  ],
  ["path", [{ name: "internal/fs/glob", members: ["matchesGlob"] }]],
  [
    "internal/console/constructor",
    [
      { name: "internal/cli_table", members: ["table"] },
      { name: "internal/readline/callbacks", members: ["clear"] },
      // `process.hrtime`
      { name: "internal/process/per_thread", members: ["time"] },
    ],
  ],
  [
    "test/reporters",
    ["dot", "lcov", "spec", "tap"].map((name) => ({
      name: `internal/test_runner/reporter/${name}`,
      members: [name],
    })),
  ],
  ["crypto", [{ name: "internal/crypto/webcrypto", members: ["webcrypto", "subtle", "getRandomValues"] }]],
  ["internal/crypto/x509", [{ name: "internal/tls/common", members: ["toLegacyObject"] }]],
  ["async_hooks", [{ name: "internal/async_local_storage/async_context_frame", members: ["AsyncLocalStorage"] }]],
  ["internal/util/inspect", [{ name: "buffer", members: ["ArrayBuffer", "SharedArrayBuffer"] }]],
  [
    "events",
    [
      {
        name: "internal/event_target",
        members: ["addAbortListener", "getEventListeners", "listenerCount", "on", "once", "setMaxListeners"],
      },
      { name: "internal/fixed_queue", members: ["on"] },
      { name: "async_hooks", members: ["EventEmitterAsyncResource"] },
    ],
  ],
  [
    "internal/streams/duplex",
    [{ name: "internal/streams/duplexify", members: ["Duplex", "PassThrough", "Transform", "compose"] }, WEB_ADAPTERS],
  ],
  ["internal/streams/readable", [WEB_ADAPTERS]],
  ["internal/streams/writable", [WEB_ADAPTERS]],
  ["internal/webstreams/compression", [{ name: "zlib", members: ["CompressionStream", "DecompressionStream"] }]],
  // Behind getters: `util.promisify(setTimeout)`.
  ["timers", [{ name: "timers/promises", members: ["promises", "promisify"] }]],
  ["dns", [{ name: "internal/dns/promises", members: ["promises"] }]],
  // Its functions that wait take a signal, and listen to it.
  ["timers/promises", [{ name: "internal/event_target", members: ["signal"] }]],
  [
    "internal/crypto/keys",
    ["aes", "cfrg", "chacha20_poly1305", "ec", "mac", "rsa"].map((name) => ({
      name: `internal/crypto/${name}`,
      members: ["toCryptoKey"],
    })),
  ],
  // By the words of the algorithms' names, which may be written small.
  [
    "internal/crypto/webcrypto",
    Object.entries({
      rsa: ["RSA", "RSASSA"],
      ec: ["ECDH", "ECDSA"],
      cfrg: ["Ed25519", "Ed448", "X25519", "X448"],
      diffiehellman: ["ECDH", "X25519", "X448"],
    }).map(([name, words]) => ({
      name: `internal/crypto/${name}`,
      members: [...words, ...words.map((word) => word.toLowerCase())],
    })),
  ],
  ["internal/child_process", [{ name: "internal/child_process/serialization", members: ["fork", "ipc", "cluster"] }]],
  [
    "net",
    [
      { name: "cluster", members: ["cluster"] },
      { name: "internal/blocklist", members: ["BlockList", "blockList"] },
    ],
  ],
  [
    "util",
    [
      { name: "internal/util/debounce", members: ["debounce"] },
      { name: "internal/util/throttle", members: ["throttle"] },
    ],
  ],
  [
    "internal/fs/promises",
    [
      { name: "internal/fs/cp/cp", members: ["cp"] },
      { name: "internal/fs/rimraf", members: ["rm", "rmdir", "mkdtempDisposable"] },
      { name: "internal/fs/streams", members: ["createReadStream", "createWriteStream", "readLines"] },
      { name: "internal/webstreams/readablestream", members: ["readableWebStream"] },
    ],
  ],
  [
    "fs",
    [
      { name: "internal/fs/promises", members: ["promises"] },
      { name: "internal/fs/read/context", members: ["readFile"] },
      { name: "internal/streams/fast-utf8-stream", members: ["Utf8Stream"] },
      { name: "internal/fs/watchers", members: ["watch", "watchFile", "unwatchFile"] },
      { name: "internal/fs/recursive_watch", members: ["watch"] },
      { name: "internal/fs/rimraf", members: ["rm", "rmdir", "mkdtempDisposable"] },
      { name: "internal/fs/cp/cp", members: ["cp", "cpSync"] },
      { name: "internal/fs/cp/cp-sync", members: ["cp", "cpSync"] },
      { name: "util", members: ["cp", "cpSync"] },
      {
        name: "internal/fs/streams",
        members: [
          "createReadStream",
          "createWriteStream",
          "readLines",
          "FileReadStream",
          "FileWriteStream",
          "ReadStream",
          "WriteStream",
        ],
      },
    ],
  ],
]);

/**
 * By a module that loads a file for each group of its members: the files, itself included, of which a program that takes
 * members by name holds only what these ask for, at once or at their first use. Its other words say nothing:
 * `getRandomValues` may be the global `crypto`'s.
 */
const BY_MEMBER: ReadonlyMap<string, readonly string[]> = new Map([["crypto", ["crypto", "internal/crypto/hash"]]]);

/** Whether a file of another of `modules` asks for the module `id`, all of which it may use (`tls` for `crypto`). */
const isAskedByOther = (library: LibraryFiles, id: string, modules: ModuleUses): boolean =>
  library.closure([...modules.keys()].filter((other) => other !== id)).files.some((file) => file.id === id);

/** Those files, cut to what the program takes of `modules`. */
function cutByMember(library: LibraryFiles, modules: ModuleUses): ReadonlyMap<string, LibraryFile> {
  const nothing: OwnPart = { texts: [], process: "", bindingNames: [], binding: () => undefined };
  const cut = [...modules].flatMap(([id, members]) => {
    const files = members === "all" ? undefined : BY_MEMBER.get(id)?.map((name) => library.file(name)!);
    return files && !isAskedByOther(library, id, modules)
      ? cutFiles(files, new Map([[id, members]]), nothing).files
      : [];
  });
  return new Map(cut.map((file) => [file.id, file]));
}

const mentionsNothing: Mentions = () => false;

const loadsHere = (library: LibraryFiles, id: string): boolean => missingParts(library, id).length === 0;

/** What an ordinary use of `file` loads later. */
function firstUses(library: LibraryFiles, file: LibraryFile, mentions: Mentions, isCut: boolean): string[] {
  const { id, process, requires, lazyExports } = file;
  const lazy = file.standIn ? [] : (FIRST_USE_OF.get(id) ?? []);
  const later = isCut
    ? requires.filter(({ lazy }) => lazy)
    : [...lazyExports, ...lazy].filter(({ members }) => members.some(mentions));
  return [
    ...(FIRST_USE.get(id) ?? []),
    ...(!id.startsWith("internal/") && process.includes("emitWarning") ? WARNINGS : []),
    ...later.map(({ name }) => name).filter((name) => loadsHere(library, name)),
  ];
}

/** The files a program with the modules `ids` holds, and the ids `lib/` has no file for. */
function programFiles(
  library: LibraryFiles,
  ids: readonly string[],
  mentions: Mentions,
  cut: ReadonlyMap<string, LibraryFile> = new Map(),
): ReturnType<LibraryFiles["closure"]> {
  const loaded = ids.includes(PROCESS) ? [...ids, ...processParts(mentions)] : ids;
  const { files, missing } = library.closure(loaded, mentions, cut);
  const entered = new Set([...files.map(({ id }) => id), ...missing]);
  const firstUsed = files
    .flatMap((file) => firstUses(library, cut.get(file.id) ?? file, mentions, cut.has(file.id)))
    .filter((id) => !entered.has(id));
  if (firstUsed.length > 0) return programFiles(library, [...ids, ...firstUsed], mentions, cut);
  return { files, missing };
}

/** The files a program with the public modules `ids` holds; `runtime/loader.js` stands for Node's loader. */
export function libraryFiles(
  library: LibraryFiles,
  ids: readonly string[],
  mentions: Mentions = mentionsNothing,
  cut?: ReadonlyMap<string, LibraryFile>,
): LibraryFile[] {
  const { files, missing } = programFiles(library, ids, mentions, cut);
  if (missing.length > 0) throw new Error(`Node's lib has no module ${missing.join(", ")}`);
  return files;
}

/** What loading the module `id` asks for and js2 lacks: modules, and bindings as `internalBinding('x')`. */
export function missingParts(library: LibraryFiles, id: string): string[] {
  const { files, missing } = programFiles(library, [id], mentionsNothing);
  const bindings = files
    .flatMap((file) => file.bindings.filter(({ lazy }) => !lazy).map(({ name }) => name))
    .filter((name) => bindingSource(library, name) === undefined);
  return [...missing, ...new Set(bindings.map((name) => `internalBinding('${name}')`))];
}

/** js2's part of Node, for what it asks of Node's files; `parts` are those that not every program has. */
const ownPart = (
  library: LibraryFiles,
  parts: readonly string[],
  files: readonly LibraryFile[],
  modules: ModuleUses,
  mentions: Mentions,
): OwnPart => ({
  texts: parts.map((name) => ({ name, text: library.runtime(name)! })),
  process: library.runtime("process")!,
  bindingNames: library.bindingNames(),
  binding(name) {
    // Keep optional binding code only with its Node caller, a name that calls it or direct binding access.
    const callers = OPTIONAL_BINDINGS.get(name);
    const isCalled = ({ id }: LibraryFile): boolean =>
      id === BINDINGS_MODULE || (callers!.includes(id) && (!LOADED_BY_NAME.has(id) || modules.has(id)));
    // The names of those two stand in many texts that say nothing, such as addresses.
    const isMentioned = (name: string): boolean => !LOADED_BY_NAME.has(name) && mentions(name);
    if (callers && !callers.some(isMentioned) && !files.some(isCalled)) return undefined;
    return bindingSource(library, name);
  },
});

const SECRET_KEY_JOBS = ["internal/crypto/aes", "internal/crypto/chacha20_poly1305"];
const KEY_PAIR_JOBS = ["keygen", "rsa", "ec", "cfrg"].map((name) => `internal/crypto/${name}`);
const RSA_CIPHERS = ["publicEncrypt", "privateDecrypt", "privateEncrypt", "publicDecrypt"];
/** `http2` loads them for its secure half: only a program that takes one of them itself has a use for it. */
const LOADED_BY_NAME: ReadonlySet<string> = new Set(["https", "tls"]);
const TLS = [...LOADED_BY_NAME, "createSecureServer", "createSecureContext", "TLSSocket", "createSecurePair"];
const CERTIFICATES = ["internal/crypto/x509", "internal/crypto/certificate", ...TLS];
/** What can hold a key of two parts. */
const KEY_PAIRS = [
  ...CERTIFICATES,
  ...["createPrivateKey", "createPublicKey", "internal/crypto/diffiehellman", "internal/crypto/sig"],
  ...KEY_PAIR_JOBS,
  ...RSA_CIPHERS,
];
/** By the binding: the files of Node that call it, and the public functions that do where the file has others too. */
const OPTIONAL_BINDINGS: ReadonlyMap<string, readonly string[]> = new Map([
  ["crypto/cipher-list", ["internal/crypto/cipher", "getCiphers", ...SECRET_KEY_JOBS, ...KEY_PAIRS]],
  ["crypto/ciphers", ["internal/crypto/cipher", ...SECRET_KEY_JOBS, ...KEY_PAIRS]],
  ["crypto/cipher-jobs", SECRET_KEY_JOBS],
  ["crypto/certificates", ["internal/crypto/x509", ...TLS]],
  ...["tls-protocol/suites", "tls/bundled-roots", "tls/roots", "tls/secure-context", "tls/wrap"].map(
    (name) => [name, TLS] as const,
  ),
  ["crypto/signed-requests", ["internal/crypto/certificate"]],
  ["crypto/key-documents", KEY_PAIRS],
  ["crypto/key-pair-jobs", KEY_PAIR_JOBS],
  ["crypto/key-agreement", ["internal/crypto/diffiehellman"]],
  ["crypto/signatures", ["internal/crypto/sig", ...KEY_PAIR_JOBS, ...CERTIFICATES]],
  ["crypto/rsa-ciphers", ["internal/crypto/rsa", ...RSA_CIPHERS]],
  ["cryptography/named-curves", ["getCurves", ...KEY_PAIRS]],
  ["fs/copy", ["internal/fs/cp/cp-sync"]],
  ["messaging/clone", ["internal/perf/usertiming"]],
  ["modules/get-builtin", [GET_BUILTIN]],
  ["modules/builtin-names", [GET_BUILTIN, "internal/modules/cjs/loader"]],
  ["modules/texts", [RUNS_TEXT]],
  ["fs/requests", ["internal/async_hooks"]],
  ["async_wrap/hooks", ["internal/promise_hooks"]],
]);

/** Every member of the modules `ids`. */
export const wholeModules = (ids: Iterable<string>): ModuleUses => new Map([...ids].map((id) => [id, "all"]));

/** Only createHook installs Promise observers. AsyncLocalStorage uses the continuation frame. */
export function observesPromises(modules: ModuleUses): boolean {
  const hooks = modules.get("async_hooks");
  return hooks === "all" || !!hooks?.has("createHook");
}

/** What a program that takes `modules` holds of the library. */
export const shippedFiles = (
  library: LibraryFiles,
  modules: ModuleUses,
  mentions: Mentions,
  parts: readonly string[] = [],
): CutLibrary => {
  // Copying buffer's enumerable properties reads File even when the program
  // never mentions its name. Keep the providers recorded by defineLazyProperties.
  const roots = new Set(modules.keys());
  if (observesPromises(modules)) roots.add("internal/promise_hooks");
  if (modules.get("buffer") === "all") {
    for (const { name } of library.file("buffer")?.lazyExports ?? []) {
      if (loadsHere(library, name)) roots.add(name);
    }
  }
  const files = libraryFiles(library, [...roots], mentions, cutByMember(library, modules));
  return cutFiles(
    files,
    // js2's own parts, and the program behind them, get `process` as a value.
    parts.length > 0 ? new Map([...modules, [PROCESS, "all"]]) : modules,
    ownPart(library, parts, files, modules, mentions),
  );
};

/**
 * By the file: the names that it exports, for those that are not `held` and that a module which the program takes whole
 * loads later. A copy of all its members reads what the program does not mention.
 */
function unnamedFiles(library: LibraryFiles, taken: ModuleUses, held: ReadonlySet<string>): [string, string[]][] {
  const whole = [...taken].flatMap(([id, members]) => (members === "all" ? [library.file(id)] : []));
  const later = whole.flatMap((file) => [
    ...(file?.requires.filter(({ lazy }) => lazy) ?? []),
    ...(file?.lazyExports ?? []),
  ]);
  const names = new Set(later.map(({ name }) => name).filter((name) => !held.has(name)));
  return [...names].map((name) => {
    const file = library.file(name);
    return [name, file ? [...outlineOf(name, file.text).exports.keys()] : []];
  });
}

/**
 * An expression: the function `(gaps, cwd) => require` for what `taken` has of the public modules. What the program
 * asks for beyond the files that load with them, or of a binding js2 lacks, throws and goes to the array `gaps`. An export such as
 * `util.parseArgs`, which loads a module of its own, is there where the program `mentions` it. `parts` names what else of
 * js2's own (`scripts/node-lib/runtime/`) asks for these files.
 */
export function libraryText(
  library: LibraryFiles,
  taken: ModuleUses,
  mentions: Mentions = mentionsNothing,
  parts: readonly string[] = [],
): string {
  const { files, bindings } = shippedFiles(library, taken, mentions, parts);
  const names = new Set(files.flatMap((file) => file.primordials));
  const primordials = primordialsText(library.primordialsSource(), names);
  if (primordials.unknown.length > 0)
    throw new Error(`no definition for the primordials ${primordials.unknown.join(", ")}`);
  const unnamed = unnamedFiles(library, taken, new Set(files.map(({ id }) => id)));
  const [standIns, modules] = [true, false].map((standIn) => files.filter((file) => file.standIn === standIn));
  return `function (gaps, cwd) {
const primordials = { __proto__: null };
(${wrap("primordials", primordials.text)})(primordials);
return ${own(library, "loader")}({
gaps,
primordials,
cwd,
process: ${wrap(PART_PARAMETERS, library.runtime("process")!)},
bindings: ${table(bindings.map(({ name, text }) => [name, wrap(PART_PARAMETERS, text)]))},
unnamed: ${table(unnamed.map(([id, names]) => [id, JSON.stringify(names)]))},
standIns: ${table(standIns!.map(({ id, text }) => [id, wrap(PART_PARAMETERS, text)]))},
builtins: ${table(modules!.map(({ id, text }) => [id, wrapLibraryFile(text, id)]))},
}, ${JSON.stringify(library.ids())});
}`;
}
