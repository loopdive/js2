// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Part of `numpy.random`: `Generator`, `RandomState`, and the one of the module. */
export const GENERATORS = `
class Generator(_Distributions):
    _version, _is_masked = "", False

    def __init__(self, bit_generator):
        self._bit_generator = bit_generator
        self._state = bit_generator._state

    @property
    def bit_generator(self):
        return self._bit_generator

    def spawn(self, n_children):
        return [Generator(one) for one in self._bit_generator.spawn(n_children)]

    def random(self, size=None, dtype=nt.float64, out=None):
        assert nt.dtype(dtype) == "d", "only numbers of the type float64 are supported"
        return _into(out, size, self._doubles(size if out is None else out.shape))

    def standard_normal(self, size=None, dtype=nt.float64, out=None):
        assert nt.dtype(dtype) == "d", "only numbers of the type float64 are supported"
        return _into(out, size, self._draw("standard_normal", size if out is None else out.shape))

    def standard_exponential(self, size=None, dtype=nt.float64, method="zig", out=None):
        assert nt.dtype(dtype) == "d" and method == "zig", "only the type float64 and the method 'zig' are supported"
        return _into(out, size, self._draw("standard_exponential", size if out is None else out.shape))

    def standard_gamma(self, shape, size=None, dtype=nt.float64, out=None):
        assert nt.dtype(dtype) == "d", "only numbers of the type float64 are supported"
        return _into(out, size, self._draw("standard_gamma", size if out is None else out.shape, (shape, "shape", _non_negative)))

    def uniform(self, low=0.0, high=1.0, size=None):
        return self._uniform(low, high, size, _non_negative, "high - low range exceeds valid bounds")

    def integers(self, low, high=None, size=None, dtype=nt.int64, endpoint=False):
        return self._integers(low, high, size, dtype, endpoint)

    def negative_binomial(self, n, p, size=None):
        given, chance = _Given(n, "n"), _Given(p, "p")
        nans = "contains NaNs"
        _number_above_0(given, "n", nans)
        _above_0_to_1(chance, "p", nans)
        most = (1 - chance.value) / chance.value * (given.value + 10 * np.sqrt(given.value))
        _any_is(most > _MOST_FOR_POISSON) and _refused("n too large or p too small, see Generator.negative_binomial Notes")
        return self._draw("negative_binomial", size, (n, "n", _any), (p, "p", _any), code="q")

    def hypergeometric(self, ngood, nbad, nsample, size=None):
        good, bad, sample = [_whole(value) for value in (ngood, nbad, nsample)]
        if _any_is(good >= 1000000000) or _any_is(bad >= 1000000000):
            raise ValueError("both ngood and nbad must be less than 1000000000")
        _any_is(good + bad < sample) and _refused("ngood + nbad < nsample")
        return self._draw("hypergeometric", size, (good, "ngood", _non_negative), (bad, "nbad", _non_negative), (sample, "nsample", _non_negative), code="q")

    def shuffle(self, x, axis=0):
        if isinstance(x, list) and axis != 0:
            raise NotImplementedError("Axis argument is only supported on ndarray objects")
        self._shuffle(x, axis)

    def permutation(self, x, axis=0):
        return self._permutation(x, axis)

    def permuted(self, x, *, axis=None, out=None):
        x = mu.asarray(x)
        if out is not None and out.shape != x.shape:
            raise ValueError("out must have the same shape as x")
        if axis is None:
            assert x.ndim < 2 or x._is_contiguous() or x.T._is_contiguous(), "permuted with elements that are apart is not supported"
            # NumPy goes through the memory as it is.
            is_turned = not x._is_contiguous() and x.ndim > 1
            made = (x.T if is_turned else x).copy()
            self._permute_row(made.reshape(-1))
            made = made.T if is_turned else made
        else:
            axis = mu.normalize_axis_index(axis, x.ndim)
            rows = np.moveaxis(x, axis, -1).copy()
            _k.np_random_shuffle_rows(self._state, _staged.product(rows.shape[:-1]), rows.shape[-1], rows._address, rows.itemsize)
            made = np.moveaxis(rows, -1, axis)
        return made.contiguous() if out is None else _into(out, None, made)

    def choice(self, a, size=None, replace=True, p=None, axis=0, shuffle=True):
        def few(count, length):
            made = mu._empty((length,), "q")
            space = _k.allocate(_k.np_random_space_for_few(count, length, shuffle))
            _k.np_random_few(self._state, count, length, made._address, space, shuffle)
            return made

        return self._choice(a, size, replace, p, axis, _TEXTS_OF_CHOICE, few)


_TEXTS_OF_CHOICE = {
    "type": "a must be a sequence or an integer, not <class 'float'>",
    "number": "a must be a positive integer unless no samples are taken",
    "empty": "a cannot be empty unless no samples are taken",
    "larger": "Cannot take a larger sample than population when replace is False",
    "p": (
        "p must be 1-dimensional", "a and p must have same size", "Probabilities contain NaN",
        "Probabilities are not non-negative",
        "Probabilities do not sum to 1. See Notes section of docstring for more information.",
    ),
}


class RandomState(_Distributions):
    _version, _is_masked = "legacy_", True

    def __init__(self, seed=None):
        if isinstance(seed, BitGenerator):
            assert isinstance(seed, MT19937), "RandomState with another generator than MT19937 is not supported"
            self._bit_generator = seed
            self._state = seed._state
        else:
            self._state = _new_state()
            _seed_as_before(self._state, seed)
            self._bit_generator = MT19937(_state=self._state)

    def seed(self, seed=None):
        _seed_as_before(self._state, seed)

    def random_sample(self, size=None):
        return self._doubles(size)

    random = random_sample

    def rand(self, *args):
        return self._doubles(args if args else None)

    def randn(self, *args):
        return self.standard_normal(args if args else None)

    def standard_normal(self, size=None):
        return self._draw("standard_normal", size)

    def standard_exponential(self, size=None):
        return self._draw("standard_exponential", size)

    def standard_gamma(self, shape, size=None):
        return self._draw("standard_gamma", size, (shape, "shape", _non_negative))

    def uniform(self, low=0.0, high=1.0, size=None):
        return self._uniform(low, high, size, _any, "Range exceeds valid bounds")

    def randint(self, low, high=None, size=None, dtype=int):
        return self._integers(low, high, size, dtype, False)

    def random_integers(self, low, high=None, size=None):
        low, high = (1, low) if high is None else (low, high)
        return self._integers(low, _int(high) + 1, size, "q", False)

    def negative_binomial(self, n, p, size=None):
        return self._draw("negative_binomial", size, (n, "n", _positive), (p, "p", _from_0_to_1), code="q")

    def hypergeometric(self, ngood, nbad, nsample, size=None):
        good, bad, sample = [_whole(value) for value in (ngood, nbad, nsample)]
        _any_is(good + bad < sample) and _refused("ngood + nbad < nsample")
        return self._draw("hypergeometric", size, (good, "ngood", _non_negative), (bad, "nbad", _non_negative), (sample, "nsample", _from_1), code="q")

    def shuffle(self, x):
        self._shuffle(x, 0)

    def permutation(self, x):
        if not isinstance(x, (int, nt.integer)) and mu.asarray(x).ndim == 0:
            raise IndexError("x must be an integer or at least 1-dimensional")
        return self._permutation(x, 0)

    def choice(self, a, size=None, replace=True, p=None):
        if not isinstance(a, (int, nt.integer)) and mu.asarray(a).ndim > 1:
            raise ValueError("a must be 1-dimensional")
        return self._choice(a, size, replace, p, 0, _TEXTS_OF_CHOICE_BEFORE, lambda count, length: self._order(count)[:length])

    tomaxint = _staged.absent("tomaxint")
    get_state, set_state = _staged.absent("get_state"), _staged.absent("set_state")


_TEXTS_OF_CHOICE_BEFORE = {
    "type": "a must be 1-dimensional or an integer",
    "number": "a must be greater than 0 unless no samples are taken",
    "empty": "'a' cannot be empty unless no samples are taken",
    "larger": "Cannot take a larger sample than population when 'replace=False'",
    "p": (
        "'p' must be 1-dimensional", "'a' and 'p' must have same size", "probabilities contain NaN",
        "probabilities are not non-negative", "probabilities do not sum to 1",
    ),
}


class _Shared(RandomState):
    """The one that the functions of the module draw from."""

    __name__ = "RandomState"

    def __init__(self):
        self._is_seeded = False

    @property
    def _state(self):
        # A program that seeds it first needs no random bits of the system.
        return _k.np_random_shared() if self._is_seeded else _k.np_random_shared_by_chance()

    def seed(self, seed=None):
        _seed_as_before(_k.np_random_shared(), seed)
        self._is_seeded = True


def default_rng(seed=None):
    if isinstance(seed, Generator):
        return seed
    if isinstance(seed, RandomState):
        return Generator(seed._bit_generator)
    return Generator(seed if isinstance(seed, BitGenerator) else PCG64(seed))


PCG64DXSM, Philox, SFC64 = _staged.absent("PCG64DXSM"), _staged.absent("Philox"), _staged.absent("SFC64")
_rand = _Shared()
`;
