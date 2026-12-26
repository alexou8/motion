/**
 * Where the D2L adapter reads pages. The only list of its kind: page access,
 * destinations and the names shown to students all come from it.
 *
 * The public web demo builds with a module of its own in place of this one,
 * so its made-up host needs no switch, flag or edit here. The extension build
 * has no such replacement and its package check rejects the demo's host.
 */
export const HOST_PATTERNS: readonly RegExp[] = [
  /(^|\.)brightspace\.com$/i,
  /(^|\.)desire2learn\.com$/i,
  /^mylearningspace\.wlu\.ca$/i,
];
