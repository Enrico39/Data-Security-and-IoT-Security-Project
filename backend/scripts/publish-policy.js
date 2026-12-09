/**
 * @file Firma e pubblica una policy retained su ac/v1/<gateway_id>/policy.
 *
 * Uso (dalla cartella backend/):
 *   npm run publish-policy -- <gateway_id> <percorso_policy.json>
 */

import { readFileSync } from 'node:fs';
import mqtt from 'mqtt';

import { loadConfig } from '../src/config.js';
import { signPolicy } from '../src/policy-signer.js';

const [gatewayId, policyPath] = process.argv.slice(2);
if (!gatewayId || !policyPath) {
  console.error('Uso: npm run publish-policy -- <gateway_id> <policy.json>');
  process.exit(2);
}

const config = loadConfig(process.env);
const keyPath = process.env.POLICY_SIGNING_KEY || 'infra/policy/policy.key';
const kid = process.env.POLICY_KEY_ID || 'policy-2026-01';

const privateKeyPem = readFileSync(keyPath, 'utf8');
const policy = JSON.parse(readFileSync(policyPath, 'utf8'));
const envelope = signPolicy(policy, privateKeyPem, kid);

const mqttOptions = {
  username: config.mqtt.username,
  password: config.mqtt.password,
  clientId: `ac-policy-pub-${Date.now()}`,
  protocolVersion: 5,
  reconnectPeriod: 0,
};
if (config.mqtt.tls) {
  mqttOptions.ca = readFileSync(config.mqtt.tls.caPath);
  mqttOptions.cert = readFileSync(config.mqtt.tls.certPath);
  mqttOptions.key = readFileSync(config.mqtt.tls.keyPath);
  mqttOptions.rejectUnauthorized = true;
  mqttOptions.minVersion = 'TLSv1.3';
}

const topic = `ac/v1/${gatewayId}/policy`;
const client = await mqtt.connectAsync(config.mqtt.url, mqttOptions);
try {
  await client.publishAsync(topic, JSON.stringify(envelope), { qos: 1, retain: true });
  console.log(`Policy version=${policy.version} firmata (${kid}) e pubblicata retained su ${topic}`);
} finally {
  await client.endAsync();
}
