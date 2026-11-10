/** Loaded before a Landing Script, so `import { bus } from '@celsoft/coordinator/client'` finds the Bus Client wherever the
 * script lives. */
import { register } from 'node:module';

register('./hooks.mjs', import.meta.url);
