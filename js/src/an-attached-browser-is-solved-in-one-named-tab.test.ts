import { test } from 'node:test';
import assert from 'node:assert/strict';

import { pickTab, shownUrl } from './attach';
import { parseAttachArgs } from './attach-cli';

const tab = (url: string) => ({ url: () => url });

test('the only open tab is the one solved', () => {
  const only = tab('https://example.com/login');
  assert.equal(pickTab([only]), only);
});

test('urlContains picks the one matching tab out of several', () => {
  const login = tab('https://example.com/login');
  assert.equal(pickTab([tab('https://news.example.org/'), login], 'example.com/login'), login);
});

test('several tabs and no urlContains is an error naming every tab, never a guess', () => {
  assert.throws(() => pickTab([tab('https://a.test/'), tab('https://b.test/')]),
    /2 tabs open; pass part of the URL of the one to solve.*https:\/\/a\.test\/, https:\/\/b\.test\//);
});

test('a urlContains that matches no tab says what is open', () => {
  assert.throws(() => pickTab([tab('https://a.test/')], 'checkout'), /No open tab's URL contains "checkout"\. Open tabs: https:\/\/a\.test\//);
});

test('a urlContains that matches two tabs asks for a longer one', () => {
  assert.throws(() => pickTab([tab('https://a.test/1'), tab('https://a.test/2')], 'a.test'), /2 tabs' URLs contain "a\.test"/);
});

test('a browser with no tabs says so, with or without urlContains', () => {
  assert.throws(() => pickTab([]), /^Error: The browser has no open tabs\.$/);
  assert.throws(() => pickTab([], 'login'), /^Error: The browser has no open tabs\.$/);
});

test('attach reads --cdp and --url-contains', () => {
  assert.deepEqual(parseAttachArgs(['--cdp', 'http://127.0.0.1:9222', '--url-contains', 'login']),
    { cdp: 'http://127.0.0.1:9222', urlContains: 'login' });
});

test('attach without --cdp is refused', () => {
  assert.throws(() => parseAttachArgs(['--url-contains', 'login']), /--cdp is required/);
});

test('attach refuses an option it does not know rather than ignoring it', () => {
  assert.throws(() => parseAttachArgs(['--cdp', 'http://127.0.0.1:9222', '--tab', '2']));
});

test("an error lists other tabs without their query or fragment, which can carry a person's tokens", () => {
  const tabs = [tab('https://user:pw@bank.example/account?session=SECRET#token=SECRET'), tab('about:blank'), tab('chrome://newtab/')];
  assert.throws(() => pickTab(tabs), (error: Error) => {
    assert.doesNotMatch(error.message, /SECRET|pw@/);
    assert.match(error.message, /Open tabs: https:\/\/bank\.example\/account, about:blank, chrome:\/\/newtab\/\.$/);
    return true;
  });
});

test('a tab whose URL is itself a document or a script shows only its scheme', () => {
  assert.equal(shownUrl('data:text/html,<p>SECRET</p>'), 'data:[hidden]');
  assert.equal(shownUrl(' \0DATA:text/html,SECRET'), 'data:[hidden]');
  assert.equal(shownUrl('javascript:SECRET'), 'javascript:[hidden]');
  assert.equal(shownUrl('blob:https://a.test/SECRET'), 'blob:[hidden]');
});

test('a URL that does not parse is shown without its credentials too', () => {
  assert.equal(shownUrl('https://user:pw@host:bad/path?token=SECRET'), 'https://host:bad/path');
});

test('a tab is still matched against its whole URL, query included', () => {
  const checkout = tab('https://shop.example/cart?step=checkout');
  assert.equal(pickTab([tab('https://shop.example/cart?step=basket'), checkout], 'step=checkout'), checkout);
});
