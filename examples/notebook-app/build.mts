// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9937) Makes `Spiral.app` from the notebook of /demos/notebook/. Without a Mac it stops at the app's page, which
 * any browser shows.
 *
 *   npx tsx examples/notebook-app/build.mts [folder]
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build, type Plugin } from "esbuild";
import { compileMulti } from "../../src/index.js";
import { cellsOf, programOf } from "../../website/demos/notebook/notebook.js";

const HERE = import.meta.dirname;
const NOTEBOOK = resolve(HERE, "../../website/demos/notebook/notebooks/spiral");
const target = resolve(process.argv[2] ?? join(HERE, "dist"));
const contents = join(target, "Spiral.app/Contents");
const page = join(contents, "Resources/notebook.html");

const { files, entry } = programOf(
  cellsOf(readFileSync(join(NOTEBOOK, "main.py"), "utf8"), {
    "chart.ts": readFileSync(join(NOTEBOOK, "chart.ts"), "utf8"),
  }),
);

async function moduleFor(webgpu: boolean): Promise<Uint8Array> {
  const options = { deferTopLevelInit: true, emitWat: false, webgpu } as const;
  const result = await compileMulti({ ...files }, entry, options);
  if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
  return result.binary;
}

const modules: Plugin = {
  name: "notebook",
  setup(bundle) {
    bundle.onResolve({ filter: /^notebook:/ }, ({ path }) => ({ path, namespace: "notebook" }));
    bundle.onLoad({ filter: /.*/, namespace: "notebook" }, async ({ path }) => ({
      contents: await moduleFor(path === "notebook:webgpu"),
      loader: "binary",
    }));
  },
};

const { outputFiles } = await build({
  entryPoints: [join(HERE, "window.ts")],
  bundle: true,
  write: false,
  minify: true,
  format: "esm",
  target: "esnext",
  plugins: [modules],
});
const code = outputFiles[0]!.text.replaceAll("</script", "<\\/script");
mkdirSync(join(contents, "Resources"), { recursive: true });
mkdirSync(join(contents, "MacOS"), { recursive: true });
writeFileSync(
  page,
  readFileSync(join(HERE, "window.html"), "utf8").replace("/* window.ts */", () => code),
);
writeFileSync(
  join(contents, "Info.plist"),
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Spiral</string>
<key>CFBundleIdentifier</key><string>com.loopdive.js2.spiral</string>
<key>CFBundleExecutable</key><string>Spiral</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
`,
);
console.log(`${page}: ${statSync(page).size} bytes`);
if (process.platform === "darwin") {
  const program = join(contents, "MacOS/Spiral");
  execFileSync("swiftc", ["-O", join(HERE, "main.swift"), "-o", program], { stdio: "inherit" });
  execFileSync("codesign", ["--force", "--sign", "-", join(target, "Spiral.app")], { stdio: "inherit" });
  console.log(`${program}: ${statSync(program).size} bytes`);
}
