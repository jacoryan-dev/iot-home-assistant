import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

// O Whisper roda num processo Python que fica aberto: o modelo carrega uma vez só.
// Pedidos e respostas são linhas JSON, atendidas em ordem (fila FIFO).
const python = process.env.WHISPER_PYTHON || fileURLToPath(new URL('../.venv-whisper/bin/python', import.meta.url));
const script = fileURLToPath(new URL('./transcribe.py', import.meta.url));
// Conta só depois que o modelo carregou: o carregamento (e o download, na 1ª vez) não tem prazo.
const TIMEOUT = 60_000;

let worker = null;
let ready = false;
const waiting = [];

function failAll(reason) {
  for (const job of waiting.splice(0)) {
    clearTimeout(job.timer);
    job.reject(new Error(reason));
  }
}

function armTimer(job, child) {
  job.timer = setTimeout(() => {
    // Um pedido travado bloquearia a fila: derruba o processo, que reabre no próximo áudio.
    job.reject(new Error('Tempo esgotado na transcrição.'));
    child.kill();
  }, TIMEOUT);
}

function startWorker() {
  if (worker) return worker;
  const child = spawn(python, [script], { stdio: ['pipe', 'pipe', 'inherit'] });
  worker = child;
  ready = false;
  createInterface({ input: child.stdout }).on('line', line => {
    let result;
    try {
      result = JSON.parse(line);
    } catch {
      result = { error: 'Resposta inválida do transcritor.' };
    }
    if (result.ready === true) {
      ready = true;
      for (const job of waiting) armTimer(job, child);
      return;
    }
    const job = waiting.shift();
    if (!job) return;
    clearTimeout(job.timer);
    if (result.error) job.reject(new Error(result.error));
    else job.resolve(String(result.text ?? '').trim());
  });
  const stop = reason => {
    if (worker !== child) return;
    worker = null;
    ready = false;
    failAll(reason);
  };
  child.on('error', error => stop(`Não consegui iniciar o transcritor (${error.code ?? error.message}). Rode a instalação do Whisper do README.`));
  child.on('exit', code => stop(`O transcritor encerrou (código ${code}).`));
  child.stdin.on('error', () => {}); // a falha chega pelos eventos acima
  return child;
}

/** Abre o transcritor já no início, para o primeiro áudio não esperar o modelo carregar. */
export function warmUp() {
  startWorker();
}

/** Transcreve o áudio (bytes de qualquer formato que o FFmpeg/PyAV leia, ex.: ogg/opus do WhatsApp). */
export async function transcribe(audio, extension = 'ogg') {
  const folder = await mkdtemp(join(tmpdir(), 'projeto-iot-audio-'));
  const file = join(folder, `audio.${extension.replace(/[^a-z0-9]/gi, '') || 'ogg'}`);
  try {
    await writeFile(file, audio, { mode: 0o600 });
    const child = startWorker();
    return await new Promise((resolve, reject) => {
      const job = { resolve, reject };
      if (ready) armTimer(job, child);
      waiting.push(job);
      child.stdin.write(JSON.stringify({ path: file }) + '\n');
    });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

export function stopTranscriber() {
  worker?.kill();
}
