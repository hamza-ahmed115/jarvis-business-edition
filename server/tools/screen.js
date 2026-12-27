// Screen tasks (docs/browser-control-plan.md): Jarvis clicks and types in its own Chrome window to do
// a task on websites for the owner. The chat Claude only hands the task over; the screen task runs its own loop
// (server/screen/agent.js) with its own limits, stops, guards and spoken questions. Not strict (Claude
// allows 20 strict tools), and last in the list so the cached start of the list stays the same.
// Jarvis says the result itself, so the chat Claude isn't asked again afterwards.

export const doOnScreenTool = {
  definition: {
    name: 'do_on_screen',
    description: 'Do a task on websites by clicking and typing in Jarvis\'s own Chrome window, e.g. "in Notion, make a page called Q1 ideas" '
      + 'or "find last month\'s invoice in Gmail and forward it to Ali". Websites only (not Mac apps), with the sign-ins the owner made in that window. '
      + 'To just open something use open_on_mac. Describe the whole task in their words, with any details they gave. Jarvis asks the owner before anything that '
      + 'sends, buys, deletes or signs in, and says the result itself.',
    strict: false,
    input_schema: {
      type: 'object',
      properties: { task: { type: 'string', description: 'The whole task, in plain words, with the details the owner gave.' } },
      required: ['task'],
      additionalProperties: false,
    },
  },
  needsApproval: false,
  async run(input, ctx) {
    const task = String(input.task || '').trim().slice(0, 1000);
    if (!ctx.screen) return { result: 'Screen control isn\'t available here. Tell the owner briefly.', needsReply: true, events: [] };
    if (!task) return { result: 'Say what to do on the screen.', needsReply: true, events: [] };
    const out = await ctx.screen.run(task, { emit: ctx.emit, say: ctx.say, signal: ctx.signal });
    return { result: `The screen task ended (${out.outcome}). Jarvis said: "${out.line}" Add nothing.`, say: out.line, needsReply: false, events: [] };
  },
};

export const SCREEN_TOOLS = [doOnScreenTool];
