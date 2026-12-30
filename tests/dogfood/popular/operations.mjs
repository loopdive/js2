// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { whichPath } from "./setup.mjs";

// (#10244) Public APIs, not upstream tests. The Node oracle calls the function directly.
// Use the same body in the standalone driver and vary the input after instantiation.
function probe(sampleOp, samples, call, named = false) {
  const values = JSON.stringify(samples);
  return Object.freeze({
    sampleOp,
    importPath: ".",
    importClause: named ? "* as api" : "api",
    staticInput: samples[0],
    dynamicInput: (_, seed, index) => samples[(seed + index) % samples.length],
    dynamicSource: values + "[(seed + index) % " + samples.length + "]",
    operation: "(" + call.toString() + ")(api, input)",
    nativeOperation: (ns, text) => call(named ? ns : ns.default, text),
    samples,
  });
}

// Reject an empty fixture directory even if both runtimes agree on three misses.
const executableProbe = {
  expectedSamples: Object.freeze([1, 0, 1]),
  platform: "node",
  privateFs: true,
};

function whichProbe(path) {
  return Object.freeze({
    ...executableProbe,
    // Give the embedded callback exactly the path it captures in the native operation.
    helperSource: `const path = ${JSON.stringify(path)};`,
    ...probe("which.sync(command, {path,nothrow:true})", ["node", "js2-nonexistent-xyz", "npm"], (p, command) =>
      Number(Boolean(p.sync(command, { path, nothrow: true }))),
    ),
  });
}

// Observe constructor arguments in a separate Node process. Keep the driver identical.
const profiledProbe = (...args) => Object.freeze({ ...probe(...args), observeFunctions: true });

export const popularSpecs = {
  semver: probe("semver.major(version)", ["3.2.1", "12.5.0", "1.0.0-beta.3"], (p, s) => p.major(s)),
  minimatch: probe(
    "minimatch(path, glob)",
    ["src/a.js", "lib/b.ts", "test/c.js"],
    (p, s) => Number(p.minimatch(s, "**/*.js")),
    true,
  ),
  debug: probe("debug.humanize(duration).length", ["1200", "35000", "500"], (p, s) => p.humanize(Number(s)).length),
  "ansi-styles": probe("color.ansi256(index).length", ["1", "42", "255"], (p, s) => p.color.ansi256(Number(s)).length),
  "brace-expansion": probe("expand(pattern).length", ["x{1..3}", "{a,b}", "a{b,c}{d,e}"], (p, s) => p(s).length),
  "lru-cache": probe(
    "LRUCache.set and get",
    ["one", "four", "three"],
    (p, s) => {
      const c = new p.LRUCache({ max: 4 });
      c.set(s, s.length);
      return c.get(s);
    },
    true,
  ),
  ms: probe("ms(duration)", ["1s", "250ms", "2m"], (p, s) => p(s)),
  commander: probe(
    "Command.name().name()",
    ["format", "lint", "run"],
    (p, s) => new p.Command().name(s).name().length,
    true,
  ),
  picomatch: probe("picomatch(glob)(path)", ["a.txt", "dir/a.txt", "1.js"], (p, s) => Number(p("*.txt")(s))),
  "string-width": probe("stringWidth(text)", ["abc", "古典", "A🦄"], (p, s) => p(s)),
  "strip-ansi": probe("stripAnsi(text).length", ["\x1b[31mred\x1b[0m", "hello", "\x1b[1mX"], (p, s) => p(s).length),
  "ansi-regex": probe("ansiRegex().test(text)", ["\x1b[1m", "plain", "\x1b[32mgreen"], (p, s) => Number(p().test(s))),
  tslib: probe("__assign({}, object).n", ["x", "xx", "xxx"], (p, s) => p.__assign({}, { n: s.length }).n, true),
  "supports-color": Object.freeze({
    ...probe(
      "createSupportsColor(stream)",
      ["1", "0", "true"],
      (p, s) => p.createSupportsColor({ isTTY: s === "1" }, { sniffFlags: false }).level || 0,
      true,
    ),
    // GitHub Actions on a Unix terminal. Clear earlier overrides (including Azure Pipelines).
    environment: Object.freeze({
      CI: "true",
      GITHUB_ACTIONS: "true",
      TERM: "xterm",
      FORCE_COLOR: null,
      TF_BUILD: null,
    }),
  }),
  chalk: probe(
    "Chalk.red(text).length",
    ["fail", "log", "error"],
    (p, s) => new p.Chalk({ level: 1 }).red(s).length,
    true,
  ),
  "balanced-match": probe(
    "balanced(start,end,text).body.length",
    ["{hi}", "a{1{2}}", "{x}"],
    (p, s) => p.balanced("{", "}", s).body.length,
    true,
  ),
  "emoji-regex": probe("emojiRegex().test(text)", ["🎉", "hello", "🐈"], (p, s) => Number(p().test(s))),
  "wrap-ansi": probe("wrapAnsi(text, 5).length", ["ab cd ef", "ab", "longer line"], (p, s) => p(s, 5).length),
  ajv: profiledProbe("Ajv.validate(string schema)", ["a", "abc", "longer"], (p, s) =>
    Number(new p().validate({ type: "string", minLength: 3 }, s)),
  ),
  "eslint-visitor-keys": probe(
    "KEYS[nodeType].length",
    ["Identifier", "BinaryExpression", "CallExpression"],
    (p, s) => p.KEYS[s].length,
    true,
  ),
  entities: probe(
    "decodeHTML(text).length",
    ["&gt;", "A&amp;B", "abc&#32;def"],
    (p, s) => p.decodeHTML(s).length,
    true,
  ),
  glob: probe("glob.escape(path).length", ["a*b", "plain.js", "a?b*"], (p, s) => p.escape(s).length, true),
  "escape-string-regexp": probe("escapeStringRegexp(text).length", ["[a]", "foo+bar", "."], (p, s) => p(s).length),
  "json-schema-traverse": probe("traverse(schema, visitor)", ["a", "first", "last"], (p, s) => {
    let n = 0;
    p({ properties: { [s]: { type: "string" } } }, (_, path) => {
      n += path.length;
    });
    return n;
  }),
  "readable-stream": probe(
    "PassThrough.write and read",
    ["a", "bytes", "sample"],
    (p, s) => {
      const x = new p.PassThrough();
      x.write(s);
      return x.read().length;
    },
    true,
  ),
  // The published entry initializes read-wasm.js, which requires fs even for SourceNode (#10279).
  "source-map": Object.freeze({
    platform: "node",
    privateFs: true,
    ...probe(
      "SourceNode.toString().length",
      ["x", "f()", "a+b;"],
      (p, s) => new p.SourceNode(1, 0, "a.js", s).toString().length,
      true,
    ),
  }),
  which: whichProbe(whichPath),
  "react-is": probe("isValidElementType(type)", ["div", "", "main"], (p, s) => Number(p.isValidElementType(s || null))),
  postcss: privateNodeSpec(
    probe("postcss.parse(css).nodes.length", ["a{}", "b{}c{}", "/* x */ a{} b{}"], (p, s) => p.parse(s).nodes.length),
  ),
  zod: probe(
    "z.string().min(2).safeParse",
    ["x", "ok", "good"],
    (p, s) => Number(p.string().min(2).safeParse(s).success),
    true,
  ),
  "safe-buffer": probe("Buffer.byteLength(text)", ["A", "ö", "🦄"], (p, s) => p.Buffer.byteLength(s), true),
  esbuild: probe(
    "transformSync(text).code.length",
    ["let a=1", "const foo = 2", "x++"],
    (p, s) => p.transformSync(s).code.length,
    true,
  ),
  ignore: probe("ignore().add(pattern).ignores(path)", ["a.log", "a.js", "b.txt"], (p, s) =>
    Number(p().add("*.log").ignores(s)),
  ),
  "color-name": probe("lookup CSS red channel", ["blue", "orange", "gray"], (p, s) => p[s][0]),
  "p-limit": probe("pLimit(concurrency).concurrency", ["1", "3", "8"], (p, s) => p(Number(s)).concurrency),
  "mime-db": probe(
    "lookup MIME extension",
    ["text/html", "image/png", "image/jpeg"],
    (p, s) => p[s].extensions[0].length,
  ),
  "iconv-lite": probe("encode(text, utf8).length", ["hello", "ë", "abcd"], (p, s) => p.encode(s, "utf8").length),
  "color-convert": probe("hex.rgb(text)[0]", ["FF0011", "003300", "abc"], (p, s) => p.hex.rgb(s)[0]),
  "glob-parent": probe("globParent(pattern).length", ["src/*", "public/js/*.js", "*.md"], (p, s) => p(s).length),
  "mime-types": probe("lookup(file).length", ["a.txt", "file.html", "x.json"], (p, s) => p.lookup(s).length),
  ws: probe(
    "WebSocketServer.shouldHandle(request)",
    ["/ws", "/ws?a=3", "/other"],
    (p, s) => Number(new p.WebSocketServer({ noServer: true, path: "/ws" }).shouldHandle({ url: s })),
    true,
  ),
  "magic-string": probe(
    "MagicString.append().toString()",
    ["x", "123", "hello"],
    (p, s) => new p(s).append(";").toString().length,
  ),
  isexe: Object.freeze({
    ...executableProbe,
    ...probe(
      "isexe.sync(path)",
      ["/bin/sh", "/js2-missing-executable", "/bin/ls"],
      (p, s) => Number(p.sync(s, { ignoreErrors: true })),
      true,
    ),
  }),
  "path-key": probe("pathKey({env,platform})", ["PATH", "Path", "path"], (p, s) =>
    p({ platform: "win32", env: { [s]: "bin" } }).charCodeAt(0),
  ),
  nanoid: probe(
    "customRandom(alphabet, size, bytes)",
    ["2", "4", "8"],
    (p, s) => p.customRandom("ab", Number(s), (n) => new Uint8Array(n))().length,
    true,
  ),
  "find-up": Object.freeze({
    platform: "node",
    privateFs: true,
    ...probe(
      "findUpSync(file)",
      ["package.json", "js2-missing-file", "node_modules"],
      (p, s) => Number(Boolean(p.findUpSync(s))),
      true,
    ),
  }),
  "@babel/parser": probe(
    "parseExpression(text).end",
    ["a+b", "x", "foo(42)"],
    (p, s) => p.parseExpression(s).end,
    true,
  ),
  "@babel/types": probe(
    "identifier(name).name.length",
    ["a", "alpha", "test"],
    (p, s) => p.identifier(s).name.length,
    true,
  ),
  "signal-exit": probe("signals.indexOf(name)", ["SIGINT", "SIGTERM", "SIGUSR2"], (p, s) => p.signals.indexOf(s), true),
  "content-type": probe(
    "parse(Content-Type).type.length",
    ["text/html", "image/jpeg", "application/json; charset=utf-8"],
    (p, s) => p.parse(s).type.length,
    true,
  ),
};

/** Package entries and performance drivers share the same instance-local Node modules. */
export function privateNodeSpec(spec) {
  return Object.freeze({ ...spec, privateFs: true, platform: "node" });
}
