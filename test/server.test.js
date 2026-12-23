/**
 * Testes das rotas, com o servidor de verdade numa porta livre.
 *
 * Sobem sem nenhuma chave de IA, de propósito: a comparação não pode mais
 * depender de IA para responder. A IA só entra em /api/analise, e ali é
 * trocada por camadas falsas para provar o filtro de números.
 */

process.env.PORT = '0';
process.env.GEMINI_API_KEY = '';
process.env.GROQ_API_KEY = '';
process.env.OPENROUTER_API_KEY = '';
process.env.ALLOWED_ORIGIN = '*';

const test = require('node:test');
const assert = require('node:assert/strict');

const app = require('../server');

const ONIX = { marca: 'CHEVROLET', modelo: 'ONIX', versao: 'PREMIER' };
const DOLPHIN = { marca: 'BYD', modelo: 'DOLPHIN MINI', versao: 'GS EV' };

let base;
test.before(async () => {
  if (!app.servidor.listening) await new Promise(ok => app.servidor.once('listening', ok));
  base = `http://127.0.0.1:${app.servidor.address().port}`;
});
test.after(() => new Promise(ok => app.servidor.close(ok)));

async function post(rota, corpo) {
  const res = await fetch(base + rota, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo),
  });
  return { status: res.status, corpo: await res.json() };
}
async function get(rota) {
  const res = await fetch(base + rota);
  return { status: res.status, corpo: await res.json() };
}

// ── /api/comparar ───────────────────────────────────────────────────────────

test('comparar responde sem nenhuma chave de IA configurada', async () => {
  const { status, corpo } = await post('/api/comparar', { veiculos: [ONIX, DOLPHIN], km_dia: 40 });
  assert.equal(status, 200);
  assert.equal(corpo.modo, 'comparativo');
  assert.equal(corpo.comparativo.veiculos.length, 2);
  assert.equal(corpo.comparativo.parametros.km_dia, 40);
});

test('comparar devolve o elétrico em kWh na ordem de grandeza certa', async () => {
  const { corpo } = await post('/api/comparar', { veiculos: [ONIX, DOLPHIN], km_dia: 40 });
  const eletrico = corpo.comparativo.veiculos[1].cenarios[0];
  assert.equal(eletrico.unidade_consumo, 'kWh');
  assert.ok(eletrico.consumo_mes > 180 && eletrico.consumo_mes < 195, `veio ${eletrico.consumo_mes}`);
});

test('comparar traz a análise padrão e de onde vêm os dados', async () => {
  const { corpo } = await post('/api/comparar', { veiculos: [ONIX, DOLPHIN], km_dia: 40 });
  assert.match(corpo.analise, /BYD DOLPHIN MINI GS EV/);
  assert.equal(corpo.fontes.pbev.edicao, '09/12/2026');
  assert.equal(corpo.fontes.precos.combustiveis.periodo.fim, '2026-12-19');
});

test('comparar usa os preços de dados/precos.json', async () => {
  const { corpo } = await post('/api/comparar', { veiculos: [ONIX, DOLPHIN], km_dia: 40 });
  const precos = (await get('/api/precos')).corpo;
  assert.equal(corpo.comparativo.parametros.preco_gasolina, precos.combustiveis.gasolina);
  assert.equal(corpo.comparativo.parametros.preco_kwh, precos.energia.kwh);
});

test('comparar em inglês devolve cenários e análise em inglês', async () => {
  const { corpo } = await post('/api/comparar', { veiculos: [ONIX, DOLPHIN], km_dia: 40, idioma: 'en' });
  assert.equal(corpo.comparativo.veiculos[1].cenarios[0].nome, 'Electric');
  assert.match(corpo.analise, /per month/);
});

test('comparar aceita o formato da tela antiga, com a quilometragem dentro da mensagem', async () => {
  // A tela e a API são publicadas em momentos diferentes. Quem estiver com a
  // página antiga aberta na hora da troca precisa continuar sendo atendido.
  const { status, corpo } = await post('/api/comparar', {
    mensagem: 'LANG:PT\nREGIÃO: Brasil\nPRICES BR: gas R$6.65/L\n\nCompare os veículos abaixo com 55 km por dia:\nVeículo A: X\nVeículo B: Y',
    veiculos: [ONIX, DOLPHIN],
    regiao: 'BR',
  });
  assert.equal(status, 200);
  assert.equal(corpo.comparativo.parametros.km_dia, 55);
  assert.equal(corpo.comparativo.parametros.preco_gasolina, (await get('/api/precos')).corpo.combustiveis.gasolina);
});

test('veículo que não está na tabela é recusado pelo nome, sem aproximar', async () => {
  const { status, corpo } = await post('/api/comparar', {
    veiculos: [ONIX, { marca: 'BYD', modelo: 'DOLPHIN MINI', versao: 'INEXISTENTE' }], km_dia: 40,
  });
  assert.equal(status, 404);
  assert.equal(corpo.codigo, 'VEICULO_NAO_ENCONTRADO');
  assert.match(corpo.error, /BYD DOLPHIN MINI INEXISTENTE/);
});

test('quilometragem ausente ou absurda é recusada', async () => {
  for (const km of [undefined, 0, 5000, 'muitos']) {
    const { status, corpo } = await post('/api/comparar', { veiculos: [ONIX, DOLPHIN], km_dia: km });
    assert.equal(status, 400, String(km));
    assert.equal(corpo.codigo, 'KM_INVALIDO', String(km));
  }
});

test('um veículo só é recusado', async () => {
  const { status, corpo } = await post('/api/comparar', { veiculos: [ONIX], km_dia: 40 });
  assert.equal(status, 400);
  assert.equal(corpo.codigo, 'VEICULOS_INSUFICIENTES');
});

test('elétrico sem consumo publicado sai calculado e sinalizado como estimativa', async () => {
  const { status, corpo } = await post('/api/comparar', {
    veiculos: [ONIX, { marca: 'VW', modelo: 'ID.4', versao: 'PRO PERFORMANCE' }], km_dia: 40,
  });
  assert.equal(status, 200);
  assert.equal(corpo.comparativo.veiculos[1].estimado, true);
});

// ── Demais rotas ────────────────────────────────────────────────────────────

test('precos devolve os preços de referência com fonte e período', async () => {
  const { status, corpo } = await get('/api/precos');
  assert.equal(status, 200);
  assert.ok(corpo.combustiveis.gasolina > 0);
  assert.match(corpo.combustiveis.fonte, /ANP/);
  assert.ok(corpo.energia.kwh > 0);
});

test('taxonomia traz os modelos da revisão de dezembro', async () => {
  const { status, corpo } = await get('/api/veiculos/taxonomia');
  assert.equal(status, 200);
  assert.ok(corpo.VW.TAOS);
  assert.ok(corpo.LOTUS);
});

test('a raiz informa que a conta é feita em código', async () => {
  const { corpo } = await get('/');
  assert.equal(corpo.calculo, 'codigo');
  assert.equal(corpo.version, '3.0.0');
});

// ── /api/analise ────────────────────────────────────────────────────────────

const pedido = { veiculos: [ONIX, DOLPHIN], km_dia: 40 };

test('sem IA disponível, analise devolve o parágrafo padrão', async () => {
  app.locals.camadasIA = [];
  const { status, corpo } = await post('/api/analise', pedido);
  assert.equal(status, 200);
  assert.equal(corpo.origem, 'padrao');
  assert.match(corpo.analise, /BYD DOLPHIN MINI GS EV/);
});

test('texto da IA que inventa número é descartado em favor do padrão', async () => {
  app.locals.camadasIA = [{
    nome: 'falsa',
    chamar: async () => ({ analise: 'O BYD Dolphin Mini gasta apenas R$ 16,91 por mês, uma economia enorme frente ao Onix.' }),
  }];
  const { corpo } = await post('/api/analise', pedido);
  assert.equal(corpo.origem, 'padrao');
  assert.doesNotMatch(corpo.analise, /16,91/);
  assert.match(corpo._falhas.falsa, /número/);
});

test('texto da IA fiel aos números é aceito, e sai sem travessão', async () => {
  const comparativo = (await post('/api/comparar', pedido)).corpo.comparativo;
  const mes = comparativo.veiculos[1].cenarios[0].custo_mes.toFixed(2).replace('.', ',');
  app.locals.camadasIA = [{
    nome: 'falsa',
    chamar: async () => ({ analise: `Para esse uso, o Dolphin Mini \u2014 100% elétrico \u2014 custa R$ ${mes} por mês e é a escolha mais barata.` }),
  }];
  const { corpo } = await post('/api/analise', pedido);
  assert.equal(corpo.origem, 'ia');
  assert.equal(corpo._ia, 'falsa');
  assert.match(corpo.analise, new RegExp(`R\\$ ${mes}`));
  assert.doesNotMatch(corpo.analise, /[\u2013\u2014]/);
});

test('camada de IA que falha cede a vez para a seguinte', async () => {
  const comparativo = (await post('/api/comparar', pedido)).corpo.comparativo;
  const mes = comparativo.veiculos[1].cenarios[0].custo_mes.toFixed(2).replace('.', ',');
  app.locals.camadasIA = [
    { nome: 'primeira', chamar: async () => { throw new Error('sem resposta em 10000 ms'); } },
    { nome: 'segunda', chamar: async () => ({ analise: `O Dolphin Mini custa R$ ${mes} por mês e vence a comparação com folga.` }) },
  ];
  const { corpo } = await post('/api/analise', pedido);
  assert.equal(corpo._ia, 'segunda');
  assert.match(corpo._falhas.primeira, /sem resposta/);
});
