// auditkit Solidity rule pack.
// Default export: an array of {id, title, severity, languages, pattern, advice}.
// Each pattern is tried against one line at a time. Every pattern starts with a
// guard that skips lines that are only a comment (// ..., /* ..., * ...), so a
// rule name in documentation is not reported.

const CODE = String.raw`^(?!\s*(?:\/\/|\/\*|\*))`;
const code = (body, flags = '') => new RegExp(CODE + body, flags);
const LANGS = ['solidity'];

const rules = [
  {
    id: 'solidity/tx-origin-auth',
    title: 'tx.origin used in an authorization check',
    severity: 'high',
    languages: LANGS,
    pattern: code(String.raw`.*(?:\b(?:require|assert|if)\s*\(.*\btx\.origin\b|\btx\.origin\s*[!=]=|[!=]=\s*tx\.origin\b)`),
    advice: 'Authorize with msg.sender. tx.origin is the original signer, so any contract the user calls can act as them (phishing).',
  },
  {
    id: 'solidity/delegatecall',
    title: 'delegatecall',
    severity: 'high',
    languages: LANGS,
    pattern: code(String.raw`.*\.delegatecall\s*(?:\{[^}]*\}\s*)?\(`),
    advice: 'delegatecall runs foreign code against this contract\'s storage. Make sure the target is fixed or tightly controlled and storage layouts match.',
  },
  {
    id: 'solidity/selfdestruct',
    title: 'selfdestruct',
    severity: 'high',
    languages: LANGS,
    pattern: code(String.raw`.*\b(?:selfdestruct|suicide)\s*\(`),
    advice: 'selfdestruct is deprecated (EIP-6049) and, where it still acts, can remove code or force ether. Remove it, or restrict who can reach it.',
  },
  {
    id: 'solidity/unchecked-call',
    title: 'Low-level call with its result dropped',
    severity: 'high',
    languages: LANGS,
    pattern: code(String.raw`\s*[\w.\[\]]+(?:\([^()]*\))?\.(?:call|delegatecall|staticcall|send)\s*(?:\{[^}]*\}\s*)?(?:\.value\s*\([^()]*\)\s*)?\(.*\)\s*;`),
    advice: 'A low-level call or send returns false on failure instead of reverting. Capture the success flag and check it: (bool ok, ) = to.call{...}(...); require(ok);',
  },
  {
    id: 'solidity/floating-pragma',
    title: 'Floating pragma',
    severity: 'low',
    languages: LANGS,
    pattern: code(String.raw`\s*pragma\s+solidity\s+[^;]*(?:[\^~<>]|\*|\s-\s)`),
    advice: 'Pin the compiler version (pragma solidity 0.8.x;) so the audited bytecode is the deployed bytecode.',
  },
  {
    id: 'solidity/weak-randomness',
    title: 'block.timestamp or blockhash used as randomness',
    severity: 'high',
    languages: LANGS,
    pattern: code(String.raw`.*(?:\b(?:keccak256|sha256|sha3)\s*\(.*(?:\bblock\.(?:timestamp|difficulty|prevrandao|number|coinbase)\b|\bblockhash\s*\(|\bnow\b)|(?:\bblock\.(?:timestamp|difficulty|prevrandao)|\bblockhash\s*\([^()]*\)|\bnow)\s*\)*\s*%|\buint\d*\s*\(\s*blockhash\s*\()`),
    advice: 'Block values are known to, or chosen by, validators. Use a verifiable randomness source (VRF) or commit-reveal.',
  },
  {
    id: 'solidity/transfer-send',
    title: 'Ether sent by transfer or send',
    severity: 'medium',
    languages: LANGS,
    pattern: code(String.raw`.*\.(?:transfer|send)\s*\([^,;]*\)\s*[;)]`),
    advice: 'transfer and send forward a fixed 2300 gas and break with smart-contract wallets and gas repricing. Use call{value: ...}("") with a checked result and reentrancy protection.',
  },
  {
    id: 'solidity/inline-assembly',
    title: 'Inline assembly',
    severity: 'info',
    languages: LANGS,
    pattern: code(String.raw`.*\bassembly\s*(?:\(\s*"[^"]*"\s*\)\s*)?\{`),
    advice: 'Inline assembly bypasses the compiler\'s safety checks. Review memory, storage and return-data handling by hand.',
  },
  {
    id: 'solidity/ecrecover',
    title: 'Raw ecrecover',
    severity: 'medium',
    languages: LANGS,
    pattern: code(String.raw`.*\becrecover\s*\(`),
    advice: 'ecrecover returns address(0) on bad input and accepts malleable (high-s) signatures. Check for zero, enforce low s, bind a nonce and chain id, or use a vetted ECDSA library.',
  },
  {
    id: 'solidity/unlimited-approve',
    title: 'Unlimited token approval',
    severity: 'medium',
    languages: LANGS,
    pattern: code(String.raw`.*\.(?:approve|safeApprove|forceApprove|safeIncreaseAllowance|increaseAllowance)\s*\(.*(?:type\s*\(\s*uint(?:256)?\s*\)\s*\.\s*max|uint(?:256)?\s*\(\s*-\s*1\s*\)|~\s*uint(?:256)?\s*\(\s*0\s*\)|2\s*\*\*\s*256\s*-\s*1|0x[fF]{64}\b|\bMAX_UINT(?:256)?\b)`),
    advice: 'An unlimited allowance lets the spender drain the whole balance if it is ever compromised. Approve only the amount needed.',
  },
  {
    id: 'solidity/public-initializer',
    title: 'Public or external initializer',
    severity: 'medium',
    languages: LANGS,
    pattern: code(String.raw`.*\bfunction\s+(?:initialize|init|initializer|setup|setUp)\w*\s*\([^)]*\)[^{;]*\b(?:public|external)\b`),
    advice: 'Anyone can call a public initializer first. Guard it with an initializer modifier, call it atomically at deployment, and disable initializers in the implementation constructor.',
  },
  {
    id: 'solidity/outdated-compiler',
    title: 'Compiler older than 0.8 (no built-in overflow checks)',
    severity: 'medium',
    languages: LANGS,
    pattern: code(String.raw`\s*pragma\s+solidity\s+[\^~>=<\s]*0\.[0-7]\.\d+`),
    advice: 'Before 0.8 arithmetic wraps silently. Upgrade the compiler or use SafeMath on every operation.',
  },
  {
    id: 'solidity/unchecked-block',
    title: 'unchecked arithmetic block',
    severity: 'info',
    languages: LANGS,
    pattern: code(String.raw`.*\bunchecked\s*\{`),
    advice: 'Arithmetic in an unchecked block wraps on overflow. Confirm each operation is bounded.',
  },
  {
    id: 'solidity/encodepacked-collision',
    title: 'Hash of abi.encodePacked with several arguments',
    severity: 'low',
    languages: LANGS,
    pattern: code(String.raw`.*\b(?:keccak256|sha256)\s*\(\s*abi\.encodePacked\s*\([^;]*,`),
    advice: 'abi.encodePacked of two or more dynamic values can collide (\"ab\",\"c\" == \"a\",\"bc\"). Use abi.encode for hashing.',
  },
  {
    id: 'solidity/contract-check',
    title: 'Contract check by code size',
    severity: 'low',
    languages: LANGS,
    pattern: code(String.raw`.*(?:\bextcodesize\s*\(|\.code\.length\b|\bisContract\s*\()`),
    advice: 'Code size is zero during a constructor and for addresses yet to be deployed, so it does not prove a caller is an EOA. Do not rely on it for security.',
  },
  {
    id: 'solidity/arbitrary-call-target',
    title: 'Low-level call with value to a caller-supplied target',
    severity: 'medium',
    languages: LANGS,
    pattern: code(String.raw`.*\b(?:target|_target|to|_to|recipient|dest|destination)\.call\s*\{\s*value\s*:\s*msg\.value\b`),
    advice: 'Forwarding msg.value to an address the caller controls invites reentrancy and fund redirection. Restrict the target and follow checks-effects-interactions.',
  },
];

export default rules;
