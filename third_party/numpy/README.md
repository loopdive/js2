# NumPy

Parts of [NumPy](https://numpy.org) 2.5.3 (BSD License, `LICENSE.txt`; `dragon4.c` has a licence of its own at its start, and `LICENSE-random.txt` has those of `random.c`), for Python programs that
`packages/frontend-python/src/staged` compiles. Nothing in them is changed but this: js2's C frontend has no `goto`, so the parts
of `random_binomial_btpe` and `legacy_random_binomial_btpe` between labels are the cases of a repeated `switch`.

| File | From NumPy's |
| --- | --- |
| `loops.c` | loops over `bool`, `int64` and `float64` in `_core/src/umath` and `argfunc`: templates expanded and preprocessed |
| `dragon4.c` | `_core/src/multiarray/dragon4.c`: the shortest text of a `float64`, preprocessed |
| `random.c` | `random/src`: `distributions`, `legacy` and `mt19937`, preprocessed without 128-bit integers |
| `methods.py`, `fromnumeric.py`, `numeric.py`, `shape_base.py`, `function_base.py` | `_core`: some functions, without their documentation |
| `function_base_impl.py`, `shape_base_impl.py`, `twodim_base_impl.py` | `lib`: the same |

`scripts/numpy/vendor.py` takes them out of NumPy's source distribution and lists the names that are wanted.
`scripts/numpy/build-library.mts` puts them into the compiler as texts (`packages/frontend-python/src/staged/numpy/generated/sources.ts`).
The layer underneath, which for NumPy is C on objects of Python, is our own: `packages/frontend-python/src/staged/numpy/`.
