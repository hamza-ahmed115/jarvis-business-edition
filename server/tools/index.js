// Tool registry: where Jarvis's abilities plug in, one file per area.
//
//   memory.js    (Step 2)  remember, update, undo, forget, search past conversations   needsApproval: false
//   google.js    (Step 3a) read calendar events and free time; read and search email    needsApproval: false
//   actions.js   (Step 3b, 3c) propose adding, moving, removing an event, or an email    needsApproval: true
//                (they only put a card on screen; server/approvals.js runs it after the owner's yes),
//                and activity_today (reads Jarvis's own Activity record)                 needsApproval: false
//   reminders.js (Step 4a) set, list, change and cancel Jarvis's own local reminders  needsApproval: false
//                (after a change, `say` is Jarvis's own words for the time and text; the brain speaks them)
//   files.js     search the owner's added files, see a file's contents page, read a few parts   needsApproval: false
//                (not strict, and last: Claude allows 20 strict tools; limits per read and per reply)
//   mac.js       open a web page, file, folder or app on the Mac (server/mac-open.js)        needsApproval: false
//   screen.js    do a task on the owner's screen by clicking and typing (server/screen/)            needsApproval: false
//                (the screen task asks the owner on its own approval cards before anything that sends, buys, deletes...)
//   sites.js     send a team of agents to change one of the owner's websites; list the owner's websites;   needsApproval: false
//                check a site for problems (read only). The job asks the owner aloud "Keep these changes. Okay?"
//                before the real site changes.
//   agents.js    send an agent Jarvis makes up for a job too big for a quick answer       needsApproval: false
//                (runs in the background in its own folder, server/agents/; can't send, post or buy anything)
//                and agent_team: the saved agents and teams, changed when the owner asks; the security report.
//   own-word.js  no such change in a reply that has read other people's text: the owner is asked first
//   autopilot.js what waits for the owner, follow-ups (sent only by the usual card), jobs at set times   needsApproval: false
//   app.js       (last) Jarvis's own window: open a page, alert settings, draft a quote             needsApproval: false
//   business.js  (Business Edition) enquiries from the lead spotter; the business website check  needsApproval: false
//
// Each tool looks like:
//   { definition: { name, description, input_schema, strict: true },
//     needsApproval: boolean,         // true for anything outward-facing (AC-31)
//     lookup?: 'calendar' | 'email',  // a Google look-up: the window says "Checking your calendar"
//     run: (input, context) => { result, needsReply, events, say? } }   (may return a promise)
// The brain sends the definitions to Claude, in this fixed order (a changing list would undo
// the prompt cache). Anything with needsApproval returns an approval card to the browser
// instead of running, and only runs after the owner's yes (AC-32). Tools get the Google reader only:
// the writer exists only inside server/approvals.js (tested).

import { MEMORY_TOOLS } from './memory.js';
import { GOOGLE_TOOLS } from './google.js';
import { ACTION_TOOLS } from './actions.js';
import { REMINDER_TOOLS } from './reminders.js';
import { FILE_TOOLS } from './files.js';
import { MAC_TOOLS } from './mac.js';
import { SCREEN_TOOLS } from './screen.js';
import { SITE_TOOLS } from './sites.js';
import { AGENT_TOOLS, AGENT_TEAM_TOOLS } from './agents.js';
import { BUSINESS_TOOLS } from './business.js';
import { definitionFor } from '../windows.js';
import { AUTOPILOT_TOOLS } from './autopilot.js';
import { APP_TOOLS } from './app.js';

// Business Edition tools (read only) come last, so the cached start of the list is unchanged.
const TOOLS = [
  ...MEMORY_TOOLS, ...GOOGLE_TOOLS, ...ACTION_TOOLS, ...REMINDER_TOOLS,
  ...FILE_TOOLS, ...MAC_TOOLS, ...SCREEN_TOOLS, ...SITE_TOOLS, ...AGENT_TOOLS, ...BUSINESS_TOOLS,
  ...AGENT_TEAM_TOOLS, ...AUTOPILOT_TOOLS, ...APP_TOOLS,
];

export function toolDefinitions(platform = process.platform) {
  return TOOLS.map((t) => definitionFor(t.definition, platform));
}

export function findTool(name) {
  return TOOLS.find((t) => t.definition.name === name) || null;
}
