import { StoryLlmClient } from './story-llm.client.js';
import type { AppConfigService } from '../config/config.service.js';

/**
 * The prompt IS the feature here — it is the sole definition of the story's
 * shape, and the desktop CLI path feeds the model this exact string, so a
 * regression here changes what every manager reads on both surfaces.
 */
describe('StoryLlmClient.buildPrompt', () => {
  const cfg = { isStoryConfigured: () => false, storyApiKey: '' } as unknown as AppConfigService;
  const client = new StoryLlmClient(cfg);
  const prompt = client.buildPrompt({
    personName: 'Dee',
    timeframe: 'This Week',
    evidence: 'sessions...',
  });

  it('asks for the full paragraph arc, in order', () => {
    const order = ['PARAGRAPH 1', 'PARAGRAPH 2', 'PARAGRAPH 3', 'PARAGRAPH 4', 'PARAGRAPH 5'].map(
      (p) => prompt.indexOf(p),
    );
    expect(order.every((i) => i > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('never asks for a SHORT story — that one word out-argued the length rule', () => {
    expect(prompt).not.toMatch(/writing a short progress STORY/i);
  });

  it('states length as a consequence, never as a target to pad toward', () => {
    expect(prompt).toContain('LENGTH IS A CONSEQUENCE');
    expect(prompt).toMatch(/thin one must be SHORTER/i);
  });

  it('bans source file names — a manager cannot act on avatar-bridge.ts', () => {
    expect(prompt).toContain('NEVER LIST SOURCE FILE NAMES');
  });

  it('keeps the throughline paragraph synthesis-only, so length cannot invent facts', () => {
    const para3 = prompt.slice(prompt.indexOf('PARAGRAPH 3'), prompt.indexOf('PARAGRAPH 4'));
    expect(para3).toContain('introduce NO new project, claim or fact');
  });

  it('still omits the absence of blockers rather than reporting it', () => {
    expect(prompt).toMatch(/OMIT\s+THIS PARAGRAPH ENTIRELY if the inputs show no blockers/);
    expect(prompt).toContain('never write "no blockers"');
  });

  it('still refuses to treat activity volume as achievement', () => {
    expect(prompt).toMatch(/Do NOT cite raw activity counts/);
  });
});
