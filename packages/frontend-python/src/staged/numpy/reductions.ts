// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Part of `numpy._core.multiarray`: methods that calculate with arrays. */
export const REDUCTIONS = `class _Reduced:
    """Numbers from an array, with the functions that NumPy has in Python, too, and changes in place."""

    def sum(self, axis=None, dtype=None, out=None, keepdims=False, initial=_NoValue, where=True):
        return _methods._sum(self, axis, dtype, out, keepdims, initial, where)

    def prod(self, axis=None, dtype=None, out=None, keepdims=False, initial=_NoValue, where=True):
        return _methods._prod(self, axis, dtype, out, keepdims, initial, where)

    def max(self, axis=None, out=None, keepdims=False, initial=_NoValue, where=True):
        return _methods._amax(self, axis, out, keepdims, initial, where)

    def min(self, axis=None, out=None, keepdims=False, initial=_NoValue, where=True):
        return _methods._amin(self, axis, out, keepdims, initial, where)

    def any(self, axis=None, out=None, keepdims=False, *, where=True):
        return _methods._any(self, axis, None, out, keepdims, where=where)

    def all(self, axis=None, out=None, keepdims=False, *, where=True):
        return _methods._all(self, axis, None, out, keepdims, where=where)

    def mean(self, axis=None, dtype=None, out=None, keepdims=False, *, where=True):
        return _methods._mean(self, axis, dtype, out, keepdims, where=where)

    def var(self, axis=None, dtype=None, out=None, ddof=0, keepdims=False, *, where=True, mean=None):
        return _methods._var(self, axis, dtype, out, ddof, keepdims, where=where, mean=mean)

    def std(self, axis=None, dtype=None, out=None, ddof=0, keepdims=False, *, where=True, mean=None):
        return _methods._std(self, axis, dtype, out, ddof, keepdims, where=where, mean=mean)

    def clip(self, min=None, max=None, out=None, **kwargs):
        return _methods._clip(self, min, max, out, **kwargs)

    def cumsum(self, axis=None, dtype=None, out=None):
        return um.add.accumulate(self.ravel() if axis is None else self, axis or 0, dtype, out)

    def cumprod(self, axis=None, dtype=None, out=None):
        return um.multiply.accumulate(self.ravel() if axis is None else self, axis or 0, dtype, out)

    def round(self, decimals=0, out=None):
        assert self.dtype._code != "?", "round() of truth values is not supported"
        decimals = operator.index(decimals)
        if self.dtype._code == "q" and decimals >= 0:
            made = self.copy()
        elif decimals == 0:
            made = um.rint(self, out=...)
        else:
            assert self.dtype._code == "d", "integers cannot be rounded to tens here"
            many, few = (um.multiply, um.divide) if decimals > 0 else (um.divide, um.multiply)
            scale = 10.0 ** abs(decimals)
            made = few(um.rint(many(self, scale, out=...)), scale, out=...)
        if out is not None:
            return out._copy_from(made)
        return made if made.ndim else made[()]

    def dot(self, b, out=None):
        return dot(self, b, out)

    def conj(self):
        return self

    conjugate = conj

    def _become(self, function, other):
        return function(self, other, out=self)

    def __iadd__(self, other):
        return self._become(um.add, other)

    def __isub__(self, other):
        return self._become(um.subtract, other)

    def __imul__(self, other):
        return self._become(um.multiply, other)

    def __itruediv__(self, other):
        return self._become(um.divide, other)

    def __ifloordiv__(self, other):
        return self._become(um.floor_divide, other)

    def __imod__(self, other):
        return self._become(um.remainder, other)

    def __ipow__(self, other):
        return self._become(um.power, other)

    def __iand__(self, other):
        return self._become(um.bitwise_and, other)

    def __ior__(self, other):
        return self._become(um.bitwise_or, other)

    def __ixor__(self, other):
        return self._become(um.bitwise_xor, other)

    def __ilshift__(self, other):
        return self._become(um.left_shift, other)

    def __irshift__(self, other):
        return self._become(um.right_shift, other)

    def __imatmul__(self, other):
        return self._become(um.matmul, other)
`;
