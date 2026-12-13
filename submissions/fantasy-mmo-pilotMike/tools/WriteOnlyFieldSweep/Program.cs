using Microsoft.Build.Locator;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.MSBuild;
using FpmAnalyzers;

// Solution-wide answer to "is this member ever read?". The per-project analyzer cannot see a
// read that lives in another project, so this walks every project and unions the use counts by
// a stable key instead of by symbol identity.
MSBuildLocator.RegisterDefaults();

var root = args.Length > 0
    ? Path.GetFullPath(args[0])
    : Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "../../../../.."));

Console.WriteLine($"root: {root}");

var projects = Directory
    .GetFiles(root, "*.csproj", SearchOption.AllDirectories)
    .Where(path => !path.Contains($"{Path.DirectorySeparatorChar}obj{Path.DirectorySeparatorChar}")
                   && !path.Contains($"{Path.DirectorySeparatorChar}bin{Path.DirectorySeparatorChar}")
                   && !path.Contains($"{Path.DirectorySeparatorChar}tools{Path.DirectorySeparatorChar}"))
    .OrderBy(path => path, StringComparer.Ordinal)
    .ToArray();

using var workspace = MSBuildWorkspace.Create();
workspace.WorkspaceFailed += (_, e) =>
{
    if (e.Diagnostic.Kind == WorkspaceDiagnosticKind.Failure)
        Console.Error.WriteLine($"workspace: {e.Diagnostic.Message}");
};

foreach (var project in projects)
{
    Console.WriteLine($"loading {Path.GetFileName(project)}");
    await workspace.OpenProjectAsync(project);
}

var solution = workspace.CurrentSolution;

// key -> (reads, writes) for every field/property use seen anywhere in the solution
var uses = new Dictionary<string, (int Reads, int Writes)>(StringComparer.Ordinal);
var declared = new List<Declared>();

foreach (var project in solution.Projects)
{
    var compilation = await project.GetCompilationAsync();
    if (compilation is null)
    {
        Console.Error.WriteLine($"no compilation for {project.Name}");
        continue;
    }

    foreach (var document in project.Documents)
    {
        var text = await document.GetTextAsync();
        var tree = await document.GetSyntaxTreeAsync();
        if (tree is null)
            continue;

        var model = compilation.GetSemanticModel(tree);
        var rootNode = await tree.GetRootAsync();

        foreach (var node in rootNode.DescendantNodes())
        {
            if (node is not IdentifierNameSyntax identifier)
                continue;

            var symbol = model.GetSymbolInfo(identifier).Symbol;
            if (symbol is not IFieldSymbol and not IPropertySymbol)
                continue;

            if (symbol is IFieldSymbol { IsConst: true })
                continue;

            var key = Key(symbol);
            var use = MemberUsageClassifier.Classify(identifier);
            var current = uses.TryGetValue(key, out var existing) ? existing : default;
            uses[key] = use == MemberUse.Read
                ? (current.Reads + 1, current.Writes)
                : (current.Reads, current.Writes + 1);
        }
    }

    foreach (var document in project.Documents)
    {
        var tree = await document.GetSyntaxTreeAsync();
        if (tree is null)
            continue;

        var model = compilation.GetSemanticModel(tree);
        var rootNode = await tree.GetRootAsync();

        foreach (var node in rootNode.DescendantNodes().OfType<MemberDeclarationSyntax>())
        {
            ISymbol? symbol = node switch
            {
                FieldDeclarationSyntax field => field.Declaration.Variables.Count == 1
                    ? model.GetDeclaredSymbol(field.Declaration.Variables[0])
                    : null,
                PropertyDeclarationSyntax property => model.GetDeclaredSymbol(property),
                _ => null,
            };

            if (symbol is null || !WriteOnlyFieldAnalyzer.IsCandidate(symbol))
                continue;

            var location = symbol.Locations.FirstOrDefault(l => l.IsInSource);
            if (location is null)
                continue;

            declared.Add(new Declared(project.Name, symbol, location, location.GetLineSpan().StartLinePosition.Line + 1, Aliases(symbol)));
        }
    }
}

var findings = new List<Declared>();
foreach (var member in declared)
{
    var reads = ReadCount(member);
    var writes = uses.TryGetValue(Key(member.Symbol), out var own) ? own.Writes : 0;
    if (writes > 0 && reads == 0)
        findings.Add(member);
}

foreach (var group in findings.GroupBy(f => f.Project).OrderBy(g => g.Key, StringComparer.Ordinal))
{
    Console.WriteLine();
    Console.WriteLine($"{group.Key}");
    foreach (var f in group.OrderBy(f => f.File, StringComparer.Ordinal).ThenBy(f => f.Line))
    {
        var kind = f.Symbol is IFieldSymbol ? "field" : "property";
        Console.WriteLine($"  {f.File}:{f.Line}  {f.Symbol.ContainingType?.Name}.{f.Symbol.Name} ({kind})");
    }
}

Console.WriteLine();
Console.WriteLine($"declared candidates: {declared.Count}, written but never read: {findings.Count}");

return;

int ReadCount(Declared member)
{
    var reads = uses.TryGetValue(Key(member.Symbol), out var own) ? own.Reads : 0;
    foreach (var alias in member.Aliases)
    {
        if (uses.TryGetValue(alias, out var other))
            reads += other.Reads;
    }

    return reads;
}

static string Key(ISymbol symbol) =>
    $"{symbol.ContainingType?.ToDisplayString()}|{symbol.Name}|{(symbol is IFieldSymbol ? "F" : "P")}";

// A property written in the implementation and read through the interface would otherwise
// look dead; count reads of any interface member it implements.
static IReadOnlyList<string> Aliases(ISymbol symbol)
{
    if (symbol is not IPropertySymbol property || property.ContainingType is null)
        return [];

    var keys = new List<string>();
    foreach (var iface in property.ContainingType.AllInterfaces)
    {
        foreach (var member in iface.GetMembers(property.Name))
        {
            var implementation = property.ContainingType.FindImplementationForInterfaceMember(member);
            if (SymbolEqualityComparer.Default.Equals(implementation, property))
                keys.Add(Key(member));
        }
    }

    return keys;
}

internal sealed record Declared(
    string Project,
    ISymbol Symbol,
    Location Location,
    int Line,
    IReadOnlyList<string> Aliases)
{
    public string File => Path.GetFileName(Location.SourceTree?.FilePath ?? "?");
}
