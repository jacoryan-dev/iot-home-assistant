import { appendFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { allowNumbers, broker, publish, topics } from './mqtt.js';
import { dailySummary, describeCurrent, describeHistory, history, readCurrent, readLamp } from './home-assistant.js';
import { askModel } from './llm.js';

const allowed = allowNumbers();
const mqtt = broker('agente');
const rate = new Map();
const seen = new Set();
const busy = new Set();

async function audit(from, event, details) {
  try {
    await appendFile('auditoria.jsonl', JSON.stringify({
      when: new Date().toISOString(), sender: '••••' + from.slice(-4), event, ...details
    }) + '\n', { mode: 0o600 });
  } catch (error) {
    console.error('[agente] Auditoria:', error.message);
  }
}

function answer(to, text) {
  return publish(mqtt, topics.output, { to, text });
}

async function changeLamp(from, action) {
  const expected = action === 'ligar' ? 'on' : 'off';
  const current = await readLamp();
  if (!['on', 'off'].includes(current)) return 'A lâmpada está indisponível no Home Assistant.';
  if (current === expected) return `A lâmpada já está ${expected === 'on' ? 'ligada' : 'desligada'}.`;

  await publish(mqtt, topics.light, expected.toUpperCase());
  await audit(from, 'comando_enviado', { action });
  for (let attempt = 0; attempt < 6; attempt++) {
    await sleep(400);
    if (await readLamp() === expected) {
      await audit(from, 'estado_confirmado', { state: expected });
      return expected === 'on'
        ? 'Lâmpada ligada. Ela fica acesa até você desligar.'
        : 'Lâmpada desligada.';
    }
  }
  await audit(from, 'sem_confirmacao_do_dispositivo', { action });
  return 'Enviei o comando. O ESP32 ainda não confirmou o novo estado.';
}

async function requestAction(from, action) {
  if (!['ligar', 'desligar'].includes(action)) return 'Ação recusada.';
  return changeLamp(from, action);
}

async function runTool(from, name, args, originalText) {
  args = args && typeof args === 'object' ? args : {};
  await audit(from, 'ferramenta', { name, sensor: args.sensor ?? args.nome, action: args.acao });
  const validSensor = sensor => ['temperatura', 'umidade'].includes(sensor);

  switch (name) {
    case 'ler_sensor':
      if (validSensor(args.nome)) return { final: true, text: describeCurrent(await readCurrent(args.nome)) };
      break;
    case 'consultar_historico':
      if (validSensor(args.sensor) && Number.isInteger(args.horas) && args.horas >= 1 && args.horas <= 24) {
        return { final: true, text: describeHistory(await history(args.sensor, args.horas)) };
      }
      break;
    case 'listar_dispositivos':
      return { final: true, text: `Lâmpada: ${{ on: 'ligada', off: 'desligada' }[await readLamp()] ?? 'indisponível'}.` };
    case 'controlar_dispositivo':
      if (args.nome === 'lampada' && ['ligar', 'desligar'].includes(args.acao)) {
        const conditional = /\b(se|quando|caso)\s+/iu.test(originalText);
        if (conditional) return { final: true, text: 'O controle da lâmpada aceita pedidos imediatos.' };
        return { final: true, text: await requestAction(from, args.acao) };
      }
      return { final: true, text: 'Ação recusada. O único dispositivo permitido é a lâmpada.' };
  }
  return { erro: 'Ferramenta ou argumentos fora da lista permitida.' };
}

async function handle({ from, text, id, audio }) {
  if (!allowed.has(from) || typeof text !== 'string' || !text.trim() || text.length > 500 ||
      typeof id !== 'string' || !id || id.length > 200 || seen.has(id)) return;
  seen.add(id);
  if (seen.size > 500) seen.delete(seen.values().next().value);
  const now = Date.now();
  const recent = (rate.get(from) ?? []).filter(time => now - time < 60_000);
  if (recent.length >= 8 || busy.has(from)) return;
  rate.set(from, [...recent, now]);
  busy.add(from);
  try {
    await audit(from, 'pedido', { text, ...(audio === true ? { origem: 'audio' } : {}) });
    const command = text.trim().toLocaleLowerCase('pt-BR').normalize('NFD').replace(/\p{M}/gu, '');
    let reply;
    if (command === '/ligar lampada' || command === '/desligar lampada') {
      reply = await requestAction(from, command.startsWith('/ligar') ? 'ligar' : 'desligar');
    } else if (command === '/resumo') {
      reply = await dailySummary();
    } else if (command === '/status') {
      const [temperature, humidity, lamp] = await Promise.all([
        readCurrent('temperatura'), readCurrent('umidade'), readLamp()
      ]);
      const reading = data => data.valor === null ? 'indisponível' : `${data.valor} ${data.unidade} (${data.origem})`;
      reply = `Temperatura: ${reading(temperature)}\nUmidade: ${reading(humidity)}\nLâmpada: ${{ on: 'ligada', off: 'desligada' }[lamp] ?? 'indisponível'}.`;
    } else {
      try {
        reply = await askModel(text, (name, args) => runTool(from, name, args, text));
      } catch (error) {
        console.error(`[agente] modelo/ferramenta no pedido ••${id.slice(-6)}: ${error.message}`);
        await audit(from, 'falha_modelo_ou_ferramenta', { error: error.message });
        reply = 'Não consegui concluir pelo agente. Use /status, /ligar lampada ou /desligar lampada.';
      }
    }
    await answer(from, reply);
    console.log(`[agente] resposta publicada em ${topics.output}: para ••${from.slice(-2)}, id ••${id.slice(-6)}.`);
  } catch (error) {
    console.error(`[agente] falha no pedido ••${id.slice(-6)}: ${error.message}${error.cause?.code ? ` (${error.cause.code})` : ''}`);
    await audit(from, 'falha', { error: error.message });
    await answer(from, 'Não consegui concluir. Verifique o Home Assistant e tente de novo.');
  } finally {
    busy.delete(from);
  }
}

mqtt.on('connect', () => mqtt.subscribe([topics.input, topics.summary], { qos: 1 }));
mqtt.on('message', async (topic, payload, packet) => {
  if (packet.retain || payload.length > 4096) return;
  try {
    if (topic === topics.input) await handle(JSON.parse(payload.toString()));
    if (topic === topics.summary && payload.toString() === 'RESUMO') {
      await answer(allowed.values().next().value, await dailySummary());
    }
  } catch (error) {
    console.error('[agente]', error.message);
  }
});
