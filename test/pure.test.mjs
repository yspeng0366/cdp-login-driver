import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pickButton, pickInput, normalizeCode, isMarkerPresent,
  redactForLog, stageTimeoutMs, attemptsLeft, parseConfig,
} from '../src/pure.mjs';

test('pickButton matches first visible enabled button, case-insensitive', () => {
  const els = [
    { text: 'Cancel', disabled: false, visible: true },
    { text: 'Use phone or email', disabled: true, visible: true },
    { text: 'USE PHONE OR EMAIL', disabled: false, visible: true },
  ];
  assert.equal(pickButton(els, ['use phone or email']), 2);
  assert.equal(pickButton(els, ['continue']), -1);
  assert.equal(pickButton([{ text: 'Next', disabled: false, visible: false }], ['next']), -1);
});

test('pickInput skips hidden, checkbox and radio inputs', () => {
  const inputs = [
    { type: 'hidden', visible: true },
    { type: 'checkbox', visible: true },
    { type: 'radio', visible: true },
    { type: 'text', visible: false },
    { type: 'email', visible: true },
  ];
  assert.equal(pickInput(inputs), 4);
  assert.equal(pickInput([{ type: 'hidden', visible: true }]), -1);
});

test('normalizeCode strips spaces and dashes', () => {
  assert.equal(normalizeCode(' 123-456 '), '123456');
  assert.equal(normalizeCode(''), '');
  assert.equal(normalizeCode('  '), '');
});

test('isMarkerPresent is case-insensitive', () => {
  assert.equal(isMarkerPresent('Enter Your Code below', 'enter your code'), true);
  assert.equal(isMarkerPresent('Welcome back', 'enter your code'), false);
});

test('redactForLog scrubs codes and emails, keeps the rest', () => {
  const line = 'user user@example.com typed 123456 then failed';
  assert.equal(redactForLog(line), 'user [redacted] typed [redacted] then failed');
  assert.equal(redactForLog('GATE1 OK'), 'GATE1 OK');
});

test('stageTimeoutMs converts minutes', () => {
  assert.equal(stageTimeoutMs({ timeout_minutes: 15 }), 900000);
  assert.equal(stageTimeoutMs({}), 600000);
});

test('attemptsLeft is 0-based', () => {
  assert.equal(attemptsLeft(0, 3), true);
  assert.equal(attemptsLeft(2, 3), true);
  assert.equal(attemptsLeft(3, 3), false);
});

test('parseConfig reads the example shape', () => {
  const text = `
login_url: https://example.com/login
cdp_http: http://127.0.0.1:9222
identifier: user@example.com
keepalive_seconds: 120
button_texts:
  - use phone or email
stages:
  - wait_for: enter your code
    code_file: /tmp/example-code-1.txt
    timeout_minutes: 15
    submit_texts:
      - next
      - continue
  - wait_for: authenticator
    code_file: /tmp/example-code-2.txt
    timeout_minutes: 10
    submit_texts:
      - confirm
`;
  const cfg = parseConfig(text);
  assert.equal(cfg.login_url, 'https://example.com/login');
  assert.equal(cfg.keepalive_seconds, 120);
  assert.deepEqual(cfg.button_texts, ['use phone or email']);
  assert.equal(cfg.stages.length, 2);
  assert.equal(cfg.stages[0].wait_for, 'enter your code');
  assert.equal(cfg.stages[0].timeout_minutes, 15);
  assert.deepEqual(cfg.stages[0].submit_texts, ['next', 'continue']);
  assert.equal(cfg.stages[1].code_file, '/tmp/example-code-2.txt');
});

test('parseConfig rejects a malformed line instead of guessing', () => {
  assert.throws(() => parseConfig('not a config line'), /bad config line/);
});
