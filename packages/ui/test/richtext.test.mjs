import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as h } from 'react';
import { renderInline, stripInline } from '../dist/chat/richtext.js';

const mention = (name, userId, key) => h('a', { key, 'data-id': userId }, '@' + name);
const html = (text, opts) => renderToStaticMarkup(h('span', null, ...renderInline(text, 't', opts)));

test('a plain mention becomes the mention node', () => {
  assert.equal(html('hi @[Ada](u1)!', { mention }), '<span>hi <a data-id="u1">@Ada</a>!</span>');
});

test('a mention wrapped in bold keeps the emphasis and the mention', () => {
  assert.equal(html('**@[Ada](u1)**', { mention }), '<span><strong class="font-semibold text-text-primary"><a data-id="u1">@Ada</a></strong></span>');
});

test('a mention wrapped in italic keeps the emphasis', () => {
  assert.equal(html('*@[Bob](u2)*', { mention }), '<span><em class="italic"><a data-id="u2">@Bob</a></em></span>');
});

test('without a mention renderer a mention degrades to @name text, never the raw token', () => {
  const out = html('yo @[Cy](u9) done');
  assert.equal(out, '<span>yo @Cy done</span>');
  assert.ok(!out.includes('@['));
});

test('a name holding underscores is not chewed up by the italic rule', () => {
  assert.equal(html('@[a_b_c](u1)', { mention }), '<span><a data-id="u1">@a_b_c</a></span>');
});

test('emphasis and code still render around a mention', () => {
  assert.equal(
    html('**bold** @[Ada](u1) `code`', { mention }),
    '<span><strong class="font-semibold text-text-primary">bold</strong> <a data-id="u1">@Ada</a> <code class="rounded bg-white/10 px-1 font-mono text-[0.85em]">code</code></span>',
  );
});

test('stripInline collapses the mention token to @name', () => {
  assert.equal(stripInline('hey @[Ada Lovelace](u_1) look'), 'hey @Ada Lovelace look');
});

test('stripInline drops markdown markers and the mention token together', () => {
  assert.equal(stripInline('**x** @[Ada](u1) `c` ~~y~~ _z_'), 'x @Ada c y z');
});

test('stripInline on empty input is the empty string', () => {
  assert.equal(stripInline(null), '');
  assert.equal(stripInline(undefined), '');
});
