// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Part of `numpy.random`: what `Generator` and `RandomState` have in common. */
export const DISTRIBUTIONS = `
# What Generator and RandomState have in common

class _Distributions:
    def _draw(self, name, size, *parameters, code="d"):
        given = [_Given(value, name) for value, name, _ in parameters]
        shape = _shape_for(size, given)
        nans = "is NaN" if all([one.is_one for one in given]) else "contains NaNs"
        for one, (_, _, check) in zip(given, parameters):
            check(one, one.name, nans)
        places = []
        for index, one in enumerate(given):
            if one.is_one:
                places.extend([_k.np_random_give(index, _float(one.value)), 0])
            else:
                places.extend([one.value._as("d")._expanded(shape).contiguous()._address, 1])
        kernel, state = getattr(_k, f"np_random_{self._version}{name}"), self._state
        return _drawn(lambda *others: kernel(state, *others), shape, code, *places)

    def __str__(self):
        return f"{type(self).__name__}({type(self._bit_generator).__name__})"

    def __repr__(self):
        raise NotImplementedError("the address of a generator is not supported")

    def _doubles(self, size):
        state = self._state
        return _drawn(lambda *others: _k.np_random_random(state, *others), None if size is None else mu._sizes(size), "d")

    def _integers(self, low, high, size, dtype, endpoint):
        if high is None:
            low, high = 0, low
        code = nt.dtype(dtype)._code
        if code == "d":
            raise TypeError(f"Unsupported dtype dtype('float64') for {'randint' if self._is_masked else 'integers'}")
        shape = None if size is None else mu._sizes(size)
        if shape is not None and _staged.product(shape) is 0:
            return mu._empty(shape, code)
        low, high = _Given(low, "low"), _Given(high, "high")
        below = "<" if endpoint else "<="
        if low.is_one and high.is_one:
            least, most = _int(low.value), _int(high.value) - (0 if endpoint else 1)
            if code == "?":
                least < 0 and _refused("low is out of bounds for bool")
                most > 1 and _refused("high is out of bounds for bool")
            if least > most:
                raise ValueError(f"high {below} 0" if least == 0 else f"low {'>' if endpoint else '>='} high")
            kernel = _k.np_random_truths if code == "?" else _k.np_random_integers
            state, masked = self._state, self._is_masked
            made = _drawn(lambda *others: kernel(state, *others), shape, code, least, most, masked)
            return made if shape is not None or dtype is _int or dtype is _bool else nt._CLASSES[code](made)
        assert code == "q", "truth values between arrays are not supported"
        shape = _shape_for(size, [low, high])
        least = mu.asarray(low.value)._as("q")
        most = mu.asarray(high.value)._as("q") - (0 if endpoint else 1)
        if (least > most).any():
            raise ValueError(f"low {'>' if endpoint else '>='} high" if least.any() else f"high {below} 0")
        made = mu._empty(shape, "q")
        places = [place for one in (least, most) for place in (one._expanded(shape).contiguous()._address, 1)]
        _k.np_random_integers_between(self._state, made.size, made._address, *places, self._is_masked)
        return made

    def _permute_row(self, row, first=1):
        """Exchange the elements of an array of one dimension."""
        _k.np_random_shuffle(self._state, row.shape[0], first, row._address, row._strides[0], row.itemsize)

    def _shuffle(self, x, axis):
        if isinstance(x, list):
            if len(x) < 2:
                return
            codes = [nt._kind(value) for value in x if isinstance(value, (int, float))]
            assert len(codes) == len(x) and len(set(codes)) == 1, "to shuffle a list of other values than numbers of one type is not supported"
            row = mu.asarray(x)
            self._permute_row(row)
            for index in range(len(x)):
                x[index] = nt._loads(row._address + index * row.itemsize, row.dtype._code)
            return
        assert isinstance(x, mu.ndarray), "to shuffle this is not supported"
        if not x._writeable:
            raise ValueError("array is read-only")
        axis = mu.normalize_axis_index(axis, x.ndim)
        if x.ndim == 1:
            self._permute_row(x)
        else:
            rows = x.swapaxes(0, axis)
            rows[...] = rows[self._order(rows.shape[0])]

    def _order(self, count):
        order = mu.arange(count)
        self._permute_row(order)
        return order

    def _permutation(self, x, axis):
        if isinstance(x, (int, nt.integer)):
            return self._order(x)
        x = mu.asarray(x)
        axis = mu.normalize_axis_index(axis, x.ndim)
        if x.ndim == 1:
            made = x.copy()
            self._permute_row(made)
            return made
        return x.take(self._order(x.shape[axis]), axis=axis)

    def _weights(self, p, count, texts):
        """The probabilities of a choice, after NumPy's checks."""
        p = mu.asarray(p)._as("d").contiguous()
        if p.ndim != 1:
            raise ValueError(texts[0])
        if p.size is not count and p.size != count:
            raise ValueError(texts[1])
        total = _k.np_random_sum(p._address, p.size)
        if total != total:
            raise ValueError(texts[2])
        if (p < 0).any():
            raise ValueError(texts[3])
        if abs(total - 1.0) > 1.4901161193847656e-08:
            raise ValueError(texts[4])
        return p

    def _choice(self, a, size, replace, p, axis, texts, few):
        a = a if isinstance(a, (int, nt.integer)) else mu.asarray(a)
        is_number = isinstance(a, (int, nt.integer)) or a.ndim == 0
        if is_number:
            count = nt._plain(a)
            if isinstance(count, float):
                raise ValueError(texts["type"])
        else:
            count = a.shape[axis]
        shape = () if size is None else mu._sizes(size)
        length = _staged.product(shape)
        if count <= 0 and length != 0:
            raise ValueError(texts["number"] if is_number else texts["empty"])
        if p is not None:
            p = self._weights(p, count, texts["p"])
        if replace and p is not None:
            parts = p.cumsum()
            index = (parts / parts[-1]).searchsorted(self._doubles(shape), side="right")
        elif replace:
            index = self._integers(0, count, shape, "q", False)
        else:
            if length > count:
                raise ValueError(texts["larger"])
            if p is None:
                index = few(count, length)
            else:
                if np.count_nonzero(p) < length:
                    raise ValueError("Fewer non-zero entries in p than size")
                index = mu._empty((length,), "q")
                space = _k.allocate(count * 6)
                _k.np_random_weighted(self._state, count, length, index._address, p._address, space)
            index = index.reshape(shape)
        if is_number:
            return index.item() if size is None else index
        return a.take(index[()] if size is None else index, axis=axis)

    def _counts(self, n, pvals, size):
        assert isinstance(n, (int, nt.integer)), "multinomial for several numbers of experiments is not supported"
        p = mu.asarray(pvals)._as("d").contiguous()
        assert p.ndim == 1, "multinomial for several rows of probabilities is not supported"
        length = p.shape[0]
        _from_0_to_1(_Given(p, "pvals"), "pvals", "contains NaNs")
        if _k.np_random_sum(p._address, length - 1) > 1.0 + 1e-12:
            raise ValueError("sum(pvals[:-1]) > 1.0")
        n = nt._plain(n)
        _non_negative(_Given(n, "n"), "n", "")
        made = mu._empty(_row_shape(size, length), "q")
        getattr(_k, f"np_random_{self._version}multinomial")(self._state, _staged.product(made.shape[:-1]), made._address, n, p._address, length)
        return made

    def _shares(self, alpha, size):
        """Rows of a Dirichlet distribution."""
        alpha = mu.asarray(alpha)._as("d").contiguous()
        assert alpha.ndim == 1, "dirichlet takes a row of numbers"
        if self._version:
            (alpha <= 0).any() and _refused("alpha <= 0")
        else:
            (alpha < 0).any() and _refused("alpha < 0")
        length = alpha.shape[0]
        made = mu._empty(_row_shape(size, length), "d")
        getattr(_k, f"np_random_{self._version}dirichlet")(self._state, _staged.product(made.shape[:-1]), made._address, alpha._address, length, _k.allocate(length * 2))
        return made

    def normal(self, loc=0.0, scale=1.0, size=None):
        return self._draw("normal", size, (loc, "loc", _any), (scale, "scale", _non_negative))

    def exponential(self, scale=1.0, size=None):
        return self._draw("exponential", size, (scale, "scale", _non_negative))

    def beta(self, a, b, size=None):
        return self._draw("beta", size, (a, "a", _positive), (b, "b", _positive))

    def gamma(self, shape, scale=1.0, size=None):
        return self._draw("gamma", size, (shape, "shape", _non_negative), (scale, "scale", _non_negative))

    def f(self, dfnum, dfden, size=None):
        return self._draw("f", size, (dfnum, "dfnum", _positive), (dfden, "dfden", _positive))

    def noncentral_f(self, dfnum, dfden, nonc, size=None):
        return self._draw("noncentral_f", size, (dfnum, "dfnum", _positive), (dfden, "dfden", _positive), (nonc, "nonc", _non_negative))

    def chisquare(self, df, size=None):
        return self._draw("chisquare", size, (df, "df", _positive))

    def noncentral_chisquare(self, df, nonc, size=None):
        return self._draw("noncentral_chisquare", size, (df, "df", _positive), (nonc, "nonc", _non_negative))

    def standard_cauchy(self, size=None):
        return self._draw("standard_cauchy", size)

    def standard_t(self, df, size=None):
        return self._draw("standard_t", size, (df, "df", _positive))

    def vonmises(self, mu, kappa, size=None):
        return self._draw("vonmises", size, (mu, "mu", _any), (kappa, "kappa", _non_negative))

    def pareto(self, a, size=None):
        return self._draw("pareto", size, (a, "a", _positive))

    def weibull(self, a, size=None):
        return self._draw("weibull", size, (a, "a", _non_negative))

    def power(self, a, size=None):
        return self._draw("power", size, (a, "a", _positive))

    def laplace(self, loc=0.0, scale=1.0, size=None):
        return self._draw("laplace", size, (loc, "loc", _any), (scale, "scale", _non_negative))

    def gumbel(self, loc=0.0, scale=1.0, size=None):
        return self._draw("gumbel", size, (loc, "loc", _any), (scale, "scale", _non_negative))

    def logistic(self, loc=0.0, scale=1.0, size=None):
        return self._draw("logistic", size, (loc, "loc", _any), (scale, "scale", _non_negative))

    def lognormal(self, mean=0.0, sigma=1.0, size=None):
        return self._draw("lognormal", size, (mean, "mean", _any), (sigma, "sigma", _non_negative))

    def rayleigh(self, scale=1.0, size=None):
        return self._draw("rayleigh", size, (scale, "scale", _non_negative))

    def wald(self, mean, scale, size=None):
        return self._draw("wald", size, (mean, "mean", _positive), (scale, "scale", _positive))

    def triangular(self, left, mode, right, size=None):
        given = [_Given(value, "") for value in (left, mode, right)]
        left, mode, right = [one.value for one in given]
        _any_is(left > mode) and _refused("left > mode")
        _any_is(mode > right) and _refused("mode > right")
        _any_is(left == right) and _refused("left == right")
        return self._draw("triangular", size, (left, "left", _any), (mode, "mode", _any), (right, "right", _any))

    def _uniform(self, low, high, size, check, text):
        low, high = _Given(low, "low"), _Given(high, "high")
        if low.is_one and high.is_one:
            length = _float(high.value) - _float(low.value)
            if length - length != 0:
                raise OverflowError(text)
        else:
            length = np.subtract(high.value, low.value)
            if not np.isfinite(length).all():
                raise OverflowError("Range exceeds valid bounds")
        return self._draw("uniform", size, (low.value, "low", _any), (length, "high - low", check))

    def poisson(self, lam=1.0, size=None):
        return self._draw("poisson", size, (lam, "lam", _mean_of_poisson), code="q")

    def zipf(self, a, size=None):
        return self._draw("zipf", size, (a, "a", _above_1), code="q")

    def geometric(self, p, size=None):
        return self._draw("geometric", size, (p, "p", _above_0_to_1), code="q")

    def logseries(self, p, size=None):
        return self._draw("logseries", size, (p, "p", _from_0_below_1), code="q")

    def binomial(self, n, p, size=None):
        return self._draw("binomial", size, (p, "p", _from_0_to_1), (_whole(n), "n", _non_negative), code="q")

    def multinomial(self, n, pvals, size=None):
        return self._counts(n, pvals, size)

    def dirichlet(self, alpha, size=None):
        return self._shares(alpha, size)

    multivariate_normal = _staged.absent("multivariate_normal")
    bytes = _staged.absent("bytes")
`;
