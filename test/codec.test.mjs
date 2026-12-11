import test from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { decodeSponsored, rlpInt, senderDigest, signSponsored } from '../src/codec.mjs';

const wallet = new ethers.Wallet(ethers.id('gasward-codec-test'));
const signer = (d) => ethers.Signature.from(wallet.signingKey.sign(d));
const base = {
  chainId: 688689n,
  nonce: 1n,
  maxPriorityFeePerGas: 0n,
  maxFeePerGas: 10n ** 9n,
  gasLimit: 60000n,
  to: '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983',
  value: 0n,
  data: '0xa444f5e90000000000000000000000000000000000000000000000000000000000000007',
  payer: '0xfa219F1493D5ee63cEbC266327E40F0A299D431B',
  payerData: '0x',
};

test('rlpInt is canonical', () => {
  assert.equal(rlpInt(0), '0x');
  assert.equal(rlpInt(1), '0x01');
  assert.equal(rlpInt(256), '0x0100');
  assert.throws(() => rlpInt(-1));
});

test('signed 0x53 transactions decode back and recover the sender (256 nonces)', () => {
  let shortSigs = 0;
  for (let n = 1n; n <= 256n; n++) {
    const tx = { ...base, nonce: n };
    const { raw, hash, digest } = signSponsored(tx, signer);
    assert.equal(raw.slice(0, 4), '0x53');
    const back = decodeSponsored(raw);
    assert.equal(back.sender, wallet.address);
    assert.equal(back.nonce, n);
    assert.equal(back.payer, base.payer);
    assert.equal(back.hash, hash);
    assert.equal(digest, senderDigest(tx));
    const sig = signer(digest);
    if (sig.r.startsWith('0x00') || sig.s.startsWith('0x00')) shortSigs++;
  }
  // With 512 random 32-byte values, a leading zero byte is all but certain; those are the
  // signatures that break naive encoders (TX_DECODE_FAILED on Pharos).
  assert.ok(shortSigs > 0, 'expected at least one r or s with a leading zero byte');
});

test('the sender signature covers payer and payerData', () => {
  assert.notEqual(senderDigest(base), senderDigest({ ...base, payer: '0x78e4F60a08118F57b63f063bAC296cC38a4adA66' }));
  assert.notEqual(senderDigest(base), senderDigest({ ...base, payerData: '0x01' }));
});

test('a zero payer is refused', () => {
  assert.throws(() => senderDigest({ ...base, payer: ethers.ZeroAddress }), /non-zero payer/);
});

test('non-canonical integers are rejected on decode', () => {
  const fields = ['0x0a8231', '0x01', '0x', '0x3b9aca00', '0xea60', base.to.toLowerCase(), '0x', base.data, [], base.payer.toLowerCase(), '0x', '0x', '0x01', '0x01'];
  fields[1] = '0x0001';
  const raw = ethers.concat(['0x53', ethers.encodeRlp(fields)]);
  assert.throws(() => decodeSponsored(raw), /non-canonical/);
});
