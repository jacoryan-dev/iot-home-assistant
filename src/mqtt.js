import mqtt from 'mqtt';

export const topics = {
  input: 'bot/entrada',
  output: 'bot/saida',
  summary: 'iot/projeto-iot/resumo',
  light: 'iot/projeto-iot/lampada/set',
  lightState: 'iot/projeto-iot/lampada/state',
  simTemperature: 'iot/projeto-iot/simulacao/temperatura',
  simHumidity: 'iot/projeto-iot/simulacao/umidade'
};

export function broker(label) {
  if (!process.env.MQTT_URL || !process.env.MQTT_USERNAME || !process.env.MQTT_PASSWORD) {
    throw new Error('Configure MQTT_URL, MQTT_USERNAME e MQTT_PASSWORD no .env.');
  }
  const client = mqtt.connect(process.env.MQTT_URL, {
    username: process.env.MQTT_USERNAME,
    password: process.env.MQTT_PASSWORD,
    connectTimeout: 8_000,
    reconnectPeriod: label === 'teste' ? 0 : 2_000
  });
  client.on('connect', () => console.log(`[${label}] MQTT conectado.`));
  client.on('error', error => console.error(`[${label}] MQTT: ${error.message}`));
  return client;
}

export function allowNumbers() {
  const numbers = (process.env.WHATSAPP_ALLOWED || '').split(',').map(n => n.trim());
  if (!numbers.every(n => /^\d{10,15}$/.test(n))) {
    throw new Error('Configure WHATSAPP_ALLOWED com números, incluindo país e DDD.');
  }
  return new Set(numbers);
}

export function publish(client, topic, payload, retain = false) {
  if (!client.connected) throw new Error('Broker MQTT desconectado.');
  return client.publishAsync(topic, typeof payload === 'string' ? payload : JSON.stringify(payload), {
    qos: 1, retain
  });
}
