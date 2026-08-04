const patterns = [
  /(?:api[_-]?key|secret|token|password)\s*[:=]\s*["']?[^\s"']{12,}/i,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /AKIA[0-9A-Z]{16}/,
];

export function findSecret(text: string): string | undefined {
  return patterns.map((pattern) => pattern.exec(text)?.[0]).find(Boolean);
}
