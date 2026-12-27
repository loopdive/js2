// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `numpy.random`, a library of its own, so that only a program that draws numbers has its C. NumPy's is Cython on
 * objects of Python: here is the same in Python, on the kernels of `kernels.ts`.
 */
import type { StagedLibrary } from "../../libraries.js";
import { RANDOM } from "../generated/sources.js";
import { DISTRIBUTIONS } from "./distributions.js";
import { GENERATORS } from "./generators.js";
import { BEFORE_RANDOM, RANDOM_KERNELS } from "./kernels.js";
import { PARAMETERS } from "./parameters.js";
import { SEEDS } from "./seeds.js";

/** The methods of `RandomState` that are functions of the module too. */
const FUNCTIONS = `beta binomial bytes chisquare choice dirichlet exponential f gamma geometric get_state gumbel
  hypergeometric laplace logistic lognormal logseries multinomial multivariate_normal negative_binomial
  noncentral_chisquare noncentral_f normal pareto permutation poisson power rand randint randn random random_integers
  random_sample rayleigh seed set_state shuffle standard_cauchy standard_exponential standard_gamma standard_normal
  standard_t triangular uniform vonmises wald weibull zipf`.split(/\s+/);

export const NUMPY_RANDOM: StagedLibrary = {
  modules: new Map([
    [
      "numpy.random",
      [
        PARAMETERS,
        SEEDS,
        DISTRIBUTIONS,
        GENERATORS,
        ...FUNCTIONS.map((name) => `${name} = _rand.${name}`),
        "ranf = sample = random_sample",
      ].join("\n"),
    ],
  ]),
  kernels: [BEFORE_RANDOM + RANDOM + RANDOM_KERNELS],
};
