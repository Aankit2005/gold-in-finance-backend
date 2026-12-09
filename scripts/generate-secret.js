// Usage: npm run secret    -> prints a strong random value for JWT_ACCESS_SECRET etc.
const { randomBytes } = require('crypto');
console.log('JWT_ACCESS_SECRET=' + randomBytes(48).toString('hex'));
console.log('MOCK_PAYMENT_WEBHOOK_SECRET=' + randomBytes(24).toString('hex'));
