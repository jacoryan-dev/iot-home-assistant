# Projeto IoT Home Assistant

Projeto da Unidade III de IoT. Um ESP32 coleta temperatura e umidade de um DHT22 e controla um LED que representa a iluminação. O Home Assistant mostra os dados, mantém o histórico e gera alertas. O WhatsApp recebe notificações e é a interface para consultas e comandos. O agente usa o Qwen3 por meio do Ollama no Mac.

## Estado atual

| Parte | Estado |
|---|---|
| ESP32, DHT22 e LED | Temperatura e umidade chegam pelo MQTT. O LED acende e apaga com `ON` e `OFF` publicados pelo Home Assistant ou pelo agente. |
| Home Assistant e Mosquitto | Rodam em uma VM. O painel **Projeto IoT Home Assistant** aparece na barra lateral. |
| WhatsApp | O bot recebe mensagens de texto e de voz dos números autorizados e entrega as respostas e os alertas. |
| Agente e Ollama | Atende comandos diretos e pedidos em linguagem natural com `qwen3:4b`. As quatro ferramentas já foram usadas em pedidos reais, e o LED confirma o novo estado depois de cada comando. |
| Voz | Mensagens de voz são transcritas no Mac pelo Whisper e seguem o mesmo caminho do texto. |

O projeto se chama **Projeto IoT Home Assistant**, o firmware usa `projeto-iot` e o prefixo MQTT dos dispositivos é `iot/projeto-iot/`.

## Arquitetura

~~~mermaid
flowchart TD
    ESP["ESP32 · DHT22 e LED"] <-->|"Wi‑Fi de 2,4 GHz"| SOCAT["socat no Mac"]
    SOCAT <-->|"TCP 1883"| MQTT["Mosquitto na VM"]
    MQTT <-->|"Leituras, estado e comandos"| HA["Home Assistant na VM"]
    MQTT <-->|"Entrada e saída"| BOT["Bot Node.js no Mac"]
    BOT <-->|"Conversa privada"| WA["WhatsApp"]
    BOT <-->|"Áudio e texto"| WH["Whisper no Mac"]
    MQTT <-->|"Pedidos e respostas"| AG["Agente Node.js no Mac"]
    AG -->|"API REST"| HA
    AG <-->|"Ferramentas e respostas"| OLL["Ollama · Qwen3 no Mac"]
~~~

1. O ESP32 lê o DHT22 a cada 10 segundos e publica temperatura e umidade em tópicos separados. O Home Assistant transforma esses dados em entidades para o painel e o histórico.
2. O Home Assistant avalia o limiar fixo de 30 °C e publica a notificação em `bot/saida`. O bot encaminha a mensagem ao WhatsApp. Esse alerta funciona com o agente e o Ollama parados.
3. Uma mensagem privada de um número permitido entra pelo bot e é publicada em `bot/entrada`. Mensagem de voz é transcrita no próprio Mac pelo Whisper antes de seguir, e o áudio não sai da máquina. O agente executa comandos diretos ou usa o Ollama para escolher uma ferramenta. Ele obtém dados da API do Home Assistant ou comanda o LED por MQTT. A resposta volta pelo bot.
4. Quando o agente entende um pedido de ligar ou desligar o LED, ele aciona na hora, sem pedir confirmação. O firmware confirma o estado por MQTT e a saída fica ligada até alguém mandar desligar.

## Arquivos do projeto

| Caminho | Função |
|---|---|
| `firmware/projeto-iot.yaml` | Configuração ESPHome do ESP32, do DHT22, do LED e do MQTT. |
| `firmware/secrets.example.yaml` | Modelo para criar `firmware/secrets.yaml` localmente. |
| `home-assistant/` | Pacote YAML de entidades e automações, além de `dashboard.yaml`. |
| `src/bot.js` | Sessão do WhatsApp Web, identificação do remetente autorizado, transcrição de áudio e ponte WhatsApp ↔ MQTT. |
| `src/transcribe.js` e `src/transcribe.py` | Transcrição local de mensagens de voz com faster-whisper. O processo Python fica aberto, com o modelo carregado. |
| `src/agent.js` | Consumo dos pedidos, comandos diretos, auditoria, chamadas de ferramentas e respostas. |
| `src/llm.js` | Ferramentas declaradas e chamadas à API `/api/chat` do Ollama. |
| `src/home-assistant.js` | Leitura de entidades, histórico e resumo pela API REST do Home Assistant. |
| `src/mqtt.js` | Conexão, lista de números e constantes dos tópicos. |
| `src/mqtt-cli.js` | Escuta, publicação e simulação de calor. |
| `package.json` e `package-lock.json` | Scripts, dependências e versões resolvidas. |
| `.env.example` | Campos de configuração do bot e do agente. |

## Montagem e firmware

Desconecte o USB antes de mexer nos fios.

| Ligação | Destino |
|---|---|
| DHT22 `+` | ESP32 `3V3` |
| DHT22 `OUT` | ESP32 `D27` / `GPIO27` |
| DHT22 `−` | ESP32 `GND` |
| ESP32 `D23` / `GPIO23` | Resistor de 220 Ω em série com a perna longa do LED |
| Perna curta do LED | ESP32 `GND` |

Na montagem usada, o jumper de D23 entra em **A24**, o resistor liga **D24 a D19**, a perna longa do LED entra em **B19**, a curta em **B16**, e o jumper de GND entra em **E16**. O ESP32 e o sensor ficam ao lado da protoboard. A porta serial observada no Mac foi `/dev/cu.usbserial-0001`. Se mudar, confira com `ls /dev/cu.*` e ajuste o comando de gravação.

Para preparar o ambiente do firmware do zero, use Python 3.12. Se precisar instalar o Python pelo Homebrew, rode `brew install python@3.12`.

~~~bash
python3.12 -m venv .venv
.venv/bin/python -m pip install esphome==2026.11.2
test -f firmware/secrets.yaml || cp firmware/secrets.example.yaml firmware/secrets.yaml
~~~

Se o Homebrew instalou o Python e o terminal ainda não encontra `python3.12`, crie o ambiente com `"$(brew --prefix python@3.12)/bin/python3.12" -m venv .venv` e siga com a instalação do ESPHome.

Preencha `wifi_ssid` e `wifi_password` com os dados da rede de 2,4 GHz. Em `mqtt_host`, use o IPv4 do Mac no hotspot, com o `socat` escutando nele. Preencha `mqtt_username` e `mqtt_password` com os dados do broker. Para regravar quando houver alteração no firmware, abra o terminal na pasta do projeto e rode:

~~~bash
.venv/bin/esphome config firmware/projeto-iot.yaml &&
.venv/bin/esphome run firmware/projeto-iot.yaml --device /dev/cu.usbserial-0001
~~~

## Rede e Home Assistant

O ESP32 usado no projeto trabalha em 2,4 GHz. Como a rede da casa foi identificada como 5 GHz, o Mac e o ESP32 passaram a usar o hotspot de 2,4 GHz do celular. No iPhone, **Ajustes → Acesso Pessoal → Maximizar Compatibilidade** ativa essa banda. O Home Assistant continua na VM, em uma rede que o Mac alcança. O `socat` encaminha a conexão MQTT do ESP32 do Mac para a VM.

| Serviço | Endereço usado |
|---|---|
| ESP32 → MQTT | IPv4 do Mac no hotspot, porta TCP 1883. |
| `socat` → MQTT e processos Node.js → MQTT | IPv4 da VM alcançável pelo Mac, porta TCP 1883. |
| Mac → painel e API do Home Assistant | IPv4 da VM, porta 8123 do Home Assistant. |
| Agente → Ollama | `http://127.0.0.1:11434`. |

Se a rede mudar, confira os endereços atuais. Para reconstruir o encaminhamento no Mac, substitua os endereços abaixo pelos seus. `nc` confirma a rota TCP até a VM, e o `socat` deve ficar rodando enquanto o ESP32 usa esse caminho.

~~~bash
nc -vz -G 3 IP_DA_VM 1883
socat -d -d TCP-LISTEN:1883,bind=IP_DO_MAC_NO_HOTSPOT,reuseaddr,fork TCP:IP_DA_VM:1883
~~~

Na VM, instale e inicie o **Mosquitto broker** em **Configurações → Apps** e configure a integração **MQTT** em **Configurações → Dispositivos e serviços**. O usuário de MQTT utilizado é `conexao_mqtt`.

### Aplicar o pacote e o painel

No Home Assistant OS, abra **Configurações → Apps → File editor**. Se precisar instalar, procure em **Instalar app**. Depois de iniciar o editor, clique em **Abrir interface web** e no ícone de pasta.

1. Ao lado de `configuration.yaml`, crie a pasta `packages`. Copie o YAML de entidades e automações da pasta `home-assistant` do projeto para `packages/projeto_iot.yaml`.
2. Copie o conteúdo de `home-assistant/dashboard.yaml` para `projeto_iot_dashboard.yaml`, ao lado de `configuration.yaml`.
3. Inclua os blocos abaixo em `configuration.yaml`. Se as chaves já estiverem presentes, acrescente os valores nos blocos existentes. Preserve as outras integrações da VM.

~~~yaml
homeassistant:
  packages: !include_dir_named packages

lovelace:
  dashboards:
    projeto-iot:
      mode: yaml
      filename: projeto_iot_dashboard.yaml
      title: Projeto IoT Home Assistant
      icon: mdi:home-thermometer
      show_in_sidebar: true
~~~

Salve. Vá em **Configurações → Ferramentas → YAML → Verificar configuração**. Se passar, use **Configurações → Sistema → ⏻ → Reiniciar Home Assistant**. Abra **Projeto IoT Home Assistant** na barra lateral ou no caminho `/projeto-iot`. Os IDs usados no dashboard e em `src/home-assistant.js` devem bater com os IDs que realmente aparecem em **Configurações → Ferramentas → Estados**.

## Protocolo MQTT

| Tópico | Quem publica e conteúdo |
|---|---|
| `iot/projeto-iot/real/temperatura` | ESP32, número em °C. |
| `iot/projeto-iot/real/umidade` | ESP32, número em %. |
| `iot/projeto-iot/esp/status` | Disponibilidade do ESP32, `online` ou `offline`. |
| `iot/projeto-iot/lampada/set` | Home Assistant ou agente, `ON` ou `OFF` sem retenção. |
| `iot/projeto-iot/lampada/state` | ESP32, estado lógico `ON` ou `OFF`. |
| `iot/projeto-iot/simulacao/temperatura` e `iot/projeto-iot/simulacao/umidade` | Valores numéricos de teste selecionados pelo interruptor de simulação. |
| `iot/projeto-iot/resumo` | Automação de horário, payload `RESUMO`. |
| `bot/entrada` | Bot, JSON com `from` autorizado, `text` e `id` de mensagem. O agente usa o ID para deduplicar. Em mensagem de voz, `text` é a transcrição e vem `audio: true`. |
| `bot/saida` | Agente ou automação, JSON com `text` e `to` opcional. Sem `to`, o bot usa o primeiro número autorizado. Publique sem retenção. |

## Executar bot e agente no Mac

Use Node.js 22 ou superior e abra a pasta do projeto no VS Code, no nível do `package.json`. O projeto usa o Chrome instalado no Mac quando `CHROME_PATH` está configurado.

~~~bash
test -f .env || cp .env.example .env
PUPPETEER_SKIP_DOWNLOAD=true npm ci
~~~

| Campo do `.env` | Como preencher |
|---|---|
| `MQTT_URL` | `mqtt://IP_DA_VM:1883`, com o endereço que o Mac alcança. |
| `MQTT_USERNAME` | `conexao_mqtt`. |
| `MQTT_PASSWORD` | Senha MQTT local. |
| `HA_URL` | Endereço que abre o painel no Mac, normalmente `http://IP_DA_VM:8123`. |
| `HA_TOKEN` | Token de longa duração. No Home Assistant, clique no nome de usuário no canto inferior esquerdo, abra **Segurança → Tokens de acesso de longa duração → Criar token**, copie e cole no `.env`. |
| `OLLAMA_URL` | `http://127.0.0.1:11434`. |
| `OLLAMA_MODEL` | `qwen3:4b`. |
| `WHATSAPP_ALLOWED` | Número pessoal autorizado em formato país + DDD + número, só dígitos. Use vírgula entre números completos quando houver mais de um. O primeiro recebe alertas e resumo. |
| `CHROME_PATH` | `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` quando o Chrome está em Aplicativos. |
| `WHISPER_MODEL` | Opcional. Modelo de transcrição, padrão `large-v3-turbo`. `small` é mais leve, mas erra bem mais em português. |
| `WHISPER_DEVICE` | Opcional. `auto` (padrão) usa a GPU do Mac e cai para a CPU se ela falhar. `cpu` força a CPU. |
| `WHISPER_PYTHON` | Opcional. Caminho de outro Python com o faster-whisper. O padrão é `.venv-whisper/bin/python`. |

O `package.json` fixa o `whatsapp-web.js` na revisão upstream `38eb45b2759450cc6fccb6a7a3f2cbc3bdb87db2`. A versão publicada no npm falhava ao abrir o WhatsApp Web com `Cannot read properties of null (reading 'Socket')`. O `npm ci` instala a revisão corrigida.

Para o bot entender mensagens de voz, prepare o Whisper uma vez. Ele fica num ambiente Python separado do ESPHome. O PyAV fica na versão 18 porque o faster-whisper 1.2.1 não funciona com o 19. O último comando baixa o modelo, cerca de 1,6 GB:

~~~bash
python3.12 -m venv .venv-whisper
.venv-whisper/bin/python -m pip install faster-whisper "av>=18,<19"
.venv-whisper/bin/python -c "from faster_whisper import download_model; download_model('large-v3-turbo')"
~~~

1. **Terminal do bot:** rode `npm run bot`. Com o Whisper instalado, aparecem também `[transcritor] modelo pronto.` Na conta do WhatsApp do bot, abra **Dispositivos conectados → Conectar dispositivo** e leia o QR do terminal. Aguarde `[bot] MQTT conectado.` e `[bot] WhatsApp pronto.`. Na conversa de teste, o número pessoal envia para a conta do bot.
2. **Ollama:** instale pelo [site oficial](https://ollama.com/download/mac), abra o aplicativo e selecione o uso local. Se o modelo ainda precisar ser baixado, rode `ollama pull qwen3:4b`. Confirme com `ollama list`.
3. **Terminal do agente:** rode `npm run agent` na mesma pasta. Aguarde `[agente] MQTT conectado.`. Deixe bot, agente e Ollama rodando.
4. **Terminal de diagnóstico:** para observar a conversa do sistema, rode `npm run mqtt -- listen 'bot/#'`. Para publicar um valor de teste, use `npm run mqtt -- send TÓPICO VALOR`. Use a saída localmente e oculte números antes de compartilhar.

## Uso pelo WhatsApp

| Mensagem | Resultado |
|---|---|
| `/status` | Temperatura, umidade e estado do LED, sem passar pelo Ollama. |
| `/ligar lampada` e `/desligar lampada` | Aciona o LED direto e espera a confirmação do ESP32. |
| `/resumo` | Mínimo, máximo, média e tendência do sensor físico nas últimas 24 horas. |
| Texto livre ou áudio | O Qwen3 escolhe entre `ler_sensor`, `consultar_historico`, `listar_dispositivos` e `controlar_dispositivo`. Pedidos de histórico sem período usam 3 horas. |

Os comandos ignoram maiúsculas e acentos. O código monta a resposta das ferramentas, e o modelo só escolhe qual delas chamar. No `qwen3:4b`, um pedido em linguagem natural leva de alguns segundos a pouco mais de um minuto, e o agente espera até 2 minutos pelo Ollama. Se o Ollama falhar ou estiver parado, a resposta sugere os comandos diretos.

### Limites e segurança

- O bot só aceita conversas privadas de números em `WHATSAPP_ALLOWED`. O endereço do remetente, inclusive o `@lid`, é comparado com os endereços que o WhatsApp informa para cada número autorizado.
- Cada número pode mandar até 8 pedidos por minuto, e um de cada vez. Mensagens acima de 500 caracteres e áudios acima de 60 segundos são recusados. Mensagens repetidas são descartadas pelo ID.
- O único atuador é a lâmpada, com um acionamento por mensagem. Pedidos condicionais ou agendados, como "liga a luz se esquentar", são recusados.
- Cada pedido, ferramenta e comando vai para `auditoria.jsonl`, com o remetente mascarado nos 4 últimos dígitos.

## Testes do sistema

| Teste | Como verificar |
|---|---|
| Leituras físicas | Desligue a simulação no painel. Confira temperatura, umidade e histórico das entidades físicas. |
| LED físico | Acione o interruptor do painel ou publique `ON` e `OFF` em `iot/projeto-iot/lampada/set` sem retenção. Confira o LED e `lampada/state`. |
| Entrega direta no WhatsApp | Na tela da integração MQTT do Home Assistant, em **Publicar um pacote**, use o tópico `bot/saida`, payload `{"text":"Teste do Projeto IoT Home Assistant"}` e Retain desmarcado. |
| Alerta de 30 °C | Com a simulação desligada, rode `npm run mqtt -- cool` para preparar 28 °C. Ligue a simulação, confirme 28 °C no painel e execute `npm run mqtt -- heat`. Deve sair um alerta ao cruzar 30 °C. Desligue a simulação ao terminar. |
| Comando direto | Envie `/status` do número autorizado para o bot. A resposta deve conter temperatura, umidade e estado do LED. |
| Consulta em linguagem natural | Envie “Qual a temperatura agora?” e confira o uso de `ler_sensor` e o valor do painel. Teste também “Como foi a temperatura nas últimas 3 horas?” para `consultar_historico`. |
| Mensagem de voz | Grave um áudio dizendo “liga a lâmpada”. O LED acende e a resposta é a mesma de um pedido por texto. Áudios com mais de 60 segundos são recusados. |
| Controle | Com o LED apagado, peça “Ligue a luz”. O LED deve acender na hora, sem confirmação. Envie `/desligar lampada` para apagar. |
| Resumo diário | Envie `/resumo`. Para verificar o agendamento, confira o fuso `America/Fortaleza` no Home Assistant e execute manualmente a automação de resumo das 18h. |

### Diagnóstico

Se o bot parar de responder, siga a mensagem pelo terminal de diagnóstico (`npm run mqtt -- listen 'bot/#'`) e pelos logs do bot e do agente.

- `/status` passa pela entrada do WhatsApp, pelo MQTT, pela API REST do Home Assistant e pela saída do bot. A chamada ao Ollama acontece no teste em linguagem natural.
- Sem `bot/entrada` após a mensagem, examine o evento de entrada, a identificação do remetente e os descartes em `src/bot.js`.
- Com `bot/entrada` e sem `bot/saida`, examine o contrato `from/text/id`, a inscrição do agente, a auditoria e a API do Home Assistant.
- Com `bot/saida` mas sem entrega no celular, examine o destinatário resolvido e o envio em `src/bot.js`.
- Com `/status` funcionando e a pergunta em linguagem natural falhando, examine o Ollama, o retorno de ferramentas e os erros em `auditoria.jsonl`.

## Requisitos e entrega

O enunciado pede um agente com pelo menos três ferramentas. A implementação de referência tem `ler_sensor`, `consultar_historico`, `listar_dispositivos` e `controlar_dispositivo`. Hermes é um exemplo do enunciado, que aceita Qwen e Llama com chamadas de ferramentas.

O projeto usa números autorizados, ferramentas e ações permitidas, limites por remetente e auditoria. O resumo diário do histórico físico às 18h é o desafio criativo adotado na implementação de referência.

- [ ] Validar o alerta automático e a resposta do agente pelo WhatsApp.
- [ ] Demonstrar pelo menos três ferramentas com pedidos em linguagem natural e resultados reais.
- [ ] Mostrar acionamento direto, limites e fallback com o Ollama indisponível.
- [ ] Conferir o resumo e exportar o painel e as automações efetivamente usados.
- [ ] Entregar código com instruções, configuração exportada do Home Assistant, documento de 2–3 páginas e vídeo de aproximadamente 10 minutos com áudio. No documento, registrar decisões de segurança e uso de IA.

Mantenha `.env`, `firmware/secrets.yaml`, `.wwebjs_auth/`, `.wwebjs_cache/` e `auditoria.jsonl` locais. Compartilhe os arquivos de exemplo e trechos de logs com dados pessoais ocultos. Revise os arquivos selecionados antes de anexar, gravar a tela ou publicar o repositório.

## Referências

- [Configuração em pacotes no Home Assistant](https://www.home-assistant.io/docs/configuration/packages/)
- [Painéis YAML no Home Assistant](https://www.home-assistant.io/dashboards/dashboards/)
- [Integração MQTT no Home Assistant](https://www.home-assistant.io/integrations/mqtt/)
- [ESPHome pela linha de comando](https://esphome.io/guides/cli/)
- [Correção Socket no whatsapp-web.js](https://github.com/wwebjs/whatsapp-web.js/commit/38eb45b2759450cc6fccb6a7a3f2cbc3bdb87db2)
- [Chamada de ferramentas no Ollama](https://docs.ollama.com/capabilities/tool-calling)
