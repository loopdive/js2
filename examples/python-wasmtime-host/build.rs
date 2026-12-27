// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//! Compiles the kernels against the PyTorch of `python3`, or of the interpreter that `PYTHON` names.
use std::{env, process::Command};

const PATHS: &str = include_str!("torch-paths.py");

fn main() {
    let python = env::var("PYTHON").unwrap_or("python3".into());
    let answer = Command::new(&python)
        .args(["-c", PATHS])
        .output()
        .expect("a Python with PyTorch");
    assert!(
        answer.status.success(),
        "{python} has no PyTorch: {}",
        String::from_utf8_lossy(&answer.stderr)
    );
    let paths = String::from_utf8(answer.stdout).expect("paths in UTF-8");

    let mut kernels = cc::Build::new();
    kernels
        .cpp(true)
        .std("c++20")
        .file("src/kernels.cpp")
        .warnings(false);
    for (kind, path) in paths.lines().filter_map(|line| line.split_once(' ')) {
        if kind == "include" {
            // Its headers have warnings of their own.
            kernels.flag("-isystem").flag(path);
        } else {
            println!("cargo:rustc-link-search=native={path}");
            println!("cargo:rustc-link-arg=-Wl,-rpath,{path}");
        }
    }
    kernels.compile("kernels");
    if env::var("CARGO_CFG_TARGET_OS").is_ok_and(|system| system == "linux") {
        // The folders are for the libraries that PyTorch's need too.
        println!("cargo:rustc-link-arg=-Wl,--disable-new-dtags");
    }
    for library in ["torch_cpu", "c10"] {
        println!("cargo:rustc-link-lib=dylib={library}");
    }
    println!("cargo:rerun-if-changed=src/kernels.cpp");
    println!("cargo:rerun-if-changed=torch-paths.py");
    println!("cargo:rerun-if-env-changed=PYTHON");
}
