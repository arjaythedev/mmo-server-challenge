using System.Net;
using BenchmarkDotNet.Attributes;
using BenchmarkDotNet.Configs;
using BenchmarkDotNet.Diagnosers;
using BenchmarkDotNet.Jobs;
using BenchmarkDotNet.Order;
using BenchmarkDotNet.Toolchains.InProcess.Emit;
using FantasyPilotMike.Simulation;

namespace FantasyPilotMikeBenchmarks;

/// <summary>
/// Microbench: full-table <c>RemoveClosing</c> vs a closing-session id list.
/// <see cref="SessionTable.CloseExpired"/> still scans everyone; the list only shrinks the remove pass.
/// Run: <c>dotnet run -c Release -- --filter '*ClosingList*'</c>
/// </summary>
[Config(typeof(Config))]
[MemoryDiagnoser]
[Orderer(SummaryOrderPolicy.Method)]
[HideColumns("Job", "Error", "StdDev", "Median", "RatioSD")]
public class ClosingListBenchmarks
{
    private const int Ops = 200;

    private sealed class Config : ManualConfig
    {
        public Config()
        {
            AddJob(Job.Default.WithToolchain(InProcessEmitToolchain.Instance));
            AddDiagnoser(MemoryDiagnoser.Default);
        }
    }

    private Harness _full = null!;
    private Harness _list = null!;
    private int[] _closingMarks = null!;

    [Params(2_000, 4_000)]
    public int Sessions { get; set; }

    /// <summary>Share of rows marked Closing before RemoveClosing (0 = steady-state tick).</summary>
    [Params(0, 1, 10)]
    public int ClosingPercent { get; set; }

    [GlobalSetup]
    public void Setup()
    {
        _full = Harness.Create(Sessions);
        _list = Harness.Create(Sessions);
        var closingCount = Sessions * ClosingPercent / 100;
        _closingMarks = new int[closingCount];
        for (var i = 0; i < closingCount; i++)
            _closingMarks[i] = (i * 97 + 13) % Sessions;
    }

    [Benchmark(Baseline = true, OperationsPerInvoke = Ops)]
    public int RemoveClosing_FullScan()
    {
        var n = 0;
        for (var op = 0; op < Ops; op++)
        {
            _full.RestoreWelcomed();
            foreach (var slot in _closingMarks)
                _full.MarkClosing(slot, trackList: false);
            _full.RemoveClosingFullScan();
            n = _full.Count;
        }

        return n;
    }

    [Benchmark(OperationsPerInvoke = Ops)]
    public int RemoveClosing_ClosingList()
    {
        var n = 0;
        for (var op = 0; op < Ops; op++)
        {
            _list.RestoreWelcomed();
            foreach (var slot in _closingMarks)
                _list.MarkClosing(slot, trackList: true);
            _list.RemoveClosingViaList();
            n = _list.Count;
        }

        return n;
    }

    [Benchmark(OperationsPerInvoke = Ops)]
    public int CloseExpired_Then_FullScanRemove()
    {
        var n = 0;
        for (var op = 0; op < Ops; op++)
        {
            _full.RestoreWelcomed();
            _full.AgeForCloseExpired(ClosingPercent);
            _full.CloseExpired(tick: 10_000, timeoutTicks: 100);
            _full.RemoveClosingFullScan();
            n = _full.Count;
        }

        return n;
    }

    [Benchmark(OperationsPerInvoke = Ops)]
    public int CloseExpired_Then_ListRemove()
    {
        var n = 0;
        for (var op = 0; op < Ops; op++)
        {
            _list.RestoreWelcomed();
            _list.AgeForCloseExpired(ClosingPercent);
            _list.CloseExpiredIntoList(tick: 10_000, timeoutTicks: 100);
            _list.RemoveClosingViaList();
            n = _list.Count;
        }

        return n;
    }

    /// <summary>Mirrors <see cref="SessionTable"/> remove/expiry with an optional closing id list.</summary>
    private sealed class Harness
    {
        private readonly Dictionary<uint, int> _bySession = new();
        private readonly List<SessionRow> _rows = new();
        private readonly List<uint> _closingIds = new();
        private int[] _slotOf = null!;
        private HotSoA _soa;
        private SessionRow[] _template = null!;

        public int Count => _rows.Count;

        public static Harness Create(int sessions)
        {
            var h = new Harness();
            h._soa = HotSoA.Create(sessions);
            h._slotOf = new int[sessions + 1];
            Array.Fill(h._slotOf, -1);
            h._template = new SessionRow[sessions];
            var ep = new IPEndPoint(IPAddress.Loopback, 7000);
            for (var i = 0; i < sessions; i++)
            {
                var id = (uint)(i + 1);
                var row = new SessionRow
                {
                    SessionId = id,
                    PlayerId = id,
                    PortIndex = i & 15,
                    Endpoint = ep,
                    Phase = SessionPhase.Welcomed,
                    LastActivityTick = 9_000,
                    ConnectedTick = 1,
                };
                h._template[i] = CloneRow(row);
                h._rows.Add(row);
                h._bySession[id] = i;
                h._slotOf[id] = i;
                h._soa.PlayerId[i] = id;
                h._soa.X[i] = i;
                h._soa.Y[i] = i;
            }

            return h;
        }

        public void RestoreWelcomed()
        {
            _closingIds.Clear();
            while (_rows.Count > _template.Length)
                _rows.RemoveAt(_rows.Count - 1);
            while (_rows.Count < _template.Length)
                _rows.Add(CloneRow(_template[_rows.Count]));

            _bySession.Clear();
            for (var i = 0; i < _template.Length; i++)
            {
                CopyRow(_template[i], _rows[i]);
                _bySession[_rows[i].SessionId] = i;
                _slotOf[_rows[i].PlayerId] = i;
                _soa.PlayerId[i] = _rows[i].PlayerId;
            }
        }

        public void MarkClosing(int slot, bool trackList)
        {
            var row = _rows[slot];
            row.Closing = true;
            row.Phase = SessionPhase.Closing;
            if (trackList)
                _closingIds.Add(row.SessionId);
        }

        public void AgeForCloseExpired(int closingPercent)
        {
            var n = _rows.Count * closingPercent / 100;
            for (var i = 0; i < n; i++)
            {
                var slot = (i * 97 + 13) % _rows.Count;
                _rows[slot].LastActivityTick = 0;
            }
        }

        public void CloseExpired(uint tick, int timeoutTicks)
        {
            foreach (var row in _rows)
            {
                if (row.Phase == SessionPhase.Closing)
                    continue;

                var silent = tick - row.LastActivityTick >= (uint)timeoutTicks;
                var noHello = row.Phase == SessionPhase.Connected
                              && tick - row.ConnectedTick >= (uint)timeoutTicks;
                if (row.Closing || silent || noHello)
                {
                    row.Closing = true;
                    row.Phase = SessionPhase.Closing;
                }
            }
        }

        public void CloseExpiredIntoList(uint tick, int timeoutTicks)
        {
            _closingIds.Clear();
            for (var i = 0; i < _rows.Count; i++)
            {
                var row = _rows[i];
                if (row.Phase == SessionPhase.Closing)
                    continue;

                var silent = tick - row.LastActivityTick >= (uint)timeoutTicks;
                var noHello = row.Phase == SessionPhase.Connected
                              && tick - row.ConnectedTick >= (uint)timeoutTicks;
                if (row.Closing || silent || noHello)
                {
                    row.Closing = true;
                    row.Phase = SessionPhase.Closing;
                    _closingIds.Add(row.SessionId);
                }
            }
        }

        public void RemoveClosingFullScan()
        {
            for (var i = _rows.Count - 1; i >= 0; i--)
            {
                var row = _rows[i];
                if (row.Phase != SessionPhase.Closing)
                    continue;
                RemoveAt(i, row);
            }
        }

        public void RemoveClosingViaList()
        {
            foreach (var sessionId in _closingIds)
            {
                if (!_bySession.TryGetValue(sessionId, out var i))
                    continue;
                RemoveAt(i, _rows[i]);
            }

            _closingIds.Clear();
        }

        private void RemoveAt(int i, SessionRow row)
        {
            _bySession.Remove(row.SessionId);
            if (row.PlayerId != 0 && row.PlayerId < _slotOf.Length)
                _slotOf[row.PlayerId] = -1;

            var last = _rows.Count - 1;
            if (i != last)
            {
                _soa.Swap(i, last);
                _rows[i] = _rows[last];
                _bySession[_rows[i].SessionId] = i;
                if (_rows[i].PlayerId != 0)
                    _slotOf[_rows[i].PlayerId] = i;
            }

            _rows.RemoveAt(last);
        }

        private static SessionRow CloneRow(SessionRow src)
        {
            var row = new SessionRow
            {
                SessionId = src.SessionId,
                PlayerId = src.PlayerId,
                PortIndex = src.PortIndex,
                Endpoint = src.Endpoint,
            };
            CopyRow(src, row);
            return row;
        }

        private static void CopyRow(SessionRow src, SessionRow dest)
        {
            dest.SessionId = src.SessionId;
            dest.PlayerId = src.PlayerId;
            dest.PortIndex = src.PortIndex;
            dest.Endpoint = src.Endpoint;
            dest.Phase = src.Phase;
            dest.LastActivityTick = src.LastActivityTick;
            dest.ConnectedTick = src.ConnectedTick;
            dest.Closing = src.Closing;
        }
    }
}
