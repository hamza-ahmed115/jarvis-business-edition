// Website job limits (docs/website-agents-plan.md, "Stops and limits"). Kept apart, with no imports,
// so the settings store (server/alerts.js) can use them without loading the job runner.

export const SITE_DOLLARS = 3;                 // most one job may cost (Settings can change it)
export const SITE_MINUTES = 30;                // longest one job may run (Settings can change it)
export const SITE_MODEL = 'claude-sonnet-5-5'; // the lead (plans, splits the work, reviews) and the planning call
export const SITE_WORKER_MODEL = 'claude-haiku-5-5'; // the team members, unless the plan says why one needs SITE_MODEL
export const SITE_CHECK_MINUTES = 10;          // longest one "check my site" may run
export const SITE_CHECK_DOLLARS = 1;           // most one "check my site" may cost (Settings can change it)
export const SITE_CHECK_MODEL = 'claude-haiku-5-5'; // the check's page readers ("scouts") and its final short list
export const SITE_CONFIRM_MS = 2 * 60 * 1000;  // "Keep these changes. Okay?" with no answer for 2 minutes: thrown away
