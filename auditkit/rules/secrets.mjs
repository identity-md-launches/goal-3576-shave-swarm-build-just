// Secrets rule pack: bounded, name- and shape-based heuristics, not a complete secret
// detector. Rules fire on well-known variable names (password, api key, access token,
// private/signing key), PEM private-key headers and URLs with user:password authority.
// Other names, unquoted or typed assignments, other key formats (for example PGP armor)
// and provider-specific tokens are not covered; see secrets-REVIEW-04.md.
// Findings carry the matched source line as an excerpt, so scan output can itself
// contain secret material and must be handled as sensitive.

const nameStart = String.raw`(?<![\w$])["']?`;
const nameEnd = String.raw`["']?\s*(?:=(?!=|>)|:)\s*`;

const namePrefix = String.raw`(?:[\w$]+?[_-]?)?`;
const hexKeyName = String.raw`(?:${namePrefix}(?:private|signing|secret|wallet|deployer)[_-]?key|key)`;
const hexKey = String.raw`(?:0x)?[a-f0-9]{64}`;

// Match a nonempty quoted scalar, including escaped characters within the quotes.
const quotedLiteral = /(?:"(?:[^"\\\r\n]|\\.)+"|'(?:[^'\\\r\n]|\\.)+')/;
const literalAssignment = (name) =>
  new RegExp(nameStart + name + nameEnd + quotedLiteral.source + String.raw`(?!\s*[+.(\[])`, 'i');

export default [
  {
    id: 'secrets/hex-private-key',
    title: 'Possible 64-digit hexadecimal private key',
    severity: 'high',
    languages: ['*'],
    pattern: new RegExp(
      nameStart + hexKeyName + nameEnd +
      String.raw`(?:"${hexKey}"|'${hexKey}'|${hexKey}(?![\w$]))`,
      'i',
    ),
    advice: 'Verify whether this value is a private key. If exposed, replace it and load its replacement from a secret store.',
  },
  {
    id: 'secrets/pem-private-key',
    title: 'PEM private-key header',
    severity: 'high',
    languages: ['*'],
    pattern: /-----BEGIN (?:(?:RSA|DSA|EC|OPENSSH|ENCRYPTED) )?PRIVATE KEY-----/,
    advice: 'Check whether private key material is committed. If exposed, replace the key and store its replacement securely.',
  },
  {
    id: 'secrets/hardcoded-password',
    title: 'Hardcoded password literal',
    severity: 'high',
    languages: ['*'],
    pattern: literalAssignment(String.raw`${namePrefix}(?:password|passwd|passphrase|pwd)`),
    advice: 'Read the password from a secret store and rotate it if it was exposed.',
  },
  {
    id: 'secrets/hardcoded-api-key',
    title: 'Hardcoded API key literal',
    severity: 'high',
    languages: ['*'],
    pattern: literalAssignment(String.raw`${namePrefix}api[_-]?key`),
    advice: 'Read the API key from a secret store and revoke it if it was exposed.',
  },
  {
    id: 'secrets/url-credentials',
    title: 'URL contains username and password',
    severity: 'high',
    languages: ['*'],
    pattern: /(?<![\w+.-])[a-z][a-z0-9+.-]*:\/\/[^\s:/@?#"'<>]+:[^\s/@?#"'<>]+@(?:\[[\da-f:.]+\]|[a-z0-9][a-z0-9.-]*)(?=[:/?#\s"'<>),;\]}`]|$)/i,
    advice: 'Supply credentials separately from the URL and rotate the password if it was exposed.',
  },
  {
    id: 'secrets/hardcoded-access-token',
    title: 'Hardcoded access token literal',
    severity: 'high',
    languages: ['*'],
    pattern: literalAssignment(String.raw`${namePrefix}(?:access|auth|bearer|refresh)[_-]?token`),
    advice: 'Read the token from a secret store and revoke it if it was exposed.',
  },
];
