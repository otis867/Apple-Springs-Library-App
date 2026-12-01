import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error — browser module (plain JS)
import { pickBackCamera } from '../../public/lib.js';

const cam = (deviceId: string, label: string) => ({ kind: 'videoinput', deviceId, label });

test('Android phones: the main back camera (can focus up close) is chosen, not the wide-angle one', () => {
  // Samsung / Pixel style names
  assert.equal(pickBackCamera([cam('w', 'camera2 2, facing back'), cam('f', 'camera2 1, facing front'), cam('m', 'camera2 0, facing back'), cam('t', 'camera2 3, facing back')]).deviceId, 'm');
  // Named lenses: wide/tele/macro skipped
  assert.equal(pickBackCamera([cam('u', 'Back Ultra Wide Camera'), cam('b', 'Back Camera'), cam('t', 'Back Telephoto Camera')]).deviceId, 'b');
  assert.equal(pickBackCamera([cam('r', 'Rear camera 1'), cam('r0', 'Rear camera 0')]).deviceId, 'r0');
  // Only front cameras or unnamed: nothing to switch to (keep what the browser gave)
  assert.equal(pickBackCamera([cam('f', 'camera2 1, facing front')]), null);
  assert.equal(pickBackCamera([{ kind: 'audioinput', deviceId: 'mic', label: 'Microphone' }]), null);
  // Only a wide-angle back camera: still better than nothing
  assert.equal(pickBackCamera([cam('u', 'Back Ultra Wide Camera')]).deviceId, 'u');
});
