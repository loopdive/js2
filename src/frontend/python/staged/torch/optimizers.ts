// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `torch.optim`. The state of a parameter is there from the start, so that a training loop finds it in the same place. */
export const OPTIMIZERS = `import torch
from torch import _kernels_of


class Optimizer:
    def __init__(self, params, defaults):
        params = list(params)
        if len(params) == 0:
            raise ValueError("optimizer got an empty parameter list")
        groups = params if isinstance(params[0], dict) else [{"params": params}]
        self.defaults = defaults
        self.param_groups = [{**defaults, **group, "params": list(group["params"])} for group in groups]

    def _zeros(self):
        """A tensor for each parameter."""
        return [
            [torch.zeros(one.shape, device=one.device) for one in group["params"]]
            for group in self.param_groups
        ]

    def zero_grad(self, set_to_none=True):
        for group in self.param_groups:
            for one in group["params"]:
                if set_to_none:
                    one.grad = None
                elif one.grad is not None:
                    one.grad.zero_()


class SGD(Optimizer):
    def __init__(self, params, lr=1e-3, momentum=0.0, dampening=0, weight_decay=0.0, nesterov=False):
        assert dampening == 0 and not nesterov, "SGD with dampening or Nesterov's momentum is not supported"
        super().__init__(params, dict(lr=lr, momentum=momentum, weight_decay=weight_decay))
        self._velocities = self._zeros() if any(group["momentum"] != 0 for group in self.param_groups) else None

    def step(self):
        for index, group in enumerate(self.param_groups):
            for place, one in enumerate(group["params"]):
                if one.grad is None:
                    continue
                velocity = 0 if self._velocities is None else self._velocities[index][place]._address
                _kernels_of(one, one.grad).sgd(
                    one._address, one.grad._floats(), velocity, one.numel(),
                    group["lr"], group["momentum"], group["weight_decay"],
                )


class Adam(Optimizer):
    _is_decoupled = 0

    def __init__(self, params, lr=1e-3, betas=(0.9, 0.999), eps=1e-8, weight_decay=0.0, amsgrad=False, *, fused=None):
        assert not amsgrad, "amsgrad is not supported"
        super().__init__(params, dict(lr=lr, betas=betas, eps=eps, weight_decay=weight_decay))
        self._means, self._squares = self._zeros(), self._zeros()
        # beta ** step, where a parameter without a gradient takes no step.
        self._powers = [[(1.0, 1.0) for _ in group["params"]] for group in self.param_groups]

    def step(self):
        for index, group in enumerate(self.param_groups):
            one_beta, two_beta = group["betas"]
            for place, one in enumerate(group["params"]):
                if one.grad is None:
                    continue
                one_power, two_power = self._powers[index][place]
                one_power, two_power = one_power * one_beta, two_power * two_beta
                self._powers[index][place] = (one_power, two_power)
                _kernels_of(one, one.grad).adam(
                    one._address, one.grad._floats(),
                    self._means[index][place]._address, self._squares[index][place]._address, one.numel(),
                    group["lr"], one_beta, two_beta, group["eps"], group["weight_decay"],
                    1 - one_power, 1 - two_power, self._is_decoupled,
                )


class AdamW(Adam):
    _is_decoupled = 1

    def __init__(self, params, lr=1e-3, betas=(0.9, 0.999), eps=1e-8, weight_decay=1e-2, amsgrad=False, *, fused=None):
        super().__init__(params, lr, betas, eps, weight_decay, amsgrad)
`;
