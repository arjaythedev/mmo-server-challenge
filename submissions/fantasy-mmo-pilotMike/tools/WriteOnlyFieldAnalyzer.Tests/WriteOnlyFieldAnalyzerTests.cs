using Microsoft.CodeAnalysis;

namespace WriteOnlyFieldAnalyzerTests;

public class WriteOnlyFieldAnalyzerTests
{
    [Test]
    public async Task Field_OnlyEverAssigned_IsReported()
    {
        const string source = """
            public sealed class Batch
            {
                private int _rejects;

                public void Clear() => _rejects = 0;
            }
            """;

        var diagnostics = await AnalyzerHarness.ProbeAsync(source);

        Assert.That(diagnostics, Has.Length.EqualTo(1), "one write-only field expected");
        Assert.That(diagnostics[0].GetMessage(), Does.Contain("_rejects"));
    }

    [Test]
    public async Task Collection_OnlyEverAddedTo_IsReported()
    {
        // The _pins shape: the field is read as a method receiver, so CS0414 stays quiet.
        const string source = """
            using System.Collections.Generic;

            public sealed class Batch
            {
                private readonly List<int> _pins = new();

                public void Pin(int value) => _pins.Add(value);
            }
            """;

        var diagnostics = await AnalyzerHarness.ProbeAsync(source);

        Assert.That(diagnostics, Has.Length.EqualTo(1), "the Add-only collection should be reported");
        Assert.That(diagnostics[0].GetMessage(), Does.Contain("_pins"));
    }

    [Test]
    public async Task Field_ThatIsReadBack_IsNotReported()
    {
        const string source = """
            public sealed class Batch
            {
                private int _rejects;

                public void Clear() => _rejects = 0;

                public int Peek() => _rejects;
            }
            """;

        var diagnostics = await AnalyzerHarness.ProbeAsync(source);

        Assert.That(diagnostics, Is.Empty);
    }

    [Test]
    public async Task Field_ThatIsIncrementedAndCompared_IsNotReported()
    {
        const string source = """
            public sealed class Batch
            {
                private int _rejects;

                public void Note() => _rejects++;

                public bool Any() => _rejects > 0;
            }
            """;

        var diagnostics = await AnalyzerHarness.ProbeAsync(source);

        Assert.That(diagnostics, Is.Empty);
    }

    [Test]
    public async Task Collection_ThatPopsAValue_IsNotReported()
    {
        // Pop hands a value back, so it is a read even though it also mutates.
        const string source = """
            using System.Collections.Generic;

            public sealed class Batch
            {
                private readonly Stack<int> _pending = new();

                public void Push(int value) => _pending.Push(value);

                public int Take() => _pending.Pop();
            }
            """;

        var diagnostics = await AnalyzerHarness.ProbeAsync(source);

        Assert.That(diagnostics, Is.Empty);
    }

    [Test]
    public async Task Collection_FilledThenCounted_IsNotReported()
    {
        const string source = """
            using System.Collections.Generic;

            public sealed class Batch
            {
                private readonly List<int> _slots = new();

                public void Add(int value) => _slots.Add(value);

                public int Count => _slots.Count;
            }
            """;

        var diagnostics = await AnalyzerHarness.ProbeAsync(source);

        Assert.That(diagnostics, Is.Empty);
    }

    [Test]
    public async Task Field_IncrementedWithResultUsed_IsNotReported()
    {
        // TickTelemetry's ring-buffer index: _stepWrite++ % Window consumes the value.
        const string source = """
            public sealed class Ring
            {
                private const int Window = 4;
                private int _write;

                public int Next() => _write++ % Window;
            }
            """;

        var diagnostics = await AnalyzerHarness.ProbeAsync(source);

        Assert.That(diagnostics, Is.Empty);
    }

    [Test]
    public async Task InteropStructField_IsNotReported()
    {
        // Fields of a StructLayout struct are read by native code, not managed code.
        const string source = """
            using System.Runtime.InteropServices;

            [StructLayout(LayoutKind.Explicit, Size = 16)]
            public struct Iovec
            {
                [FieldOffset(0)] public nint Base;
                [FieldOffset(8)] public nuint Len;
            }
            """;

        var diagnostics = await AnalyzerHarness.ProbeAsync(source);

        Assert.That(diagnostics, Is.Empty);
    }

    [Test]
    public async Task Field_WrittenThroughAnotherInstance_IsReported()
    {
        // The real shape: PortBatch state mutated from SnapshotPacker via batch.Field.
        const string source = """
            public sealed class Batch
            {
                public int LayerRejectDatagrams { get; set; }
            }

            public static class Packer
            {
                public static void Pack(Batch batch) => batch.LayerRejectDatagrams++;
            }
            """;

        var diagnostics = await AnalyzerHarness.ProbeAsync(source);

        Assert.That(diagnostics, Has.Length.EqualTo(1));
        Assert.That(diagnostics[0].GetMessage(), Does.Contain("LayerRejectDatagrams"));
    }
}
