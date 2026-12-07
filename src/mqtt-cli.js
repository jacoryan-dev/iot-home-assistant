import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { broker, publish, topics } from './mqtt.js';

const [action, topic, payload] = process.argv.slice(2);
if (!['listen', 'send', 'cool', 'heat'].includes(action) || (action === 'send' && (!topic || payload === undefined))) {
  console.error('Use: npm run mqtt -- listen "iot/projeto-iot/#" | send TÓPICO VALOR | cool | heat');
  process.exit(1);
}

const client = broker('teste');
const controller = new AbortController();
const connectTimer = setTimeout(() => controller.abort(), 10_000);
try {
  await once(client, 'connect', { signal: controller.signal });
  clearTimeout(connectTimer);
  if (action === 'listen') {
    client.on('message', (name, value) => console.log(name, value.toString()));
    await client.subscribeAsync(topic || 'iot/projeto-iot/#');
  } else {
    if (action === 'send') await publish(client, topic, payload);
    if (action === 'cool') {
      await publish(client, topics.simHumidity, '55', true);
      await publish(client, topics.simTemperature, '28', true);
    }
    if (action === 'heat') {
      await publish(client, topics.simHumidity, '55', true);
      for (const temperature of ['28', '29', '30', '32']) {
        await publish(client, topics.simTemperature, temperature, true);
        console.log(`Temperatura simulada: ${temperature} °C`);
        if (temperature !== '32') await sleep(3_000);
      }
    }
    await client.endAsync();
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
  await client.endAsync(true);
} finally {
  clearTimeout(connectTimer);
}
