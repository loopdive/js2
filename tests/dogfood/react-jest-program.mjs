// One program out of React's own test files, for Node and for js2 alike.
//
// React's CI runs its tests against its published builds (`yarn test --build -r=stable`, scripts/jest/config.build.js in
// React's repository): `react`, `react-dom` and the other packages come from the build, `internal-test-utils` and the
// feature flags from the repository. This does the same with the packages from npm. Every module becomes a function in
// a registry, because most of React's tests call `jest.resetModules()` and require the packages again.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import * as esbuild from "esbuild";

import { REACT_JEST_SHIM, STAND_INS } from "./react-jest-shim.mjs";
import { UPSTREAM_TEST_EXPORTS, UPSTREAM_TEST_SHIM } from "./upstream-suite-runner.mjs";

/** `scripts/jest/setupEnvironment.js` for `-r=stable`. */
const environment = (build) => ({
  "process.env.NODE_ENV": JSON.stringify(build),
  "process.env.IS_BUILD": "true",
  "process.env.CI": "true",
  __DEV__: String(build === "development"),
  __PROFILE__: String(build === "development"),
  __EXPERIMENTAL__: "false",
  __VARIANT__: "false",
  __TEST__: "false",
  __EXTENSION__: "false",
});

/** React's `transform-test-gate-pragma`: `// @gate a && !b` above a test becomes a condition on its flags. */
function withGates(source) {
  const condition = (pragma) =>
    pragma
      .replace(/\/\/.*$/, "")
      .replace(/(["'])(?:(?!\1).)*\1|[A-Za-z_$][\w$]*/g, (token) =>
        /^["']|^(?:true|false)$/.test(token) ? token : `ctx.${token}`,
      );
  const gated = /((?:^[ \t]*\/\/.*\n)*^[ \t]*\/\/ @gate .*\n(?:^[ \t]*\/\/.*\n)*)([ \t]*)(?:it|test)\(/gm;
  return source.replace(gated, (_match, comments, indent) => {
    const conditions = [...comments.matchAll(/@gate (.*)/g)].map(([, pragma]) => `(${condition(pragma)})`);
    return `${comments}${indent}_test_gate((ctx) => ${conditions.join(" && ")}, `;
  });
}

/** Flow's casts, the one part of its syntax in these files that TypeScript does not have. */
const withoutCasts = (source) => source.replace(/\(([\w.]+): any\)/g, "$1");

/** React's `transform-lazy-jsx-import`: the runtime of JSX is required at each use, so that a reset reaches it. */
const withLazyJsx = (code) =>
  code.replace(
    /^var (import_jsx(?:_dev)?_runtime) = require\("(react\/jsx(?:-dev)?-runtime)"\);$/m,
    (_match, name, specifier) =>
      `var ${name} = { ${["jsx", "jsxs", "jsxDEV", "Fragment"]
        .map((member) => `get ${member}() { return require("${specifier}").${member}; }`)
        .join(", ")} };`,
  );

function transformSource(path, build) {
  if (path.endsWith(".json")) return `module.exports = ${readFileSync(path, "utf-8")};`;
  const { code } = esbuild.transformSync(withoutCasts(withGates(readFileSync(path, "utf-8"))), {
    loader: path.endsWith(".ts") ? "ts" : "tsx",
    format: "cjs",
    target: "es2022",
    jsx: "automatic",
    jsxDev: build === "development",
    define: environment(build),
    sourcefile: path,
  });
  return withLazyJsx(code);
}

/** A published file as it is. An entry file, which picks a build, keeps the branch of `build`. */
function transformPublished(path, build) {
  const source = readFileSync(path, "utf-8");
  if (path.endsWith(".json")) return `module.exports = ${source};`;
  if (/\/cjs\//.test(path) || !source.includes("process.env.NODE_ENV")) return source;
  return esbuild.transformSync(source, { define: environment(build), minifySyntax: true }).code;
}

const REQUIRES = /\b(?:require|requireActual|jest\.mock)\(\s*(["'])([^"'\n]+)\1/g;

/** Finds the modules that the test files need, by the names that Jest finds them by. */
class ModuleGraph {
  /** Factory sources by id. */
  modules = new Map();
  /** What nothing provides. Requiring it fails, as in Jest. */
  missing = new Set();

  constructor({ suiteRoot, packages, build }) {
    Object.assign(this, { suiteRoot, packages, build });
  }

  /** The id of the module that `specifier` names in the file `from`. */
  resolve(specifier, from) {
    if (Object.hasOwn(STAND_INS, specifier)) return specifier;
    if (specifier.startsWith(".")) return this.#file(join(dirname(from), specifier));
    if (specifier === "shared/ReactFeatureFlags")
      return this.#file(join(this.suiteRoot, "packages/shared/forks/ReactFeatureFlags.readonly"));
    const name = specifier.split("/", specifier.startsWith("@") ? 2 : 1).join("/");
    if (Object.hasOwn(this.packages, name)) return this.#file(join(this.packages[name], specifier.slice(name.length)));
    const ofRepository = /^(?:internal-test-utils|dom-event-testing-library|jest-react|shared)(?:\/|$)/.test(specifier);
    return ofRepository ? this.#file(join(this.suiteRoot, "packages", specifier)) : undefined;
  }

  #file(path) {
    const manifest = join(path, "package.json");
    const main = existsSync(manifest) && JSON.parse(readFileSync(manifest, "utf-8")).main;
    if (main) return this.#file(join(path, main));
    return [path, `${path}.js`, join(path, "index.js")].find(
      (file) => /\.(?:js|ts|json)$/.test(file) && existsSync(file),
    );
  }

  /** Adds the module `id` with all that it may require. */
  add(id) {
    if (this.modules.has(id)) return;
    if (Object.hasOwn(STAND_INS, id)) {
      this.modules.set(id, STAND_INS[id]);
      return;
    }
    const isPublished = !id.startsWith(this.suiteRoot);
    const code = isPublished ? transformPublished(id, this.build) : transformSource(id, this.build);
    this.modules.set(id, code);
    const resolved = code.replace(REQUIRES, (text, _quote, specifier) => {
      const target = this.resolve(specifier, id);
      if (target) this.add(target);
      else this.missing.add(specifier);
      return text;
    });
    this.modules.set(id, resolved);
  }

  /** The names under which each module may require others. */
  names(id) {
    const names = {};
    for (const [, , specifier] of this.modules.get(id).matchAll(REQUIRES)) {
      const target = this.resolve(specifier, id);
      if (target) names[specifier] = this.shortId(target);
    }
    return names;
  }

  /** The globals that some module sets. */
  globalsSet() {
    const assignments = [...this.modules.values()].flatMap((code) => [
      ...code.matchAll(/\b(?:global|globalThis)\.(\w+) =(?!=)/g),
    ]);
    return [...new Set(assignments.map(([, name]) => name))];
  }

  shortId(id) {
    if (Object.hasOwn(STAND_INS, id)) return id;
    if (id.startsWith(this.suiteRoot)) return relative(this.suiteRoot, id);
    const [name, root] = Object.entries(this.packages).find(([, directory]) => id.startsWith(`${directory}/`));
    return `${name}/${relative(root, id)}`;
  }
}

/**
 * The program that registers the tests of `files`, paths in React's repository.
 * @param {{ suiteRoot: string, packages: Record<string, string>, build: "production" | "development" }} setup
 *   `packages`: the directory of each published package by name
 */
export function reactJestProgram(files, setup) {
  const graph = new ModuleGraph(setup);
  const tests = files.map((file) => join(setup.suiteRoot, file));
  const codes = join(setup.suiteRoot, "scripts/error-codes/codes.json");
  const always = [
    "scheduler/unstable_mock",
    "scheduler",
    "internal-test-utils/consoleMock",
    "shared/ReactFeatureFlags",
  ];
  const decodes = setup.build === "production" ? [codes] : [];
  for (const id of [...always.map((name) => graph.resolve(name, "")), ...decodes, ...tests]) graph.add(id);
  const named = (name) => JSON.stringify(graph.shortId(graph.resolve(name, "")));
  const modules = [...graph.modules].map(
    ([id, code]) =>
      `__jestModules[${JSON.stringify(graph.shortId(id))}] = { names: ${JSON.stringify(graph.names(id))}, ` +
      `factory: function (module, exports, require, __dirname, Error) {\n${code}\n} };`,
  );
  // Jest's environment for pages has these globals of Node, which a page has not.
  const nodeGlobals = Object.entries({
    Buffer: `{ Buffer } from "node:buffer"`,
    process: `process from "node:process"`,
  })
    .filter(([name]) => [...graph.modules.values()].some((code) => new RegExp(`(?<![.\\w])${name}\\.`).test(code)))
    .map(([, imported]) => `import ${imported};`);
  const source = [
    ...nodeGlobals,
    UPSTREAM_TEST_SHIM,
    `const __reactBuild = ${JSON.stringify(setup.build)};`,
    REACT_JEST_SHIM,
    ...modules,
    ...decodes.map((id) => `__reactError = __reactErrors(__jestRun(${JSON.stringify(graph.shortId(id))}));`),
    `__jestMock(${named("scheduler")}, () => __jestRequireId(${named("scheduler/unstable_mock")}));`,
    `__reactSetup(${named("internal-test-utils/consoleMock")}, ${named("shared/ReactFeatureFlags")});`,
    `__jestRunFiles(${JSON.stringify(tests.map((id) => graph.shortId(id)))}, ${JSON.stringify(graph.globalsSet())});`,
    UPSTREAM_TEST_EXPORTS,
  ].join("\n");
  const sizes = new Map([...graph.modules].map(([id, code]) => [graph.shortId(id), code.length]));
  return { source, sizes, missing: [...graph.missing].sort() };
}
