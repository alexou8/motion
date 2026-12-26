/**
 * The zod every build and test uses. The Vite and Vitest configs resolve the
 * bare `zod` import here.
 *
 * Zod 4 probes `new Function` to compile validators. The extension's content
 * security policy refuses that, so each page would report a blocked eval. The
 * setting has to come before the first schema is made, which holds only if
 * schemas import zod through this module.
 */
import { config } from 'zod/v4';

config({ jitless: true });

export * from 'zod/v4';
