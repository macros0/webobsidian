import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideQueueAction } from './queue-policy.mjs';

const root = String.raw`\\nas\vault\Тест\Задача`;
const ids = { deviceId: 'home', taskId: 'task', threadId: 'chat' };
const versions = { cliVersion: '1', desktopVersion: '2', projectHash: 'a', userHash: 'b' };
const binding = {
  ...ids, ...versions, root, mode: 'pilot', toolsVerified: true, reviewRequired: false,
};
const request = { ...ids, state: 'unsent' };
const rights = {
  profile: 'wo_stage0', approval: 'never', network: 'restricted',
  cwd: root, writes: [root], restrictedReads: true,
};
const observation = {
  ...versions, threadId: ids.threadId, root: root.toLowerCase(), archived: false,
  codex: 'ready', effectiveConfigMatches: true, lastTurn: rights, lastSettings: rights,
  driftSinceVerification: false, windows: 'clean', server: 'clean',
};
const decide = (o = {}, b = {}, r = {}) =>
  decideQueueAction({ ...binding, ...b }, { ...observation, ...o }, { ...request, ...r });

test('an enrolled pilot can queue while Desktop holds the chat without another inventory', () => {
  assert.deepEqual(decide({ desktopHasWriter: true }), { action: 'enqueue', threadId: ids.threadId });
});

test('enrollment, strict mode and a pending recheck prevent automatic dispatch', () => {
  for (const patch of [{ mode: 'strict' }, { toolsVerified: false }, { toolsVerified: undefined },
    { reviewRequired: true }, { reviewRequired: undefined }]) {
    assert.equal(decide({}, patch).action, 'review');
  }
  assert.equal(decideQueueAction(null, observation, request).action, 'review');
  assert.equal(decideQueueAction(binding, null, request).action, 'review');
});

test('only the registered task, device and chat can be used', () => {
  for (const key of Object.keys(ids)) {
    assert.equal(decide({}, {}, { [key]: 'other' }).action, 'review');
    assert.equal(decide({}, { [key]: undefined }, { [key]: undefined }).action, 'review');
  }
  for (const patch of [{ threadId: 'other' }, { root: root + '-copy' }, { archived: true },
    { archived: undefined }, { codex: 'unknown' }]) {
    assert.equal(decide(patch).action, 'review');
  }
});

test('even matching paths must point below a NAS share', () => {
  for (const invalid of ['task', '\\task', 'C:\\', '\\\\nas\\vault', root + '\\..\\other',
    '\\\\?\\UNC\\nas\\vault\\task', '\\\\.\\device\\task']) {
    const changed = { ...rights, cwd: invalid, writes: [invalid] };
    assert.equal(decide({ root: invalid, lastTurn: changed, lastSettings: changed },
      { root: invalid }).action, 'review', invalid);
  }
});

test('version or configuration changes invalidate the earlier inventory', () => {
  for (const key of Object.keys(versions)) {
    assert.equal(decide({ [key]: 'changed' }).action, 'review', key);
    assert.equal(decide({ [key]: undefined }).action, 'review', key);
  }
  assert.equal(decide({ effectiveConfigMatches: false }).action, 'review');
  assert.equal(decide({ effectiveConfigMatches: undefined }).action, 'review');
});

test('Desktop restart needs a pinned pipe fingerprint and an unchanged effective policy', () => {
  const pin = {userPipeInvariantHash:'c'.repeat(64)};
  const current = {...pin,userHash:'d'.repeat(64)};
  const saved = {...pin,userHash:'a'.repeat(64)};
  assert.equal(decide(current,saved).action,'enqueue');
  assert.equal(decide(current).action,'review');
  assert.equal(decide({...current,userHash:undefined},saved).action,'review');
  assert.equal(decide({...current,userPipeInvariantHash:'e'.repeat(64)},saved).action,'review');
  assert.equal(decide({...current,effectiveConfigMatches:false},saved).action,'review');
  assert.equal(decide({...current,projectHash:'different'},saved).action,'review');
});

for (const key of ['lastSettings', 'lastTurn']) {
  test(key + ' must independently confirm the restricted task profile', () => {
    assert.equal(decide({ [key]: null }).action, 'review');
    for (const patch of [{ profile: 'other' }, { approval: 'on-request' }, { network: 'enabled' },
      { cwd: root + '-copy' }, { restrictedReads: false }, { writes: [root, 'C:\\extra'] },
      { writes: [root + '-copy'] }, { writes: [] }, { writes: undefined }]) {
      assert.equal(decide({ [key]: { ...rights, ...patch } }).action, 'review');
    }
  });
}

test('restoring the latest settings alone cannot clear observed permission changes', () => {
  assert.equal(decide({ driftSinceVerification: true }).action, 'review');
  assert.equal(decide({ driftSinceVerification: undefined }).action, 'review');
  assert.equal(decide({}, { reviewRequired: true }).action, 'review');
});

test('outages wait, both sides must clear file checks, violations take priority', () => {
  assert.deepEqual(decide({ codex: 'offline' }), { action: 'wait', reason: 'codex' });
  for (const key of ['server', 'windows']) {
    assert.deepEqual(decide({ [key]: 'offline' }), { action: 'wait', reason: 'storage' });
    for (const value of ['link', 'unknown', undefined]) {
      assert.equal(decide({ [key]: value }).action, 'review');
    }
  }
  assert.equal(decide({ server: 'offline', windows: 'link' }).action, 'review');
});

test('after a send attempt even an offline agent must reconcile before any retry', () => {
  for (const state of ['submitting', 'accepted', 'completed', 'unknown', undefined]) {
    assert.deepEqual(decide({ codex: 'offline' }, {}, { state }), { action: 'reconcile' });
  }
});
