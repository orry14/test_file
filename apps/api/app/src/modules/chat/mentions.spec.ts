import { describe, expect, it } from '@jest/globals';
import { mentionedIds, renderMentions, splitMentions } from './mentions.js';

describe('@mentions carry an id, not a name', () => {
  it('extracts the ids a message mentions', () => {
    expect(mentionedIds('hey @[Ada](u-1) and @[Bo](u-2), look')).toEqual(['u-1', 'u-2']);
  });

  it('dedupes someone mentioned twice', () => {
    expect(mentionedIds('@[Ada](u-1) ... @[Ada](u-1)')).toEqual(['u-1']);
  });

  it('survives two people sharing a name', () => {
    // The reason the id is stored rather than the name: "@Arun" alone cannot
    // say WHICH Arun, and a rename would silently retarget old messages.
    expect(mentionedIds('@[Arun](u-1) and @[Arun](u-9)')).toEqual(['u-1', 'u-9']);
  });

  it('renders as a person reads it', () => {
    expect(renderMentions('hi @[Ada Lovelace](u-1)!')).toBe('hi @Ada Lovelace!');
  });

  it('splits into runs a client can style', () => {
    expect(splitMentions('hi @[Ada](u-1) ok')).toEqual([
      { kind: 'text', text: 'hi ' },
      { kind: 'mention', text: '@Ada', userId: 'u-1' },
      { kind: 'text', text: ' ok' },
    ]);
  });

  it('leaves ordinary text and bare @ alone', () => {
    expect(mentionedIds('email me@example.com or @nobody')).toEqual([]);
    expect(splitMentions('plain')).toEqual([{ kind: 'text', text: 'plain' }]);
  });
});
