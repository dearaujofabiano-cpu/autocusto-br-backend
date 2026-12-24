/**
 * AutoCusto BR, backend
 *
 * A comparação de custo é aritmética feita em código (calculo.js) sobre os
 * dados do Inmetro (lookup.js) e os preços de dados/precos.json (precos.js).
 * Não depende de IA, de rede nem de chave: responde na hora e sempre igual.
 *
 * A IA ficou só com o parágrafo de análise, em /api/analise, na cascata
 * Gemini, Groq, OpenRouter. Ela reescreve números já calculados e o texto
 * dela só é aceito se não trouxer número novo, ver analise.js.
 *
 * Compatível com Vercel (Serverless) e Render.com (Web Service).
 */

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { lerOrigens, origemPermitida } = require('./origens');
const rateLimit = require('express-rate-limit');
const fetch = require('node-fetch');
const { obterTaxonomia, buscarVeiculo, obterMeta } = require('./lookup');
const { calcularComparativo, ErroCalculo } = require('./calculo');
const { obterPrecos, precosParaConta } = require('./precos');
const { montarAnalise, limparTexto, textoFielAosNumeros, fatosParaIA } = require('./analise');

const app = express();
const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GROQ_API_KEY = process.env.GROQ_API_KEY;
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;
const ORIGENS_PERMITIDAS = lerOrigens(process.env.ALLOWED_ORIGIN);

// ── MODELOS DA CASCATA ──────────────────────────────────────────────────────
// Configuráveis por variável de ambiente para permitir trocar de modelo sem
// alterar código: provedores depreciam modelos com frequência. Os defaults
// abaixo são o que roda se a env não estiver definida.
//
// GEMINI_MODEL: gemini-3.1-flash-lite tem 15 RPM e 500 RPD no nível gratuito,
// contra 5 RPM e 20 RPD dos demais Flash. O tráfego vem de canais sociais, que
// chegam em rajada, então o RPM é o gargalo real.
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite';

// GROQ_MODEL: substituto indicado pela Groq após a depreciação do
// llama-3.3-70b-versatile em 17/06/2026.
const GROQ_MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';

// OPENROUTER_MODELS: lista separada por vírgula, tentada em ordem até uma
// responder. Só modelos gratuitos por padrão: 'openrouter/auto' é PAGO e foi
// deliberadamente deixado de fora; para usá-lo, basta acrescentá-lo ao valor
// desta env. Os modelos free da OpenRouter rotacionam (os DeepSeek saíram do
// catálogo em jul/2026), e 'openrouter/free' é o auto-router gratuito, que
// escolhe sozinho um free disponível, resistente a essa rotação.
const OPENROUTER_MODELS = (
  process.env.OPENROUTER_MODELS ||
  'openrouter/free,meta-llama/llama-3.3-70b-instruct:free'
).split(',').map(m => m.trim()).filter(Boolean);

// ── TEMPO LIMITE DA CASCATA ────────────────────────────────────────────────
// Sem limite, uma camada que aceita a conexão e nunca responde trava a cascata
// inteira: não cai para a seguinte nem devolve erro, e o usuário fica esperando.
//
// São dois limites. O por chamada aborta uma camada lenta. O orçamento total
// impede que a soma das tentativas estoure o tempo máximo da função na
// hospedagem, o que mataria o processo antes de qualquer resposta ao cliente.
//
// REGRA DE CALIBRAGEM: o teto por chamada precisa caber no orçamento total
// vezes o número de camadas, ou seja, CASCATA_TIMEOUT_MS * 3 <= CASCATA_ORCAMENTO_MS.
// Quando isso não vale, a primeira camada consome o orçamento e as seguintes
// são puladas por falta de tempo, e o fallback existe só no papel.
//
// Os padrões abaixo respeitam a regra: 10000 * 3 = 30000, exatamente o
// orçamento, então cada uma das três camadas tem 10 s cheios.
//
// HISTÓRICO, para não repetir o erro: até 22/09/2026 os padrões eram 5000 e
// 8000, que quebram a regra (5000 * 3 = 15000 contra 8000 de orçamento). Na
// prática o Gemini ficava com 5 s, o Groq com os 3 s que sobravam e o
// OpenRouter com zero. Medição em produção naquele dia: 7 de 7 comparações
// falharam com 502, sempre em 8,2 s, e o OpenRouter nunca chegou a ser chamado
// de verdade. O fallback de três níveis existia só no papel.
//
// Aqueles valores tinham sido calibrados para um teto de 10 s por função, que
// era o do plano Hobby sem Fluid Compute. Esse teto não vale mais: com Fluid
// Compute, ligado por padrão, o Hobby tem 300 s de default e 300 s de máximo,
// então 30 s de orçamento cabem com folga larga.
// Ver https://vercel.com/docs/functions/limitations
//
// Ao mexer nesses números, por env ou aqui, conferir antes em Settings >
// Functions do projeto que o Fluid Compute está ligado e qual o Default Max
// Duration: orçamento acima do teto da função faz a Vercel matar o processo, e
// aí o usuário recebe um erro cru da plataforma no lugar da mensagem tratada
// que o backend devolveria.
const CHAMADA_TIMEOUT_MS = Number(process.env.CASCATA_TIMEOUT_MS) || 10000;
const CASCATA_ORCAMENTO_MS = Number(process.env.CASCATA_ORCAMENTO_MS) || 30000;

// Sem chave nenhuma o servidor sobe do mesmo jeito: a comparação não usa IA.
// Só o parágrafo de /api/analise deixa de ser reescrito e fica o texto padrão.
if (!GEMINI_API_KEY && !GROQ_API_KEY && !OPENROUTER_API_KEY) {
  console.warn('⚠️  Nenhuma chave de IA configurada: a análise usará sempre o texto padrão.');
}

// Confere os dois arquivos de dados já na subida. Tabela ausente ou preço
// inválido derruba aqui, com o motivo, e não na primeira comparação de alguém.
obterPrecos();
obterTaxonomia();

// ── TRUST PROXY (obrigatório no Vercel para o rate-limit funcionar) ─────────
app.set('trust proxy', 1);

// ── CORS ───────────────────────────────────────────────────────────────────
app.use(cors({
  origin: ORIGENS_PERMITIDAS.includes('*') ? '*' : (origin, cb) => {
    if (origemPermitida(origin, ORIGENS_PERMITIDAS)) cb(null, true);
    else cb(new Error('CORS: origem não autorizada'));
  },
  methods: ['POST', 'GET', 'OPTIONS'],
  allowedHeaders: ['Content-Type']
}));
app.use(express.json({ limit: '16kb' }));

// ── RATE LIMITING ──────────────────────────────────────────────────────────
// A comparação é conta local, barata, então o limite por pessoa é só uma
// trava contra abuso. Antes era de 20 por hora, porque cada comparação gastava
// cota de IA. Esse limite apertado continua valendo, mas só em /api/analise.
const globalLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, max: 5000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Servidor sobrecarregado. Tente novamente em alguns minutos.' }
});
const compararLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Muitas comparações em pouco tempo. Tente novamente em alguns minutos.' }
});
const LIMITE_ANALISE_POR_HORA = 20;
const iaGlobalLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, max: 500,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Análise por IA indisponível no momento.' }
});
const iaPerIpLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, max: LIMITE_ANALISE_POR_HORA,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Limite de análises por IA atingido nesta hora.' }
});

// ── SYSTEM PROMPT ──────────────────────────────────────────────────────────
// A IA não calcula mais nada. Recebe os números prontos e devolve um parágrafo.
// Até dezembro de 2026 este prompt trazia preços e pedia a conta inteira, e o
// modelo confundia km/Le com km por kWh. A proibição de número novo abaixo é
// reforçada em código por textoFielAosNumeros(), que não confia nela.
const SYSTEM_PROMPT = `Você escreve o parágrafo de análise de um comparativo de custo entre veículos no Brasil.

Você recebe os resultados JÁ CALCULADOS. Regras:
- Use somente os números fornecidos, exatamente como estão. Não calcule, não arredonde para outro valor, não some, não crie percentuais nem "X vezes mais".
- Um parágrafo, de 50 a 90 palavras, em linguagem simples, para quem está escolhendo um carro.
- Diga qual é o mais econômico e quanto custa por mês, e quanto os outros custam a mais por mês e por ano.
- Se houver observação sobre um veículo, mencione em uma frase.
- Termine lembrando que o gasto real varia com trânsito, jeito de dirigir e preços locais.
- Não use travessão. Use vírgula ou ponto.
- Responda no idioma pedido na mensagem (pt-BR ou English).

Devolva SOMENTE JSON válido, sem markdown: {"analise":"texto"}`;

// ── SCHEMA DA RESPOSTA ────────────────────────────────────────
// Mesmo contrato para Groq (json_schema strict) e Gemini (responseSchema,
// convertido abaixo). Strict exige todo campo em required e
// additionalProperties false. Ver https://console.groq.com/docs/structured-outputs
const SCHEMA_RESPOSTA = {
  type: 'object',
  additionalProperties: false,
  required: ['analise'],
  properties: {
    analise: { type: 'string' }
  }
};

/**
 * O Gemini nao aceita JSON Schema puro: usa um subconjunto do OpenAPI, com o
 * tipo em caixa alta, sem additionalProperties, e campo opcional marcado por
 * 'nullable' em vez de uniao com null. Converter aqui, a partir do mesmo
 * SCHEMA_RESPOSTA que o Groq usa, evita duas fontes de verdade divergindo.
 *
 * 'enum' fica de fora de proposito: nao e necessario para a validacao e
 * reduz a superficie de incompatibilidade entre versoes do modelo.
 */
function paraSchemaGemini(no) {
  if (!no || typeof no !== 'object') return no;

  // anyOf [X, null] e a forma de opcional no schema do Groq.
  if (Array.isArray(no.anyOf)) {
    const real = no.anyOf.find(o => o && o.type && o.type !== 'null');
    const aceitaNulo = no.anyOf.some(o => o && o.type === 'null');
    const convertido = paraSchemaGemini(real || {});
    if (aceitaNulo) convertido.nullable = true;
    return convertido;
  }

  const saida = {};
  if (no.type) saida.type = String(no.type).toUpperCase();
  if (no.items) saida.items = paraSchemaGemini(no.items);
  if (no.properties) {
    saida.properties = {};
    for (const [chave, valor] of Object.entries(no.properties)) {
      saida.properties[chave] = paraSchemaGemini(valor);
    }
  }
  if (Array.isArray(no.required)) saida.required = [...no.required];
  return saida;
}

const SCHEMA_GEMINI = paraSchemaGemini(SCHEMA_RESPOSTA);


// ── TEMPO LIMITE E ORÇAMENTO ───────────────────────────────────────────────

/**
 * Relógio do orçamento total da requisição. Cada camada pergunta quanto ainda
 * resta antes de tentar, e desiste em vez de estourar o tempo da função.
 */
function novoOrcamento(ms = CASCATA_ORCAMENTO_MS) {
  const fim = Date.now() + ms;
  return {
    restante: () => fim - Date.now(),
    esgotado: () => Date.now() >= fim,
  };
}

/**
 * fetch com AbortController. O limite efetivo é o menor entre o teto por
 * chamada e o que sobra do orçamento, para a última camada não ser cortada
 * pela hospedagem no meio da resposta.
 */
async function fetchComTimeout(url, opcoes, orcamento, rotulo) {
  const restante = orcamento ? orcamento.restante() : CHAMADA_TIMEOUT_MS;
  if (restante <= 0) {
    throw new Error(`${rotulo}: orçamento de tempo da cascata esgotado`);
  }
  const limite = Math.min(CHAMADA_TIMEOUT_MS, restante);
  const controlador = new AbortController();
  const alarme = setTimeout(() => controlador.abort(), limite);
  try {
    return await fetch(url, { ...opcoes, signal: controlador.signal });
  } catch (e) {
    if (e.name === 'AbortError') {
      throw new Error(`${rotulo}: sem resposta em ${limite} ms`);
    }
    throw e;
  } finally {
    clearTimeout(alarme);
  }
}

// ── GEMINI ─────────────────────────────────────────────────────────────────

function corpoGemini(mensagem, comSchema) {
  const generationConfig = {
    temperature: 0.1,
    maxOutputTokens: 2048,
    responseMimeType: 'application/json'
  };
  if (comSchema) generationConfig.responseSchema = SCHEMA_GEMINI;
  return JSON.stringify({
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: [{ role: 'user', parts: [{ text: mensagem }] }],
    generationConfig
  });
}

/**
 * Tenta com responseSchema e recua para a chamada sem schema se o Gemini
 * recusar com 400.
 *
 * O recuo existe porque esta e a camada que atende quase todo o trafego, e o
 * formato aceito varia entre versoes do modelo: GEMINI_MODEL e trocavel por
 * variavel de ambiente, entao um modelo futuro pode recusar o schema. Sem o
 * recuo, uma troca de modelo derrubaria o app inteiro em vez de so perder a
 * garantia de formato. Um 400 volta em menos de um segundo, entao o custo do
 * recuo cabe folgado no orcamento da cascata.
 *
 * Se o schema for recusado, textoFielAosNumeros() continua conferindo o
 * texto na rota, entao a resposta sem schema nao passa sem conferencia.
 */
async function callGemini(mensagem, orcamento) {
  if (!GEMINI_API_KEY) throw new Error('GEMINI_API_KEY não configurada');

  // A chave vai no header, nunca na URL. Com ela em '?key=...', qualquer
  // mensagem de erro que carregue a URL vazava o segredo: o node-fetch monta
  // erro de rede como `request to ${url} failed`, e essa mensagem terminava no
  // campo 'detalhes' da resposta 502, que e publica. Ver sanitizar() abaixo,
  // que fecha a mesma porta por outro lado.
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;
  const cabecalhos = {
    'Content-Type': 'application/json',
    'x-goog-api-key': GEMINI_API_KEY,
  };

  let res = await fetchComTimeout(url, {
    method: 'POST', headers: cabecalhos, body: corpoGemini(mensagem, true)
  }, orcamento, 'Gemini');

  if (res.status === 400) {
    const err = await res.json().catch(() => ({}));
    console.warn(`⚠️  Gemini recusou o responseSchema (${err?.error?.message || 'sem detalhe'}), repetindo sem schema`);
    res = await fetchComTimeout(url, {
      method: 'POST', headers: cabecalhos, body: corpoGemini(mensagem, false)
    }, orcamento, 'Gemini sem schema');
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Gemini HTTP ${res.status}`);
  }

  const data = await res.json();
  const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!raw) throw new Error('Gemini: resposta vazia');
  return JSON.parse(raw);
}

// ── GROQ ──────────────────────────────────────────────────────
const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

/**
 * Corpo da chamada ao Groq. Fica numa função porque a chamada e o retry de
 * rate limit precisam ser idênticos: enquanto era copiado nos dois lugares, o
 * retry divergia em silêncio a cada ajuste.
 *
 * Três decisões aqui:
 * - response_format json_schema em modo strict, e não json_object. É o que de
 *   fato obriga a resposta a ter o campo 'analise', ver SCHEMA_RESPOSTA.
 * - reasoning_effort low. O gpt-oss-120b é modelo de raciocínio e no padrão
 *   gasta boa parte do orçamento de tokens pensando antes de escrever, o que
 *   competia com o JSON e ainda somava latência numa camada que é fallback.
 * - max_completion_tokens no lugar de max_tokens, com folga de 2048 para 4096,
 *   para o JSON completo caber mesmo com raciocínio junto.
 */
function corpoGroq(mensagem) {
  return JSON.stringify({
    model: GROQ_MODEL,
    temperature: 0.1,
    max_completion_tokens: 4096,
    reasoning_effort: 'low',
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'analise_comparativo',
        strict: true,
        schema: SCHEMA_RESPOSTA
      }
    },
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: mensagem }
    ]
  });
}

function cabecalhosGroq() {
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${GROQ_API_KEY}`
  };
}

async function callGroq(mensagem, orcamento) {
  if (!GROQ_API_KEY) throw new Error('GROQ_API_KEY não configurada');

  const res = await fetchComTimeout(GROQ_URL, {
    method: 'POST',
    headers: cabecalhosGroq(),
    body: corpoGroq(mensagem)
  }, orcamento, 'Groq');

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const msg = err?.error?.message || `Groq HTTP ${res.status}`;
    if (res.status === 429) {
      // A espera de 3s só compensa se ainda houver orçamento para a tentativa.
      if (orcamento && orcamento.restante() < 3000 + 2000) {
        throw new Error('Groq rate limit sem orçamento de tempo para retry');
      }
      console.warn('⏳ Groq rate limit, aguardando 3s para retry...');
      await new Promise(r => setTimeout(r, 3000));
      const res2 = await fetchComTimeout(GROQ_URL, {
        method: 'POST',
        headers: cabecalhosGroq(),
        body: corpoGroq(mensagem)
      }, orcamento, 'Groq retry');
      if (!res2.ok) throw new Error('Groq rate limit persistente, passando para fallback');
      const data2 = await res2.json();
      const raw2 = data2?.choices?.[0]?.message?.content;
      if (!raw2) throw new Error('Groq retry: resposta vazia');
      return JSON.parse(raw2);
    }
    throw new Error(msg);
  }

  const data = await res.json();
  const raw = data?.choices?.[0]?.message?.content;
  if (!raw) throw new Error('Groq: resposta vazia');
  return JSON.parse(raw);
}

// ── OPENROUTER ─────────────────────────────────────────────────────────────

async function callOpenRouter(mensagem, orcamento) {
  if (!OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY não configurada');

  let ultimoErro = null;

  for (const model of OPENROUTER_MODELS) {
    // Cada modelo da lista é uma tentativa nova, e o orçamento vale para todas
    // somadas: sem isto, uma lista longa consumiria o tempo da função inteira.
    if (orcamento && orcamento.esgotado()) {
      throw new Error(`OpenRouter: orçamento de tempo da cascata esgotado. Último erro: ${ultimoErro || 'nenhuma tentativa concluída'}`);
    }
    try {
      const res = await fetchComTimeout('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${OPENROUTER_API_KEY}`,
          'HTTP-Referer': 'https://autocusto-br.vercel.app',
          'X-Title': 'AutoCusto BR'
        },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          max_tokens: 2048,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: mensagem }
          ]
        })
      }, orcamento, `OpenRouter ${model}`);

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error?.message || `OpenRouter HTTP ${res.status}`);
      }

      const data = await res.json();
      const raw = data?.choices?.[0]?.message?.content;
      if (!raw) throw new Error('OpenRouter: resposta vazia');

      const parsed = JSON.parse(raw.replace(/^```json\n?/, '').replace(/\n?```$/, ''));
      console.log(`✅ OpenRouter respondeu com sucesso, modelo: ${model}`);
      return parsed;

    } catch (err) {
      ultimoErro = err.message;
      console.warn(`⚠️  OpenRouter modelo ${model} falhou: ${ultimoErro}`);
    }
  }

  throw new Error(`OpenRouter: todos os modelos falharam. Último erro: ${ultimoErro}`);
}

// ── HIGIENE DE MENSAGEM DE ERRO ────────────────────────────────────────────
/**
 * Limpa mensagem de erro antes de ela sair para o cliente ou para o log.
 *
 * O campo 'detalhes' da resposta 502 e publico: qualquer um com curl le, e o
 * CORS nao protege disso, porque CORS so restringe navegador. Sem esta funcao,
 * um erro de rede do node-fetch ('request to <url> failed, reason: ...')
 * entregava a URL inteira, e com ela o que houvesse de segredo nela.
 *
 * Faz duas coisas, de proposito redundantes: apaga o valor literal de qualquer
 * chave configurada, e corta a query string de qualquer URL que sobre. A
 * primeira cobre a chave; a segunda cobre token futuro que alguem coloque em
 * URL sem lembrar deste arquivo. Host e caminho ficam, porque sao o que serve
 * para diagnosticar.
 */
function sanitizar(texto) {
  let s = String(texto == null ? '' : texto);
  for (const segredo of [GEMINI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY]) {
    if (segredo && segredo.length >= 8) {
      s = s.split(segredo).join('[REDIGIDO]');
    }
  }
  return s.replace(/(https?:\/\/[^\s?"']+)\?[^\s"']*/g, '$1?[REDIGIDO]');
}


// ── LEITURA DO PEDIDO ──────────────────────────────────────────────────────

class ErroPedido extends Error {
  constructor(status, codigo, mensagem) {
    super(mensagem);
    this.status = status;
    this.codigo = codigo;
  }
}

/**
 * Transforma o corpo da requisição em { registros, kmDia, idioma }.
 *
 * Formato atual: { veiculos: [{marca, modelo, versao}], km_dia, idioma }.
 *
 * Formato da tela anterior: { mensagem, veiculos, regiao }, com a
 * quilometragem escrita dentro do texto ("com 40 km por dia"). Continua aceito
 * porque tela e API são publicadas em momentos diferentes, e quem estiver com
 * a página antiga aberta na troca não pode ficar sem resposta. Do texto só se
 * aproveitam a quilometragem e o idioma: os preços que ele traz são ignorados.
 */
function lerPedido(corpo) {
  const b = corpo && typeof corpo === 'object' ? corpo : {};
  const mensagem = typeof b.mensagem === 'string' ? b.mensagem.slice(0, 1500) : '';

  let kmDia = b.km_dia;
  if (kmDia === undefined && mensagem) {
    const m = mensagem.match(/(\d+(?:[.,]\d+)?)\s*km\s+(?:por dia|per day)/i);
    if (m) kmDia = Number(m[1].replace(',', '.'));
  }
  const idioma = b.idioma === 'en' || /LANG:EN/.test(mensagem) ? 'en' : 'pt';

  const pedidos = (Array.isArray(b.veiculos) ? b.veiculos : [])
    .slice(0, 3)
    .filter(v => v && typeof v.marca === 'string' && typeof v.modelo === 'string' && v.marca && v.modelo);

  const registros = pedidos.map(v => {
    const versao = typeof v.versao === 'string' ? v.versao : '';
    const registro = buscarVeiculo(v.marca, v.modelo, versao);
    if (!registro) {
      // Só letras, números e pontuação comum voltam na mensagem: o nome vem
      // do cliente e a resposta é pública.
      const nome = [v.marca, v.modelo, versao].filter(Boolean).join(' ')
        .replace(/[^\p{L}\p{N} .,()\/#+-]/gu, '').slice(0, 120);
      throw new ErroPedido(404, 'VEICULO_NAO_ENCONTRADO', idioma === 'en'
        ? `We could not find "${nome}" in the Inmetro table. Reload the page and pick the vehicle again.`
        : `Não encontramos "${nome}" na tabela do Inmetro. Atualize a página e escolha o veículo de novo.`);
    }
    return registro;
  });

  return { registros, kmDia, idioma };
}

function compararPedido(corpo) {
  const { registros, kmDia, idioma } = lerPedido(corpo);
  const precos = obterPrecos();
  const comparativo = calcularComparativo({
    veiculos: registros, kmDia, precos: precosParaConta(precos), idioma,
  });
  return { comparativo, idioma, precos };
}

function responderErro(res, err) {
  if (err instanceof ErroPedido) {
    return res.status(err.status).json({ error: err.message, codigo: err.codigo });
  }
  if (err instanceof ErroCalculo) {
    return res.status(400).json({ error: err.message, codigo: err.codigo });
  }
  console.error('❌ Falha inesperada:', sanitizar(err && err.message));
  return res.status(500).json({ error: 'Falha interna ao calcular. Tente novamente.' });
}

// ── ROUTES ─────────────────────────────────────────────────────────────────
// Os modelos vêm das mesmas constantes que a cascata usa, nunca de texto fixo.
// Antes eram strings escritas à mão e ficaram defasadas: o endpoint anunciava
// "Gemini 2.5 Flash" e "Groq Llama 3.3 70B" enquanto a cascata já rodava
// gemini-3.1-flash-lite e openai/gpt-oss-120b, o que induzia a erro qualquer
// diagnóstico feito por aqui.
app.get('/', (req, res) => res.json({
  status: 'online',
  service: 'AutoCusto BR API',
  version: '3.0.0',
  calculo: 'codigo',
  dados: obterMeta(),
  ia_analise: [`Gemini: ${GEMINI_MODEL}`, `Groq: ${GROQ_MODEL}`, `OpenRouter: ${OPENROUTER_MODELS.join(', ')}`],
  timestamp: new Date().toISOString()
}));

// ── COMPARAR ───────────────────────────────────────────────────────────────
// Conta em código, sem IA. Devolve também o parágrafo padrão de análise, para
// a tela ter o resultado completo numa chamada só.
app.post('/api/comparar', globalLimiter, compararLimiter, (req, res) => {
  try {
    const { comparativo, idioma, precos } = compararPedido(req.body);
    return res.json({
      modo: 'comparativo',
      comparativo,
      analise: montarAnalise(comparativo, { idioma, precos }),
      fontes: { pbev: obterMeta(), precos },
    });
  } catch (err) {
    return responderErro(res, err);
  }
});

// ── ANÁLISE POR IA ─────────────────────────────────────────────────────────
// Ordem da cascata. A primeira que devolver um texto fiel aos números encerra.
// Fica em app.locals para os testes trocarem por camadas falsas.
const CAMADAS = [
  { nome: 'gemini',     chamar: callGemini,     ativa: !!GEMINI_API_KEY },
  { nome: 'groq',       chamar: callGroq,       ativa: !!GROQ_API_KEY },
  { nome: 'openrouter', chamar: callOpenRouter, ativa: !!OPENROUTER_API_KEY },
];
app.locals.camadasIA = CAMADAS.filter(c => c.ativa);

/**
 * Refaz a conta (o servidor não guarda nada entre chamadas) e pede à IA que
 * reescreva o parágrafo. Responde sempre 200 com uma análise utilizável:
 * 'origem' diz se o texto é da IA ou o padrão. A tela chama esta rota depois
 * de já ter mostrado o resultado, então demora ou falha aqui não atrasa nada.
 */
app.post('/api/analise', iaGlobalLimiter, iaPerIpLimiter, async (req, res) => {
  let conta;
  try {
    conta = compararPedido(req.body);
  } catch (err) {
    return responderErro(res, err);
  }
  const { comparativo, idioma, precos } = conta;
  const padrao = montarAnalise(comparativo, { idioma, precos });

  const mensagem = `${idioma === 'en' ? 'Language: English' : 'Idioma: pt-BR'}\n\n`
    + `RESULTADOS JÁ CALCULADOS\n${fatosParaIA(comparativo, { idioma, precos })}`;

  const orcamento = novoOrcamento();
  const falhas = {};

  for (const camada of req.app.locals.camadasIA) {
    try {
      const resposta = await camada.chamar(mensagem, orcamento);
      const texto = limparTexto(resposta && resposta.analise);
      if (!textoFielAosNumeros(texto, comparativo, { idioma, precos })) {
        throw new Error('texto vazio ou com número que não está no resultado');
      }
      console.log(`✅ ${camada.nome} escreveu a análise`);
      const corpo = { analise: texto, origem: 'ia', _ia: camada.nome };
      // Quando uma camada falha mas outra salva, o motivo da falha vai junto:
      // sem isso a degradação silenciosa fica invisível.
      if (Object.keys(falhas).length > 0) corpo._falhas = falhas;
      return res.json(corpo);
    } catch (err) {
      const limpo = sanitizar(err.message);
      falhas[camada.nome] = limpo;
      console.warn(`⚠️  ${camada.nome} falhou: ${limpo}`);
    }
  }

  const corpo = { analise: padrao, origem: 'padrao' };
  if (Object.keys(falhas).length > 0) corpo._falhas = falhas;
  return res.json(corpo);
});

app.get('/api/status', (req, res) => res.json({
  status: 'ok',
  calculo: 'codigo',
  limite_analise_por_hora: LIMITE_ANALISE_POR_HORA,
  gemini: GEMINI_API_KEY ? 'configurado' : 'não configurado',
  groq: GROQ_API_KEY ? 'configurado' : 'não configurado',
  openrouter: OPENROUTER_API_KEY ? 'configurado' : 'não configurado'
}));

// ── PREÇOS DE REFERÊNCIA ───────────────────────────────────────────────────
// A tela mostra estes valores e a fonte deles. É o mesmo arquivo que a conta
// usa, então o que aparece na lateral é sempre o que entrou no cálculo.
app.get('/api/precos', globalLimiter, (req, res) => res.json(obterPrecos()));

// ── TAXONOMIA (para seletores em cascata do frontend) ──────────────────────
// Leitura estática. Devolve apenas os textos (marca, modelo, versão), sem
// dados de consumo, para manter o payload pequeno. O nome da versão já vem
// sem repetição dentro do modelo, ver rotularVersoes() em lookup.js.
app.get('/api/veiculos/taxonomia', globalLimiter, (req, res) => {
  try {
    const taxonomia = obterTaxonomia(); // só região BR / pbev.json por enquanto
    res.json(taxonomia);
  } catch (e) {
    console.error('❌ Falha ao montar taxonomia:', e.message);
    res.status(500).json({ error: 'Falha ao carregar taxonomia de veículos.' });
  }
});

const servidor = app.listen(PORT, () => {
  console.log(`✅ AutoCusto BR backend na porta ${PORT}`);
  console.log(`🤖 Gemini:      ${GEMINI_API_KEY ? 'configurado ✓' : 'NÃO CONFIGURADO ✗'}  → ${GEMINI_MODEL}`);
  console.log(`🤖 Groq:        ${GROQ_API_KEY ? 'configurado ✓' : 'NÃO CONFIGURADO ✗'}  → ${GROQ_MODEL}`);
  console.log(`🤖 OpenRouter:  ${OPENROUTER_API_KEY ? 'configurado ✓' : 'NÃO CONFIGURADO ✗'}  → ${OPENROUTER_MODELS.join(', ')}`);
});

module.exports = app;
// Para os testes aguardarem a subida e fecharem a porta ao terminar.
module.exports.servidor = servidor;
