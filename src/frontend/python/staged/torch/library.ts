// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The part of PyTorch that evaluated programs can import, written in Python. The heavy work is in the kernels in C. */
import type { StagedLibrary } from "../libraries.js";
import { FUNCTIONS } from "./functions.js";
import { INITIALIZATION } from "./initialization.js";
import { TORCH_KERNELS } from "./kernels.js";
import { MODULES } from "./modules.js";
import { TENSORS } from "./tensors.js";

export const TORCH: StagedLibrary = {
  modules: new Map([
    ["torch", TENSORS],
    ["torch.nn", MODULES],
    ["torch.nn.functional", FUNCTIONS],
    ["torch.nn.init", INITIALIZATION],
  ]),
  kernels: [TORCH_KERNELS],
};
