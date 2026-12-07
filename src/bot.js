import whatsapp from 'whatsapp-web.js';
import qr from 'qrcode-terminal';
import { allowNumbers, broker, publish, topics } from './mqtt.js';
import { transcribe, warmUp } from './transcribe.js';

const allowed = allowNumbers();
const administrator = allowed.values().next().value;
const mqtt = broker('bot');
const client = new whatsapp.Client({
  authStrategy: new whatsapp.LocalAuth({ clientId: 'projeto-iot' }),
  puppeteer: {
    headless: true,
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {})
  }
});
const chats = new Map();
let ready = false;
const mask = (value, keep = 2) => '••' + String(value ?? '').slice(-keep);
const kind = address => address?.match(/@[\w.]+$/)?.[0] ?? 'sem endereço';
const MAX_AUDIO_SECONDS = 60;

mqtt.on('connect', () => mqtt.subscribe(topics.output, { qos: 1 }));
client.on('qr', code => qr.generate(code, { small: true }));
client.on('authenticated', () => console.log('[bot] Sessão do WhatsApp autenticada; carregando conversas...'));
// O WhatsApp identifica contatos por endereços próprios (ex.: um LID "...@lid" de 14 dígitos,
// ou o telefone sem o 9 extra). Para cada número do .env, a biblioteca informa esses endereços
// (getNumberId e getContactLidAndPhone); o remetente é aceito só se o endereço dele for
// exatamente um deles. Nada de cortar dígitos ou comparar por sufixo.
const official = new Map();
let officialLoaded = null;
function loadOfficialIds() {
  officialLoaded ??= Promise.all([...allowed].map(async number => {
    const id = (await client.getNumberId(number))?._serialized;
    const pair = (await client.getContactLidAndPhone([id ?? `${number}@c.us`]))?.[0] ?? {};
    const addresses = [...new Set([id, pair.lid, pair.pn].filter(Boolean))];
    for (const address of addresses) official.set(address, number);
    console.log(addresses.length
      ? `[bot] número autorizado ${mask(number)} → endereços do WhatsApp: ${addresses.map(a => `${kind(a)} com ${a.split('@')[0].length} dígitos`).join(', ')}.`
      : `[bot] número autorizado ${mask(number)} não encontrado no WhatsApp.`);
  })).catch(error => {
    officialLoaded = null;
    console.error('[bot] Falha ao resolver números autorizados:', error.message);
  });
  return officialLoaded;
}
async function authorizedNumber(...addresses) {
  for (const address of addresses) {
    const digits = address?.replace(/@c\.us$/, '');
    if (allowed.has(digits)) return digits;
  }
  await loadOfficialIds();
  return addresses.map(address => official.get(address)).find(Boolean);
}

client.on('ready', () => {
  ready = true;
  console.log('[bot] WhatsApp pronto.');
  loadOfficialIds();
});
client.on('disconnected', reason => {
  ready = false;
  console.error('[bot] WhatsApp desconectado:', reason);
});
client.on('auth_failure', () => console.error('[bot] Falha de autenticação no WhatsApp.'));

client.on('message', async message => {
  try {
    console.log(`[bot] evento message: tipo ${message.type}, fromMe ${message.fromMe}, de ${kind(message.from)}, pronto ${ready}.`);
    const isAudio = message.type === 'ptt' || message.type === 'audio';
    if ((message.type !== 'chat' && !isAudio) || message.fromMe || !/@(c\.us|lid)$/.test(message.from)) {
      console.log('[bot] entrada descartada: tipo, origem própria ou endereço fora de conversa privada.');
      return;
    }
    const phoneAddress = message.from.endsWith('@lid')
      ? (await client.getContactLidAndPhone([message.from]))?.[0]?.pn
      : message.from;
    const from = await authorizedNumber(message.from, phoneAddress);
    if (!from) {
      const shape = a => a ? `${kind(a)} com ${a.split('@')[0].length} dígitos` : 'não resolvido';
      console.log(`[bot] entrada descartada: remetente fora da lista (endereço ${shape(message.from)}, telefone ${shape(phoneAddress)}).`);
      return;
    }

    chats.set(from, message.from);
    let text = message.body.trim();
    if (isAudio) {
      text = await audioToText(message);
      if (!text) return;
    }
    if (!text || text.length > 500) return;

    await publish(mqtt, topics.input, { from, text, id: message.id._serialized, ...(isAudio ? { audio: true } : {}) });
    console.log(`[bot] entrada publicada: de ${mask(from)} via ${kind(message.from)}, id ${mask(message.id._serialized, 6)}.`);
  } catch (error) {
    console.error('[bot] Mensagem de entrada:', error.message);
  }
});

// Só chega aqui áudio de número autorizado. Problemas são respondidos direto no WhatsApp.
async function audioToText(message) {
  if (Number(message.duration) > MAX_AUDIO_SECONDS) {
    await message.reply(`Áudio muito longo. Mande um de até ${MAX_AUDIO_SECONDS} segundos.`);
    return null;
  }
  try {
    const started = Date.now();
    const media = await message.downloadMedia();
    if (!media?.data) throw new Error('mídia indisponível para download');
    const extension = media.mimetype?.match(/^audio\/([\w-]+)/)?.[1] ?? 'ogg';
    const text = await transcribe(Buffer.from(media.data, 'base64'), extension);
    console.log(`[bot] áudio de ${message.duration ?? '?'} s transcrito em ${((Date.now() - started) / 1000).toFixed(1)} s: ${text.length} caracteres.`);
    if (!text) await message.reply('Não consegui entender o áudio. Pode repetir ou escrever?');
    else if (text.length > 500) await message.reply('O áudio ficou longo demais para um pedido. Mande um pedido por vez.');
    return text.length > 500 ? null : text;
  } catch (error) {
    console.error('[bot] Transcrição de áudio:', error.message);
    await message.reply('Não consegui transcrever o áudio agora. Mande o pedido por texto.');
    return null;
  }
}

mqtt.on('message', async (topic, payload, packet) => {
  if (topic !== topics.output || packet.retain) return;
  try {
    const { to = administrator, text } = JSON.parse(payload.toString());
    if (!allowed.has(to) || typeof text !== 'string' || !text.trim()) return;
    if (!ready) {
      console.warn('[bot] WhatsApp ainda não está pronto. Execute o teste de novo após conectar.');
      return;
    }
    const chat = chats.get(to) ?? (await client.getNumberId(to))?._serialized;
    if (!chat) throw new Error('Número autorizado não localizado no WhatsApp.');
    const sent = await client.sendMessage(chat, text.slice(0, 1600));
    console.log(sent
      ? `[bot] saída entregue à biblioteca: para ${mask(to)} via ${kind(chat)}, id ${mask(sent.id?._serialized, 6)}, ack ${sent.ack}.`
      : `[bot] saída sem retorno da biblioteca: para ${mask(to)} via ${kind(chat)}.`);
  } catch (error) {
    console.error('[bot] Mensagem de saída:', error.message);
  }
});

warmUp();
client.initialize().catch(async error => {
  console.error('[bot] Falha ao abrir WhatsApp Web:', error.message);
  process.exitCode = 1;
  await mqtt.endAsync(true);
});
