/**
 * Generate Test JWT Tokens
 * 
 * This script generates JWT tokens for testing the API locally.
 * Run with: npm run generate-tokens
 */

import jwt from 'jsonwebtoken';
import { env } from '../src/config/env';
import { JWTPayload } from '../src/shared/types';

interface TokenPayload {
  userId: string;
  role: JWTPayload['role'];
}

function generateToken(payload: TokenPayload): string {
  return jwt.sign(payload, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'],
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
  });
}

async function main() {
  console.log('\n🔐 Generating Test JWT Tokens...\n');
  console.log('JWT_SECRET:', env.JWT_SECRET.substring(0, 10) + '...');
  console.log('JWT_EXPIRES_IN:', env.JWT_EXPIRES_IN);
  console.log('\n' + '='.repeat(80) + '\n');

  // Test Customer Token
  const customerToken = generateToken({
    userId: 'customer-demo-123', // owns the seeded order
    role: 'customer',
  });

  console.log('👤 CUSTOMER TOKEN (Use for order creation, tracking):');
  console.log(customerToken);
  console.log('\nDecoded:');
  console.log(jwt.decode(customerToken));
  console.log('\n' + '-'.repeat(80) + '\n');

  // Test Rider Token
  const riderToken = generateToken({
    userId: '673d4f8e1234567890abcd01', // first seeded rider
    role: 'rider',
  });

  console.log('🏍️  RIDER TOKEN (Use for location updates, assignments):');
  console.log(riderToken);
  console.log('\nDecoded:');
  console.log(jwt.decode(riderToken));
  console.log('\n' + '-'.repeat(80) + '\n');

  // Test Admin Token
  const adminToken = generateToken({
    userId: '676123abc456def789777777',
    role: 'admin',
  });

  console.log('👨‍💼 ADMIN TOKEN (Use for all operations):');
  console.log(adminToken);
  console.log('\nDecoded:');
  console.log(jwt.decode(adminToken));
  console.log('\n' + '='.repeat(80) + '\n');

  // Export for easy copying
  console.log('📋 COPY-PASTE READY:\n');
  console.log('export CUSTOMER_TOKEN="' + customerToken + '"');
  console.log('export RIDER_TOKEN="' + riderToken + '"');
  console.log('export ADMIN_TOKEN="' + adminToken + '"');
  console.log('\n✅ Tokens generated successfully!\n');

  // Save to file for Postman/Thunder Client
  const fs = await import('fs');
  const tokenFile = {
    customerToken,
    riderToken,
    adminToken,
    generatedAt: new Date().toISOString(),
    expiresIn: env.JWT_EXPIRES_IN,
    note: 'These are test tokens. Never commit to git!',
  };

  fs.writeFileSync('test-tokens.json', JSON.stringify(tokenFile, null, 2));
  console.log('💾 Tokens saved to test-tokens.json (DO NOT COMMIT!)\n');
}

main().catch((err) => {
  console.error('Error generating tokens:', err);
  process.exit(1);
});
