using System.Diagnostics;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;

namespace ChristmasKrampus.Runtime;

/// <summary>
/// Reusable phase barrier for the worker team (PLAN.md §3.2): spin about 20 µs, then block. With one participant
/// every call returns at once. No allocation after construction.
/// Blocking uses a Linux futex on the phase word (x64 and arm64): one FUTEX_WAKE releases every sleeper at once, with
/// no lock to re-acquire (a monitor's PulseAll makes the sleepers convoy through the lock one by one). Elsewhere it
/// falls back to a monitor.
/// Correctness of the spin-to-block hand-off: a waiter publishes itself with an interlocked increment and then
/// re-reads the phase (FUTEX_WAIT re-checks it atomically in the kernel); the releaser publishes the phase with an
/// interlocked exchange and then reads the sleeper count. Both are full fences, so either the waiter sees the new
/// phase or the releaser sees the sleeper and wakes it.
/// When the team has more workers than CPUs (<c>yieldWhileSpinning</c>, e.g. 8 workers on the harness's 4 CPUs),
/// the spin window yields the CPU instead of burning it, so a co-pinned worker that is still in its phase runs.
/// </summary>
public sealed unsafe partial class WorkerBarrier
{
    private static readonly long SpinTicks = Math.Max(1, Stopwatch.Frequency / 50_000); // ~20 µs

    private static readonly long FutexSyscall = !OperatingSystem.IsLinux()
        ? -1
        : RuntimeInformation.ProcessArchitecture switch
        {
            Architecture.X64 => 202,
            Architecture.Arm64 => 98,
            _ => -1,
        };

    private const int FutexWaitPrivate = 128;
    private const int FutexWakePrivate = 129;

    private readonly int _participants;
    private readonly bool _yield;
    private readonly object _lock = new();

    /// <summary>The phase word, alone on its cache line in a pinned array (futex needs a fixed address).</summary>
    private readonly int[] _words = GC.AllocateArray<int>(32, pinned: true);
    private readonly int* _phase;
    private int _remaining;
    private int _sleepers;

    public WorkerBarrier(int participants, bool yieldWhileSpinning = false)
    {
        if (participants < 1)
            throw new ArgumentOutOfRangeException(nameof(participants));
        _participants = participants;
        _yield = yieldWhileSpinning;
        _remaining = participants;
        _phase = (int*)Unsafe.AsPointer(ref _words[16]);
    }

    public int Participants => _participants;

    /// <summary>Completed barrier generations (for tests).</summary>
    public int Phase => Volatile.Read(ref *_phase);

    /// <summary>True when blocking uses the futex (false: monitor fallback).</summary>
    public static bool UsesFutex => FutexSyscall > 0;

    public void SignalAndWait()
    {
        if (_participants == 1)
            return;

        var phase = Volatile.Read(ref *_phase);
        if (Interlocked.Decrement(ref _remaining) == 0)
        {
            _remaining = _participants;
            Interlocked.Exchange(ref *_phase, phase + 1);
            if (Volatile.Read(ref _sleepers) > 0)
            {
                if (FutexSyscall > 0)
                {
                    syscall(FutexSyscall, _phase, FutexWakePrivate, int.MaxValue, null, null, 0);
                }
                else
                {
                    lock (_lock)
                        Monitor.PulseAll(_lock);
                }
            }

            return;
        }

        var start = Stopwatch.GetTimestamp();
        var spins = 0;
        while (Volatile.Read(ref *_phase) == phase)
        {
            if (Stopwatch.GetTimestamp() - start < SpinTicks)
            {
                if (_yield)
                    Thread.Yield();
                else
                    Thread.SpinWait(Math.Min(64, 1 << Math.Min(spins++, 6)));
                continue;
            }

            Interlocked.Increment(ref _sleepers);
            if (FutexSyscall > 0)
            {
                // Returns at once if the phase already moved (EAGAIN); EINTR and spurious wakes loop.
                while (Volatile.Read(ref *_phase) == phase)
                    syscall(FutexSyscall, _phase, FutexWaitPrivate, phase, null, null, 0);
            }
            else
            {
                lock (_lock)
                {
                    while (Volatile.Read(ref *_phase) == phase)
                        Monitor.Wait(_lock);
                }
            }

            Interlocked.Decrement(ref _sleepers);
            return;
        }
    }

    [LibraryImport("libc", EntryPoint = "syscall")]
    private static partial long syscall(long number, int* uaddr, int op, int val, void* timeout, int* uaddr2, int val3);
}
