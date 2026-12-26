import { generateKeyPairSync, randomBytes } from 'node:crypto';

const { publicKey, privateKey } = generateKeyPairSync('ec', {
  namedCurve: 'prime256v1',
  publicKeyEncoding: { format: 'jwk' },
  privateKeyEncoding: { format: 'jwk' },
});

const publicBytes = Buffer.concat([
  Buffer.from([4]),
  Buffer.from(publicKey.x, 'base64url'),
  Buffer.from(publicKey.y, 'base64url'),
]);

console.log(`VAPID_PUBLIC_KEY=${publicBytes.toString('base64url')}`);
console.log(`VAPID_PRIVATE_KEY=${Buffer.from(privateKey.d, 'base64url').toString('base64url')}`);
console.log(`PUSH_API_TOKEN=${randomBytes(32).toString('base64url')}`);
