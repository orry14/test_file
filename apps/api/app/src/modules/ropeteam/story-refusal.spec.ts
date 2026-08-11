import { looksLikeRefusal } from './story.service.js';

/** The exact text a manager was shown, plus the shapes near it. */
describe('progress story — a refusal is never a story', () => {
  it('catches what actually reached the UI', () => {
    expect(
      looksLikeRefusal(
        "I can't write this story from the inputs provided without inventing " +
          'accomplishments, which the instructions prohibit. If you can supply the ' +
          'sessions or check-ins that actually fall within 2026-08-02 to 2026-08-04, ' +
          "I'll produce the progress story.",
      ),
    ).toBe(true);
    expect(
      looksLikeRefusal('With no check-ins, there is no in-period activity to report on.'),
    ).toBe(true);
    expect(looksLikeRefusal('I cannot generate a summary from this.')).toBe(true);
    expect(looksLikeRefusal('I am unable to write the story.')).toBe(true);
  });

  it('leaves a real story alone, including one describing difficulty', () => {
    expect(
      looksLikeRefusal(
        'A hard week on the ingest path. Two attempts to write the batch importer ' +
          'were abandoned before a third landed, and the team could not reproduce ' +
          'the staging failure until Thursday.',
      ),
    ).toBe(false);
    expect(looksLikeRefusal('Shipped the invite flow and unblocked Sam on deploys.')).toBe(false);
    expect(looksLikeRefusal('')).toBe(false);
  });
});
