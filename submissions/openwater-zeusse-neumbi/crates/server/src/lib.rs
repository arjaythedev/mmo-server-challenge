//! Tidepool reference server library.
//!
//! The `tide-server` binary is a thin wrapper over these modules; the
//! synthetic benchmark (`examples/bench_fanout.rs`) exercises the exact
//! production hot-path functions through this surface.

pub mod game;
pub mod net;
pub mod sys_log;
pub mod sys_tune;
pub mod udp;
