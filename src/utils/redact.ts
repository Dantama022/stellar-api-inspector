/** Removes credentials from text that is about to be shown to the user. */

const RULES: [RegExp, string][] = [
  // Stellar secret seeds
  [/\bS[A-Z2-7]{55}\b/g, '[redacted]'],
  // user:password@ in URLs
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[redacted]@'],
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]'],
  // key=value and key: value pairs, including URL query parameters
  [
    /\b((?:x-)?(?:api[-_]?key|access[-_]?token|auth[-_]?token|token|secret|password|passwd))(["']?\s*[=:]\s*["']?)[^\s"'&,;]+/gi,
    '$1$2[redacted]',
  ],
];

export function redactSensitive(text: string): string {
  return RULES.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), text);
}
