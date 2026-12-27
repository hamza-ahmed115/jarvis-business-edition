// Limits for the agents Jarvis makes up itself (docs/own-agents-plan.md, "Caps"). Kept apart, with no
// imports, so the settings store (server/alerts.js) can use them without loading the job runner.

export const AGENT_DOLLARS = 0.5;                  // most one job may cost (Settings can change it)
export const AGENT_MINUTES = 10;                   // longest one job may run (Settings can change it)
export const AGENT_SEARCHES = 20;                  // most web searches in one job (Settings can change it)
export const AGENT_WORKER_MODEL = 'claude-haiku-5-5';  // a one-piece job's agent, and every team member
export const AGENT_LEAD_MODEL = 'claude-sonnet-5-5';   // the lead, only when the job has parts
export const MAX_PARTS = 3;                        // at most 3 team members (plus the lead), one at a time
// At this share of the money or time limit, or at the search limit, the agents are told to stop working
// and give their answer with what they have; at the full limit the job is stopped.
export const WRAP_UP_AT = 0.8;
