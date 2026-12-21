using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.World;
using NUnit.Framework;

namespace FantasyPilotMikeTests;

/// <summary>
/// Shadow check of the history AOI (docs/history-aoi-plan.md, M2). Every viewer gets a client-side
/// known set built only from the INFO/LEAVE ids the algorithm emits. On each viewer's survey tick that
/// set must equal the brute-force set within 150; INFO only for unknown ids, LEAVE only for known ones;
/// every id within 50 is known on every tick. The world has random walkers, boundary oscillators
/// (pairs that cross 150 over and over), late joiners, closes, teleports and held surveys.
/// </summary>
[TestFixture]
public class HistoryAoiTests
{
    private const float R150 = 150f * 150f;
    private const float R50 = 50f * 50f;

    [TestCase(11)]
    [TestCase(23)]
    [TestCase(3)]
    [TestCase(47)]
    [TestCase(101)]
    [TestCase(5)]
    [TestCase(8)]
    [TestCase(13)]
    [TestCase(29)]
    [TestCase(61)]
    [TestCase(77)]
    [TestCase(88)]
    public void ClientModel_MatchesBruteForce_ThroughChurn(int seed)
    {
        const int total = 1400;
        const int initial = 1100;
        const int ticks = 80;
        var rng = new Random(seed);

        var px = new float[total + 1];
        var py = new float[total + 1];
        var dx = new float[total + 1];
        var dy = new float[total + 1];
        var nextTurn = new int[total + 1];
        var joinTick = new int[total + 1];
        var oscillator = new bool[total + 1];
        var live = new HashSet<uint>();
        var closed = new HashSet<uint>();

        for (var id = 1; id <= total; id++)
        {
            px[id] = 1000f + (float)rng.NextDouble() * 800f;
            py[id] = 1000f + (float)rng.NextDouble() * 800f;
            joinTick[id] = id <= initial ? 0 : 6 + rng.Next(40);
        }

        // 40 boundary pairs 149-151 apart on the x axis; the partners step toward/away every 2 ticks.
        for (var k = 0; k < 40; k++)
        {
            var a = 1 + 2 * k;
            var b = a + 1;
            px[b] = px[a] + 149f + (float)rng.NextDouble() * 2f;
            py[b] = py[a];
            oscillator[a] = oscillator[b] = true;
        }

        var closeAt = new Dictionary<int, List<uint>>();
        var teleportAt = new Dictionary<int, List<uint>>();
        for (var i = 0; i < 25; i++)
        {
            var t = 10 + rng.Next(60);
            var id = (uint)(90 + rng.Next(1000));
            (i % 2 == 0 ? closeAt : teleportAt).TryAdd(t, []);
            (i % 2 == 0 ? closeAt : teleportAt)[t].Add(id);
        }

        var known = new Dictionary<uint, HashSet<uint>>();
        var nearJoined = new Dictionary<uint, List<uint>>();
        var nearTold = new Dictionary<uint, HashSet<uint>>(); // subject -> viewers told off-survey
        var heldAt = new Dictionary<uint, int>();
        var aoi = new HistoryAoi();
        var posLog = new List<(float[] x, float[] y)>();
        var scratch = new byte[total * ProtocolConstants.StateRecordBytes];
        long heldSurveys = 0, surveys = 0, enters = 0, leaves = 0, nearEnterCount = 0, closeLeaves = 0;

        for (var tick = 0; tick < ticks; tick++)
        {
            // Joins.
            for (var id = 1; id <= total; id++)
            {
                if (joinTick[id] == tick && !closed.Contains((uint)id))
                {
                    live.Add((uint)id);
                    known[(uint)id] = [];
                    nearJoined[(uint)id] = [];
                }
            }

            // Teleports: remember the old position, jump now; leaves are handled after the grid is built.
            var teleports = new List<(uint Id, float OldX, float OldY)>();
            if (teleportAt.TryGetValue(tick, out var tpIds))
            {
                foreach (var u in tpIds.Where(u => live.Contains(u) && !(closeAt.TryGetValue(tick, out var cc) && cc.Contains(u))))
                {
                    teleports.Add((u, px[u], py[u]));
                    px[u] = 1000f + (float)rng.NextDouble() * 800f;
                    py[u] = 1000f + (float)rng.NextDouble() * 800f;
                }
            }

            // Move.
            foreach (var id in live)
            {
                if (oscillator[id])
                {
                    var side = id % 2 == 0 ? 1f : -1f;
                    var phase = (tick / 2) % 2 == 0 ? 1f : -1f;
                    dx[id] = side * phase;
                    dy[id] = 0f;
                }
                else if (tick >= nextTurn[id])
                {
                    var angle = rng.NextDouble() * Math.PI * 2;
                    dx[id] = (float)Math.Cos(angle);
                    dy[id] = (float)Math.Sin(angle);
                    nextTurn[id] = tick + rng.Next(5, 25);
                }

                px[id] = Math.Clamp(px[id] + dx[id] * 5f, 0f, 9999f);
                py[id] = Math.Clamp(py[id] + dy[id] * 5f, 0f, 9999f);
            }

            // Closes remove the id from this tick's grid.
            var closing = closeAt.TryGetValue(tick, out var cl) ? cl.Where(live.Contains).ToList() : [];
            var lastPos = closing.ToDictionary(c => c, c => (px[c], py[c]));
            foreach (var c in closing)
            {
                live.Remove(c);
                closed.Add(c);
            }

            posLog.Add(((float[])px.Clone(), (float[])py.Clone()));
            var ids = live.OrderBy(i => i).ToArray();
            BuildGrid(ids, px, py, out var cellStart, out var cellCount, out var gx, out var gy, out var gid, out var records);
            aoi.BeginTick((uint)tick, cellStart, cellCount, gx, gy, gid, records, ids.Length);

            // Teleports: LEAVE for those who knew the subject at its old position, and for the subject's own known set.
            foreach (var (u, oldX, oldY) in teleports)
            {
                var observers = new List<uint>();
                aoi.ObserversKnowing(u, oldX, oldY, observers);
                var told = new HashSet<uint>(observers);
                if (nearTold.TryGetValue(u, out var nt))
                    told.UnionWith(nt);
                // A viewer that teleports this tick is cleared by its own KnownSet LEAVEs, not by the subject's observer walk.
                var alsoJumping = teleports.Select(t => t.Id).ToHashSet();
                var truth = known.Where(kv => kv.Key != u && !alsoJumping.Contains(kv.Key) && !closing.Contains(kv.Key) && kv.Value.Contains(u)).Select(kv => kv.Key).ToHashSet();
                Assert.That(told.IsSupersetOf(truth), $"tick {tick}: teleport of {u} missed observers");
                foreach (var v in truth)
                    known[v].Remove(u);

                var mine = new List<uint>();
                aoi.KnownSet(u, mine);
                mine.AddRange(nearJoined[u]);
                mine.AddRange(closing.Where(c => aoi.Knows(u, c))); // closers are already out of the grid
                mine.AddRange(teleports.Select(t => t.Id).Where(o => o != u && aoi.Knows(u, o))); // jumpers left the window
                var lost = known[u].Except(mine).ToList();
                Assert.That(lost, Is.Empty, $"tick {tick}: teleporter {u} known set not recoverable: {string.Join(",", lost.Select(l => $"{l}(jump={alsoJumping2(teleports, l)},close={closing.Contains(l)},join={joinTick[l]},ls={aoi.LastSurveyTick(u)})"))}");
                known[u].Clear();
                nearJoined[u].Clear();
                foreach (var set in nearTold.Values)
                    set.Remove(u);
                if (nearTold.TryGetValue(u, out var told2))
                    foreach (var v in told2)
                        nearJoined[v].Remove(u);
                nearTold.Remove(u);
            }

            // Wipe histories only after every jumper's LEAVEs were derived from them.
            foreach (var (u, _, _) in teleports)
                aoi.Invalidate(u, keepCurrent: true);

            // Close: LEAVE for everyone who knew the id, same tick.
            foreach (var c in closing)
            {
                var observers = new List<uint>();
                aoi.ObserversKnowing(c, lastPos[c].Item1, lastPos[c].Item2, observers);
                var told = new HashSet<uint>(observers);
                if (nearTold.TryGetValue(c, out var nt))
                    told.UnionWith(nt);
                var truth = known.Where(kv => kv.Key != c && kv.Value.Contains(c)).Select(kv => kv.Key).ToHashSet();
                var missed = truth.Except(told).ToList();
                var detail = string.Join(" | ", missed.Select(v =>
                {
                    var ls = (int)aoi.LastSurveyTick(v);
                    var dNow = Math.Sqrt(Dist2(px[c], py[c], px[v], py[v]));
                    var dLs = ls >= 0 && ls < posLog.Count ? Math.Sqrt(Dist2(posLog[ls].x[c], posLog[ls].y[c], posLog[ls].x[v], posLog[ls].y[v])) : -1;
                    return $"v={v} lastSurvey={ls} d@ls={dLs:F1} dNow={dNow:F1} join={joinTick[v]} nj={nearJoined[v].Contains(c)} cJoin={joinTick[c]}";
                }));
                Assert.That(missed, Is.Empty, $"tick {tick}: close of {c} missed observers: {detail}");
                foreach (var v in truth)
                    known[v].Remove(c);
                closeLeaves += truth.Count;
                known.Remove(c);
                nearJoined.Remove(c);
                nearTold.Remove(c);
                foreach (var list in nearJoined.Values)
                    list.Remove(c);
                aoi.Invalidate(c);
            }

            // Viewers.
            for (var g = 0; g < ids.Length; g++)
            {
                var v = gid[g];
                var vx = gx[g];
                var vy = gy[g];
                var truth150 = new HashSet<uint>();
                var near = 0;
                foreach (var u in ids)
                {
                    if (u == v)
                        continue;
                    var d = Dist2(px[u], py[u], vx, vy);
                    if (d <= R150)
                        truth150.Add(u);
                    if (d <= R50)
                        near++;
                }

                var scheduled = (tick & 3) == (v & 3);
                var held = scheduled && v % 13 == 0 && tick % 8 == 4 && !heldAt.ContainsKey(v);
                if (held)
                    heldAt[v] = tick;
                var runSurvey = (scheduled && !held) || (heldAt.TryGetValue(v, out var h) && h + 1 == tick);

                if (runSurvey)
                {
                    var en = new List<uint>();
                    var le = new List<uint>();
                    var res = aoi.Survey(g, scratch, en, le, nearJoined[v].ToArray());
                    var before = known[v];
                    foreach (var u in en)
                        Assert.That(before.Contains(u), Is.False, $"tick {tick} viewer {v}: duplicate INFO for {u}");
                    foreach (var u in le)
                        Assert.That(before.Contains(u), $"tick {tick} viewer {v}: LEAVE for unknown {u}");
                    before.ExceptWith(le);
                    before.UnionWith(en);
                    var extra = before.Except(truth150).ToList();
                    var missing = truth150.Except(before).ToList();
                    Assert.That(extra.Count + missing.Count, Is.EqualTo(0),
                        $"tick {tick} viewer {v}: extra [{string.Join(',', extra.Select(u => $"{u}@{Math.Sqrt(Dist2(px[u], py[u], vx, vy)):F0}"))}] missing [{string.Join(',', missing.Select(u => $"{u}@{Math.Sqrt(Dist2(px[u], py[u], vx, vy)):F0}"))}] en=[{string.Join(',', en)}] le=[{string.Join(',', le)}] nj=[{string.Join(',', nearJoined[v])}]");
                    Assert.That(res.Records, Is.EqualTo(truth150.Count + 1), $"tick {tick} viewer {v}: record count");
                    foreach (var u in nearJoined[v])
                        if (nearTold.TryGetValue(u, out var set))
                            set.Remove(v);
                    nearJoined[v].Clear();
                    surveys++;
                    if (heldAt.TryGetValue(v, out var hh) && hh + 1 == tick)
                        heldSurveys++;
                    enters += en.Count;
                    leaves += le.Count;
                }
                else
                {
                    var ne = new List<uint>();
                    var count = aoi.Near(g, scratch, ne, nearJoined[v].ToArray());
                    Assert.That(count, Is.EqualTo(near + 1), $"tick {tick} viewer {v}: near count");
                    foreach (var u in ne)
                    {
                        Assert.That(known[v].Contains(u), Is.False, $"tick {tick} viewer {v}: duplicate near INFO for {u}");
                        known[v].Add(u);
                        nearJoined[v].Add(u);
                        if (!nearTold.TryGetValue(u, out var set))
                            nearTold[u] = set = [];
                        set.Add(v);
                    }

                    nearEnterCount += ne.Count;
                }

                // Everyone within 50 is known on every tick.
                foreach (var u in truth150)
                    if (Dist2(px[u], py[u], vx, vy) <= R50)
                        Assert.That(known[v].Contains(u), $"tick {tick} viewer {v}: near id {u} unknown");
                Assert.That(known[v].IsSubsetOf(live), $"tick {tick} viewer {v}: knows a closed id");
            }
        }

        Assert.That(surveys, Is.GreaterThan(5000));
        Assert.That(heldSurveys, Is.GreaterThan(0), "must exercise held (gap 5) surveys");
        Assert.That(enters, Is.GreaterThan(1000), "must exercise enters");
        Assert.That(leaves, Is.GreaterThan(1000), "must exercise leaves");
        Assert.That(nearEnterCount, Is.GreaterThan(0), "must exercise off-survey enters (joins)");
        Assert.That(closeLeaves, Is.GreaterThan(0), "must exercise close leaves");
    }

    private static bool alsoJumping2(List<(uint Id, float OldX, float OldY)> t, uint id) => t.Any(x => x.Id == id);

    private static float Dist2(float ax, float ay, float bx, float by)
    {
        var dx = ax - bx;
        var dy = ay - by;
        return dx * dx + dy * dy;
    }

    private static void BuildGrid(
        uint[] live, float[] px, float[] py,
        out int[] cellStart, out int[] cellCount, out float[] gx, out float[] gy, out uint[] gid, out byte[] records)
    {
        cellStart = new int[SpatialGrid.CellCount];
        cellCount = new int[SpatialGrid.CellCount];
        foreach (var id in live)
            cellCount[SpatialGrid.CellOf(py[id]) * SpatialGrid.GridSize + SpatialGrid.CellOf(px[id])]++;
        var acc = 0;
        for (var c = 0; c < cellStart.Length; c++)
        {
            cellStart[c] = acc;
            acc += cellCount[c];
        }

        var cursor = new int[SpatialGrid.CellCount];
        gx = new float[live.Length];
        gy = new float[live.Length];
        gid = new uint[live.Length];
        records = new byte[live.Length * ProtocolConstants.StateRecordBytes];
        foreach (var id in live)
        {
            var cell = SpatialGrid.CellOf(py[id]) * SpatialGrid.GridSize + SpatialGrid.CellOf(px[id]);
            var at = cellStart[cell] + cursor[cell]++;
            gx[at] = px[id];
            gy[at] = py[id];
            gid[at] = id;
            Wire.WriteStateRecord(records.AsSpan(at * ProtocolConstants.StateRecordBytes, ProtocolConstants.StateRecordBytes), id, px[id], py[id], 0);
        }
    }
}
