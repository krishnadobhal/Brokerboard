//! One integration-test binary: every file under `tests/all/` is a module here, so the crate
//! links once instead of once per file (nine linkers at once ran out of memory on Windows).
mod app;
mod chat;
mod chat_messages;
mod chat_tools;
mod data_layer;
mod load;
mod reset;
mod scale;
mod search;
