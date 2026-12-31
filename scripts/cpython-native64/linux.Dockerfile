# Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
FROM node@sha256:ccfc02deb6abb1b70b6ef21d3d93b3f671c0de6f463ff331cf0ea0a28ad875c9
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
 && apt-get -o Acquire::Retries=2 update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    clang-16 tk-dev tcl-dev libx11-dev libharfbuzz-dev libfribidi-dev libxft-dev libxss-dev xvfb xauth xfonts-base fonts-dejavu-core \
    libgdbm-compat-dev zip libnsl-dev libtirpc-dev locales-all
ARG CPYTHON_VARIANT=standard
RUN case "$CPYTHON_VARIANT" in \
    debug) extras="gdb" ;; \
    jit) extras="clang-19 llvm-19" ;; \
    *) exit 0 ;; \
  esac && apt-get -o Acquire::Retries=2 update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends $extras
USER node
WORKDIR /home/node
ENV CC=clang-16 LANG=C.UTF-8

# A second, isolated Tcl/Tk installation enables tests gated on Tk >= 8.7.
COPY --chown=node:node toolkit/ toolkit/
ENV PKG_CONFIG_PATH=/home/node/toolkit/lib/pkgconfig LD_LIBRARY_PATH=/home/node/toolkit/lib
RUN --network=none cd toolkit && if test -f tcl.tar.gz; then \
    echo '2537ba0c86112c8c953f7c09d33f134dd45c0fb3a71f2d7f7691fd301d2c33a6  tcl.tar.gz' | sha256sum -c - \
    && echo 'bf344efadb618babb7933f69275620f72454d1c8220130da93e3f7feb0efbf9b  tk.tar.gz' | sha256sum -c - \
    && tar -xzf tcl.tar.gz && tar -xzf tk.tar.gz && prefix="$PWD" \
    && (cd tcl9.0.3/unix && ./configure --prefix="$prefix" && make -j3 && make install); \
  fi
RUN --network=none cd toolkit && if test -f tk.tar.gz; then \
    prefix="$PWD" && (cd tk9.0.3/unix && ./configure --prefix="$prefix" --with-tcl="$prefix/lib" && make -j3 && make install) \
    && pkg-config --atleast-version=9.0 tk; \
  fi

COPY --chown=node:node cpython.tgz build-runtime.sh ./
RUN --network=none echo '7f77ccf3613ddadc74dfb8d6f8082581a8835115a25e1307d189f03aa750893e  cpython.tgz' | sha256sum -c - \
 && tar -xzf cpython.tgz \
 && JIT_LLVM_PREFIX=/usr/lib/llvm-19 bash build-runtime.sh cpython-3.14.6 build

COPY --chown=node:node build.mjs ./
ARG CPYTHON_STATISTICS=c
RUN --network=none node build.mjs cpython-3.14.6 build \
 && cd build && ln -s python-gdb.py python3.14-js2-gdb.py \
 && ./python3.14-js2 -IB ../cpython-3.14.6/Tools/build/check_extension_modules.py --strict
RUN --network=none build/python3.14-js2 -IB -c 'from pathlib import Path; import tkinter as tk; print(tk.TclVersion, tk.TkVersion); assert tk.TkVersion == (9.0 if Path("toolkit/tk.tar.gz").exists() else 8.6)'
COPY --chown=node:node native-suite.py test_native_suite.py native64.py ./
RUN --network=none build/python3.14-js2 -IB test_native_suite.py \
 && timeout 120 build/python3.14-js2 -IBS -c 'import runpy; runpy.run_path("native64.py")["check_runtime"]()'
COPY --chown=node:node fixtures/ fixtures/
# Use the release's bundled pip without installing it. Keep Lib pristine.
RUN --network=none if test -f fixtures/test-requirements.txt; then \
    PYTHONPATH=$(echo cpython-3.14.6/Lib/ensurepip/_bundled/pip-*.whl) \
      build/python3.14-js2 -BS -m pip --isolated --disable-pip-version-check install \
      --no-index --no-cache-dir --no-compile --require-hashes --only-binary=:all: \
      --find-links=fixtures -r fixtures/test-requirements.txt \
    && build/python3.14-js2 -IB -c 'import hypothesis, tzdata; assert tzdata.IANA_VERSION == "2020a"'; \
  fi
COPY --chown=node:node cpython-testdata.mjs ./
RUN --network=none if test -f fixtures/testdata.tar.gz; then \
    node cpython-testdata.mjs fixtures/testdata.tar.gz cpython-3.14.6/Lib/test/data; \
  fi
COPY --chown=node:node build-xpickle.sh ./
COPY --chown=node:node xpickle/ xpickle/
RUN --network=none if test -f xpickle/xpickle.sha256; then bash build-xpickle.sh xpickle; fi
# The additional decimal API changes introspection. Keep it in a separate
# image and reuse the configured extension rule, including the ABI suffix.
ARG CPYTHON_DECIMAL=standard
RUN --network=none cd build && case "$CPYTHON_DECIMAL" in \
    standard) ;; \
    extra) printf 'MODULE__DECIMAL_CFLAGS += -DEXTRA_FUNCTIONALITY\n' | \
      make -f Makefile -f - -W /home/node/cpython-3.14.6/Modules/_decimal/_decimal.c Modules/_decimal.*.so ;; \
    *) echo 'CPYTHON_DECIMAL must be standard or extra' >&2; exit 2 ;; \
  esac && ./python3.14-js2 -IBS -c 'import _decimal, sys; assert hasattr(_decimal, "DecClamped") == (sys.argv[1] == "extra")' "$CPYTHON_DECIMAL"
# Debian installs the locale data under the current territory and encoding
# names. Resolve legacy names in a private glibc search directory.
RUN --network=none mkdir locales \
 && ln -s /usr/lib/locale/ja_JP.eucjp locales/ja_JP \
 && ln -s /usr/lib/locale/nb_NO locales/no_NO \
 && ln -s /usr/lib/locale/sr_RS@latin locales/sr_YU \
 && LOCPATH="$PWD/locales" build/python3.14-js2 -IBS -c 'import locale; [locale.setlocale(locale.LC_TIME, loc) for loc in ("ja_JP", "no_NO", "sr_YU")]'
ENV TERM=xterm-256color PATH=/home/node/peers/bin:${PATH} LOCPATH=/home/node/locales
ENTRYPOINT ["xvfb-run", "-a", "-s", "-screen 0 1920x1080x24 -dpi 144 -nolisten tcp", "build/python3.14-js2", "-E", "-s", "native-suite.py", "--out", "/home/node/results"]
