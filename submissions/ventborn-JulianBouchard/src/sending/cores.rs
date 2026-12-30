#[cfg(target_os = "linux")]
pub fn core_of_thread(thread: usize) -> usize {
    let allowed = unsafe {
        let mut allowed: libc::cpu_set_t = std::mem::zeroed();
        let result = libc::sched_getaffinity(0, size_of::<libc::cpu_set_t>(), &mut allowed);
        assert_eq!(result, 0, "cannot read which cores this process may use");
        allowed
    };
    (0..libc::CPU_SETSIZE as usize)
        .filter(|&core| unsafe { libc::CPU_ISSET(core, &allowed) })
        .cycle()
        .nth(thread)
        .expect("at least one core")
}

#[cfg(target_os = "linux")]
pub fn pin_thread_to_core(thread: usize) {
    let core = core_of_thread(thread);
    unsafe {
        let mut only_this: libc::cpu_set_t = std::mem::zeroed();
        libc::CPU_SET(core, &mut only_this);
        let result = libc::sched_setaffinity(0, size_of::<libc::cpu_set_t>(), &only_this);
        assert_eq!(result, 0, "cannot pin thread {thread} to core {core}");
    }
}

#[cfg(not(target_os = "linux"))]
pub fn pin_thread_to_core(_thread: usize) {}
