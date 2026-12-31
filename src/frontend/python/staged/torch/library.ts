// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The part of PyTorch that evaluated programs can import, in Python: its own files where they work here. The heavy work is in the kernels in C. */
import type { StagedLibrary } from "../libraries.js";
import { PYTORCH_FILES } from "./generated/pytorch-files.js";
import { TORCH_KERNELS } from "./kernels.js";
import { FUNCTIONS } from "./functions.js";
import { GRADIENTS } from "./gradients.js";
import { TORCH_NN } from "./modules.js";
import { OPTIMIZERS } from "./optimizers.js";
import { TRAINING_KERNELS } from "./training-kernels.js";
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
    ["torch", TENSORS + FUNCTIONS + "\nfrom torch.backends import cudnn as _cudnn\n"],
    ["torch.accelerator", ACCELERATOR],
    ["torch.cuda", CUDA],
    ["torch._gradients", GRADIENTS],
    ["torch.optim", OPTIMIZERS],
    ...TORCH_NN,
    ...Object.entries(PYTORCH_FILES),
  ]),
  kernels: [TORCH_KERNELS + TRAINING_KERNELS],
  webgpuKernels: WEBGPU_KERNELS,
};
