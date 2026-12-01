import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import rules from './solidity.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, 'fixtures', 'solidity');
const byId = new Map(rules.map((r) => [r.id, r]));
const hits = (line) => rules.filter((r) => r.pattern.test(line)).map((r) => r.id).sort();

test('rule pack follows the contract shape', () => {
  assert.ok(Array.isArray(rules));
  assert.ok(rules.length >= 12, `expected at least 12 rules, got ${rules.length}`);
  const keys = ['advice', 'id', 'languages', 'pattern', 'severity', 'title'];
  for (const r of rules) {
    assert.deepEqual(Object.keys(r).sort(), keys, r.id);
    assert.match(r.id, /^solidity\/[a-z0-9-]+$/);
    assert.ok(['high', 'medium', 'low', 'info'].includes(r.severity), r.id);
    assert.ok(Array.isArray(r.languages) && r.languages.length > 0, r.id);
    for (const l of r.languages) assert.ok(['solidity', 'javascript', 'typescript', 'other', '*'].includes(l), r.id);
    assert.ok(r.pattern instanceof RegExp, r.id);
    assert.ok(!r.pattern.global && !r.pattern.sticky, `${r.id} has g or y flag`);
    assert.equal(typeof r.title, 'string');
    assert.ok(r.title.length > 0 && r.advice.length > 0, r.id);
  }
  assert.equal(byId.size, rules.length, 'ids are unique');
});

// Each rule: lines it must report, and near misses it must leave alone.
const cases = {
  'solidity/tx-origin-auth': {
    hit: ['require(tx.origin == owner, "no");', 'if (owner != tx.origin) revert();', 'assert(isAdmin[tx.origin]);'],
    miss: ['address origin = tx.origin;', 'emit Seen(tx.origin);', '// require(tx.origin == owner);', 'require(msg.sender == owner);'],
  },
  'solidity/delegatecall': {
    hit: ['(bool ok, ) = impl.delegatecall(data);', 'target.delegatecall{gas: 5000}(data);'],
    miss: ['// never use delegatecall here', 'function noDelegatecall() internal {}', 'bool delegatecallAllowed;'],
  },
  'solidity/selfdestruct': {
    hit: ['selfdestruct(payable(owner));', 'suicide(owner);'],
    miss: ['bool public selfdestructed;', '* selfdestruct(owner) was removed', 'emit SelfdestructSkipped();'],
  },
  'solidity/unchecked-call': {
    hit: ['to.call{value: 1}("");', 'payable(to).call{value: amt}("");', 'addr.call(abi.encodeWithSignature("f()"));', 'to.send(amount);', 'a.call.value(1)("");'],
    miss: ['(bool ok, ) = to.call{value: 1}("");', 'require(to.send(amount));', 'bool ok = to.send(amount);', '(bool s, bytes memory r) = a.staticcall(d);'],
  },
  'solidity/floating-pragma': {
    hit: ['pragma solidity ^0.8.20;', 'pragma solidity >=0.8.0 <0.9.0;', 'pragma solidity ~0.8.0;'],
    miss: ['pragma solidity 0.8.24;', 'pragma experimental ABIEncoderV2;', '// pragma solidity ^0.8.0;'],
  },
  'solidity/weak-randomness': {
    hit: [
      'uint r = uint(keccak256(abi.encodePacked(block.timestamp, msg.sender))) % 10;',
      'uint r = block.timestamp % 6;',
      'uint r = uint256(blockhash(block.number - 1));',
      'bytes32 seed = keccak256(abi.encode(blockhash(block.number - 1)));',
      'uint w = block.prevrandao % players.length;',
    ],
    miss: ['require(block.timestamp >= deadline);', 'lastUpdate = block.timestamp;', 'bytes32 h = keccak256(abi.encode(msg.sender, nonce));'],
  },
  'solidity/transfer-send': {
    hit: ['payable(msg.sender).transfer(amount);', 'to.transfer(address(this).balance);', 'bool ok = to.send(1 ether);', 'require(to.send(amount));'],
    miss: ['token.transfer(to, amount);', 'require(token.transfer(to, amount), "x");', 'function transfer(address to, uint256 amount) external returns (bool);', 'token.safeTransfer(to, amount);'],
  },
  'solidity/inline-assembly': {
    hit: ['assembly {', 'assembly ("memory-safe") {', 'assembly { x := mload(0x40) }'],
    miss: ['string public assemblyNote = "x";', '// assembly {', 'function assemblyFree() external {}'],
  },
  'solidity/ecrecover': {
    hit: ['address s = ecrecover(h, v, r, s);', 'return ecrecover(digest, v, r, s);'],
    miss: ['address s = ECDSA.recover(h, sig);', '// uses ecrecover(h, v, r, s) internally', 'function myEcrecoverWrapper() internal {}'],
  },
  'solidity/unlimited-approve': {
    hit: [
      'token.approve(spender, type(uint256).max);',
      'token.safeApprove(router, uint256(-1));',
      'IERC20(t).approve(s, 2**256 - 1);',
      'token.approve(s, 0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff);',
      'token.forceApprove(s, type(uint).max);',
    ],
    miss: ['token.approve(spender, amount);', 'token.approve(spender, 0);', 'uint256 cap = type(uint256).max;'],
  },
  'solidity/public-initializer': {
    hit: ['function initialize(address _owner) public {', 'function initialize(address o) external initializer {', 'function init() external onlyOwner {'],
    miss: ['function _initialize(address o) internal {', 'function initialize(address o) internal onlyInitializing {', 'function isReady() external view returns (bool) {', '// function initialize() public {'],
  },
  'solidity/outdated-compiler': {
    hit: ['pragma solidity ^0.6.12;', 'pragma solidity 0.4.24;', 'pragma solidity >=0.5.0 <0.8.0;'],
    miss: ['pragma solidity 0.8.24;', 'pragma solidity ^0.8.0;', 'pragma solidity 0.10.1;'],
  },
  'solidity/unchecked-block': {
    hit: ['unchecked {', 'unchecked { ++i; }'],
    miss: ['bool unchecked_ = true;', '// unchecked {', 'function uncheckedAdd() internal {}'],
  },
  'solidity/encodepacked-collision': {
    hit: ['bytes32 h = keccak256(abi.encodePacked(a, b));', 'return sha256(abi.encodePacked(name, symbol));'],
    miss: ['bytes32 h = keccak256(abi.encode(a, b));', 'bytes32 h = keccak256(abi.encodePacked(a));', 'bytes memory b = abi.encodePacked(x, y);'],
  },
  'solidity/contract-check': {
    hit: ['size := extcodesize(a)', 'require(msg.sender.code.length == 0);', 'require(!Address.isContract(msg.sender));'],
    miss: ['bytes memory code = new bytes(10);', 'uint len = codes.length;', '// isContract(x) is unreliable'],
  },
  'solidity/arbitrary-call-target': {
    hit: ['(bool ok, ) = target.call{value: msg.value}(data);', '_to.call{ value: msg.value }("");'],
    miss: ['(bool ok, ) = treasury.call{value: msg.value}("");', '(bool ok, ) = target.call{value: fee}(data);', '(bool ok, ) = target.staticcall(data);'],
  },
};

test('every rule has hit and near-miss cases', () => {
  assert.deepEqual(Object.keys(cases).sort(), [...byId.keys()].sort());
});

for (const [id, { hit, miss }] of Object.entries(cases)) {
  test(id, () => {
    const rule = byId.get(id);
    assert.ok(rule, `rule ${id} missing`);
    for (const line of hit) assert.ok(rule.pattern.test(line), `${id} should report: ${line}`);
    for (const line of miss) assert.ok(!rule.pattern.test(line), `${id} should not report: ${line}`);
  });
}

test('required rule topics are covered', () => {
  const need = ['tx-origin-auth', 'delegatecall', 'selfdestruct', 'unchecked-call', 'floating-pragma', 'weak-randomness',
    'transfer-send', 'inline-assembly', 'ecrecover', 'unlimited-approve', 'public-initializer'];
  for (const n of need) assert.ok(byId.has(`solidity/${n}`), n);
});

// Fixture files: "// expect: id id" names exactly the rules for the next line; others report nothing.
const files = readdirSync(fixtures).filter((f) => f.endsWith('.sol')).sort();
test('fixtures exist', () => {
  assert.ok(files.includes('vulnerable.sol') && files.includes('clean.sol'));
});
for (const file of files) {
  test(`fixture ${file}`, () => {
    const lines = readFileSync(join(fixtures, file), 'utf8').split(/\r?\n/);
    let expected = [];
    const seen = new Set();
    lines.forEach((line, i) => {
      const m = line.match(/^\s*\/\/\s*expect:\s*(.+)$/);
      const got = hits(line);
      assert.deepEqual(got, [...expected].sort(), `${file}:${i + 1}: ${line.trim()}`);
      for (const id of got) seen.add(id);
      expected = m ? m[1].trim().split(/\s+/) : [];
    });
    if (file === 'clean.sol') assert.equal(seen.size, 0);
    if (file === 'vulnerable.sol') {
      const all = new Set([...seen, ...hits('pragma solidity >=0.6.0 <0.8.0;')]);
      assert.deepEqual([...all].sort(), [...byId.keys()].sort(), 'fixtures exercise every rule');
    }
  });
}

// ---- kit-repair-04 regressions ----
const only = (id, line) => byId.get(id).pattern.test(line);

test('unchecked-call: nested receivers and conditional bodies are candidates', () => {
  for (const l of ['payable(address(to)).call{value:1}("");', 'if (x) to.call{value:1}("");', 'if(x) payable(address(to)).call{value: 1}("");', 'else to.send(1);', 'if (f(a)) to.send(1);'])
    assert.ok(only('solidity/unchecked-call', l), l);
  for (const l of ['(bool ok, ) = payable(address(to)).call{value:1}("");', 'require(payable(address(to)).send(1));', 'return to.send(1);', 'bool ok = to.send(1);'])
    assert.ok(!only('solidity/unchecked-call', l), l);
});
test('unchecked-call: multi-argument token.send is excluded', () => {
  assert.ok(!only('solidity/unchecked-call', 'token.send(to, amount, "");'));
  assert.ok(!only('solidity/unchecked-call', 'token.send(to,amount,"");'));
  assert.ok(only('solidity/unchecked-call', 'to.send(f(a, b));'.replace('f(a, b)', 'min(a)')));
});
test('public-initializer: names that merely start with init are not alerts', () => {
  const id = 'solidity/public-initializer';
  for (const l of ['function initialSupply() public view returns (uint256) {', 'function initiateWithdrawal() external {', 'function setUp() public {', 'function initialize() public view returns (bool) {'])
    assert.ok(!only(id, l), l);
  for (const l of ['function initializeV2(address a) external reinitializer(2) {', 'function init() public {', 'function setup(address a) external {'])
    assert.ok(only(id, l), l);
});
test('public-initializer: guarded candidate kept as a lead; advice asks to verify guards', () => {
  const r = byId.get('solidity/public-initializer');
  assert.ok(r.pattern.test('function initialize(address o) external initializer {'));
  assert.match(r.advice, /verify/i);
  assert.match(r.advice, /guard/i);
});
test('long repeated near-miss lines finish promptly (coarse bound, not a timing proof)', () => {
  const units = ['require(', 'a.delegatecall{', 'keccak256(', 'a.send(', 'a.approve(', 'function init() ', 'keccak256(abi.encodePacked('];
  for (const u of units) {
    const line = u.repeat(4000);
    const t0 = Date.now();
    for (const r of rules) r.pattern.test(line);
    assert.ok(Date.now() - t0 < 10000, `${JSON.stringify(u)} too slow`);
  }
});

// Known heuristic limits (documented in solidity-REVIEW-04.md). These pin CURRENT behavior so a change is noticed;
// they are not endorsements. expect=true means the rule reports the line.
const limits = [
  ['arbitrary-call-target-misses', 'solidity/arbitrary-call-target', '(bool ok, ) = payable(to).call{value: msg.value}("");', false],
  ['arbitrary-call-target-misses', 'solidity/arbitrary-call-target', 'target.call{gas: 1, value: msg.value}("");', false],
  ['arbitrary-call-target-misses', 'solidity/arbitrary-call-target', 'owner.call{value: msg.value}("");', false],
  ['assembly-delegatecall-missed', 'solidity/delegatecall', 'let r := delegatecall(gas(), impl, 0, calldatasize(), 0, 0)', false],
  ['comment-guard-scope', 'solidity/tx-origin-auth', 'uint a = 1; // require(tx.origin == owner);', true],
  ['comment-guard-scope', 'solidity/tx-origin-auth', 'string s = "require(tx.origin == a)";', true],
  ['comment-guard-scope', 'solidity/tx-origin-auth', '/* c */ require(tx.origin == owner);', false],
  ['tx-origin-intentional-eoa-check', 'solidity/tx-origin-auth', 'require(tx.origin == msg.sender, "no contracts");', true],
  ['weak-randomness-inconsistent', 'solidity/weak-randomness', 'uint r = block.number % 10;', false],
  ['weak-randomness-inconsistent', 'solidity/weak-randomness', 'uint b = (block.timestamp / 1 hours) % 24;', false],
  ['transfer-send-arg-shape', 'solidity/transfer-send', 'IERC20Like(t).transfer(amount);', true],
  ['transfer-send-arg-shape', 'solidity/transfer-send', 'to.transfer(f(g(h(1))));', false],
  ['transfer-send-arg-shape', 'solidity/transfer-send', 'IERC777(t).send(to, amount, "");', false],
  ['encodepacked-comma-anywhere', 'solidity/encodepacked-collision', 'bytes32 h = keccak256(abi.encodePacked(a), salt);', true],
  ['encodepacked-comma-anywhere', 'solidity/encodepacked-collision', 'bytes32 h = keccak256(abi.encodePacked(f(a, b)));', true],
  ['pragma-ranges', 'solidity/outdated-compiler', 'pragma solidity ^0.7.0 || ^0.8.0;', true],
  ['pragma-ranges', 'solidity/floating-pragma', 'pragma solidity 0.8.19 || 0.8.20;', false],
  ['approve-assembly-contract-check-gaps', 'solidity/unlimited-approve', 'token.approve(s, (1 << 256) - 1);', false],
  ['approve-assembly-contract-check-gaps', 'solidity/contract-check', 'bytes32 h = extcodehash(a);', false],
  ['approve-assembly-contract-check-gaps', 'solidity/inline-assembly', 'assembly', false],
  ['unchecked-call-wrapped-assignment', 'solidity/unchecked-call', 'to.call{value: 1}("");', true], // continuation line of a split "(bool ok,) =\n to.call(...)"
];
for (const [suffix, id, line, expect] of limits) {
  test(`limit ${suffix}: ${line}`, () => assert.equal(only(id, line), expect));
}
