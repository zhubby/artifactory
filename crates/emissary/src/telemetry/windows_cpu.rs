//! [INPUT]: 使用 Windows 单处理器组的空闲、内核和用户累计时间。
//! [OUTPUT]: 计算两次有效采样之间的主机 CPU 使用率。
//! [POS]: 为节点采集器提供独立于性能计数器的 Windows CPU 读数。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
struct SystemTimes {
    idle: u64,
    kernel: u64,
    user: u64,
}

#[derive(Default)]
pub(super) struct Sampler {
    previous: Option<SystemTimes>,
}

impl Sampler {
    #[cfg(windows)]
    pub(super) fn new() -> Option<Self> {
        use windows_sys::Win32::System::Threading::GetActiveProcessorGroupCount;

        // SAFETY: 此 API 无参数，只读取系统处理器组数量。
        let groups = unsafe { GetActiveProcessorGroupCount() };
        // GetSystemTimes 在多处理器组主机上只覆盖调用线程的主组。
        (groups == 1).then(Self::default)
    }

    #[cfg(windows)]
    pub(super) fn sample(&mut self) -> Option<f64> {
        use windows_sys::Win32::{Foundation::FILETIME, System::Threading::GetSystemTimes};

        let mut idle = FILETIME::default();
        let mut kernel = FILETIME::default();
        let mut user = FILETIME::default();
        // SAFETY: 三个可写的 FILETIME 互不重叠，且在调用期间有效。
        let success = unsafe { GetSystemTimes(&mut idle, &mut kernel, &mut user) } != 0;
        let ticks =
            |time: FILETIME| (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime);
        self.observe(success.then(|| SystemTimes {
            idle: ticks(idle),
            kernel: ticks(kernel),
            user: ticks(user),
        }))
    }

    fn observe(&mut self, current: Option<SystemTimes>) -> Option<f64> {
        let previous = std::mem::replace(&mut self.previous, current)?;
        let current = self.previous.as_ref()?;
        let idle = current.idle.checked_sub(previous.idle)?;
        let kernel = current.kernel.checked_sub(previous.kernel)?;
        let user = current.user.checked_sub(previous.user)?;
        // Windows 的内核累计时间包含空闲时间。
        let busy = kernel.checked_sub(idle)?.checked_add(user)?;
        let total = kernel.checked_add(user)?;
        (total > 0).then(|| (busy as f64 / total as f64) * 100.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn times(idle: u64, kernel: u64, user: u64) -> Option<SystemTimes> {
        Some(SystemTimes { idle, kernel, user })
    }

    #[test]
    fn calculates_busy_time_and_preserves_true_zero_and_full_load() {
        let mut sampler = Sampler::default();
        assert_eq!(sampler.observe(times(100, 180, 120)), None);
        assert_eq!(sampler.observe(times(150, 250, 150)), Some(50.0));
        assert_eq!(sampler.observe(times(200, 300, 150)), Some(0.0));
        assert_eq!(sampler.observe(times(200, 340, 160)), Some(100.0));
    }

    #[test]
    fn failures_and_invalid_deltas_remain_unknown() {
        let mut sampler = Sampler::default();
        assert_eq!(sampler.observe(times(100, 180, 120)), None);
        assert_eq!(sampler.observe(None), None);
        assert_eq!(sampler.observe(times(150, 250, 150)), None);
        assert_eq!(sampler.observe(times(150, 250, 150)), None);
        assert_eq!(sampler.observe(times(160, 255, 154)), None);
        assert_eq!(sampler.observe(times(150, 210, 120)), None);
        assert_eq!(sampler.observe(times(200, 280, 150)), Some(50.0));
    }
}
