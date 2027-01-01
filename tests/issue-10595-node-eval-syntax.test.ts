// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { evaluation } from "../scripts/node/tests/eval-command.mts";
import { resolveProject } from "../src/project-resolution.js";
import { nodeCommandsApart } from "./helpers/child-compile.js";
import { frames, launch as launchRequest } from "./helpers/command-frames.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-syntax-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
function prepare(source: string, args: string[] = [], nodeOptions?: string) {
  return evaluation(root, { cwd: "/", execArgv: [...args, "-e", source], nodeOptions });
}

it("links the CommonJS environment only when an eval can observe it", () => {
  function graph(text: string) {
    const { file, source } = prepare(text);
    const project = resolveProject(file, {
      target: "standalone",
      environment: "wasi",
      platform: "node",
      resolve: { commonJsEval: source, projectRoot: root },
    });
    expect(project.failures).toEqual([]);
    return Object.values(project.program.files).join("\n");
  }
  expect(graph("console.log(3 + 4)")).not.toContain("globalThis.module");
  for (const source of [
    "console.log(typeof requ\\u0069re)",
    "const g = () => this; console.log(g().exports)",
    "console.log(globalThis['__filename'])",
  ]) {
    expect(graph(source)).toContain("globalThis.module");
  }
});

it(
  "gives a valid eval script precedence over module detection without executing the source",
  { timeout: 30000 },
  () => {
    for (const source of [
      "let __filename,__dirname,require,module,exports;this.a",
      "let await=1; // import.meta",
      "eval(\"import 'nonexistent';\");",
      'const name="export default 1"; async function f(){await import(name)}',
      "const matched=/import.meta/; throw Error('did not run')",
    ]) {
      expect(prepare(source)).toMatchObject({ source, inputType: "commonjs" });
    }
    for (const source of [
      'import "not-linked";',
      "export {};",
      "console.log(import.meta.url);",
      "await Promise.resolve();",
      "for await (const x of []) {}",
      'import {writeFileSync} from "node:fs";writeFileSync(' + JSON.stringify(join(root, "side-effect")) + ',"x");',
    ]) {
      expect(prepare(source)).toMatchObject({ source, inputType: "module" });
    }
    expect(existsSync(join(root, "side-effect"))).toBe(false);
    const code = "import.meta.url";
    expect(prepare(code, ["--experimental-detect-module"], "--no-experimental-detect-module")).toMatchObject({
      source: code,
      inputType: "module",
    });
    for (const flags of [
      ["--input-type=commonjs"],
      ["--no-experimental-detect-module"],
      ["--experimental-detect-module", "--no-experimental-detect-module"],
    ]) {
      const entry = prepare(code, flags);
      expect(entry.inputType).toBe("commonjs");
      expect(entry.source).toContain("SyntaxError: Cannot use 'import.meta' outside a module");
    }
    expect(prepare("return 1").source).toContain("Illegal return statement");
    expect(() => prepare("0", ["--input-type=not-a-mode"])).toThrow();
  },
);

it.skipIf(!process.features.typescript)(
  "selects the Node grammar before and after type stripping",
  { timeout: 30000 },
  () => {
    const typed = "const n: number=12;";
    for (const [text, mode] of [
      [typed, "commonjs"],
      [typed + "export {n};", "module"],
      ["import type { Foo } from './types';" + typed, "module"],
      [typed + "export type T=number", "commonjs"],
    ] as const) {
      const child = prepare(text);
      expect(child.inputType).toBe(mode);
      expect(child.source).not.toContain(": number");
      expect(child.source).not.toContain("SyntaxError");
      expect(child.execArgv.at(-1)).toBe(text);
    }
    for (const flag of [
      "--no-strip-types",
      "--no-experimental-strip-types",
      "--input-type=module",
      "--input-type=commonjs",
    ])
      expect(prepare(typed, [flag]).source).toContain("SyntaxError");
    expect(prepare(typed, ["--strip-types"], "--no-strip-types").source).not.toContain(": number");
  },
);

async function compareWithNode(cases: string[][]) {
  const children = cases.map((execArgv) => ({ cwd: "/", execArgv }));
  const programs = await nodeCommandsApart(root, "main.cjs", children);
  expect(programs.map((p) => p.target)).toEqual(["standalone", "linear"]);
  const file = "/bin/js2";
  for (const { cwd, execArgv } of children) {
    const native = spawnSync(process.execPath, execArgv, { cwd: root, encoding: "utf8" });
    const request = await launchRequest({ file, cwd, args: [file, ...execArgv], envPairs: [] });
    const syntax = execArgv[0] === "--input-type=commonjs";
    expect(native.status, native.stderr).toBe(syntax ? 1 : 0);
    for (const { command } of programs) {
      const [, out, err, header] = frames(request, command);
      expect(JSON.parse(header!)).toMatchObject({ status: native.status });
      expect(syntax ? out : err).toBe("");
      const data = syntax ? err : out;
      if (syntax) {
        expect(data).toContain("SyntaxError: Cannot use 'import.meta' outside a module");
        expect(native.stderr).toContain(data!.trim());
      } else expect(data).toBe(native.stdout.replaceAll(root, ""));
    }
  }
}

it("distinguishes missing packages from unsupported imports in module eval", () => {
  writeFileSync(join(root, "addon.node"), "");
  const file = join(root, "[eval1].mjs");
  const graph = (moduleEval: string) =>
    resolveProject(file, {
      target: "standalone",
      environment: "wasi",
      platform: "node",
      resolve: { projectRoot: root, moduleEval },
    });
  for (const text of [
    'import "./missing";',
    'import("./addon.node");',
    'import("./bad%2fpath");',
    'import("./%zz");',
    "import(name);",
    'const id = flag ? "./bad%2fpath" : "./missing"; import(id);',
    'const URL = other; const u = new URL("./missing", import.meta.url); import(u.href);',
  ]) {
    const { program } = graph(text);
    expect(program.files[program.entry]).toContain(text);
    expect(Object.values(program.files).join("\n")).not.toContain("rejectImport");
  }
  for (const text of ['import("unregistered");', 'const id = flag ? "unregistered" : "./missing"; import(id);']) {
    const { program, failures } = graph(text);
    expect(failures).toEqual([]);
    const entry = program.files[program.entry];
    expect(entry).toContain("rejectImport");
    expect(entry).toContain("Cannot find package 'unregistered' imported from /[eval1].mjs");
    expect(entry).toContain("ERR_MODULE_NOT_FOUND");
    expect(entry).not.toContain(root);
  }
});

it(
  "uses JSON requests and runtime keys with Node evaluation order, errors and cache sharing",
  { timeout: 420000 },
  async () => {
    writeFileSync(join(root, "main.cjs"), "module.exports=1;");
    writeFileSync(join(root, "route.cjs"), "console.log('load');exports.n=7;");
    writeFileSync(join(root, "other.cjs"), "exports.n=11;");
    writeFileSync(join(root, "unused.cjs"), "throw Error('unused');");
    writeFileSync(
      join(root, "routes.json"),
      '\uFEFF{"names":{"a":"./route.cjs","b":"./other.cjs","c":"./unused.cjs"}}',
    );
    await compareWithNode([
      [
        "-e",
        `const {names}=require('./routes.json');
        const read=id=>require(names[id]);
        console.log(read('b').n,read('a')===require('./route.cjs'));
        try{read('missing')}catch(e){console.log(e.name,e.code,e.message)}`,
      ],
      [
        "-e",
        `const cfg=JSON.parse('{"nested":{"entry":"./route.cjs"}}');
        const {entry}=cfg.nested;
        import(entry).then(m=>console.log(m.default===require('./route.cjs'),m.n));`,
      ],
      [
        "-e",
        `const lookup=key=>require.resolve(JSON.parse('["./route.cjs","./unused.cjs"]')[key]);
        console.log(lookup(1));try{lookup(9)}catch(e){console.log(e.code,e.message)}`,
      ],
      [
        "-e",
        `let count=0;const data=()=>{count++;return '"./route.cjs"'};
        console.log(require(JSON.parse(data())).n,count);
        try{require(JSON.parse('{'))}catch(e){console.log(e.name)}`,
      ],
    ]);
  },
);

it(
  "selects the current exported builder on each import without evaluating unused alternatives",
  { timeout: 420000 },
  async () => {
    writeFileSync(join(root, "main.cjs"), "module.exports=1;");
    writeFileSync(join(root, "paths.cjs"), "exports.file=id=>'./'+id+'.mjs';");
    writeFileSync(join(root, "initial.mjs"), "console.log('first');export default 4;");
    writeFileSync(join(root, "next.cjs"), "console.log('next');exports.n=7;");
    writeFileSync(join(root, "wrong.mjs"), "throw Error('wrong');");
    await compareWithNode([
      [
        "-e",
        `const paths=require('./paths.cjs');
        const load=()=>import(paths.file('initial'));
        const alias=paths;
        load().then(m=>{console.log(m.default);alias.file=()=> './next.cjs';return load()})
          .then(m=>console.log(m.default===require('./next.cjs'),m.n));`,
      ],
      [
        "-e",
        `const paths=require('./paths.cjs');
        paths.file=()=> './wrong.mjs';
        import(paths.file('initial')).then(()=>console.log('unexpected')).catch(e=>console.log(e.message));`,
      ],
      [
        "-e",
        `const paths=require('./paths.cjs');
        paths.file=()=> './missing';
        const {file}=paths;
        import(file('initial')).catch(e=>console.log(e.code,e.url));`,
      ],
    ]);
  },
);

it(
  "selects computed local imports once and shares their records with require on both targets",
  { timeout: 420000 },
  async () => {
    writeFileSync(join(root, "main.cjs"), "module.exports=1;");
    writeFileSync(join(root, "shared.cjs"), "console.log('load');exports.n=7;");
    writeFileSync(join(root, "choose.mjs"), "console.log('esm');export default 5;");
    writeFileSync(join(root, "builder.cjs"), "module.exports = id => './'+id+'.mjs';");
    writeFileSync(join(root, "data.json"), '{"n":9}');
    await compareWithNode([
      [
        "-e",
        `const id=require.resolve('./shared.cjs');
        const obj=require('./shared.cjs');
        import(id).then(m=>console.log(m.default===obj,m.n));`,
      ],
      [
        "-e",
        `let count=0;
        function read(id){return import(id)}
        read(++count===1?'./choose.mjs':'./shared.cjs').then(m=>console.log(m.default,count))
          .then(()=>read('./absent')).catch(e=>console.log(e.code,e.url));`,
      ],
      ["-e", `const build=require('./builder.cjs');import(build('choose')).then(m=>console.log(m.default));`],
      [
        "-e",
        `const id='./data.json';const value=require(id);
        import(id,{with:{type:'json'}}).then(m=>console.log(m.default===value));`,
      ],
      [
        "-e",
        `const id='./absent';
        import(id,{get with(){console.log('attr');throw Error('option')}}).catch(e=>console.log(e.message));
        console.log('after');`,
      ],
      [
        "--input-type=module",
        "-e",
        `const url=new URL('./choose.mjs',import.meta.url);
        const first=await import(url);
        console.log(first===await import(url.href),first===await import(url.pathname),first.default);`,
      ],
      [
        "--input-type=module",
        "-e",
        `const url='file://server/path.mjs';
        try { await import(url); } catch (e) { console.log(e.name,e.code,e.url); }`,
      ],
    ]);
  },
);

it(
  "defers file imports through linking, dead functions, repeated loads and rejections on both targets",
  { timeout: 420000 },
  async () => {
    writeFileSync(join(root, "main.cjs"), "module.exports=1;");
    writeFileSync(join(root, "once.cjs"), "console.log('loaded');exports.n=7;");
    writeFileSync(join(root, "live.mjs"), "console.log('esm');export default 5;");
    writeFileSync(join(root, "hint.js"), "throw Error('only a hint');");
    writeFileSync(join(root, "thing.json"), '{"n":9}');
    await compareWithNode([
      [
        "-e",
        "const a=require('./thing.json'); import('./thing.json',{with:{type:'json'}}).then(m=>console.log(a===m.default,m.default.n,Object.keys(m).join(',')));",
      ],
      [
        "--input-type=module",
        "-e",
        "const data=await Promise.allSettled([import('./thing.json'),import('./thing.json',{with:{type:'json'}}),import('./once.cjs',{with:{type:'json'}})]);console.log(data[0].reason.code,data[1].value.default.n,data[2].reason.code);",
      ],
      ["-e", "function f(){ return import('./missing'); } console.log(typeof require);"],
      ["-e", "function f(){ return import('./once.cjs'); } console.log('unused');"],
      [
        "-e",
        "const f=()=>import('./once.cjs'); const a=f();Promise.resolve().then(()=>console.log('micro'));a.then(m=>f().then(b=>console.log(m===b,m.default.n,m.n,m['module.exports']===m.default)))",
      ],
      ["-e", "const a=require('./once.cjs');import('./once.cjs').then(m=>console.log(m.default===a,m.n));"],
      [
        "-e",
        "const Error=0,Promise=1; const f=()=>import('./hint');f().catch(a=>f().catch(b=>console.log(a===b,a.code,a.url,String(a)))); console.log('before');",
      ],
      [
        "-e",
        "import('./missing',{get with(){console.log('attrs');throw Error('no')}}).catch(e=>console.log(e.message))",
      ],
      [
        "--input-type=module",
        "-e",
        "import './live.mjs'; function f(){return import('./live.mjs')} console.log('body')",
      ],
      [
        "--input-type=module",
        "-e",
        "try{await import('./lost%20name.mjs?x#hash')}catch(e){console.log(e.code,e.message,e.url)}",
      ],
      ["--input-type=module", "-e", "try{await import('./')}catch(e){console.log(e.code,e.message,e.url)}"],
    ]);
  },
);

it.skipIf(!process.features.typescript)(
  "matches Node output, launch arguments and syntax refusals on both WASI targets",
  { timeout: 900000 },
  async () => {
    writeFileSync(join(root, "main.cjs"), "module.exports=1;");
    await compareWithNode([
      ["--eval", "export {};console.log(import.meta.main,typeof require);"],
      ["--no-strip-types", "--eval", "await 1;console.log(import.meta.main);"],
      [
        "--eval",
        "console.log(globalThis.require('./main.cjs')); globalThis.require=()=>9; console.log(this.require('./main.cjs'));",
      ],
      [
        "--eval",
        "let __filename,__dirname,require,module,exports;console.log(typeof module,typeof exports,typeof require,this.a)",
      ],
      ["-e", "const {await}={await:9}; console.log(await,({await}).await);"],
      ["-e", "let globalThis={x:1}; console.log(this===globalThis,this.x);"],
      [
        "-e",
        "console.log(this===globalThis, (()=>this)()===globalThis, this===exports, globalThis.require===require,globalThis.module===module);",
      ],
      [
        "-e",
        "console.log(module.id,module.path,module.filename,typeof module.parent,module.loaded,require.cache[module.filename]===undefined,require.main)",
      ],
      ["--input-type=commonjs", "--eval", "console.log('unreachable');import.meta.url"],
      ["-e", "const n: number=17;console.log(n,typeof require,process._eval);"],
      [
        "--input-type=module-typescript",
        "-e",
        "const n: number=23;console.log(n,import.meta.main,process.execArgv[0]);",
      ],
      ["--input-type=commonjs-typescript", "-e", "const n: number=29;console.log(n,typeof require);"],
    ]);
  },
);
