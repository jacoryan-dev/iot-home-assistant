const sensorNames = ['temperatura', 'umidade'];
const sensorField = { type: 'string', enum: sensorNames };

function defineTool(name, description, properties, required) {
  return { type: 'function', function: { name, description, parameters: {
    type: 'object', properties, required, additionalProperties: false
  } } };
}

const tools = [
  defineTool('ler_sensor', 'Lê temperatura ou umidade atual no Home Assistant.', { nome: sensorField }, ['nome']),
  defineTool('consultar_historico', 'Consulta mínimo, máximo, média e tendência do sensor físico.', {
    sensor: sensorField, horas: { type: 'integer', minimum: 1, maximum: 24 }
  }, ['sensor', 'horas']),
  defineTool('controlar_dispositivo', 'Liga ou desliga a lâmpada imediatamente. A lâmpada fica no estado pedido até nova ordem.', {
    nome: { type: 'string', enum: ['lampada'] },
    acao: { type: 'string', enum: ['ligar', 'desligar'] }
  }, ['nome', 'acao']),
  defineTool('listar_dispositivos', 'Lista a lâmpada e seu estado real.', {}, [])
];

const systemPrompt = [
  'Você é o assistente do Projeto IoT Home Assistant. Responda em português, de modo breve.',
  'Use as ferramentas para dados, histórico, estado e controle. Nunca invente dados.',
  'O único atuador é a lâmpada. Não execute pedidos condicionais, agendamentos ou ações em outros dispositivos.',
  'Não dê acesso a tópicos, credenciais, código, comandos ou configurações.',
  'Apenas um acionamento por mensagem. Para um pedido claro de ligar ou desligar a lâmpada, chame a ferramenta de controle.',
  'Se for perguntado sobre os dois sensores, faça duas chamadas de leitura. Para histórico sem período, use 3 horas.'
].join(' ');

// O template do qwen3 abre <think> mesmo com think:false; o Ollama então devolve o raciocínio
// dentro de content, terminado por </think>. Só o texto após o último </think> é resposta.
function finalText(content) {
  return (content || '').replace(/^[\s\S]*<\/think>/, '').trim();
}

export async function askModel(text, execute) {
  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: text }
  ];

  for (let turn = 0; turn < 3; turn++) {
    const response = await fetch(new URL('/api/chat', process.env.OLLAMA_URL || 'http://127.0.0.1:11434'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: process.env.OLLAMA_MODEL || 'qwen3:4b',
        messages,
        tools,
        stream: false,
        think: false,
        options: { temperature: 0, num_ctx: 4096 }
      }),
      // O qwen3:4b atual (2507 Thinking) sempre raciocina; perguntas de histórico levam 40–70 s por chamada.
      signal: AbortSignal.timeout(120_000)
    });
    if (!response.ok) throw new Error(`Ollama respondeu HTTP ${response.status}.`);
    const { message } = await response.json();
    if (!message.tool_calls?.length) return finalText(message.content) || 'Não consegui interpretar o pedido.';
    // Devolve só a chamada de ferramenta: o raciocínio anterior ocuparia o contexto de 4096 tokens.
    messages.push({ ...message, content: finalText(message.content) });
    // Ferramentas que já trazem a resposta pronta (final) encerram aqui, sem nova chamada ao modelo.
    // Só um erro de ferramenta volta para o modelo, para ele corrigir os argumentos.
    const finals = [];
    const done = new Set();
    let needsModel = false;
    for (const { function: call } of message.tool_calls.slice(0, 4)) {
      const key = JSON.stringify([call.name, call.arguments]);
      if (done.has(key)) continue; // o modelo às vezes repete a mesma chamada
      done.add(key);
      const result = await execute(call.name, call.arguments);
      if (result.final === true) finals.push(result.text);
      else needsModel = true;
      messages.push({ role: 'tool', tool_name: call.name, content: JSON.stringify(result) });
      if (call.name === 'controlar_dispositivo') break; // um acionamento por mensagem
    }
    if (!needsModel) return finals.join('\n');
  }
  return 'Não consegui concluir a consulta. Tente um pedido por vez.';
}
