// The owner's spoken or typed answer to a screen task's question ("I'm about to … Okay?"),
// classified in code, never by Claude (docs/browser-control-plan.md, "answer by voice, no card").
// The whole reply must be a short, clear yes or a clear no; anything else, or a mix, is unclear.
// A whitelist (BUG-75): every word must be a known yes-word, no-word or filler. Any other word,
// any letter outside a to z (another alphabet, a look-alike letter), any emoji, symbol or digit
// makes the reply unclear, so a "no" can never vanish from it.
// Pure: the server decides with it (server/screen/answer.js); the window uses it to tell its own
// voice's "Okay?" coming back from a real answer (public/js/conversation.js).

// Words that carry no answer: hesitation, politeness and the owner's assistant's name.
const FILLER = new Set(['um', 'umm', 'uh', 'uhh', 'er', 'erm', 'hmm', 'mm', 'ah', 'oh', 'please', 'jarvis', 'hey', 'thanks', 'thank', 'you', 'that', 'thats']);

const YES = ['okay', 'ok', 'o k', 'okey', 'yes', 'yeah', 'yep', 'yup', 'sure', 'go ahead', 'do it', 'continue', 'approve', 'approved',
  'carry on', 'fine', 'alright', 'all right', 'go on'];
const NO = ['no', 'nope', 'nah', 'stop', 'cancel', 'dont', 'do not', 'wait', 'never mind', 'nevermind', 'hold on'];

// Longest phrases first, so "go ahead" is taken whole before anything shorter.
const PHRASES = [...YES.map((p) => [p.split(' '), 'approve']), ...NO.map((p) => [p.split(' '), 'cancel'])]
  .sort((a, b) => b[0].length - a[0].length);
const MAX_WORDS = 8;

/** Lowercase tokens: apostrophes dropped (don't -> dont), split on punctuation and spaces only. */
function tokens(text) {
  return String(text || '').toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[\p{P}\s]+/gu, ' ')         // punctuation separates words; emoji and symbols stay (they are \p{S})
    .trim().split(' ').filter(Boolean);
}

/** Lowercase a-z words without punctuation or filler ("Um, OK, Jarvis!" -> ['ok']); other tokens dropped. */
export function answerWords(text) {
  return tokens(text).filter((w) => /^[a-z]+$/.test(w) && !FILLER.has(w));
}

/** 'approve' | 'cancel' | 'unclear' */
export function classifyAnswer(text) {
  const all = tokens(text);
  if (all.some((w) => !/^[a-z]+$/.test(w))) return 'unclear';   // emoji, symbol, digit or another alphabet
  const words = all.filter((w) => !FILLER.has(w));
  if (!words.length || words.length > MAX_WORDS) return 'unclear';
  const kinds = new Set();
  for (let i = 0; i < words.length;) {
    const hit = PHRASES.find(([p]) => p.every((w, k) => words[i + k] === w));
    if (!hit) return 'unclear';        // a word that is neither yes nor no ("but", "the", "later")
    kinds.add(hit[1]);
    i += hit[0].length;
  }
  return kinds.size === 1 ? [...kinds][0] : 'unclear';   // "okay wait" is a mix: unclear
}
