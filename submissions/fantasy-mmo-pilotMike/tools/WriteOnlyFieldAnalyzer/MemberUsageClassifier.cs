using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using System;
using System.Collections.Generic;

namespace FpmAnalyzers;

/// <summary>Whether a use of a member observes its value or only writes to it.</summary>
public enum MemberUse
{
    Write,
    Read,
}

/// <summary>
/// Decides whether an identifier that refers to a field or property reads the value or only
/// writes it. Shared by <see cref="WriteOnlyFieldAnalyzer"/> and the solution-wide sweep so both
/// agree on what "read" means.
/// </summary>
public static class MemberUsageClassifier
{
    /// <summary>
    /// Calls that mutate the receiver without handing its value back. <c>Pop</c>, <c>Dequeue</c>,
    /// and <c>TryPop</c> are deliberately absent: they return something, so they are reads.
    /// </summary>
    private static readonly HashSet<string> Mutators = new(StringComparer.Ordinal)
    {
        "Add",
        "AddRange",
        "Clear",
        "Enqueue",
        "Fill",
        "Insert",
        "Push",
        "Remove",
        "RemoveAll",
        "RemoveAt",
        "Reverse",
        "Sort",
        "TrimExcess",
    };

    public static MemberUse Classify(SyntaxNode node)
    {
        if (node is not IdentifierNameSyntax name)
            return MemberUse.Read;

        var value = SkipParentheses(Target(name));

        switch (value.Parent)
        {
            case AssignmentExpressionSyntax assignment when assignment.Left == value:
                return MemberUse.Write;

            case PrefixUnaryExpressionSyntax prefix
                when prefix.Operand == value
                     && (prefix.IsKind(SyntaxKind.PreIncrementExpression)
                         || prefix.IsKind(SyntaxKind.PreDecrementExpression)):
                return CountsAsRead(prefix) ? MemberUse.Read : MemberUse.Write;

            case PostfixUnaryExpressionSyntax postfix
                when postfix.Operand == value
                     && (postfix.IsKind(SyntaxKind.PostIncrementExpression)
                         || postfix.IsKind(SyntaxKind.PostDecrementExpression)):
                return CountsAsRead(postfix) ? MemberUse.Read : MemberUse.Write;

            // Only 'out' counts: 'ref' also observes the current value.
            case ArgumentSyntax argument when argument.RefKindKeyword.IsKind(SyntaxKind.OutKeyword):
                return MemberUse.Write;
        }

        return IsMutatorReceiver(value) ? MemberUse.Write : MemberUse.Read;
    }

    /// <summary>
    /// An increment or decrement reads the member when the expression's result is used
    /// (<c>i++ % n</c>). A bare <c>field++;</c> statement discards the result, so it is a
    /// pure write and the member stays a candidate.
    /// </summary>
    private static bool CountsAsRead(ExpressionSyntax increment) => increment.Parent switch
    {
        ExpressionStatementSyntax => false,
        ArrowExpressionClauseSyntax arrow => !IsVoidBody(arrow),
        _ => true,
    };

    private static bool IsVoidBody(ArrowExpressionClauseSyntax arrow) => arrow.Parent switch
    {
        MethodDeclarationSyntax method => IsVoid(method.ReturnType),
        LocalFunctionStatementSyntax local => IsVoid(local.ReturnType),
        _ => false,
    };

    private static bool IsVoid(TypeSyntax type) =>
        type is PredefinedTypeSyntax predefined && predefined.Keyword.IsKind(SyntaxKind.VoidKeyword);

    /// <summary>The expression whose value is this member: the member access in <c>x.Member</c>, or the name itself.</summary>
    private static ExpressionSyntax Target(IdentifierNameSyntax name) =>
        name.Parent is MemberAccessExpressionSyntax access && access.Name == name ? access : name;

    private static bool IsMutatorReceiver(ExpressionSyntax value)
    {
        while (value.Parent is MemberAccessExpressionSyntax access && access.Expression == value)
        {
            if (access.Parent is InvocationExpressionSyntax
                && access.Name is IdentifierNameSyntax method
                && Mutators.Contains(method.Identifier.ValueText))
            {
                return true;
            }

            // A plain member read such as field.Count is a read, so keep walking only to
            // see whether an outer call mutates the same receiver.
            value = access;
        }

        return false;
    }

    private static ExpressionSyntax SkipParentheses(ExpressionSyntax value)
    {
        while (value.Parent is ParenthesizedExpressionSyntax paren)
            value = paren;

        return value;
    }
}
