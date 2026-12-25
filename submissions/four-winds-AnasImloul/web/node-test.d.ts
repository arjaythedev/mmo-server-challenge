// The little of Node's test runner the client's tests use, declared here so the tests type-check without @types/node.

declare module 'node:test' {
  export function test(name: string, fn: () => void | Promise<void>): void;
}

declare module 'node:assert/strict' {
  const assert: {
    equal(actual: unknown, expected: unknown, message?: string): void;
    deepEqual(actual: unknown, expected: unknown, message?: string): void;
    ok(value: unknown, message?: string): void;
    throws(fn: () => unknown, message?: string): void;
  };
  export default assert;
}

declare module 'node:fs' {
  export function readFileSync(path: URL | string): Uint8Array;
}

declare module 'node:zlib' {
  export function gunzipSync(data: Uint8Array): Uint8Array;
}
