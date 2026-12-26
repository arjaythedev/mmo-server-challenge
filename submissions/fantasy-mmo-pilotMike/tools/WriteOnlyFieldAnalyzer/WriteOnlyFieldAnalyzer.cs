using System;
using System.Collections.Concurrent;
using System.Collections.Immutable;
using System.Linq;
using System.Threading;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Diagnostics;

namespace FpmAnalyzers;

/// <summary>
/// FPM0001 finds a field or auto-property whose only usages assign it or call a mutator on it.
/// <para>
/// The compiler cannot see this class of dead state. <c>CS0414</c> ("assigned but its value is
/// never used") stays quiet because <c>field.Add(x)</c> reads the field reference, and
/// <c>IDE0052</c> treats the same call as a use. That is why a collection that is filled and
/// never consumed survives a clean build with zero warnings.
/// </para>
/// <para>
/// An analyzer sees one compilation, so a member read only from another project looks dead here.
/// Use <c>tools/WriteOnlyFieldSweep</c> when that matters.
/// </para>
/// </summary>
[DiagnosticAnalyzer(LanguageNames.CSharp)]
public sealed class WriteOnlyFieldAnalyzer : DiagnosticAnalyzer
{
    public const string DiagnosticId = "FPM0001";

    private static readonly DiagnosticDescriptor Rule = new(
        id: DiagnosticId,
        title: "Member is written but never read",
        messageFormat: "'{0}' is only assigned or mutated; nothing reads its value",
        category: "Maintainability",
        defaultSeverity: DiagnosticSeverity.Warning,
        isEnabledByDefault: true,
        description: "A member whose only usages write to it carries no information. Either something should read it, or it should be removed.",
        customTags: WellKnownDiagnosticTags.CompilationEnd);

    public override ImmutableArray<DiagnosticDescriptor> SupportedDiagnostics { get; } =
        ImmutableArray.Create(Rule);

    public override void Initialize(AnalysisContext context)
    {
        context.ConfigureGeneratedCodeAnalysis(GeneratedCodeAnalysisFlags.None);
        context.EnableConcurrentExecution();

        context.RegisterCompilationStartAction(start =>
        {
            var usage = new ConcurrentDictionary<ISymbol, MemberUsage>(SymbolEqualityComparer.Default);

            start.RegisterSymbolAction(
                symbolContext =>
                {
                    if (IsCandidate(symbolContext.Symbol))
                        usage.TryAdd(symbolContext.Symbol, new MemberUsage());
                },
                SymbolKind.Field,
                SymbolKind.Property);

            start.RegisterSyntaxNodeAction(
                nodeContext =>
                {
                    if (nodeContext.Node is not Microsoft.CodeAnalysis.CSharp.Syntax.IdentifierNameSyntax name)
                        return;

                    var symbol = nodeContext.SemanticModel.GetSymbolInfo(name, nodeContext.CancellationToken).Symbol;
                    if (symbol is null || !usage.TryGetValue(symbol, out var state))
                        return;

                    state.Record(MemberUsageClassifier.Classify(name));
                },
                SyntaxKind.IdentifierName);

            start.RegisterCompilationEndAction(endContext =>
            {
                foreach (var pair in usage)
                {
                    // Writes == 0 is "never used", which is a different diagnostic.
                    if (pair.Value.Writes == 0 || pair.Value.Reads > 0)
                        continue;

                    var location = pair.Key.Locations.FirstOrDefault(l => l.IsInSource);
                    if (location is null)
                        continue;

                    endContext.ReportDiagnostic(Diagnostic.Create(Rule, location, pair.Key.Name));
                }
            });
        });
    }

    public static bool IsCandidate(ISymbol symbol)
    {
        switch (symbol)
        {
            case IFieldSymbol field:
                return !field.IsConst
                       && !field.IsImplicitlyDeclared
                       && !IsInteropLayout(field.ContainingType)
                       && field.Locations.Any(l => l.IsInSource);

            // Auto-properties are where this pattern actually lives in this codebase:
            // public int X { get; set; } assigned from another class and never read.
            case IPropertySymbol property:
                return !property.IsIndexer
                       && !property.IsImplicitlyDeclared
                       && !property.IsAbstract
                       && !property.IsExtern
                       && property.ContainingType.TypeKind != TypeKind.Interface
                       && property.Locations.Any(l => l.IsInSource);

            default:
                return false;
        }
    }

    /// <summary>
    /// A struct laid out for native interop is read by the callee, not by managed code,
    /// so its fields always look write-only to a managed analyzer.
    /// </summary>
    private static bool IsInteropLayout(INamedTypeSymbol type) =>
        type.GetAttributes().Any(attribute =>
            attribute.AttributeClass?.ToDisplayString() ==
            "System.Runtime.InteropServices.StructLayoutAttribute");

    private sealed class MemberUsage
    {
        private int _writes;
        private int _reads;

        public int Writes => Volatile.Read(ref _writes);

        public int Reads => Volatile.Read(ref _reads);

        public void Record(MemberUse use)
        {
            if (use == MemberUse.Read)
                Interlocked.Increment(ref _reads);
            else
                Interlocked.Increment(ref _writes);
        }
    }
}
