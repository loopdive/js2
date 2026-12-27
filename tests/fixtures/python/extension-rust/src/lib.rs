// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//! What libraries in Rust ask of the system (tests/issue-10148-python-rust.test.ts).
use pyo3::prelude::*;
use std::{collections::HashMap, fs, io, thread};

#[pymodule]
mod words {
    use super::*;

    /// A `HashMap` asks for random bits.
    #[pyfunction]
    fn count(words: Vec<String>) -> HashMap<String, usize> {
        let mut counts = HashMap::new();
        for word in words {
            *counts.entry(word).or_insert(0) += 1;
        }
        counts
    }

    #[pyfunction]
    fn read(path: &str) -> io::Result<String> {
        fs::read_to_string(path)
    }

    /// Without this answer, pools of threads give up instead of working alone.
    #[pyfunction]
    fn lacks_threads() -> bool {
        matches!(thread::Builder::new().spawn(|| ()), Err(error) if error.kind() == io::ErrorKind::Unsupported)
    }

    #[pyfunction]
    fn take(count: usize) -> usize {
        [1, 2, 3][count]
    }
}
