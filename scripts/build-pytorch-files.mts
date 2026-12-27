// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Writes PyTorch's own Python files that the compiler ships, unchanged, from an installed PyTorch.
 *
 *   npx tsx scripts/build-pytorch-files.mts <site-packages>
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { format, resolveConfig } from "prettier";

const MODULES = `
__future__ nn._reduction nn.functional nn.grad nn.init nn.parameter nn.modules.activation nn.modules.container nn.modules.dropout nn.modules.lazy
nn.modules.linear nn.modules.module nn.modules.normalization nn.modules.sparse nn.modules.utils utils.hooks
`;

const OUTPUT = fileURLToPath(
  new URL("../src/frontend/python/staged/torch/generated/pytorch-files.ts", import.meta.url),
);

const [packages] = process.argv.slice(2);
if (!packages) throw new Error("usage: build-pytorch-files.mts <site-packages>");
const version = /__version__ = '([^'+]+)/.exec(readFileSync(join(packages, "torch/version.py"), "utf8"))![1];
const entries = MODULES.trim()
  .split(/\s+/)
  .map((name) => {
    const text = readFileSync(join(packages, "torch", `${name.replaceAll(".", "/")}.py`), "utf8");
    return `  ${JSON.stringify(`torch.${name}`)}: ${JSON.stringify(text)},\n`;
  });
const text = `// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The texts are unchanged files of PyTorch ${version}: copyright its contributors, BSD licence, see THIRD_PARTY_NOTICES.md.
// Written by scripts/build-pytorch-files.mts. Do not edit.

/** By the name of the module. */
export const PYTORCH_FILES: Readonly<Record<string, string>> = {\n${entries.join("")}};\n`;
mkdirSync(dirname(OUTPUT), { recursive: true });
writeFileSync(OUTPUT, await format(text, { ...(await resolveConfig(OUTPUT)), filepath: OUTPUT }));
