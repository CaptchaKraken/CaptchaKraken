// MTCaptcha says "Verified Successfully" inside its frame and fills a hidden field on the host page. With neither read,
// two right answers out of two were typed again until the solve failed.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CaptchaKrakenSolver } from './solver';
import { fakeDom } from './fake-dom.test';

const solved = (value: string) =>
  (new CaptchaKrakenSolver({}) as any).isCaptchaSolved(fakeDom([{ matches: ['[name="mtcaptcha-verifiedtoken"]'], visible: false, value }]));

test('the filled token field is a solve, an empty one is not', async () => {
  assert.equal(await solved('v1(token)'), true);
  assert.equal(await solved(''), false);
});
