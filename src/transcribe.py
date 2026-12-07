"""Transcritor de áudio do bot: carrega o Whisper uma vez e atende pedidos pela entrada padrão.

Protocolo (uma linha JSON por pedido, respostas na mesma ordem):
  primeira linha, quando o modelo carrega: {"ready": true}
  entrada: {"path": "/caminho/do/audio.ogg"}
  saída:   {"text": "..."} ou {"error": "..."}
Logs vão para stderr, para não misturar com as respostas.
"""
import json
import os
import sys

from faster_whisper import WhisperModel

# large-v3-turbo: bem mais preciso em português que o small, ~2 s por áudio curto na GPU do M4.
MODEL = os.environ.get('WHISPER_MODEL', 'large-v3-turbo')
# Em Mac com Apple Silicon, a GPU (mps) transcreve cerca de 2x mais rápido que a CPU.
# O backend mps do CTranslate2 é experimental: se não abrir, cai para a CPU.
DEVICES = {'mps': [('mps', 'float16')], 'cpu': [('cpu', 'int8')]}
DEVICES['auto'] = DEVICES['mps'] + DEVICES['cpu']


def load_model():
    choice = os.environ.get('WHISPER_DEVICE', 'auto').lower()
    for device, compute_type in DEVICES.get(choice, DEVICES['auto']):
        try:
            return WhisperModel(MODEL, device=device, compute_type=compute_type), device
        except Exception as error:  # noqa: BLE001
            print(f'[transcritor] {device} indisponível ({error}); tentando o próximo.', file=sys.stderr, flush=True)
    raise SystemExit('[transcritor] não consegui carregar o modelo.')


print(f'[transcritor] carregando o modelo Whisper "{MODEL}"...', file=sys.stderr, flush=True)
model, device = load_model()
print(f'[transcritor] modelo pronto ({device}).', file=sys.stderr, flush=True)
print(json.dumps({'ready': True}), flush=True)

def run(path):
    segments, _ = model.transcribe(
        path,
        language='pt',
        beam_size=5,
        vad_filter=True,
        condition_on_previous_text=False,
    )
    return ' '.join(segment.text.strip() for segment in segments).strip()


for line in sys.stdin:
    try:
        path = json.loads(line)['path']
        try:
            text = run(path)
        except Exception as error:  # noqa: BLE001
            if device == 'cpu':
                raise
            # Falha na GPU: tenta de novo na CPU. Se der certo, a CPU passa a ser usada daqui em diante.
            print(f'[transcritor] erro em {device} ({error}); repetindo na CPU.', file=sys.stderr, flush=True)
            gpu_model, model = model, WhisperModel(MODEL, device='cpu', compute_type='int8')
            try:
                text = run(path)
                device = 'cpu'
            except Exception:
                model = gpu_model  # o problema era o arquivo, não a GPU
                raise
        result = {'text': text}
    except Exception as error:  # noqa: BLE001 - o erro volta para o Node como resposta
        result = {'error': f'{type(error).__name__}: {error}'}
    print(json.dumps(result, ensure_ascii=False), flush=True)
