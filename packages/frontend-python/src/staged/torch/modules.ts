// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `torch.nn`: which names PyTorch's own files behind it give, and the names of the core that those files ask for. */
import { OPERATIONS } from "./operations.js";

const NAMES: Readonly<Record<string, string>> = {
  parameter: "Buffer Parameter UninitializedBuffer UninitializedParameter",
  "modules.module": "Module",
  "modules.container": "ModuleDict ModuleList ParameterDict ParameterList Sequential",
  "modules.linear": "Bilinear Identity LazyLinear Linear",
  "modules.sparse": "Embedding EmbeddingBag",
  "modules.normalization": "CrossMapLRN2d GroupNorm LayerNorm LocalResponseNorm RMSNorm",
  "modules.dropout": "AlphaDropout Dropout Dropout1d Dropout2d Dropout3d FeatureAlphaDropout",
  "modules.activation": `CELU ELU GELU GLU Hardshrink Hardsigmoid Hardswish Hardtanh LeakyReLU LogSigmoid LogSoftmax
    Mish MultiheadAttention PReLU ReLU ReLU6 RReLU SELU SiLU Sigmoid Softmax Softmax2d Softmin Softplus Softshrink
    Softsign Tanh Tanhshrink Threshold`,
};

const MODULES = Object.entries(NAMES)
  .map(([module, names]) => `from torch.nn.${module} import ${names.trim().split(/\s+/).join(", ")}\n`)
  .join("");

/** Nothing is traced, scripted or overridden here. */
const CORE = `
import _staged


class ScriptMethod:
    pass


class _TensorMeta(type):
    pass


class _ScalingType:
    pass


class _SwizzleType:
    pass


_disabled_torch_function_impl = None


def _add_docstr(object, text):
    return object


def _get_privateuse1_backend_name():
    return "privateuseone"


def _log_api_usage_once(event):
    return None


def _get_tracing_state():
    return None


def _is_tracing():
    return False
`;

/** What the original has and this one has not can be mentioned by PyTorch's own files, but not used. */
const lacking = (module: string): string => `
import _staged


def __getattr__(name):
    return _staged.absent("${module}." + name)
`;

const INTERNAL = `
import _staged


def _unchanged(function):
    return function


_overload = unused = _copy_to_script_wrapper = _unchanged
BroadcastingList1 = BroadcastingList2 = BroadcastingList3 = _staged.annotation("BroadcastingList")


def boolean_dispatch(arg_name, arg_index, default, if_true, if_false, module_name, func_name):
    def dispatched(*args, **kwargs):
        flag = kwargs[arg_name] if arg_name in kwargs else args[arg_index] if arg_index < len(args) else default
        return if_true(*args, **kwargs) if flag else if_false(*args, **kwargs)

    return dispatched
`;

/** Parts of texts for people. */
const DOCUMENTATION = `
reproducibility_notes = {
    "backward_reproducibility_note": "",
    "cudnn_reproducibility_note": "",
    "forward_reproducibility_note": "",
    "undeterministic_note": "",
}
sparse_support_notes = {"sparse_beta_warning": "", "sparse_support_note": ""}
tf32_notes = {"tf32_note": ""}
`;

const OVERRIDES = `
from torch import Tensor


def handle_torch_function(*_, **__):
    raise NotImplementedError("nothing overrides the functions of torch here")


def has_torch_function(relevant_args):
    return False


def has_torch_function_unary(input):
    return False


def has_torch_function_variadic(*relevant_args):
    return False


def is_tensor_like(value):
    return isinstance(value, Tensor)
`;

const NOT_THERE = (name: string): string => `
class ${name}:
    pass
`;

const ANSWER = (name: string): string => `
def ${name}(*_):
    return False
`;

/** By the name of the module. */
export const TORCH_NN: readonly (readonly [string, string])[] = [
  ["torch.nn", MODULES],
  ["torch.nn.modules", ""],
  ["torch.nn.modules._functions", NOT_THERE("CrossMapLRN2d")],
  ["torch._C", CORE],
  ["torch._C._VariableFunctions", OPERATIONS],
  [
    "torch._C._nn",
    lacking("torch._C._nn") +
      "\n\nfrom torch import _parse_to\nfrom torch._C._VariableFunctions import cross_entropy_loss, gelu, linear, scaled_dot_product_attention\n",
  ],
  ["torch._VF", lacking("torch._VF") + "\n\nfrom torch._C._VariableFunctions import dropout\n"],
  ["torch._jit_internal", INTERNAL],
  ["torch._prims_common", `import _staged\n\nDeviceLikeType = _staged.annotation("DeviceLikeType")\n`],
  ["torch._subclasses", ""],
  ["torch._subclasses.fake_tensor", NOT_THERE("FakeTensor")],
  ["torch._torch_docs", DOCUMENTATION],
  ["torch.backends", ""],
  ["torch.backends.cudnn", "enabled = False\n"],
  ["torch.compiler", ANSWER("is_compiling")],
  ["torch.jit", NOT_THERE("ScriptModule")],
  ["torch.overrides", OVERRIDES],
  ["torch.utils", ""],
  ["torch.utils._python_dispatch", ANSWER("is_traceable_wrapper_subclass")],
];
