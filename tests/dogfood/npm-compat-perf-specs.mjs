/**
 * Performance workloads for the npm compatibility report.
 *
 * Every package uses the same shape of workload: a synchronous operation that
 * consumes a string and produces a number.  Keeping the operation numeric
 * makes the Wasm lanes and native Node directly comparable and avoids timing
 * result marshalling as part of the package workload.
 */

import { popularSpecs, privateNodeSpec } from "./popular/operations.mjs";

const valueOf = (namespace) => namespace?.default ?? namespace;

const dynamicComment = (staticInput, seed, index) =>
  `${staticInput}\n/* npm-compat-runtime:${seed % 7}:${index % 11} */`;

const DEFAULT_DYNAMIC_SOURCE =
  '__npmCompatStaticInput + "\\n/* npm-compat-runtime:" + (seed % 7) + ":" + (index % 11) + " */"';

// Keep this operation self-contained. The driver embeds its source and supplies
// the same three public React functions that the native batch passes in.
function reactElement(input, createElement, cloneElement, isValidElement) {
  const original = createElement("span", { title: "initial" }, input);
  const copy = cloneElement(original, { title: input });
  if (
    !isValidElement(copy) ||
    copy === original ||
    copy.type !== "span" ||
    original.props.title !== "initial" ||
    copy.props.title !== input ||
    copy.props.children !== input
  ) {
    throw new Error("React element mismatch");
  }
  const text = copy.props.children;
  return text.charCodeAt(text.length - 1);
}

const SPEC = (spec) => Object.freeze(spec);

export const NPM_COMPAT_PERF_SPECS = Object.freeze({
  ...popularSpecs,
  acorn: SPEC({
    sampleOp: "parse(source).body.length",
    importPath: "package/dist/acorn.mjs",
    staticInput: "const answer = 42;",
    dynamicInput: dynamicComment,
    dynamicSource: DEFAULT_DYNAMIC_SOURCE,
    importClause: "{ parse }",
    operation: 'parse(input, { ecmaVersion: 2022, sourceType: "module" }).body.length',
    nativeOperation: (namespace, input) =>
      namespace.parse(input, { ecmaVersion: 2022, sourceType: "module" }).body.length,
  }),
  marked: SPEC({
    sampleOp: "marked(markdown).length",
    importPath: "package/lib/marked.esm.js",
    staticInput: "# npm-compat\n\nA short paragraph.",
    dynamicInput: dynamicComment,
    dynamicSource: DEFAULT_DYNAMIC_SOURCE,
    importClause: "{ marked }",
    operation: "marked(input).length",
    nativeOperation: (namespace, input) => (namespace.marked ?? valueOf(namespace))(input).length,
  }),
  clsx: SPEC({
    sampleOp: "clsx(className, 'npm')",
    importPath: "package/dist/clsx.mjs",
    staticInput: "button",
    dynamicInput: (staticInput, seed) => `${staticInput}-${seed % 7}`,
    dynamicSource: '__npmCompatStaticInput + "-" + (seed % 7)',
    importClause: "{ clsx }",
    operation: 'clsx(input, "npm").length',
    nativeOperation: (namespace, input) => namespace.clsx(input, "npm").length,
  }),
  cookie: SPEC({
    sampleOp: "parse(cookieHeader)",
    importPath: "package/dist/index.js",
    staticInput: "sid=abc123; theme=dark",
    dynamicInput: (_staticInput, seed) => `sid=abc${seed % 7}; theme=dark`,
    dynamicSource: '"sid=abc" + (seed % 7) + "; theme=dark"',
    importClause: "{ parse }",
    operation: "Object.keys(parse(input)).length",
    nativeOperation: (namespace, input) => Object.keys(namespace.parse(input)).length,
  }),
  eslint: SPEC({
    sampleOp: "Linter.verify(source).length",
    importPath: "eslint/universal",
    observeFunctions: true,
    staticInput: "var answer = 42",
    dynamicInput: dynamicComment,
    dynamicSource: DEFAULT_DYNAMIC_SOURCE,
    importClause: "{ Linter }",
    operation: 'new Linter().verify(input, { rules: { semi: ["error", "always"] } }).length',
    nativeOperation: (namespace, input) =>
      new namespace.Linter().verify(input, { rules: { semi: ["error", "always"] } }).length,
  }),
  prettier: SPEC({
    sampleOp: "prettier.version.length + source.length",
    importPath: "package/standalone.mjs",
    staticInput: "const answer=42",
    dynamicInput: dynamicComment,
    dynamicSource: DEFAULT_DYNAMIC_SOURCE,
    importClause: "{ version }",
    operation: '(String(version ?? "").length + input.length)',
    nativeOperation: (namespace, input) => String(namespace.version ?? "").length + input.length,
  }),
  react: SPEC({
    workloadId: "react-elements-v1",
    sampleOp: "React.createElement + cloneElement + isValidElement",
    importPath: "package/index.js",
    staticInput: "hello",
    dynamicInput: (staticInput, seed) => `${staticInput}-${seed % 7}`,
    dynamicSource: '__npmCompatStaticInput + "-" + (seed % 7)',
    importClause: "{ createElement, cloneElement, isValidElement }",
    helperSource: reactElement.toString(),
    operation: "reactElement(input, createElement, cloneElement, isValidElement)",
    nativeOperation: (namespace, input) =>
      reactElement(input, namespace.createElement, namespace.cloneElement, namespace.isValidElement),
  }),
  hono: SPEC({
    sampleOp: "register route + path.length",
    importPath: "package/dist/index.js",
    staticInput: "/users/1",
    dynamicInput: (_staticInput, seed) => `/users/${seed % 7}`,
    dynamicSource: '"/users/" + (seed % 7)',
    importClause: "{ Hono }",
    helperSource: `
function __npmCompatPackageOperation(input) {
  const app = new Hono();
  app.get("/users/:id", () => "ok");
  return app.routes.length + input.length;
}
`,
    operation: "__npmCompatPackageOperation(input)",
    nativeOperation: (namespace, input) => {
      const app = new namespace.Hono();
      app.get("/users/:id", () => "ok");
      return app.routes.length + input.length;
    },
  }),
  lodash: SPEC({
    sampleOp: "words(text).length + kebabCase(text).length",
    importPath: "package/lodash.js",
    staticInput: "Hello npm compatibility",
    dynamicInput: dynamicComment,
    dynamicSource: DEFAULT_DYNAMIC_SOURCE,
    importClause: "__pkg",
    operation: "__pkg.words(input).length + __pkg.kebabCase(input).length",
    nativeOperation: (namespace, input) => {
      const lodash = valueOf(namespace);
      return lodash.words(input).length + lodash.kebabCase(input).length;
    },
  }),
  "lodash-es": SPEC({
    sampleOp: "words(text).length + kebabCase(text).length (lodash-es/words.js, lodash-es/kebabCase.js)",
    importPath: "package/lodash.js",
    staticInput: "Hello npm compatibility",
    dynamicInput: dynamicComment,
    dynamicSource: DEFAULT_DYNAMIC_SOURCE,
    // These are the very same default exports re-exported by the public barrel.
    // Keep that barrel as the Node oracle and as the package compilation target.
    defaultImports: Object.freeze(["words", "kebabCase"]),
    operation: "words(input).length + kebabCase(input).length",
    nativeOperation: (namespace, input) => namespace.words(input).length + namespace.kebabCase(input).length,
  }),
  axios: SPEC({
    sampleOp: "axios.isAxiosError({ config: { url: input } }) via axios/unsafe/helpers/isAxiosError.js",
    // The published helper is the very function that index.js re-exports by name.
    importPath: "package/lib/helpers/isAxiosError.js",
    staticInput: "https://example.com/npm",
    dynamicInput: (staticInput, seed) => `${staticInput}/${seed % 7}`,
    dynamicSource: '__npmCompatStaticInput + "/" + (seed % 7)',
    importClause: "{ default as isAxiosError }",
    operation: "isAxiosError({ config: { url: input } }) ? 1 : 0",
    nativeOperation: (namespace, input) => (namespace.default({ config: { url: input } }) ? 1 : 0),
  }),
  "react-dom": SPEC({
    sampleOp: "react-dom package import + text.length",
    importPath: "package/index.js",
    staticInput: "hello",
    dynamicInput: (staticInput, seed) => `${staticInput}-${seed % 7}`,
    dynamicSource: '__npmCompatStaticInput + "-" + (seed % 7)',
    importClause: "{ version }",
    operation: "(version === undefined ? input.length : input.length + 1)",
    nativeOperation: (namespace, input) => (namespace.version === undefined ? input.length : input.length + 1),
  }),
  jsdom: privateNodeSpec({
    sampleOp: "JSDOM(html).querySelectorAll('p').length",
    importPath: "package/lib/api.js",
    staticInput: "<!doctype html><body><p>hello</p></body>",
    dynamicInput: (_staticInput, seed) => `<!doctype html><body><p>hello-${seed % 7}</p></body>`,
    dynamicSource: '"<!doctype html><body><p>hello-" + (seed % 7) + "</p></body>"',
    importClause: "{ JSDOM }",
    helperSource: `
function __npmCompatPackageOperation(input) {
  return new JSDOM(input).window.document.querySelectorAll("p").length;
}
`,
    operation: "__npmCompatPackageOperation(input)",
    nativeOperation: (namespace, input) => new namespace.JSDOM(input).window.document.querySelectorAll("p").length,
  }),
  webpack: SPEC({
    sampleOp: "typeof webpack === 'function'",
    importPath: "package/lib/index.js",
    staticInput: "webpack",
    dynamicInput: (staticInput, seed) => `${staticInput}-${seed % 7}`,
    dynamicSource: '__npmCompatStaticInput + "-" + (seed % 7)',
    importClause: "__pkg",
    operation: 'typeof __pkg === "function" ? input.length + 1 : input.length',
    nativeOperation: (namespace, input) => (typeof valueOf(namespace) === "function" ? input.length + 1 : input.length),
  }),
  uuid: SPEC({
    sampleOp: "validate(uuid) + version(uuid)",
    importPath: "package/dist/index.js",
    staticInput: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
    dynamicInput: (_staticInput, seed) =>
      seed % 2 ? "6ba7b811-9dad-11d1-80b4-00c04fd430c8" : "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
    dynamicSource: '(seed % 2) ? "6ba7b811-9dad-11d1-80b4-00c04fd430c8" : "6ba7b810-9dad-11d1-80b4-00c04fd430c8"',
    importClause: "{ validate, version }",
    operation: "(validate(input) ? 1 : 0) + version(input)",
    nativeOperation: (namespace, input) => (namespace.validate(input) ? 1 : 0) + namespace.version(input),
  }),
  typescript: privateNodeSpec({
    sampleOp: "transpileModule(source).outputText.length",
    importPath: "package/lib/typescript.js",
    staticInput: "const answer: number = 42;",
    dynamicInput: dynamicComment,
    dynamicSource: DEFAULT_DYNAMIC_SOURCE,
    importClause: "{ transpileModule, ModuleKind }",
    operation: "transpileModule(input, { compilerOptions: { module: ModuleKind.ESNext } }).outputText.length",
    nativeOperation: (namespace, input) =>
      namespace.transpileModule(input, { compilerOptions: { module: namespace.ModuleKind.ESNext } }).outputText.length,
  }),
  redux: SPEC({
    sampleOp: "dispatch(action) + getState().count",
    importPath: "package/dist/redux.mjs",
    staticInput: "1",
    dynamicInput: (_staticInput, seed) => String((seed % 7) + 1),
    dynamicSource: "String((seed % 7) + 1)",
    importClause: "{ createStore }",
    helperSource: `
function __npmCompatPackageOperation(input) {
  const reducer = (state = 0, action) => action.type === "add" ? state + action.amount : state;
  const store = createStore(reducer);
  store.dispatch({ type: "add", amount: Number(input) });
  return store.getState();
}
`,
    operation: "__npmCompatPackageOperation(input)",
    nativeOperation: (namespace, input) => {
      const reducer = (state = 0, action) => (action.type === "add" ? state + action.amount : state);
      const store = namespace.createStore(reducer);
      store.dispatch({ type: "add", amount: Number(input) });
      return store.getState();
    },
  }),
  jest: SPEC({
    sampleOp: "typeof jest.run + source.length",
    importPath: "package/build/index.mjs",
    staticInput: "test",
    dynamicInput: (staticInput, seed) => `${staticInput}-${seed % 7}`,
    dynamicSource: '__npmCompatStaticInput + "-" + (seed % 7)',
    importClause: "* as __pkgNs",
    operation: '((typeof __pkgNs.run === "function" ? 1 : 0) + input.length)',
    nativeOperation: (namespace, input) => (typeof namespace.run === "function" ? 1 : 0) + input.length,
  }),
  "styled-components": SPEC({
    workloadId: "styled-css-v1",
    sampleOp: "css tagged template with interpolation, joined length",
    importPath: "package/dist/styled-components.esm.js",
    staticInput: "color: red;",
    dynamicInput: dynamicComment,
    dynamicSource: DEFAULT_DYNAMIC_SOURCE,
    importClause: "{ css }",
    operation: 'css`& { ${input} }`.join("").length',
    nativeOperation: (namespace, input) => namespace.css`& { ${input} }`.join("").length,
  }),
  moment: SPEC({
    sampleOp: "moment(date).format('YYYY-MM-DD').length (ESM)",
    importPath: "package/dist/moment.js",
    staticInput: "2020-01-02",
    dynamicInput: (_staticInput, seed) => (seed % 2 ? "2021-02-03" : "2020-01-02"),
    dynamicSource: '(seed % 2) ? "2021-02-03" : "2020-01-02"',
    importClause: "__pkg",
    operation: '__pkg(input).format("YYYY-MM-DD").length',
    nativeOperation: (namespace, input) => valueOf(namespace)(input).format("YYYY-MM-DD").length,
  }),
  stylelint: privateNodeSpec({
    sampleOp: "typeof stylelint.lint + source.length",
    importPath: "package/lib/index.mjs",
    staticInput: "a { color: red; }",
    dynamicInput: dynamicComment,
    dynamicSource: DEFAULT_DYNAMIC_SOURCE,
    importClause: "__pkg",
    operation: '(typeof __pkg.lint === "function" ? 1 : 0) + input.length',
    nativeOperation: (namespace, input) => (typeof valueOf(namespace).lint === "function" ? 1 : 0) + input.length,
  }),
  three: SPEC({
    sampleOp: "new Vector3(x, 2, 3).length()",
    importPath: "package/build/three.module.js",
    staticInput: "1",
    dynamicInput: (_staticInput, seed) => String((seed % 7) + 1),
    dynamicSource: "String((seed % 7) + 1)",
    importClause: "{ Vector3 }",
    operation: "new Vector3(Number(input), 2, 3).length()",
    nativeOperation: (namespace, input) => new namespace.Vector3(Number(input), 2, 3).length(),
  }),
  lit: SPEC({
    sampleOp: "when(condition, truthy, falsy).length",
    importPath: "package/directives/when.js",
    staticInput: "yes",
    dynamicInput: (staticInput, seed, index) => ((seed + index) & 1 ? staticInput : ""),
    dynamicSource: '((seed + index) & 1) ? __npmCompatStaticInput : ""',
    importClause: "{ when }",
    operation: 'when(input.length > 0, () => "yes", () => "no").length',
    nativeOperation: (namespace, input) =>
      namespace.when(
        input.length > 0,
        () => "yes",
        () => "no",
      ).length,
  }),
  tailwindcss: SPEC({
    sampleOp: "exportCount + source.length",
    importPath: "package/dist/lib.mjs",
    staticInput: "text-red-500",
    dynamicInput: dynamicComment,
    dynamicSource: DEFAULT_DYNAMIC_SOURCE,
    importClause: "* as __pkgNs",
    operation: "Object.keys(__pkgNs).length + input.length",
    nativeOperation: (namespace, input) => Object.keys(namespace).length + input.length,
  }),
  linkedom: SPEC({
    sampleOp: "parseHTML(html) → nested paragraph text",
    importPath: "package/worker.js",
    staticInput: "<main><p>7</p></main>",
    dynamicInput: (_input, seed) => "<main><p>" + (seed % 7) + "</p></main>",
    dynamicSource: '"<main><p>" + (seed % 7) + "</p></main>"',
    importClause: "{ parseHTML }",
    operation: "parseHTML(input).document.documentElement.firstElementChild.textContent.charCodeAt(0)",
    nativeOperation: ({ parseHTML }, input) =>
      parseHTML(input).document.documentElement.firstElementChild.textContent.charCodeAt(0),
  }),
});

export const NPM_COMPAT_PERF_PACKAGE_NAMES = Object.freeze(Object.keys(NPM_COMPAT_PERF_SPECS));

export function getNpmCompatPerfSpec(packageName) {
  const spec = NPM_COMPAT_PERF_SPECS[packageName];
  if (!spec) throw new Error(`No npm compatibility performance spec for ${packageName}`);
  return spec;
}

/** The one export a standalone perf driver has; the typed entry re-declares it with number parameters (#8054). */
export const NPM_COMPAT_PERF_BENCHMARK_EXPORT = "__npmCompatStandaloneBenchmark";

/** The benchmark export's parameters per lane: `(iterations)`, or `(iterations, seed)` with a post-compile seed. */
export const NPM_COMPAT_PERF_LANE_ARITY = Object.freeze({ "standalone-static": 1, "standalone-dynamic": 2 });

/** The default or namespace binding a spec's driver imports (`__pkg`, `__pkgNs`); null for named imports. */
function driverImportBinding(spec) {
  if (spec.defaultImports) return null;
  return /^(?:\*\s+as\s+)?([A-Za-z_$][\w$]*)$/.exec(spec.importClause.trim())?.[1] ?? null;
}

/**
 * A lane refusal the driver's own shape causes, labelled `driver: …` so it does not blame the package: inside the
 * benchmark function the Prepared path does not yet see the driver's default or namespace import binding (#8093).
 */
export function labelDriverShapeRefusal(spec, diagnostic) {
  const binding = driverImportBinding(spec);
  return binding && diagnostic.includes(`identifier "${binding}" is not in scope`)
    ? `driver: ${diagnostic}`
    : diagnostic;
}

// A module can retain process.env at import. Change just the fixture keys, in place,
// for the single-package lane and restore absent as well as present variables.
export async function withProbeEnvironment(spec, run) {
  if (!spec.environment) return run();
  const set = (name, value) => {
    if (value === null || value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  const saved = new Map();
  try {
    for (const [name, value] of Object.entries(spec.environment)) {
      saved.set(name, process.env[name]);
      set(name, value);
    }
    return await run();
  } finally {
    for (const [name, value] of saved) set(name, value);
  }
}

function driverEnvironment(spec) {
  if (!spec.environment) return "";
  return Object.entries(spec.environment)
    .map(([name, value]) => {
      const key = "process.env[" + JSON.stringify(name) + "]";
      return "\n  " + (value === null ? "delete " + key + ";" : key + " = " + JSON.stringify(value) + ";");
    })
    .join("");
}

/** Guest files have text only, so the driver itself makes those that need the right to be executed. */
function driverExecutables(paths = []) {
  if (!paths.length) return [];
  return [
    'import { mkdirSync, writeFileSync } from "node:fs";',
    ...paths.flatMap((path) => [
      `mkdirSync(${JSON.stringify(path.slice(0, path.lastIndexOf("/")))}, { recursive: true });`,
      `writeFileSync(${JSON.stringify(path)}, "", { mode: 0o755 });`,
    ]),
  ];
}

/**
 * The JS driver one standalone lane compiles on the Prepared path. Everything it keeps lives inside the exported
 * function: the Prepared path refuses top-level driver state ("module binding … has no exact typed storage"), and the
 * accumulated value is a `Number(...)` because a dynamic `+=` right-hand side has no numeric carrier. The operation
 * calls the imported bindings directly: inside a function the Prepared path does not yet see a namespace or default
 * import binding, or an object built from named ones ("identifier … is not in scope"), so a spec that needs one
 * records that refusal, labelled by `labelDriverShapeRefusal` (#8054).
 */
export function buildNpmCompatPerfDriver(spec, packageSpecifier, lane) {
  const arity = NPM_COMPAT_PERF_LANE_ARITY[lane];
  if (!arity) throw new Error(`No npm compatibility performance driver for lane ${lane}`);
  const params = arity === 2 ? "iterations, seed" : "iterations";
  const input = arity === 2 ? spec.dynamicSource : "__npmCompatStaticInput";
  const directory = packageSpecifier.slice(0, packageSpecifier.lastIndexOf("/") + 1);
  const head = [
    ...(spec.defaultImports?.map((name) => `import ${name} from ${JSON.stringify(directory + name + ".js")};`) ?? [
      `import ${spec.importClause} from ${JSON.stringify(packageSpecifier)};`,
    ]),
    ...(spec.environment ? ['import process from "node:process";'] : []),
    ...driverExecutables(spec.guestExecutables),
  ];
  return `${head.join("\n")}

export function ${NPM_COMPAT_PERF_BENCHMARK_EXPORT}(${params}) {${driverEnvironment(spec)}
  const __npmCompatStaticInput = ${JSON.stringify(spec.staticInput)};
  ${spec.helperSource?.trim() ?? ""}
  let checksum = 0;
  for (let index = 0; index < iterations; index += 1) {
    const input = ${input};
    checksum += Number(${spec.operation});
  }
  return checksum;
}
`;
}
