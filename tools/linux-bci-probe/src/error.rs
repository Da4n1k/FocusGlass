//! Минимальный shim `AppError`/`AppResult`, который ожидает включённый
//! `neurosdk_ffi.rs` (он объявляет `use crate::error::{AppError, AppResult}`).
//! В основном крейте это полноценный `enum`; здесь нужен только вариант `Bci`.

#[derive(Debug)]
pub enum AppError {
    Bci(String),
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            AppError::Bci(msg) => write!(f, "BCI error: {msg}"),
        }
    }
}

impl std::error::Error for AppError {}

pub type AppResult<T> = Result<T, AppError>;
