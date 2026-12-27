# NumPy

Parts of [NumPy](https://numpy.org) 2.5.3 (BSD License, `LICENSE.txt`; `dragon4.c` has a licence of its own at its start), for Python
programs that `src/frontend/python/staged` compiles. Nothing in them is changed.

| File | From NumPy's |
| --- | --- |
| `loops.c` | loops over `bool`, `int64` and `float64` in `_core/src/umath` and `argfunc`: templates expanded and preprocessed |
| `dragon4.c` | `_core/src/multiarray/dragon4.c`: the shortest text of a `float64`, preprocessed |
| `methods.py`, `fromnumeric.py`, `numeric.py`, `shape_base.py`, `function_base.py` | `_core`: some functions, without their documentation |
| `function_base_impl.py`, `shape_base_impl.py`, `twodim_base_impl.py` | `lib`: the same |

`scripts/numpy/vendor.py` takes them out of NumPy's source distribution and lists the names that are wanted.
`scripts/numpy/build-library.mts` puts them into the compiler as texts (`src/frontend/python/staged/numpy/generated/sources.ts`).
The layer underneath, which for NumPy is C on objects of Python, is our own: `src/frontend/python/staged/numpy/`.
