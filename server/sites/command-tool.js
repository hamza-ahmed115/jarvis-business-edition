// Windows only: how agents run their few allowed commands there. On a Mac they use the Agent SDK's Bash tool, guarded by
// Jarvis; on Windows that tool needs a shell (Git Bash or PowerShell), so it is taken away altogether and agents get one
// tool of Jarvis's own instead. It lives in this process: each call is judged by the same rules as a Mac's Bash call and
// then run by Jarvis in the locked-down space (win-sandbox.js), without a shell.

export const COMMAND_TOOL = 'mcp__jarvis__run_command';

/** A list of tool names with Bash swapped for Jarvis's own command tool (`agents`) or left out (`tools`). */
export const withCommandTool = (names) => names.map((n) => (n === 'Bash' ? COMMAND_TOOL : n));
export const withoutShells = (names) => names.filter((n) => n !== 'Bash');
/** What to switch off: the shells, instead of "every tool of a connected server" (Jarvis's own is the only one there). */
export const shellsOff = (names) => [...new Set([...names.filter((n) => n !== 'mcp__*'), 'Bash', 'PowerShell'])];

/**
 * The server holding that one tool, for the SDK's `mcpServers`.
 * @param allowed  the commands, in words, for the tool's description
 * @param execute  (command) => { output, code }: judges it, then runs it. Never throws.
 */
export async function commandServer({ allowed, execute }) {
  const [{ createSdkMcpServer, tool }, { z }] = await Promise.all([import('@anthropic-ai/claude-agent-sdk'), import('zod')]);
  return createSdkMcpServer({
    name: 'jarvis', version: '1.0.0', alwaysLoad: true,
    tools: [tool('run_command', `Run one command in your work folder, and get its output. Allowed: ${allowed}. Paths use "/".`, { command: z.string() }, async ({ command }) => {
      const r = await execute(String(command));
      return { content: [{ type: 'text', text: r.output || (r.code === 0 ? '(no output)' : `(no output, exit code ${r.code})`) }], ...(r.code === 0 ? {} : { isError: true }) };
    })],
  });
}
