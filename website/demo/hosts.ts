/**
 * Stands in for src/core/adapters/d2lHosts.ts in the demo build: the real hosts
 * and the synthetic one. The host is written out here, not imported, so the
 * built adapter itself carries the marker the extension's package gate rejects.
 */
import { HOST_PATTERNS as REAL_HOSTS } from '@/core/adapters/d2lHosts';

export const HOST_PATTERNS: readonly RegExp[] = [/^lms\.motion-demo\.example$/i, ...REAL_HOSTS];
