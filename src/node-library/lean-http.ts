// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * js2's lean `http` (`scripts/node-lib/runtime/lean/`) for a server that uses nothing beyond it: files of the program
 * rather than functions of a library, so that the compiler sees requests and answers together with what handles them.
 */
import { skipOuterExpressions } from "../shared/binding-writes.js";
import { ts } from "../ts-api.js";
import type { LibraryFiles } from "./library-file.js";
import { isMemberName } from "./module-names.js";
import { moduleFile } from "../shared/contracts/node-library-files.js";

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
  setMaxListeners setTimeout signal strictContentLength timeout toArray trailers trailersDistinct uncork unpipe unref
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

/** Members that are the socket. */
const SOCKETS = words("connection socket");
/** What a socket of a request or an answer has. */
const SOCKET = words(
  `addListener destroy destroySoon destroyed emit off on once remoteAddress remoteFamily remotePort removeListener
  setKeepAlive setNoDelay`,
);

const isText = (node: ts.Node | undefined): node is ts.StringLiteralLike =>
  node !== undefined && ts.isStringLiteralLike(node);

/** The member that `node` names of an object, also as `object["name"]`. */
function memberOf(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return ts.isElementAccessExpression(node) && isText(node.argumentExpression)
    ? node.argumentExpression.text
    : undefined;
}

/** Whether a call of a member or function `name` with these `args` asks for something that is not there. */
function isCallBeyond(name: string, args: readonly ts.Expression[]): boolean {
  const [first] = args;
  if (LISTENS.test(name)) return !isText(first) || LACKING_EVENTS.has(first.text);
  if (name === "setEncoding") return !isText(first) || !ENCODING.test(first.text);
  // A path.
  if (name === "listen" && isText(first)) return !PORT.test(first.text);
  const options = OPTIONS[name];
  if (options === undefined || first === undefined) return false;
  if (!ts.isObjectLiteralExpression(first)) return name === "createServer" && args.length > 1;
  return first.properties.some(({ name: key }) => key === undefined || !options.has(key.getText()));
}

/** Whether `node`, a socket, is handed on, or something is taken of it that is not there. */
const isSocketBeyond = (node: ts.Node): boolean => !SOCKET.has(memberOf(node.parent) ?? "");

/** Whether `source` names something that a server of Node has and the lean one lacks, of whatever object. */
function goesBeyond(source: ts.SourceFile): boolean {
  const isLacking = (name: string): boolean => LACKING.has(name) || SOCKETS.has(name);
  const visit = (node: ts.Node): boolean => {
    if (ts.isIdentifier(node)) return isMemberName(node) && LACKING.has(node.text);
    const member = memberOf(node);
    if (member !== undefined && (LACKING.has(member) || (SOCKETS.has(member) && isSocketBeyond(node)))) return true;
    if (ts.isBindingElement(node) && isLacking((node.propertyName ?? node.name).getText())) return true;
    // It becomes an option of a server.
    if (ts.isObjectLiteralElementLike(node) && node.name?.getText() === "maxHeaderSize") return true;
    if (ts.isCallExpression(node)) {
      const callee = skipOuterExpressions(node.expression);
      if (isCallBeyond(memberOf(callee) ?? callee.getText(), node.arguments)) return true;
    }
    return ts.forEachChild(node, visit) ?? false;
  };
  return visit(source);
}

const PLUS: ReadonlySet<ts.SyntaxKind> = new Set([ts.SyntaxKind.PlusToken, ts.SyntaxKind.PlusEqualsToken]);
const calledMember = (call: ts.CallExpression): string => memberOf(skipOuterExpressions(call.expression)) ?? "";

/** Whether `use` of a part of a body gives the same for Node's `Buffer` and any other bytes. */
function isPlainUse(use: ts.Identifier): boolean {
  const { parent } = use;
  if (ts.isTemplateSpan(parent)) return true;
  if (ts.isBinaryExpression(parent)) return PLUS.has(parent.operatorToken.kind) && parent.right === use;
  if (ts.isCallExpression(parent)) return parent.arguments[0] === use && /^(write|end)$/.test(calledMember(parent));
  if (!ts.isPropertyAccessExpression(parent)) return false;
  if (parent.name.text === "length") return true;
  const call = parent.parent;
  return parent.name.text === "toString" && ts.isCallExpression(call) && call.arguments.length === 0;
}
/** Whether the variable `name` is used within `scope` only as any bytes are. */
function staysPlain(name: ts.BindingName, scope: ts.Node): boolean {
  if (!ts.isIdentifier(name)) return false;
  const visit = (node: ts.Node): boolean => {
    if (ts.isIdentifier(node) && node !== name && node.text === name.text && !isMemberName(node))
      return !isPlainUse(node);
    return ts.forEachChild(node, visit) ?? false;
  };
  return !visit(scope);
}

/** Whether `source` takes a part of a body and does with it what only Node's `Buffer` can. */
function takesBuffer(source: ts.SourceFile): boolean {
  const visit = (node: ts.Node): boolean => {
    if (ts.isForOfStatement(node) && node.awaitModifier) {
      const { initializer, statement } = node;
      if (!ts.isVariableDeclarationList(initializer) || !staysPlain(initializer.declarations[0]!.name, statement))
        return true;
    } else if (ts.isCallExpression(node)) {
      const [event, listener] = node.arguments;
      if (LISTENS.test(calledMember(node)) && isText(event) && event.text === "data") {
        if (!listener || !(ts.isArrowFunction(listener) || ts.isFunctionExpression(listener))) return true;
        const [part, ...rest] = listener.parameters;
        if (rest.length > 0 || (part && !staysPlain(part.name, listener.body))) return true;
      }
    } else if (/^(asyncIterator|fromAsync)$/.test(memberOf(node) ?? "")) return true;
    return ts.forEachChild(node, visit) ?? false;
  };
  return visit(source);
}

const someFile = (files: Readonly<Record<string, string>>, test: (source: ts.SourceFile) => boolean): boolean =>
  Object.entries(files).some(([name, text]) => test(ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true)));

/** Whether a program with the lean `http` needs Node's `Buffer` for the bodies of its requests. */
export const readsBuffers = (files: Readonly<Record<string, string>>): boolean => someFile(files, takesBuffer);

/** Whether the lean `http` does for a program that takes these `members` of it and the modules `ids` of Node. */
export const isLeanEnough = (
  members: ReadonlySet<string> | "all",
  ids: Iterable<string>,
  files: Readonly<Record<string, string>>,
): boolean =>
  members !== "all" &&
  [...members].every((name) => MEMBERS.has(name)) &&
  [...ids].every((id) => BESIDE.has(id)) &&
  !someFile(files, goesBeyond);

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

/**
 * The module `http` for a program that takes the members `names` of it; one that the lean one lacks is a type. The
 * default export is a constant: the compiler does not follow another value through the import, and then no request has
 * fixed fields.
 */
export function leanHttpModule(names: ReadonlySet<string>): string {
  const [values, types] = [true, false].map((isValue) => [...names].filter((name) => MEMBERS.has(name) === isValue));
  const list = values!.join(", ");
  return `// @ts-nocheck
import { ${list} } from ${JSON.stringify(moduleFile(START))};
${types!.map((name) => `const ${name} = undefined;\n`).join("")}export { ${[...names].join(", ")} };
const http = { ${list} };
export default http;
`;
}
