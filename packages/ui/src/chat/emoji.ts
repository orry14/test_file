/**
 * Typed shortcuts, converted as you type — short and unambiguous on purpose
 * (":/" and ":P" are more often punctuation than a face).
 */
const EMOTICONS: [string, string][] = [
  [':)', '\u{1F642}'], [':-)', '\u{1F642}'], [':D', '\u{1F604}'], [':-D', '\u{1F604}'],
  [';)', '\u{1F609}'], [';-)', '\u{1F609}'], [':(', '\u{1F641}'], [':-(', '\u{1F641}'],
  [':o', '\u{1F62E}'], [':O', '\u{1F62E}'], [":'(", '\u{1F622}'], ['<3', '❤️'],
  [':+1:', '\u{1F44D}'], [':thumbsup:', '\u{1F44D}'], [':tada:', '\u{1F389}'], [':fire:', '\u{1F525}'],
];

/** Convert an emoticon once it stands alone — a URL like http://x :) is untouched. */
export function withEmoji(text: string): string {
  let out = text;
  for (const [from, to] of EMOTICONS) {
    out = out.split(` ${from}`).join(` ${to}`);
    if (out.startsWith(from)) out = to + out.slice(from.length);
  }
  return out;
}

/** For the composer — saying something, as opposed to tallying. */
export const COMPOSE_EMOJI = [
  '\u{1F642}', '\u{1F604}', '\u{1F609}', '\u{1F605}', '\u{1F641}', '\u{1F62E}', '\u{1F622}', '\u{1F914}',
  '\u{1F44D}', '\u{1F64F}', '\u{1F44F}', '\u{1F389}', '\u{1F525}', '\u{1F680}', '✅', '❌',
  '❤️', '\u{1F440}', '\u{1F4A1}', '⚠️', '\u{1F4CC}', '⏰', '☕', '\u{1F41B}',
];

/** The reaction set — a work team's actual vocabulary, any of them one tap. */
export const QUICK_EMOJI = ['\u{1F44D}', '\u{1F389}', '✅', '\u{1F440}', '\u{1F64F}', '\u{1F604}', '\u{1F680}', '❤️'];
