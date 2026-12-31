import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const fixtures = join(root, "tests/dogfood");
const corpus = JSON.parse(readFileSync(join(root, "scripts/npm-corpus/package-lock.json"))).packages;
const pins = [
  JSON.parse(readFileSync(join(fixtures, "react-pin.json"))),
  JSON.parse(readFileSync(join(fixtures, "acorn-pin.json"))),
  ...JSON.parse(readFileSync(join(fixtures, "npm-compat-catalog.json"))).filter((p) =>
    ["hono", "react-dom"].includes(p.name),
  ),
  ...["zod", "fast-json-stable-stringify"].map((name) => ({ name, ...corpus["node_modules/" + name] })),
];
export const scenarios = {
  acorn: ["acorn"],
  "hono-routing": ["hono"],
  json: [],
  "stable-json": ["fast-json-stable-stringify"],
  "react-ssr": ["react", "react-dom"],
  zod: ["zod"],
  "api-in-memory": ["hono", "zod"],
};

export const sha = (data) => createHash("sha256").update(data).digest("hex");

async function archive(pin) {
  if (pin.tarball) return readFileSync(join(fixtures, pin.tarball));
  const file = join(root, ".tmp/apps", pin.name + ".tgz");
  if (existsSync(file)) return readFileSync(file);
  const response = await fetch(pin.resolved, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error("Cannot fetch " + pin.name);
  return Buffer.from(await response.arrayBuffer());
}

export async function setup(dir, names) {
  const versions = {};
  for (const pin of pins.filter((p) => names.some((name) => scenarios[name].includes(p.name)))) {
    const bytes = await archive(pin);
    if ("sha512-" + createHash("sha512").update(bytes).digest("base64") !== pin.integrity)
      throw new Error("Wrong integrity for " + pin.name);
    const destination = join(dir, "node_modules", pin.name);
    mkdirSync(destination, { recursive: true });
    execFileSync("tar", ["-xzf", "-", "--strip-components=1", "-C", destination], { input: bytes });
    versions[pin.name] = pin.version;
  }
  const source = (name) => readFileSync(join(import.meta.dirname, "programs", name + ".mjs"), "utf8");
  for (const name of ["router", "schema"]) writeFileSync(join(dir, name + ".mjs"), source(name));
  for (const name of names) writeFileSync(join(dir, name + ".mjs"), source(name) + "\n" + source("consume"));
  return versions;
}
