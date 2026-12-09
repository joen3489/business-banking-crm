import assert from 'node:assert/strict';
import { test } from 'node:test';
import { html } from '../src/http/html.ts';

test('interpolations are escaped', () => {
  const payload = `<script>alert("x")</script> & 'q'`;
  const out = html`<p>${payload}</p>`.toString();
  assert.equal(out, '<p>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;q&#39;</p>');
});

test('attribute breakout is escaped', () => {
  const out = html`<input value="${'" onfocus="alert(1)'}" />`.toString();
  assert.ok(!out.includes('" onfocus'));
});

test('nested html passes through and arrays are joined', () => {
  const inner = html`<b>${'<i>'}</b>`;
  const out = html`${inner}${['<a>', html`<u>x</u>`]}`.toString();
  assert.equal(out, '<b>&lt;i&gt;</b>&lt;a&gt;<u>x</u>');
});

test('null, undefined and false render as nothing', () => {
  assert.equal(html`a${null}${undefined}${false}b`.toString(), 'ab');
});
