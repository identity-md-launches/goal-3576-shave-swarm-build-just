const languages = ['javascript', 'typescript'];

// Recognize at most two balanced delimiter levels within the payload or an
// options property. Each token starts with a distinct character class.
const quoted = /(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|`(?:\\.|[^`\\\r\n])*`)/.source;
const flat = /[^()[\]{}"'`\r\n]/.source;
const topLevel = /[^,()[\]{}"'`\r\n]/.source;

function grouped(content) {
  return String.raw`\(${content}\)|\[${content}\]|\{${content}\}`;
}

const inner = `(?:${quoted}|${flat})*`;
const nested = `(?:${quoted}|${grouped(inner)}|${flat})*`;
const topLevelTokens = `(?:${quoted}|${grouped(nested)}|${topLevel})*`;

// Only inspect the second argument for a target origin.
const postMessageWildcard = /,\s*(?:["'`]\*["'`]\s*(?=[,)])|\{\s*["']?targetOrigin["']?\s*:\s*["'`]\*["'`])/;
const wildcardCorsHeader = /["'\x60]access-control-allow-origin["'\x60]\s*[:,]\s*["'\x60]\*["'\x60]/;
const wildcardCorsOptions = String.raw`\bcors\s*\(\s*\{(?:${topLevelTokens},)*\s*(?:origin|"origin"|'origin'|\x60origin\x60)\s*:\s*["'\x60]\*["'\x60]`;

export default [
  {
    id: 'web/eval',
    title: 'Dynamic code evaluation with eval',
    severity: 'high',
    languages,
    pattern: /(?<![\w$.])(?:(?:globalThis|window|global)\s*\.\s*)?eval\s*\(/,
    advice: 'Replace eval with a parser or an explicit dispatch table.',
  },
  {
    id: 'web/new-function',
    title: 'Dynamic code evaluation with new Function',
    severity: 'high',
    languages,
    pattern: /(?<![\w$.])new\s+(?:(?:globalThis|window|global)\s*\.\s*)?Function\s*\(/,
    advice: 'Use a declared function or an explicit dispatch table.',
  },
  {
    id: 'web/dynamic-shell-command',
    title: 'Shell command constructed with interpolation or concatenation',
    severity: 'high',
    languages,
    // Line patterns cannot resolve import aliases.
    pattern: /(?<![\w$])(?<!\.\s*)(?:(?:child_process|cp)\s*\.\s*)?exec(?:Sync)?\s*\(\s*(?:`[^`]*\$\{|(?:"[^"\r\n]*"|'[^'\r\n]*'|`[^`]*`|[\w$.]+)\s*\+)/,
    advice: 'Use execFile or spawn with shell mode disabled and pass validated values as separate arguments.',
  },
  {
    id: 'web/inner-html',
    title: 'HTML assigned to innerHTML',
    severity: 'medium',
    languages,
    pattern: /(?:\.\s*innerHTML\b|\[\s*["']innerHTML["']\s*\])\s*\+?=(?!=|>)/,
    advice: 'Use textContent for text or sanitize untrusted markup before assigning it.',
  },
  {
    id: 'web/dangerously-set-inner-html',
    title: 'React dangerouslySetInnerHTML used',
    severity: 'medium',
    languages,
    pattern: /(?<![\w$])(?:dangerouslySetInnerHTML\s*=\s*\{|["']?dangerouslySetInnerHTML["']?\s*:)/,
    advice: 'Render React children directly or sanitize untrusted markup before passing it to React.',
  },
  {
    id: 'web/math-random-identifier',
    title: 'Math.random used to derive an ID, key, or nonce',
    severity: 'medium',
    languages,
    pattern: /(?<![\w$])(?:[\w$]*(?:Id|ID|Key|Nonce)|[\w$]*_(?:id|key|nonce)|id|key|nonce)["']?\s*(?::|=(?!=|>))[^,;\r\n]*?\bMath\s*\.\s*random\s*\(/,
    advice: 'Use crypto.randomUUID for random IDs or cryptographically secure random bytes for keys and nonces.',
  },
  {
    id: 'web/tls-reject-unauthorized',
    title: 'TLS certificate verification disabled in options',
    severity: 'high',
    languages,
    pattern: /(?<![\w$])["']?rejectUnauthorized["']?\s*(?::|=(?!=|>))\s*false\b/,
    advice: 'Keep certificate verification enabled and configure the trusted CA for private endpoints.',
  },
  {
    id: 'web/tls-env-disabled',
    title: 'TLS certificate verification disabled process-wide',
    severity: 'high',
    languages,
    pattern: /\bprocess\s*\.\s*env\s*(?:\.\s*NODE_TLS_REJECT_UNAUTHORIZED\b|\[\s*["']NODE_TLS_REJECT_UNAUTHORIZED["']\s*\])\s*=\s*(?:["'`]0["'`]|0\b(?![.\w]))/,
    advice: 'Remove the override and configure a trusted CA for the connection.',
  },
  {
    id: 'web/plain-http',
    title: 'Plain HTTP endpoint in a string literal',
    severity: 'medium',
    languages,
    pattern: /["'`]http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/?#"'\x60\s]|$))[^\s"'\x60/]+/i,
    advice: 'Use HTTPS for endpoints that send or receive data over the network.',
  },
  {
    id: 'web/wildcard-post-message',
    title: 'Wildcard postMessage target origin',
    severity: 'medium',
    languages,
    pattern: new RegExp(
      /(?<![\w$])postMessage\s*\(/.source + topLevelTokens + postMessageWildcard.source,
    ),
    advice: 'Pass the intended recipient origin explicitly.',
  },
  {
    id: 'web/wildcard-cors',
    title: 'Wildcard CORS origin',
    severity: 'medium',
    languages,
    pattern: new RegExp(wildcardCorsHeader.source + '|' + wildcardCorsOptions, 'i'),
    advice: 'Review whether the response should be public and use an explicit origin allowlist for restricted resources.',
  },
  {
    id: 'web/max-uint-approval',
    title: 'Maximum uint256 token approval',
    severity: 'medium',
    languages,
    pattern: /(?:\.\s*approve\s*\(\s*[^,;]+,|\bfunctionName\s*:\s*["']approve["']\s*,\s*args\s*:\s*\[\s*[^,;]+,)\s*(?:(?:[\w$]+\s*\.\s*)*[Mm]axUint256|0[xX][fF]{64}n?|115792089237316195423570985008687907853269984665640564039457584007913129639935n?|2n\s*\*\*\s*256n\s*-\s*1n)\s*(?=[,)\]])/,
    advice: 'Approve only the amount needed for the operation and review any intentionally unlimited allowance.',
  },
  {
    id: 'web/outer-html',
    title: 'HTML assigned to outerHTML',
    severity: 'medium',
    languages,
    pattern: /(?:\.\s*outerHTML\b|\[\s*["']outerHTML["']\s*\])\s*\+?=(?!=|>)/,
    advice: 'Replace the node with DOM APIs or sanitize untrusted markup before assigning it.',
  },
  {
    id: 'web/insert-adjacent-html',
    title: 'HTML inserted with insertAdjacentHTML',
    severity: 'medium',
    languages,
    pattern: /\.\s*insertAdjacentHTML\s*\(/,
    advice: 'Insert text or DOM nodes directly, or sanitize untrusted markup before inserting it.',
  },
];
