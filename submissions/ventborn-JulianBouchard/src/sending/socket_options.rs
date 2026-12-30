use std::io::{Error, Result};
use std::mem::size_of;
use std::os::fd::{AsRawFd, RawFd};

pub fn set_option<T>(socket: RawFd, level: i32, name: i32, value: T) -> Result<()> {
    let result = unsafe { libc::setsockopt(socket, level, name, (&value as *const T).cast(), size_of::<T>() as u32) };
    if result == 0 {
        Ok(())
    } else {
        Err(Error::last_os_error())
    }
}

pub fn filter_step(code: u32, k: u32) -> libc::sock_filter {
    libc::sock_filter {
        code: code as u16,
        jt: 0,
        jf: 0,
        k,
    }
}

pub fn set_filter(socket: RawFd, option: i32, steps: &mut [libc::sock_filter]) -> Result<()> {
    let program = libc::sock_fprog {
        len: steps.len() as u16,
        filter: steps.as_mut_ptr(),
    };
    set_option(socket, libc::SOL_SOCKET, option, program)
}

pub fn deliver_incoming_to_first_socket(socket: &impl AsRawFd) -> Result<()> {
    let mut always_choose_socket_0 = [filter_step(libc::BPF_RET | libc::BPF_K, 0)];
    set_filter(
        socket.as_raw_fd(),
        libc::SO_ATTACH_REUSEPORT_CBPF,
        &mut always_choose_socket_0,
    )
}
