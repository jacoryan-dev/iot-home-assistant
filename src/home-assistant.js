const active = {
  temperatura: 'sensor.temperatura_projeto_iot',
  umidade: 'sensor.umidade_projeto_iot'
};
const physical = {
  temperatura: 'sensor.projeto_iot_temperatura_fisica',
  umidade: 'sensor.projeto_iot_umidade_fisica'
};

async function request(path) {
  if (!process.env.HA_URL || !process.env.HA_TOKEN) {
    throw new Error('Configure HA_URL e HA_TOKEN no .env.');
  }
  const response = await fetch(new URL(path, process.env.HA_URL), {
    headers: { Authorization: `Bearer ${process.env.HA_TOKEN}` },
    signal: AbortSignal.timeout(5_000)
  });
  if (!response.ok) throw new Error(`Home Assistant respondeu HTTP ${response.status}.`);
  return response.json();
}

function numberState(state) {
  return typeof state === 'string' && state.trim() && Number.isFinite(Number(state))
    ? Number(state) : null;
}

export async function readCurrent(sensor) {
  const entry = await request('/api/states/' + active[sensor]);
  return {
    sensor,
    valor: numberState(entry.state),
    unidade: entry.attributes.unit_of_measurement,
    origem: entry.attributes.origem,
    atualizado_em: entry.last_updated
  };
}

export async function readLamp() {
  const entry = await request('/api/states/switch.lampada_projeto_iot');
  return entry.state;
}

export async function history(sensor, hours) {
  const begin = new Date(Date.now() - hours * 3_600_000).toISOString();
  const query = new URLSearchParams({ filter_entity_id: physical[sensor], minimal_response: '', no_attributes: '' });
  const data = await request(`/api/history/period/${begin}?${query}`);
  const points = (data[0] ?? []).map(state => numberState(state.state)).filter(value => value !== null);
  const result = { sensor, horas: hours, leituras_registradas: points.length, origem: 'sensor físico' };
  if (!points.length) return result;
  const difference = points.at(-1) - points[0];
  return {
    ...result,
    minimo: Math.min(...points),
    maximo: Math.max(...points),
    media: Number((points.reduce((sum, value) => sum + value, 0) / points.length).toFixed(1)),
    tendencia: points.length < 2 ? 'dados insuficientes'
      : difference > 0.2 ? 'subiu' : difference < -0.2 ? 'caiu' : 'estável'
  };
}

// Respostas de leitura montadas pelo código: no agente, o modelo só escolhe a ferramenta.
// Uma segunda ida ao Ollama para redigir números já prontos levava minutos e estourava o tempo.
const labels = { temperatura: 'Temperatura', umidade: 'Umidade' };
const units = { temperatura: '°C', umidade: '%' };
const number = value => value.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
const clock = iso => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

export function describeCurrent(data) {
  if (data.valor === null) return `${labels[data.sensor]}: indisponível no momento.`;
  const when = data.atualizado_em ? `, atualizada às ${clock(data.atualizado_em)}` : '';
  return `${labels[data.sensor]}: ${number(data.valor)} ${data.unidade ?? units[data.sensor]} (leitura ${data.origem ?? 'física'}${when}).`;
}

export function describeHistory(data) {
  const label = labels[data.sensor];
  const unit = units[data.sensor];
  const period = `nas últimas ${data.horas} ${data.horas === 1 ? 'hora' : 'horas'}`;
  if (!data.leituras_registradas) return `${label}: sem leituras registradas ${period}.`;
  return `${label} ${period} (sensor físico): média ${number(data.media)} ${unit}, mínima ${number(data.minimo)} ${unit}, ` +
    `máxima ${number(data.maximo)} ${unit}. Tendência: ${data.tendencia}. ${data.leituras_registradas} leituras.`;
}

export async function dailySummary() {
  const data = await Promise.all(['temperatura', 'umidade'].map(sensor => history(sensor, 24)));
  const lines = data.map(item => {
    const label = item.sensor === 'temperatura' ? 'Temperatura' : 'Umidade';
    const unit = item.sensor === 'temperatura' ? '°C' : '%';
    if (!item.leituras_registradas) return `${label}: sem dados registrados.`;
    return `${label}: média ${item.media} ${unit}, mín. ${item.minimo} ${unit}, máx. ${item.maximo} ${unit}; ${item.tendencia}.`;
  });
  return ['Resumo diário do Projeto IoT Home Assistant (sensor físico, últimas 24 h)', ...lines].join('\n');
}
