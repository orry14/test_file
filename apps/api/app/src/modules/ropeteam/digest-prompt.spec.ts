import { ReportLlmClient } from './report-llm.client.js';
import type { AppConfigService } from '../config/config.service.js';

/**
 * The digest headline IS the team story a manager reads first.
 *
 * It carried "$2,700" and "high spend" long after the no-cost rule was added,
 * because the prompt contained both instructions at once: GROUNDING_RULES said
 * NEVER NAME A COST, and the headline spec said a spend figure "belongs in that
 * last part if anywhere". The model obeyed the permission. A ban that sits
 * beside its own exception is not a ban.
 */
describe('buildDigestPrompt — money', () => {
  const cfg = { isStoryConfigured: () => false, storyApiKey: '' } as unknown as AppConfigService;
  const prompt = new ReportLlmClient(cfg).buildDigestPrompt({
    orgName: 'Acme',
    timeframe: 'This Week',
    evidence: 'items...',
  } as never);

  it('bans naming a cost', () => {
    expect(prompt).toContain('NEVER NAME A COST');
  });

  it('does not also license a spend figure in the headline', () => {
    expect(prompt).not.toMatch(/spend figure belongs/i);
    expect(prompt).toContain('NO MONEY, ANYWHERE');
  });

  it('does not ask the model to emit costUsd — it is shown no money to emit', () => {
    expect(prompt).not.toContain('"costUsd"');
  });

  it('defines churn by what is not landing, not by spend', () => {
    const churn = prompt.slice(prompt.indexOf('"churn"'), prompt.indexOf('Each need carries'));
    expect(churn).not.toMatch(/spend/i);
    expect(churn).toMatch(/NOT LANDING/);
  });
});
