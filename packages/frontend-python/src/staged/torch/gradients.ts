// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Automatic differentiation. The record of the operations exists only while the program is evaluated: what is left of
 * `loss.backward()` are the calls of the kernels that calculate the gradients.
 */
export const GRADIENTS = `import _staged


class _Records:
    are_on = True


class Node:
    """How a tensor was made: from \`inputs\`, whose gradients \`backward\` calculates from that of the tensor."""

    def __init__(self, inputs, backward):
        self.inputs = inputs
        self.backward = backward
        self.gradient = None
        self.is_visited = False


class no_grad:
    wanted = False

    def __enter__(self):
        self._before = _Records.are_on
        _Records.are_on = self.wanted
        return self

    def __exit__(self, *_):
        _Records.are_on = self._before
        return None

    def __call__(self, function):
        def call(*args, **kwargs):
            with type(self)():
                return function(*args, **kwargs)

        return call


class enable_grad(no_grad):
    wanted = True


def is_grad_enabled():
    return _Records.are_on


def is_recorded(*tensors):
    return _Records.are_on and any(one is not None and one.requires_grad for one in tensors)


def recorded(made, inputs, backward):
    """\`made\`, with the way back to \`inputs\`. \`backward\` gives a gradient, or None, for each."""
    if is_recorded(*inputs):
        made.requires_grad = True
        made.is_leaf = False
        made.grad_fn = Node(inputs, backward)
    return made


def require_unrecorded(tensor):
    if is_recorded(tensor):
        if tensor.is_leaf:
            raise RuntimeError("a leaf Variable that requires grad is being used in an in-place operation.")
        assert False, "a change of a tensor that gradients go through is not supported"


def _visit(node, order):
    """Each node behind those that its gradient goes to."""
    if node.inputs is None:
        raise RuntimeError("Trying to backward through the graph a second time")
    if node.is_visited:
        return
    node.is_visited = True
    for one in node.inputs:
        if one is not None and one.grad_fn is not None:
            _visit(one.grad_fn, order)
    order.append(node)


def _add(tensor, gradient, taken):
    if tensor.grad_fn is not None:
        node = tensor.grad_fn
        node.gradient = gradient if node.gradient is None else node.gradient + gradient
    elif tensor.grad is not None:
        tensor.grad = tensor.grad + gradient
    else:
        # The program can change it, so nothing else may have its elements.
        is_shared = any(one is gradient._storage for one in taken) or not gradient.is_contiguous()
        tensor.grad = gradient.clone() if is_shared else gradient
        taken.append(gradient._storage)


def backward(tensor, gradient):
    if not tensor.requires_grad:
        raise RuntimeError("element 0 of tensors does not require grad and does not have a grad_fn")
    taken = [gradient._storage]
    with no_grad():
        _add(tensor, gradient, taken)
        order = []
        if tensor.grad_fn is not None:
            _visit(tensor.grad_fn, order)
        for node in reversed(order):
            for one, part in zip(node.inputs, node.backward(node.gradient)):
                if one is not None and one.requires_grad and part is not None:
                    _add(one, part, taken)
            node.inputs = node.backward = node.gradient = None
`;
