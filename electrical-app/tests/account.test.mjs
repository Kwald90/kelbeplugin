// Account page (js/modules/account.js needs a DOM, so this reads its source): the password sheet
// for an account with no password (Google/Microsoft only) offers the emailed set-password link
// instead of a "change password" form whose "current password" can never be right.
// Run: node --test electrical-app/tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../js/modules/account.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('Password: no password yet means the emailed link, not the change form', () => {
  const at = src.indexOf('const passwordSheet =');
  assert.ok(at > 0, 'the password sheet is built');
  const body = src.slice(at, src.indexOf('\n    };\n', at));
  const branchAt = body.indexOf('if (me.user?.hasPassword === false) {');
  assert.ok(branchAt > 0, '/me hasPassword decides which sheet shows');
  const branchEnd = body.indexOf('\n        return;\n', branchAt);
  assert.ok(branchEnd > branchAt, 'the set-password branch returns before the change form');
  const setBranch = body.slice(branchAt, branchEnd);
  assert.match(setBranch, /api\.post\('\/api\/v1\/auth\/password\/forgot', \{ email: me\.user\.email \}\)/);
  assert.doesNotMatch(setBranch, /curPw|current-password/, 'no "current password" field without a password');
  const changeBranch = body.slice(branchEnd);
  assert.match(changeBranch, /field\('Current password', curPw\), field\('New password', newPw\), field\('New password again', newPw2\)/);
  assert.match(src, /me\.user\?\.hasPassword === false \? 'Set a password' : 'Change password'/, 'the row names the right action');
});
