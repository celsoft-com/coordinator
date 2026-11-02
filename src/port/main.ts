import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { build } from './port';

await build(process.env.COORD_BUS!, process.env.COORD_TOKEN!).connect(new StdioServerTransport());
