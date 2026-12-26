// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * js2's lean `http` (`scripts/node-lib/runtime/lean/`) for a server that uses nothing beyond it: files of the program
 * rather than functions of a library, so that the compiler sees requests and answers together with what handles them.
 */
import { ts } from "../ts-api.js";
import type { LibraryFiles } from "./library-file.js";
import { isMemberName } from "./module-names.js";
import { moduleFile } from "./shipped-modules.js";

export const HTTP = "http";
export const LEAN_PARTS = "lean/";
const START = `${LEAN_PARTS}http`;

const words = (text: string): ReadonlySet<string> => new Set(text.split(/\s+/));

/** Of the module: what it has. Its classes are Node's only by name. */
const MEMBERS = words("METHODS STATUS_CODES createServer maxHeaderSize");

/** Node's modules that no request, answer or server goes to: those of js2 are no streams and no emitters of Node. */
const BESIDE = words(
  `assert assert/strict buffer constants fs fs/promises http os path path/posix path/win32 perf_hooks punycode
  querystring string_decoder sys timers timers/promises url util util/types`,
);

/** Names of members that requests, answers, sockets and servers of Node have and these lack (#9510). */
const LACKING = words(
  `addTrailers assignSocket bufferSize bytesRead bytesWritten chunkedEncoding client closed compose connecting cork
  detachSocket dropMaxConnection eventNames getConnections getMaxListeners getRawHeaderNames headersDistinct
  localAddress localFamily localPort maxConnections maxHeadersCount maxRequestsPerSocket pipe prependListener
  prependOnceListener rawListeners rawTrailers read readable readableAborted readableDidRead readableEncoding
  readableFlowing readableHighWaterMark readableLength readableObjectMode readyState ref resetAndDestroy
  setMaxListeners setTimeout signal strictContentLength toArray trailers trailersDistinct uncork unpipe unref
  useChunkedEncodingByDefault wrap writable writableAborted writableCorked writableHighWaterMark writableLength
  writableNeedDrain writableObjectMode writeEarlyHints writeHeader writeInformation writeProcessing
  allowHalfOpen highWaterMark insecureHTTPParser joinDuplicateHeaders noDelay optimizeEmptyRequests
  rejectNonStandardBodyWrites requireHostHeader shouldUpgradeCallback uniqueHeaders
  _events _handle _hasBody _header _headerSent _headers _implicitHeader _readableState _send _sent100 _writableState`,
);
const LACKING_EVENTS = words(
  "checkContinue checkExpectation clientError connect connection dropRequest lookup pipe readable ready unpipe upgrade",
);
/** What it takes in the objects for `createServer` and `listen`. */
const OPTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  createServer: words("headersTimeout keepAliveTimeout keepAliveTimeoutBuffer requestTimeout"),
  listen: words("host port"),
};
const ENCODING = /^(utf-?8|latin1)$/i;
const PORT = /^\d+$/;
const LISTENS = /^(addListener|off|on|once|removeListener)$/;

const isText = (node: ts.Node | undefined): node is ts.StringLiteralLike =>
  node !== undefined && ts.isStringLiteralLike(node);

/** Whether a call of a member `name` with these `args` asks for something that is not there. */
function isCallBeyond(name: string, args: readonly ts.Expression[]): boolean {
  const [first] = args;
  if (LISTENS.test(name)) return !isText(first) || LACKING_EVENTS.has(first.text);
  if (name === "setEncoding") return !isText(first) || !ENCODING.test(first.text);
  // A path.
  if (name === "listen" && isText(first)) return !PORT.test(first.text);
  const options = OPTIONS[name];
  if (options === undefined || first === undefined || !ts.isObjectLiteralExpression(first)) return false;
  return first.properties.some(({ name: key }) => key === undefined || !options.has(key.getText()));
}

/** Whether `source` names something that a server of Node has and the lean one lacks, of whatever object. */
function goesBeyond(source: ts.SourceFile): boolean {
  const visit = (node: ts.Node): boolean => {
    if (ts.isIdentifier(node)) return isMemberName(node) && LACKING.has(node.text);
    if (
      ts.isElementAccessExpression(node) &&
      isText(node.argumentExpression) &&
      LACKING.has(node.argumentExpression.text)
    )
      return true;
    if (ts.isBindingElement(node) && !node.propertyName && LACKING.has(node.name.getText())) return true;
    if (ts.isCallExpression(node)) {
      const { expression: callee } = node;
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : callee.getText();
      if (isCallBeyond(name, node.arguments)) return true;
    }
    return ts.forEachChild(node, visit) ?? false;
  };
  return visit(source);
}

/** Whether the lean `http` does for a program that takes these `members` of it and the modules `ids` of Node. */
export const isLeanEnough = (
  members: ReadonlySet<string> | "all",
  ids: Iterable<string>,
  files: Readonly<Record<string, string>>,
): boolean =>
  members !== "all" &&
  [...members].every((name) => MEMBERS.has(name)) &&
  [...ids].every((id) => BESIDE.has(id)) &&
  !Object.entries(files).some(([name, text]) =>
    goesBeyond(ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true)),
  );

/** What only Node's `Buffer` has, not the bytes that js2 gives a program by itself. */
const OF_BUFFER =
  /^(Buffer|base64(url)?|binary|ascii|ucs-?2|utf-?16le|compare|copy|equals|inspect|latin1Slice|readU?Int\w+|read(BigU?Int|Double|Float)\w+|swap\d\d|toJSON|write(BigU?Int|Double|Float|U?Int)\w+)$/;
export const namesBuffer = (names: ReadonlySet<string>): boolean => [...names].some((name) => OF_BUFFER.test(name));

/** Another part, or a module of Node, as js2's parts ask for it. */
const LOAD = String.raw`(requireBuiltin|(?:requireBuiltin\.library\.|library\.)?internalBinding|require)\("([\w/-]+)"\)`;
const TAKES = new RegExp(String.raw`^const (\{[^}]*\}) =\s*${LOAD};$`, "gm");
const RUNS = new RegExp(`^${LOAD};$`, "gm");
/** The end of a part that puts its exports together step by step. */
const WHOLE = "\nconst whole = module.exports;\nexport { whole };\n";
const EXPORTS = /^module\.exports = (\{[\w\s,]*\});$/m;

/** The files of the lean `http` by name, with Node's `Buffer` or js2's own. */
export function leanHttpFiles(library: LibraryFiles, hasNodesBuffer: boolean): Record<string, string> {
  const files: Record<string, string> = {};
  const standIns = new Map([
    ["bindings/timers", "lean/http/timers"],
    ...(hasNodesBuffer ? [] : [["lean/http/buffer", "lean/http/small-buffer"] as const]),
  ]);
  const load = (loader: string, name: string): string => {
    // One of Node's own modules.
    if (loader === "require") return moduleFile(name);
    const asked = loader === "requireBuiltin" ? name : `bindings/${name}`;
    const part = standIns.get(asked) ?? asked;
    const file = moduleFile(part);
    files[file] ??= asModule(library.runtime(part)!);
    return file;
  };
  /** The ES module for a part that is written as Node's files are. */
  const asModule = (text: string): string => {
    let count = 0;
    const body = text
      .replace("const { library } = requireBuiltin;\n", "")
      .replace(TAKES, (_, names: string, loader: string, name: string) => {
        const file = load(loader, name);
        if (loader === "require" || !files[file]!.endsWith(WHOLE))
          return `import ${names} from ${JSON.stringify(file)};`;
        const whole = `part${count++}`;
        return `import { whole as ${whole} } from ${JSON.stringify(file)};\nconst ${names} = ${whole};`;
      })
      .replace(RUNS, (_, loader: string, name: string) => `import ${JSON.stringify(load(loader, name))};`)
      .replace(EXPORTS, "export $1;");
    if (!body.includes("module.exports")) return `// @ts-nocheck\n${body}`;
    return `// @ts-nocheck\nconst module = { exports: {} };\n${body}${WHOLE}`;
  };
  load("requireBuiltin", START);
  return files;
}

/** The module `http` for a program that takes the members `names` of it; one that the lean one lacks is a type. */
export function leanHttpModule(names: ReadonlySet<string>): string {
  const [values, types] = [true, false].map((isValue) => [...names].filter((name) => MEMBERS.has(name) === isValue));
  const list = values!.join(", ");
  return `// @ts-nocheck
import { ${list} } from ${JSON.stringify(moduleFile(START))};
${types!.map((name) => `const ${name} = undefined;\n`).join("")}export { ${[...names].join(", ")} };
export default { ${list} };
`;
}
