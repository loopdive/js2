// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The part of PyTorch that evaluated programs can import, written in Python. The heavy work is in the kernels in C. */
import type { StagedLibrary } from "../libraries.js";
import { FUNCTIONS } from "./functions.js";
import { INITIALIZATION } from "./initialization.js";
import { TORCH_KERNELS } from "./kernels.js";
import { MODULES } from "./modules.js";
import { TENSORS } from "./tensors.js";
import { WEBGPU_KERNELS } from "./webgpu/kernels.js";

const ACCELERATOR = `
import _staged
import torch


def is_available():
    return _staged.accelerator() is not None


def current_accelerator():
    return torch.device(_staged.accelerator()) if is_available() else None


def device_count():
    return 1 if is_available() else 0
`;

/** The graphics processor of a browser is none that CUDA drives. */
const CUDA = `
def is_available():
    return False


def device_count():
    return 0
`;

export const TORCH: StagedLibrary = {
  modules: new Map([
    ["torch", TENSORS],
    ["torch.accelerator", ACCELERATOR],
    ["torch.cuda", CUDA],
    ["torch.nn", MODULES],
    ["torch.nn.functional", FUNCTIONS],
    ["torch.nn.init", INITIALIZATION],
  ]),
  kernels: TORCH_KERNELS,
  webgpuKernels: WEBGPU_KERNELS,
};
