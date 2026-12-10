// Prints a fresh VAPID key pair for push alerts. Run once, keep the private
// key secret, and put both in the environment:
//   node dist/server/vapid.js
import { generateVapidKeys } from './push.js';

const { publicKey, privateKey } = generateVapidKeys();
console.log(`PUSH_VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`PUSH_VAPID_PRIVATE_KEY=${privateKey}`);
console.log('PUSH_CONTACT=mailto:you@example.com');
