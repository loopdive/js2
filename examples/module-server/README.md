# TypeScript and JavaScript files without a bundler

A page imports a program by the URL of its entry file:

```js
import { receipt } from "/m/https://modules.example/app/app.ts";
```

The server follows the imports from file to file, checks every package against its hash, compiles all files together
to one WebAssembly module and keeps the result. Nobody runs a bundler, and the plain source files are the format that
packages are shipped in.

| Part | What it does |
| --- | --- |
| `worker.ts`, `handler.ts` | A Cloudflare Worker. It fetches and checks the sources, and serves what is stored in R2. |
| `server.ts` | The compiler, in a Cloudflare Container. It has no network and works for one program only. |
| `build.ts` | The same step as a command, to compile in advance on a GitHub runner (`build-in-advance.yml`). |
| `program.ts` | Follows the imports, checks the hashes and names the program by its content. |
| `site/` | The demo: a page, an app of two files and two packages. |

The first request compiles a quick build and starts the optimized one, which later requests get.

## What keeps it safe

- **Packages are pinned.** `modules.json` beside the entry file works like an import map: `imports` says what a bare
  name stands for, and `integrity` holds a SHA-256 hash for each file outside the app's folder. A file without its hash,
  or with other content, is refused.
- **A program reaches nothing.** The compiled module imports nothing: no network, no page, no clock. It gets copies of
  the arguments and returns copies of the results. A program that asks for more is not served.
- **Packages cannot change the built-ins.** They are frozen before the program runs (`--freeze-built-ins`), and
  `object[key]` finds only what the program stored (`--guard-keys`). A package cannot import a file of the app.
- **The server compiles the source itself.** It never takes compiled code from a package, because the guarantees above
  come from the compiler.
- **Sources come from allowed places only** (`ALLOWED_SOURCES`, and the Worker's own files), without redirects.
- **Each program has a container of its own,** so a source that breaks into the compiler can spoil only its own result.

All files of a program share one memory. If a package gets an object, it can change that object, as in JavaScript.

## Try it

From a checkout of this repository, without a Cloudflare account and without Docker:

```bash
pnpm install
npx tsx examples/module-server/prepare.mts      # bundles the compiler into out/
cd examples/module-server
PORT=8099 node out/server.mjs &                 # the compiler as a plain process
npx wrangler dev --enable-containers=false --var COMPILER_URL:http://127.0.0.1:8099
```

After a package changed on purpose, write the new hashes down:

```bash
node out/build.mjs --lock app/app.ts
```

`npx wrangler deploy` puts it on Cloudflare. It needs Docker, a plan with Containers and the bucket
(`npx wrangler r2 bucket create js2-modules`). This step and the container image have not been tried yet.

## Limits

- `import()` is refused, because its target is known only while the program runs.
- Files end in `.ts`, `.js` or `.mjs`. CommonJS packages and packages that need Node's modules do not work.
- A program has at most 1,000 files and 5 million characters.
- Calls that carry strings and objects copy them, which costs more than the same call in JavaScript.
