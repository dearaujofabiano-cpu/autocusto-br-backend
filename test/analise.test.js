/**
 * Testes do parágrafo de análise.
 *
 * O parágrafo padrão é montado em código, a partir dos números já calculados.
 * A IA pode reescrevê-lo, mas o texto dela só é aceito se não trouxer nenhum
 * número que não esteja no resultado: foi a IA fazendo conta que errou o
 * custo do elétrico em oito vezes.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { calcularComparativo, KWH_POR_LITRO_EQUIVALENTE } = require('../calculo');
const { montarAnalise, limparTexto, textoFielAosNumeros, fatosParaIA } = require('../analise');

const PRECOS = {
  combustiveis: { periodo: { inicio: '2026-12-13', fim: '2026-12-19' }, gasolina: 6, etanol: 4, diesel: 6.5 },
  energia: { kwh: 1 },
};
const CONTA = { gasolina: 6, etanol: 4, diesel: 6.5, kwh: 1 };

const onix = {
  marca: 'CHEVROLET', modelo: 'ONIX', versao: 'PREMIER', tipo: 'ICE', combustivel: 'Gasolina',
  consumo: { gasolina: { cidade: 10, estrada: 15, unidade: 'km/L' } },
};
const dolphin = {
  marca: 'BYD', modelo: 'DOLPHIN MINI', versao: 'GS EV', tipo: 'BEV', combustivel: 'Elétrico',
  consumo: { eletrico: { cidade: KWH_POR_LITRO_EQUIVALENTE * 5, estrada: KWH_POR_LITRO_EQUIVALENTE * 5, unidade: 'km/Le' } },
};
// 30 km por dia: Onix R$ 547,50 por mês, Dolphin R$ 182,50. Diferença de
// R$ 365,00 por mês e R$ 4.380,00 por ano.
const comparativo = (idioma = 'pt') =>
  calcularComparativo({ veiculos: [onix, dolphin], kmDia: 30, precos: CONTA, idioma });

test('a análise padrão nomeia o mais econômico e traz os custos calculados', () => {
  const texto = montarAnalise(comparativo(), { idioma: 'pt', precos: PRECOS });
  assert.match(texto, /BYD DOLPHIN MINI GS EV/);
  assert.match(texto, /R\$ 182,50 por mês/);
  assert.match(texto, /R\$ 547,50 por mês/);
  assert.match(texto, /R\$ 4\.380,00/);
});

test('a análise padrão diz de quando são os preços', () => {
  const texto = montarAnalise(comparativo(), { idioma: 'pt', precos: PRECOS });
  assert.match(texto, /13 a 19\/12\/2026/);
});

test('a análise padrão não usa travessão', () => {
  for (const idioma of ['pt', 'en']) {
    assert.doesNotMatch(montarAnalise(comparativo(idioma), { idioma, precos: PRECOS }), /[\u2013\u2014]/);
  }
});

test('em inglês a análise sai em inglês, com os mesmos números', () => {
  const texto = montarAnalise(comparativo('en'), { idioma: 'en', precos: PRECOS });
  assert.match(texto, /per month/);
  assert.match(texto, /R\$ 182\.50/);
});

test('empate é descrito como empate, sem eleger vencedor', () => {
  const c = calcularComparativo({ veiculos: [onix, { ...onix, versao: 'LT' }], kmDia: 30, precos: CONTA });
  assert.match(montarAnalise(c, { idioma: 'pt', precos: PRECOS }), /mesmo custo/);
});

test('a análise padrão passa na própria conferência de números', () => {
  for (const idioma of ['pt', 'en']) {
    const c = comparativo(idioma);
    const texto = montarAnalise(c, { idioma, precos: PRECOS });
    assert.equal(textoFielAosNumeros(texto, c, { idioma, precos: PRECOS }), true, texto);
  }
});

test('texto da IA com os números do resultado é aceito', () => {
  const texto = 'O Dolphin Mini sai por R$ 182,50 por mês, contra R$ 547,50 do Onix. Em um ano a diferença chega a R$ 4.380.';
  assert.equal(textoFielAosNumeros(texto, comparativo(), { idioma: 'pt', precos: PRECOS }), true);
});

test('texto da IA com um custo que não está no resultado é recusado', () => {
  // O erro de origem: a IA escrevia R$ 16,91 por mês para um elétrico.
  const texto = 'O Dolphin Mini sai por R$ 16,91 por mês, contra R$ 547,50 do Onix.';
  assert.equal(textoFielAosNumeros(texto, comparativo(), { idioma: 'pt', precos: PRECOS }), false);
});

test('texto da IA com multiplicador inventado é recusado', () => {
  const texto = 'O elétrico é 32 vezes mais barato que o Onix, que custa R$ 547,50 por mês.';
  assert.equal(textoFielAosNumeros(texto, comparativo(), { idioma: 'pt', precos: PRECOS }), false);
});

test('texto vazio ou curto demais não é aceito como análise', () => {
  assert.equal(textoFielAosNumeros('', comparativo(), { idioma: 'pt', precos: PRECOS }), false);
  assert.equal(textoFielAosNumeros('Ok.', comparativo(), { idioma: 'pt', precos: PRECOS }), false);
});

test('travessões do texto da IA viram vírgula', () => {
  assert.equal(limparTexto('O elétrico \u2014 mais barato \u2013 vence.'), 'O elétrico, mais barato, vence.');
});

test('os fatos enviados à IA já vêm calculados e trazem a ordem de não calcular', () => {
  const fatos = fatosParaIA(comparativo(), { idioma: 'pt', precos: PRECOS });
  assert.match(fatos, /182,50/);
  assert.match(fatos, /547,50/);
  assert.match(fatos, /BYD DOLPHIN MINI GS EV/);
});
