/** The Port: one stdio MCP server per wired Session, with one tool, send, through which it does everything on the bus. */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

export const INSTRUCTIONS =
	'This is the coordinator bus. Do everything on it with the send tool and a Message Type from the catalog. ' +
	'When a line starting BUS: says Messages are waiting, read them with type read.';
export const SEND =
	'Send a typed Message on the coordinator bus. The catalog in your instructions lists every Message Type with when to ' +
	"use it and its body; the reply is the bus's answer.";

/** The version of the Port's calls on the bus; the server answers every Port whose protocol it still knows. */
export const PROTOCOL = 1;
export const PROTOCOL_HEADER = 'X-Coordinator-Port';

export function build(busUrl: string, token: string): McpServer {
	const server = new McpServer({ name: 'bus', version: '1.0.0' }, { instructions: INSTRUCTIONS });
	server.registerTool(
		'send',
		{
			description: SEND,
			inputSchema: {
				type: z.string().describe('a Message Type from the catalog'),
				body: z.record(z.string(), z.any()).describe("the body, matching that type's schema")
			}
		},
		async ({ type, body }) => {
			let reply: Record<string, unknown>;
			try {
				const r = await fetch(new URL('/api/send', busUrl), {
					method: 'POST',
					headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, [PROTOCOL_HEADER]: String(PROTOCOL) },
					body: JSON.stringify({ type, body }),
					signal: AbortSignal.timeout(30_000)
				});
				reply = await r.json();
			} catch (e) {
				return { isError: true, content: [{ type: 'text', text: `the bus is unreachable: ${(e as Error).message}` }] };
			}
			if ('error' in reply) return { isError: true, content: [{ type: 'text', text: String(reply.error) }] };
			return { content: [{ type: 'text', text: JSON.stringify(reply) }] };
		}
	);
	return server;
}
