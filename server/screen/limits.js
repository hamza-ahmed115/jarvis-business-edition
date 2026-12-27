// Screen task limits and model choices (docs/screen-control-plan.md). Kept apart, with no imports, so
// the settings store (server/alerts.js) can use them without loading the whole screen agent.

export const MAX_STEPS = 40;                  // Claude calls in one task
export const MAX_MINUTES = 10;
export const MAX_DOLLARS = 1;                 // estimated cost of one task (server/prices.js)
export const CONFIRM_MS = 2 * 60 * 1000;      // an approval card with no answer for 2 minutes: cancelled
export const SCREEN_MODELS = ['claude-sonnet-5-5', 'claude-haiku-5-5'];
export const DEFAULT_SCREEN_MODEL = 'claude-sonnet-5-5';   // clicks more accurately than Haiku
