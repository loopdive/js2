// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#11072) The speed tests of the packages with a tarball of their own in `fixtures/`, without Acorn: that parses its
// own bundle, a text of 230 KB which the program gets after it was started (`perfAcorn` in the generator).
import { PRIVATE_NODE } from "../popular/operations.mjs";
import { css, html, javascript, markdown, typescript } from "./texts.mjs";
import { variants, workload } from "./workload.mjs";

/** lodash and lodash-es do the same work, each through the import that its users write. */
const lodashWork = (_) => {
  const orders = [];
  for (let i = 0; i < 60; i++) {
    const items = [];
    for (let k = 0; k < i % 4; k++)
      items.push({ sku: "sku-" + ((i * k) % 37), price: ((i * 31 + k * 17) % 97) / 4, count: k + 1 });
    orders.push({ id: i, customer: "customer " + ((i * 7) % 11), city: ["Berlin", "Lima", "Oslo"][i % 3], items });
  }
  return (text) => {
    const totals = _.mapValues(_.groupBy(orders, "customer"), (list) =>
      _.sumBy(_.flatMap(list, "items"), (item) => item.price * item.count),
    );
    const best = _.orderBy(_.toPairs(totals), [1, 0], ["desc", "asc"]).slice(0, 5);
    const copy = _.cloneDeep(orders);
    _.set(copy, "[17].items[0].price", text.length);
    const merged = _.merge({ shops: { names: [] } }, { shops: { names: _.words(text), key: _.kebabCase(text) } });
    const skus = _.uniq(_.flatMap(copy, (order) => _.map(order.items, "sku")));
    return (
      best[0][1] +
      merged.shops.key.length * 10 +
      merged.shops.names.length +
      skus.length +
      (_.isEqual(orders, copy) ? 1000 : 0)
    );
  };
};
const LODASH_NAMES = [
  ..."cloneDeep flatMap groupBy isEqual kebabCase map mapValues".split(" "),
  ..."merge orderBy set sumBy toPairs uniq words".split(" "),
];
const lodashInputs = ["Hello npm compatibility", "fooBar BAZ-qux 12", "Every wordInThis text_counts"];

export const catalogSpecs = {
  marked: workload(
    "6 chapters of Markdown to HTML",
    variants(markdown),
    ({ marked }) =>
      (text) =>
        marked(text).length,
    { names: ["marked"], importPath: "package/lib/marked.esm.js" },
  ),
  clsx: workload(
    "20 class lists from texts, objects and arrays",
    ["button", "card", "menu-item"],
    ({ clsx }) =>
      (name) => {
        let length = 0;
        for (let i = 0; i < 20; i++) {
          length += clsx(name, i % 2 && "odd", { active: i === 3, disabled: i > 15, [name + "--" + i]: true }).length;
          length += clsx(["a", i % 3 ? "b" : null, ["c", { d: i % 4, e: 0 }]], undefined, i).length;
        }
        return length;
      },
    { names: ["clsx"], importPath: "package/dist/clsx.mjs" },
  ),
  cookie: workload(
    "read a header of 8 cookies, write it and read 3 Set-Cookie headers",
    ["abc123", "x%20y%2Fz", "0f9e8d7c6b5a"],
    ({ parseCookie, parseSetCookie, stringifyCookie, stringifySetCookie }) =>
      (id) => {
        const cookies = parseCookie("sid=" + id + '; theme=dark; lang=de-DE; a=1; b=2; c=%E2%82%AC; seen="yes"; z=');
        let length = cookies.sid.length + cookies.c.length + stringifyCookie(cookies).length;
        for (const path of ["/", "/shop", "/admin"]) {
          const text = stringifySetCookie({
            name: "sid",
            value: cookies.sid,
            path,
            httpOnly: true,
            maxAge: 3600,
            sameSite: "lax",
          });
          length += text.length + parseSetCookie(text).path.length;
        }
        return length;
      },
    {
      names: ["parseCookie", "parseSetCookie", "stringifyCookie", "stringifySetCookie"],
      importPath: "package/dist/index.js",
    },
  ),
  eslint: workload(
    "check 60 lines with 6 rules",
    variants(javascript),
    ({ Linter }) => {
      const linter = new Linter();
      const rules = {};
      for (const rule of ["no-unused-vars", "no-undef", "eqeqeq", "prefer-const", "semi", "quotes"])
        rules[rule] = "error";
      return (source) => {
        let sum = 0;
        for (const { line, column, message } of linter.verify(source, { rules }))
          sum += line * 100 + column + message.length;
        return sum;
      };
    },
    { names: ["Linter"], importPath: "eslint/universal", observeFunctions: true },
  ),
  react: workload(
    "20 elements with children, each copied with other props",
    ["shop", "news", "mail"],
    ({ Children, cloneElement, createElement, isValidElement }) =>
      (name) => {
        const rows = [];
        for (let i = 0; i < 20; i++) {
          const link = createElement("a", { href: "/" + name + "/" + i, title: name }, name, " ", i);
          rows.push(createElement("li", { key: i, className: i % 2 ? "odd" : "even" }, link, i % 3 === 0 && "new"));
        }
        const list = createElement("ul", { id: name }, rows);
        let sum = 0;
        for (const row of Children.toArray(list.props.children)) {
          const copy = cloneElement(row, { className: row.props.className + " seen" });
          if (isValidElement(copy))
            sum += copy.key.length + copy.props.className.length + Children.count(copy.props.children);
        }
        return sum;
      },
    { names: ["Children", "cloneElement", "createElement", "isValidElement"], importPath: "package/index.js" },
  ),
  "react-dom": workload(
    "render a page of 20 products to HTML",
    ["Shop", "Books & more", "<Sale>"],
    ({ createElement, memo, renderToStaticMarkup, useMemo, useState }) => {
      const Price = memo(({ value }) =>
        createElement(
          "span",
          { className: "price", style: { color: value > 50 ? "red" : "green" } },
          "$" + value.toFixed(2),
        ),
      );
      const Product = ({ id, name, price, tags }) => {
        const [open] = useState(id % 3 === 0);
        const list = open && tags.map((tag) => createElement("li", { key: tag }, tag, " & more"));
        const title = createElement("h2", null, name);
        return createElement(
          "li",
          { id: "p" + id, "data-open": open },
          title,
          createElement(Price, { value: price }),
          list,
        );
      };
      const Page = ({ title, products }) => {
        const total = useMemo(() => products.reduce((sum, { price }) => sum + price, 0), [products]);
        const items = products.map((product) => createElement(Product, { key: product.id, ...product }));
        const heading = createElement("h1", null, title);
        return createElement(
          "main",
          null,
          heading,
          createElement("ol", null, items),
          createElement("footer", null, total),
        );
      };
      const products = [];
      for (let id = 0; id < 20; id++)
        products.push({ id, name: 'Product "' + id + '"', price: (id * 37) % 100, tags: ["new", "size " + (id % 9)] });
      return (title) => renderToStaticMarkup(createElement(Page, { title, products })).length;
    },
    {
      names: ["renderToStaticMarkup"],
      parts: Object.fromEntries(
        ["createElement", "memo", "useMemo", "useState"].map((name) => [name, "react#" + name]),
      ),
      // `react-dom/server` also loads the renderer for streams, which needs a MessageChannel.
      importPath: "package/cjs/react-dom-server-legacy.browser.production.js",
    },
  ),
  hono: workload(
    "find the handlers for 20 requests among 12 routes",
    ["users", "posts", "files"],
    ({ Hono }) => {
      const app = new Hono();
      app.use("*", () => undefined);
      for (const kind of ["users", "posts", "files"]) {
        app.get("/" + kind, () => undefined);
        app.get("/" + kind + "/:id", () => undefined);
        app.post("/" + kind + "/:id/comments/:comment{[0-9]+}", () => undefined);
      }
      app.get("/static/*", () => undefined);
      app.get("/", () => undefined);
      return (kind) => {
        let found = 0;
        for (let i = 0; i < 20; i++) {
          const path = ["/", "/" + kind, "/" + kind + "/" + i, "/static/a/b.js", "/none/" + i][i % 5];
          found += app.router.match(i % 4 ? "GET" : "POST", i % 7 ? path : "/" + kind + "/" + i + "/comments/5")[0]
            .length;
        }
        return found;
      };
    },
    { names: ["Hono"], importPath: "package/dist/index.js" },
  ),
  lodash: workload("group, sort, copy, merge and compare 60 orders", lodashInputs, lodashWork, {
    importPath: "package/lodash.js",
  }),
  "lodash-es": workload("group, sort, copy, merge and compare 60 orders", lodashInputs, lodashWork, {
    names: LODASH_NAMES,
    importPath: "package/lodash.js",
  }),
  axios: workload(
    "prepare 5 requests: settings, address and headers",
    ["users", "orders/7", "search"],
    ({ AxiosHeaders, buildFullPath, buildURL, mergeConfig }) => {
      const defaults = { baseURL: "https://example.com/api/", timeout: 1000, headers: { Accept: "application/json" } };
      return (path) => {
        let length = 0;
        for (let i = 0; i < 5; i++) {
          const params = { page: i, tags: ["a b", "c&d"], filter: { from: "2020-01-02", open: true }, none: undefined };
          const config = mergeConfig(defaults, { url: path, params, headers: { "x-request": "r" + i } });
          const headers = AxiosHeaders.from(config.headers).setContentType("application/json").normalize(true);
          length +=
            buildURL(buildFullPath(config.baseURL, config.url), config.params).length + headers.toString().length;
        }
        return length;
      };
    },
    {
      // What runs before the adapter sends a request. The entry also loads the adapters with Node's network modules.
      names: [],
      parts: {
        AxiosHeaders: "./package/lib/core/AxiosHeaders.js#default",
        buildFullPath: "./package/lib/core/buildFullPath.js#default",
        buildURL: "./package/lib/helpers/buildURL.js#default",
        mergeConfig: "./package/lib/core/mergeConfig.js#default",
      },
      importPath: "package/lib/core/mergeConfig.js",
    },
  ),
  jsdom: workload(
    "load a page of 12 products, select, change and write it",
    variants(html),
    ({ JSDOM }) =>
      (text) => {
        const page = new JSDOM(text);
        const { document } = page.window;
        for (const title of document.querySelectorAll("article.sale > h2")) title.textContent += " (sale)";
        return page.serialize().length + document.querySelectorAll("a[href]").length;
      },
    { names: ["JSDOM"], importPath: "package/lib/api.js", ...PRIVATE_NODE },
  ),
  webpack: workload(
    "bundle three modules from memory",
    ["app", "admin", "worker"],
    (webpack) => {
      const files = new Map([
        ["/project/src/tax.js", "export const tax = 0.19; export const unused = 1;"],
        [
          "/project/src/cart.js",
          `import { tax } from "./tax.js";
export class Cart {
  items = [];
  add(item) { this.items.push(item); return this; }
  total() { return this.items.reduce((sum, item) => sum + item.price, 0) * (1 + tax); }
}`,
        ],
      ]);
      const missing = (path) => Object.assign(new Error("no such file: " + path), { code: "ENOENT" });
      const stat = (path, done) => {
        const isFile = files.has(path);
        const isDirectory = !isFile && "/project/src/".startsWith(path === "/" ? path : path + "/");
        if (!isFile && !isDirectory) return done(missing(path));
        done(null, { isFile: () => isFile, isDirectory: () => isDirectory, mtimeMs: 0, size: 0 });
      };
      const inputFileSystem = {
        stat,
        lstat: stat,
        readFile: (path, done) => (files.has(path) ? done(null, Buffer.from(files.get(path))) : done(missing(path))),
        readlink: (path, done) => done(Object.assign(new Error("not a link: " + path), { code: "EINVAL" })),
      };
      return (name) => {
        files.set(
          "/project/src/" + name + ".js",
          `import { Cart } from "./cart.js"; console.log("${name}", new Cart().add({ price: 2 }).total());`,
        );
        const compiler = webpack({
          mode: "production",
          context: "/project",
          entry: "./src/" + name + ".js",
          output: { path: "/dist" },
          // The minifier, another package, runs in threads.
          optimization: { minimize: false },
        });
        let written = 0;
        compiler.inputFileSystem = inputFileSystem;
        compiler.outputFileSystem = {
          mkdir: (_path, done) => done(null),
          stat: (path, done) => done(missing(path)),
          writeFile: (_path, content, done) => {
            written += content.length;
            done(null);
          },
        };
        return new Promise((resolve, reject) => {
          compiler.run((error, stats) => {
            if (error || stats.hasErrors()) reject(error ?? new Error(stats.toString()));
            else resolve(written * 10 + stats.compilation.modules.size);
          });
        });
      };
    },
    { isAsync: true, importPath: "package/lib/index.js" },
  ),
  uuid: workload(
    "10 name-based ids, read and written",
    ["example.com", "js2", "größer"],
    ({ parse, stringify, v5, validate, version }) =>
      (name) => {
        let sum = 0;
        for (let i = 0; i < 10; i++) {
          const id = v5(name + i, "6ba7b810-9dad-11d1-80b4-00c04fd430c8");
          const bytes = parse(id);
          if (validate(id) && stringify(bytes) === id) sum += version(id) * 1000 + bytes[i];
        }
        return sum;
      },
    { names: ["parse", "stringify", "v5", "validate", "version"], importPath: "package/dist/index.js" },
  ),
  typescript: workload(
    "40 lines of TypeScript to JavaScript",
    variants(typescript),
    ({ ModuleKind, ScriptTarget, transpileModule }) => {
      const compilerOptions = { module: ModuleKind.ESNext, target: ScriptTarget.ES2020 };
      return (source) => transpileModule(source, { compilerOptions }).outputText.length;
    },
    {
      names: ["ModuleKind", "ScriptTarget", "transpileModule"],
      importPath: "package/lib/typescript.js",
      ...PRIVATE_NODE,
    },
  ),
  redux: workload(
    "40 actions through a store of 2 reducers with middleware",
    ["milk", "bread", "apples"],
    ({ applyMiddleware, combineReducers, createStore }) =>
      (name) => {
        let seen = 0;
        const items = (state = [], action) => {
          if (action.type === "add") return [...state, { name: action.name, done: false }];
          if (action.type === "toggle")
            return state.map((item, i) => (i === action.at ? { ...item, done: !item.done } : item));
          return state;
        };
        const filter = (state = "all", action) => (action.type === "show" ? action.filter : state);
        const count = () => (next) => (action) => {
          seen++;
          return next(action);
        };
        const store = createStore(combineReducers({ items, filter }), applyMiddleware(count));
        const stop = store.subscribe(() => (seen += store.getState().items.length));
        for (let i = 0; i < 20; i++) {
          store.dispatch({ type: "add", name: name + i });
          store.dispatch(i % 5 ? { type: "toggle", at: i >> 1 } : { type: "show", filter: "done" });
        }
        stop();
        return seen * 100 + store.getState().items.filter(({ done }) => done).length;
      },
    { names: ["applyMiddleware", "combineReducers", "createStore"], importPath: "package/dist/redux.mjs" },
  ),
  "styled-components": workload(
    "evaluate the css of a button for 10 themes, without a page",
    ["red", "#00f", "papayawhip"],
    ({ css: styles }) => {
      const focus = styles`
        outline: 2px solid ${({ theme }) => theme.main};
      `;
      return (color) => {
        let length = 0;
        for (let i = 0; i < 10; i++) {
          const rules = styles`
            color: ${({ theme }) => theme.main};
            padding: ${i}px ${i * 2}px;
            ${({ disabled }) => disabled && styles`opacity: 0.5;`}
            &:focus { ${focus} }
            ${{ borderRadius: i, marginTop: "1em" }}
          `;
          const props = { theme: { main: color }, disabled: i % 2 === 0 };
          const read = (rule) =>
            typeof rule === "function" ? read(rule(props)) : Array.isArray(rule) ? rule.map(read).join("") : rule;
          length += read(rules).length;
        }
        return length;
      };
    },
    { names: ["css"], importPath: "package/dist/styled-components.esm.js" },
  ),
  moment: workload(
    "read, move, compare and write 5 dates",
    ["2020-01-31", "2021-02-28T10:20:30Z", "2024-02-29"],
    (moment) => (text) => {
      const start = moment.utc(text);
      let sum = 0;
      for (let i = 0; i < 5; i++) {
        const moved = start.clone().add(i, "months").startOf("week");
        sum +=
          moved.diff(start, "days") + moved.format("dddd, MMMM Do YYYY, h:mm:ss a").length + moved.from(start).length;
        if (moved.isBefore(start)) sum += moved.week();
      }
      return sum;
    },
    { importPath: "package/dist/moment.js" },
  ),
  three: workload(
    "move 30 objects of a scene and project them for a camera",
    ["1", "2", "3"],
    ({ Object3D, PerspectiveCamera, Scene, Vector3 }) => {
      const scene = new Scene();
      const camera = new PerspectiveCamera(60, 1.5, 0.1, 100);
      const objects = [];
      for (let i = 0; i < 30; i++) {
        const object = new Object3D();
        (i % 3 ? objects[i - 1] : scene).add(object);
        objects.push(object);
      }
      const point = new Vector3();
      return (text) => {
        const time = Number(text);
        camera.position.set(0, time, 10);
        camera.lookAt(0, 0, 0);
        camera.updateMatrixWorld(true);
        for (let i = 0; i < 30; i++) {
          objects[i].position.set(i / 10, time / 10, 1);
          objects[i].rotation.set(time / 4, i / 8, 0);
        }
        scene.updateMatrixWorld(true);
        let sum = 0;
        for (const object of objects) sum += point.setFromMatrixPosition(object.matrixWorld).project(camera).x;
        return Math.round(sum * 1e6);
      };
    },
    { names: ["Object3D", "PerspectiveCamera", "Scene", "Vector3"], importPath: "package/build/three.module.js" },
  ),
  lit: workload(
    "the templates of a list of 20 rows, without a page",
    ["milk", "bread", ""],
    ({ html: template, map, range, when }) => {
      const length = (part) => {
        if (part === undefined || part === null || part === false) return 0;
        if (typeof part === "string" || typeof part === "number") return String(part).length;
        if (part.strings) return part.strings.join("").length + length(part.values);
        let sum = 0;
        for (const one of part) sum += length(one);
        return sum;
      };
      return (name) =>
        length(
          template`<ul title=${name}>${map(
            range(20),
            (i) =>
              template`<li class=${i % 2 ? "odd" : "even"}>${when(
                name && i % 3,
                () => template`<b>${name} ${i}</b>`,
                () => "none",
              )}</li>`,
          )}</ul>`,
        );
    },
    {
      names: ["html"],
      parts: {
        map: "./package/directives/map.js#map",
        range: "./package/directives/range.js#range",
        when: "./package/directives/when.js#when",
      },
      importPath: "package/html.js",
    },
  ),
  linkedom: workload(
    "load a page of 12 products, select, change and write it",
    variants(html),
    ({ parseHTML }) =>
      (text) => {
        const { document } = parseHTML(text);
        for (const title of document.querySelectorAll("article.sale > h2")) title.textContent += " (sale)";
        return document.toString().length + document.querySelectorAll("a[href]").length;
      },
    { names: ["parseHTML"], importPath: "package/worker.js" },
  ),
  prettier: workload(
    "format 60 lines of JavaScript",
    variants(javascript),
    ({ estree, format, parser }) => {
      const plugins = [parser, estree];
      return async (source) => {
        const formatted = await format(source, { parser: "acorn", plugins, singleQuote: true });
        let sum = 0;
        for (let i = 0; i < formatted.length; i++) sum += formatted.charCodeAt(i);
        return sum;
      };
    },
    {
      isAsync: true,
      names: ["format"],
      parts: { estree: "./package/plugins/estree.mjs#default", parser: "./package/plugins/acorn.mjs#default" },
      importPath: "package/standalone.mjs",
    },
  ),
  stylelint: workload(
    "check 80 lines of CSS with 5 rules",
    variants((n) => css(n) + "\na { top: 0; top: 1px }\nb:hoover { }".repeat(n + 1)),
    (stylelint) => {
      const rules = {
        "block-no-empty": true,
        "color-hex-length": "long",
        "declaration-block-no-duplicate-properties": true,
        "length-zero-no-unit": true,
        "selector-pseudo-class-no-unknown": true,
      };
      return async (code) => {
        const { results } = await stylelint.lint({ code, config: { rules } });
        let sum = 0;
        for (const { line, column, text } of results[0].warnings) sum += line * 100 + column + text.length;
        return sum;
      };
    },
    { isAsync: true, importPath: "package/lib/index.mjs", ...PRIVATE_NODE },
  ),
  tailwindcss: workload(
    "compile a theme and build the CSS for 20 classes",
    ["red", "blue", "green"],
    ({ compile }) =>
      async (color) => {
        const theme = `@theme { --spacing: 0.25rem; --color-${color}-500: #f00; --breakpoint-md: 48rem; }\n@tailwind utilities;`;
        const { build } = await compile(theme + "\n.card { @apply flex p-4; }");
        const classes = ["flex", "grid", "hidden", "underline", "md:flex", "hover:underline", "unknown"];
        for (let i = 1; i < 5; i++) classes.push("p-" + i, "mt-" + i, "md:w-" + i);
        return build([...classes, "text-" + color + "-500", "bg-" + color + "-500/50"]).length;
      },
    { isAsync: true, names: ["compile"], importPath: "package/dist/lib.mjs" },
  ),
  jest: workload(
    "read the arguments of its command",
    ["--ci --maxWorkers=2 src", "--coverage -t name a b", "--watchAll=false --bail 3"],
    ({ buildArgv }) =>
      async (line) => {
        // `$0` is the name of the program that calls, not an answer to the line.
        const { $0: _caller, ...options } = await buildArgv(line.split(" "));
        return JSON.stringify(options).length;
      },
    { isAsync: true, names: ["buildArgv"], importPath: "package/build/index.mjs", ...PRIVATE_NODE },
  ),
};
