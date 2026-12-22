// Regression test for P0.6: the resolver crashed during module initialization with
// "TypeError: out_namespaceObject is not a constructor" (src/index.js:14).
//
// With "type": "module", both Node and the Forge bundler (webpack strict ESM) resolve a default
// import of a CommonJS package to its whole `module.exports`, not to `exports.default`. For
// @forge/resolver that object is { default: Resolver, makeResolver }, so `new Resolver()` threw.
// Importing the real entry point here uses the same interop rules, so this catches a regression.
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('resolver module initializes and exports a handler function', async () => {
  const mod = await import('../src/index.js');
  assert.equal(typeof mod.handler, 'function');
});

test('handler dispatches getTrail (no context -> NO_CONTEXT, no Teamwork Graph call)', async () => {
  const { handler } = await import('../src/index.js');
  const result = await handler({ call: { functionKey: 'getTrail', payload: {} }, context: {} }, {});
  assert.deepEqual(result, { state: 'ERROR', errorKind: 'NO_CONTEXT', retryable: false, requestId: null });
});

test('handler rejects unknown resolver keys', async () => {
  const { handler } = await import('../src/index.js');
  await assert.rejects(handler({ call: { functionKey: 'notDefined', payload: {} }, context: {} }, {}), /no definition for 'notDefined'/);
});
