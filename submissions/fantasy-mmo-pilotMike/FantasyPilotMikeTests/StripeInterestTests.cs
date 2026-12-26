using System.Buffers.Binary;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>
/// Stripe/near interest regression fixture. The trace digests pin the visible order,
/// band split, STATE ids and payloads, and INFO/LEAVE ids for the single classified
/// keep walk. They were captured from the verified walk before the alternate walk
/// was removed, including radii boundaries and observers on cell edges.
/// </summary>
public sealed class StripeInterestTests
{
    private const string GoldenRandomized = "58c5249fa310f526";
    private const string GoldenBoundary = "6b1aa33df88d7ba5";

    [Test]
    public void RandomizedCrowd_InterestTraceMatchesGolden()
    {
        var ctx = new WorldTestContext(seed: 424242);
        var rng = new Random(20261220);
        var sessions = new List<uint>();
        var moveSeq = new Dictionary<uint, uint>();
        uint nextSession = 1;
        uint tick = 0;
        PortBatch[]? published = null;
        var hash = new TraceHash();

        void HashStep(bool publish = false, bool take = false)
        {
            var batches = ctx.Step(tick);
            hash.Add(tick);
            HashWorld(hash, ctx.World);
            HashFrames(hash, batches, ctx.World);
            if (publish)
            {
                foreach (var batch in batches)
                    batch.Publish();
                published = batches;
            }
            else if (take)
            {
                if (published is not null)
                {
                    foreach (var batch in published)
                        batch.TryTake();
                }

                published = null;
            }

            if (tick % 7 == 0)
                ctx.World.AckAllForBench(tick);

            tick++;
        }

        void WelcomeNew()
        {
            var sid = nextSession++;
            ctx.Connect(sid);
            HashStep();
            ctx.GameHello(sid, "P" + sid);
            sessions.Add(sid);
            moveSeq[sid] = 0;
            HashStep();
        }

        void Place(uint sessionId, float x, float y)
        {
            Assert.That(ctx.World.TrySetPosition(sessionId, x, y), Is.True);
        }

        const int initial = 36;
        for (var i = 0; i < initial; i++)
        {
            var sid = nextSession++;
            sessions.Add(sid);
            moveSeq[sid] = 0;
            ctx.Connect(sid);
        }

        HashStep();
        foreach (var sid in sessions)
            ctx.GameHello(sid, "P" + sid);

        HashStep();
        (float X, float Y)[] centers =
        {
            (2000f, 2000f), (5000f, 5000f), (8000f, 8000f), (1200f, 8500f), (8900f, 900f),
        };
        foreach (var sid in sessions)
        {
            var c = centers[rng.Next(centers.Length)];
            Place(sid, c.X + (float)(rng.NextDouble() * 320 - 160), c.Y + (float)(rng.NextDouble() * 320 - 160));
        }

        HashStep();

        for (var t = 0; t < 90; t++)
        {
            if (t == 9 || t == 26 || t == 51)
                WelcomeNew();
            if (t == 18 || t == 33 || t == 57)
            {
                var sid = sessions[rng.Next(sessions.Count)];
                sessions.Remove(sid);
                ctx.Bye(sid);
            }

            foreach (var sid in sessions)
            {
                if (rng.Next(100) < 72)
                {
                    var dx = (float)(rng.NextDouble() * 2 - 1);
                    var dy = (float)(rng.NextDouble() * 2 - 1);
                    var seq = ++moveSeq[sid];
                    ctx.Move(sid, seq, dx, dy);
                }
            }

            if (t == 12 || t == 44)
            {
                var sid = sessions[rng.Next(sessions.Count)];
                var c = centers[rng.Next(centers.Length)];
                Place(sid, c.X + (float)(rng.NextDouble() * 500 - 250), c.Y + (float)(rng.NextDouble() * 500 - 250));
            }

            var publish = t % 5 == 2;
            var take = !publish && t % 13 == 6;
            HashStep(publish, take);
        }

        Assert.That(hash.Hex, Is.EqualTo(GoldenRandomized), $"golden randomized {hash.Hex}");
    }

    [Test]
    public void BoundaryDistancesAndCellEdges_InterestTraceMatchesGolden()
    {
        var ctx = new WorldTestContext(seed: 99);
        var hash = new TraceHash();

        uint tick = 0;
        var sessions = new List<uint>();
        const int observer = 1;
        ctx.Connect(observer);
        sessions.Add(observer);
        for (uint s = 2; s <= 120; s++)
        {
            ctx.Connect(s);
            sessions.Add(s);
        }

        ctx.Step(tick);
        tick++;
        foreach (var s in sessions)
            ctx.GameHello(s, "P" + s);

        ctx.Step(tick);
        tick++;

        float[] radii =
        {
            0f, 49.9f, 50f, 50.1f, 81.45f, 81.5f, 81.55f, 123.45f, 123.5f, 123.55f,
            149.9f, 150f, 150.1f, 154.9f, 155f, 155.1f, 155.2f,
        };
        float[] offsets = { 0f, 0.27f, 24.5f, 49.5f, 49.99f };
        var rng = new Random(20261221);

        foreach (var offset in offsets)
        {
            var ox = 5000f + offset;
            var oy = 5000f + offset;
            Assert.That(ctx.World.TrySetPosition(observer, ox, oy), Is.True);

            var index = 0;
            for (uint s = 2; s <= 120; s++)
            {
                var r = radii[index % radii.Length];
                var angle = (index * 2.399963f) + (float)(rng.NextDouble() * 0.05);
                var x = ox + MathF.Cos(angle) * r;
                var y = oy + MathF.Sin(angle) * r;
                Assert.That(ctx.World.TrySetPosition(s, x, y), Is.True);
                index++;
            }

            for (var t = 0; t < 8; t++)
            {
                ctx.World.AckAllForBench(tick);
                var batches = ctx.Step(tick);
                hash.Add(tick);
                HashWorld(hash, ctx.World);
                HashFrames(hash, batches, ctx.World);
                tick++;
            }
        }

        Assert.That(hash.Hex, Is.EqualTo(GoldenBoundary), $"golden boundary {hash.Hex}");
    }

    private static void HashWorld(TraceHash hash, World world)
    {
        hash.Add(world.Sessions.Count);
        var ids = world.BySession.Keys.OrderBy(id => id).ToList();
        foreach (var sid in ids)
        {
            hash.Add(sid);
            var slot = world.BySession[sid];
            var row = world.Sessions[slot];
            hash.Add((int)row.Phase);
            hash.Add(row.Visible.Count);
            foreach (var id in row.Visible)
                hash.Add((ulong)id);
            hash.Add(row.HeldStampCount);
            hash.Add(row.HeldCoreCount);
            hash.Add(row.StateCount);
            hash.Add(row.StateNearCount);
            hash.Add(row.FarOwed);
            for (var i = 0; i < row.StateCount; i++)
            {
                var pos = row.StateGrid[i];
                hash.Add((ulong)pos);
                hash.Add((ulong)world.Soa.GridId[pos]);
            }
        }
    }

    private static void HashFrames(TraceHash hash, PortBatch[] batches, World world)
    {
        var ids = world.BySession.Keys.OrderBy(id => id).ToList();
        foreach (var sid in ids)
        {
            var frames = FramesFor(batches, sid);
            var stateIds = StateIdsInOrder(frames);
            hash.Add(stateIds.Count);
            foreach (var id in stateIds)
                hash.Add(id);
            var payloads = StatePayloads(frames);
            hash.Add(payloads.Count);
            foreach (var payload in payloads)
            {
                hash.Add(payload.Length);
                foreach (var b in payload)
                    hash.Add(b);
            }

            var infoIds = InfoIds(frames);
            hash.Add(infoIds.Count);
            foreach (var id in infoIds)
                hash.Add(id);
            var leaveIds = LeaveIds(frames);
            hash.Add(leaveIds.Count);
            foreach (var id in leaveIds)
                hash.Add(id);
        }
    }

    private static List<(byte Opcode, byte[] Payload)> FramesFor(PortBatch[] batches, uint sessionId)
    {
        var frames = new List<(byte, byte[])>();
        foreach (var batch in batches)
        {
            foreach (var datagram in batch.Datagrams)
            {
                Assert.That(
                    Wire.TryParseDataHeader(
                        datagram.Span, out var session, out _, out _, out _, out _, out _, out _, out _),
                    Is.True);
                if (session != sessionId)
                    continue;
                frames.AddRange(FrameInspector.ExtractGameFrames(datagram.Span));
            }
        }

        return frames;
    }

    private static List<uint> StateIdsInOrder(List<(byte Opcode, byte[] Payload)> frames)
    {
        var ids = new List<uint>();
        foreach (var (op, payload) in frames)
        {
            if (op != Opcodes.State)
                continue;
            var n = BinaryPrimitives.ReadUInt16LittleEndian(payload.AsSpan(4));
            var o = 6;
            for (var i = 0; i < n; i++)
            {
                ids.Add(BinaryPrimitives.ReadUInt32LittleEndian(payload.AsSpan(o)));
                o += ProtocolConstants.StateRecordBytes;
            }
        }

        return ids;
    }

    private static List<byte[]> StatePayloads(List<(byte Opcode, byte[] Payload)> frames)
    {
        var payloads = new List<byte[]>();
        foreach (var (op, payload) in frames)
        {
            if (op == Opcodes.State)
                payloads.Add(payload);
        }

        return payloads;
    }

    private static List<uint> InfoIds(List<(byte Opcode, byte[] Payload)> frames)
    {
        var ids = new List<uint>();
        foreach (var (op, payload) in frames)
        {
            if (op == Opcodes.Info && payload.Length >= 4)
                ids.Add(BinaryPrimitives.ReadUInt32LittleEndian(payload));
        }

        return ids;
    }

    private static List<uint> LeaveIds(List<(byte Opcode, byte[] Payload)> frames)
    {
        var ids = new List<uint>();
        foreach (var (op, payload) in frames)
        {
            if (op != Opcodes.Leave)
                continue;
            var n = BinaryPrimitives.ReadUInt16LittleEndian(payload.AsSpan(4));
            var o = 6;
            for (var i = 0; i < n; i++)
            {
                ids.Add(BinaryPrimitives.ReadUInt32LittleEndian(payload.AsSpan(o)));
                o += 4;
            }
        }

        return ids;
    }

    private struct TraceHash
    {
        private ulong _hash;

        public TraceHash()
        {
            _hash = 14695981039346656037UL;
        }

        public void Add(ulong value)
        {
            for (var i = 0; i < 8; i++)
            {
                _hash ^= (byte)(value >> (i * 8));
                _hash *= 1099511628211UL;
            }
        }

        public void Add(long value) => Add((ulong)value);

        public void Add(uint value) => Add((ulong)value);

        public void Add(int value) => Add((uint)value);

        public void Add(bool value) => Add(value ? 1UL : 0UL);

        public void Add(byte value) => Add((ulong)value);

        public string Hex => _hash.ToString("x16");
    }
}
