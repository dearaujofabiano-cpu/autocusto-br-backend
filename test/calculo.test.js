/**
 * Testes da conta de custo. Rodar com:  npm test
 *
 * Os preços aqui são redondos de propósito (gasolina 6, etanol 4, diesel 6,5,
 * energia 1), para cada resultado poder ser conferido de cabeça. Os preços
 * reais ficam em dados/precos.json e não entram nestes testes.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  KWH_POR_LITRO_EQUIVALENTE,
  pesosDoCiclo,
  calcularComparativo,
} = require('../calculo');

const PRECOS = { gasolina: 6, etanol: 4, diesel: 6.5, kwh: 1 };

// 5 km por litro equivalente a cada 8,05 kWh, ou seja, 0,2 kWh por km.
const KMLE_DE_0_2_KWH = KWH_POR_LITRO_EQUIVALENTE * 5;

function carro(extra) {
  return {
    fonte: 'PBEV Inmetro', marca: 'MARCA', modelo: 'MODELO', versao: 'VERSAO',
    motor: '1.0', tipo: 'ICE', combustivel: 'Gasolina', consumo: {}, ...extra,
  };
}
const gasolina = (cidade, estrada) => carro({
  consumo: { gasolina: { cidade, estrada, unidade: 'km/L' } },
});
const eletrico = (cidade, estrada, extra = {}) => carro({
  tipo: 'BEV', combustivel: 'Elétrico', motor: 'Elétrico',
  consumo: { eletrico: { cidade, estrada, unidade: 'km/Le' } }, ...extra,
});
const flex = (etanol, gas) => carro({
  combustivel: 'Flex',
  consumo: {
    etanol: { cidade: etanol, estrada: etanol, unidade: 'km/L' },
    gasolina: { cidade: gas, estrada: gas, unidade: 'km/L' },
  },
});

function comparar(veiculos, kmDia, idioma = 'pt') {
  return calcularComparativo({ veiculos, kmDia, precos: PRECOS, idioma });
}
const recomendado = v => v.cenarios.find(c => c.nome === v.cenario_recomendado);

// ── Conversão do elétrico ───────────────────────────────────────────────────

test('um litro equivalente do Inmetro vale 8,05 kWh', () => {
  // 28,99 MJ por litro de gasolina comercial, dividido por 3,6 MJ por kWh.
  assert.equal(Math.round(KWH_POR_LITRO_EQUIVALENTE * 10000) / 10000, 8.0528);
});

test('o km/Le do elétrico é convertido em kWh, e não lido como km por kWh', () => {
  // O defeito de origem: BYD Dolphin Mini a 40 km por dia saía com 22,5 kWh
  // por mês, porque 58,59 km/Le era tratado como 58,59 km por kWh.
  const dolphin = eletrico(58.59, 41.9);
  const { veiculos } = comparar([gasolina(10, 15), dolphin], 40);
  const c = recomendado(veiculos[1]);
  assert.equal(c.unidade_consumo, 'kWh');
  assert.ok(c.consumo_mes > 180 && c.consumo_mes < 195, `veio ${c.consumo_mes} kWh`);
});

test('elétrico de 0,2 kWh por km gasta 182,5 kWh em um mês de 30 km por dia', () => {
  const { veiculos } = comparar([gasolina(10, 15), eletrico(KMLE_DE_0_2_KWH, KMLE_DE_0_2_KWH)], 30);
  const c = recomendado(veiculos[1]);
  assert.equal(c.consumo_mes, 182.5);
  assert.equal(c.custo_mes, 182.5);
  assert.equal(c.custo_km, 0.2);
});

// ── Ciclo e quilometragem ───────────────────────────────────────────────────

test('até 30 km por dia o ciclo é só cidade', () => {
  assert.deepEqual(pesosDoCiclo(30), { cidade: 1, estrada: 0 });
});

test('de 31 a 100 km por dia o ciclo é 70% cidade e 30% estrada', () => {
  assert.deepEqual(pesosDoCiclo(31), { cidade: 0.7, estrada: 0.3 });
  assert.deepEqual(pesosDoCiclo(100), { cidade: 0.7, estrada: 0.3 });
});

test('acima de 100 km por dia o ciclo é só estrada', () => {
  assert.deepEqual(pesosDoCiclo(101), { cidade: 0, estrada: 1 });
});

test('o mês é um doze avos do ano de 365 dias', () => {
  const { parametros } = comparar([gasolina(10, 15), gasolina(12, 16)], 30);
  assert.equal(parametros.km_ano, 10950);
  assert.equal(parametros.km_mes, 912.5);
});

test('o custo anual é exatamente doze vezes o mensal', () => {
  const { veiculos } = comparar([gasolina(11.3, 13.7), eletrico(58.59, 41.9)], 47);
  for (const v of veiculos) {
    for (const c of v.cenarios) {
      assert.equal(c.custo_ano, Math.round(c.custo_mes * 12 * 100) / 100, c.nome);
    }
  }
});

// ── Combustão ───────────────────────────────────────────────────────────────

test('carro a gasolina de 10 km/L na cidade, 30 km por dia', () => {
  const { veiculos } = comparar([gasolina(10, 15), gasolina(12, 16)], 30);
  const c = veiculos[0].cenarios[0];
  assert.equal(c.nome, 'Gasolina');
  assert.equal(c.consumo_mes, 91.3); // 912,5 km / 10 km/L = 91,25 L
  assert.equal(c.unidade_consumo, 'L');
  assert.equal(c.custo_mes, 547.5);
  assert.equal(c.custo_ano, 6570);
  assert.equal(c.custo_km, 0.6);
});

test('no ciclo misto o consumo pondera litros por km, e não km por litro', () => {
  // 0,7/10 + 0,3/15 = 0,09 L por km. A média simples de km/L daria 0,087.
  const { veiculos } = comparar([gasolina(10, 15), gasolina(12, 16)], 40);
  assert.equal(veiculos[0].cenarios[0].custo_km, 0.54);
  assert.equal(veiculos[0].cenarios[0].custo_mes, 657);
});

test('diesel usa o preço do diesel', () => {
  const picape = carro({ combustivel: 'Diesel', consumo: { diesel: { cidade: 10, estrada: 13, unidade: 'km/L' } } });
  const { veiculos } = comparar([picape, gasolina(10, 15)], 30);
  assert.equal(veiculos[0].cenarios[0].nome, 'Diesel');
  assert.equal(veiculos[0].cenarios[0].custo_km, 0.65);
});

// ── Flex ────────────────────────────────────────────────────────────────────

test('flex traz etanol e gasolina, e recomenda o etanol quando ele rende mais por real', () => {
  // Etanol: 4 / 7 = 0,571 por km. Gasolina: 6 / 10 = 0,60 por km.
  const { veiculos } = comparar([flex(7, 10), gasolina(10, 15)], 30);
  assert.deepEqual(veiculos[0].cenarios.map(c => c.nome).sort(), ['Etanol', 'Gasolina']);
  assert.equal(veiculos[0].cenario_recomendado, 'Etanol');
});

test('flex recomenda a gasolina quando o etanol rende pouco naquele carro', () => {
  // Etanol: 4 / 6,5 = 0,615 por km, pior que os 0,60 da gasolina, mesmo com o
  // etanol custando menos de 70% da gasolina na bomba.
  const { veiculos } = comparar([flex(6.5, 10), gasolina(10, 15)], 30);
  assert.equal(veiculos[0].cenario_recomendado, 'Gasolina');
});

test('carro só a etanol tem um cenário único', () => {
  const alc = carro({ combustivel: 'Etanol', consumo: { etanol: { cidade: 8, estrada: 10, unidade: 'km/L' } } });
  const { veiculos } = comparar([alc, gasolina(10, 15)], 30);
  assert.deepEqual(veiculos[0].cenarios.map(c => c.nome), ['Etanol']);
  assert.equal(veiculos[0].cenarios[0].custo_km, 0.5);
});

// ── Economia ────────────────────────────────────────────────────────────────

test('a economia de cada veículo é medida contra o cenário recomendado do veículo A', () => {
  // A: 547,50 por mês. B: 182,50 por mês.
  const { veiculos } = comparar([gasolina(10, 15), eletrico(KMLE_DE_0_2_KWH, KMLE_DE_0_2_KWH)], 30);
  assert.equal(recomendado(veiculos[0]).economia_mes_vs_veiculo_a, 0);
  assert.equal(recomendado(veiculos[1]).economia_mes_vs_veiculo_a, 365);
  assert.equal(recomendado(veiculos[1]).economia_ano_vs_veiculo_a, 4380);
});

test('veículo mais caro que o A sai com economia negativa', () => {
  const { veiculos } = comparar([eletrico(KMLE_DE_0_2_KWH, KMLE_DE_0_2_KWH), gasolina(10, 15)], 30);
  assert.equal(recomendado(veiculos[1]).economia_mes_vs_veiculo_a, -365);
});

// ── Híbrido plug-in ─────────────────────────────────────────────────────────

const plugin = (extra = {}) => carro({
  tipo: 'PHEV',
  consumo: {
    gasolina: { cidade: 20, estrada: 20, unidade: 'km/L' },
    eletrico: { cidade: KMLE_DE_0_2_KWH, estrada: KMLE_DE_0_2_KWH, unidade: 'km/Le' },
  },
  autonomia_eletrica_km: 50,
  ...extra,
});

test('plug-in que roda menos que a autonomia por dia fica só na tomada', () => {
  const { veiculos } = comparar([plugin(), gasolina(10, 15)], 30);
  const a = veiculos[0].cenarios.find(c => c.chave === 'recarga_diaria');
  assert.equal(a.consumo_mes, 182.5);
  assert.equal(a.unidade_consumo, 'kWh');
  assert.equal(a.consumo_combustivel_mes, 0);
  assert.equal(a.custo_mes, 182.5);
});

test('plug-in que roda mais que a autonomia completa o dia no combustível', () => {
  // 80 km por dia, 50 na tomada e 30 na gasolina. No mês: 2.433,3 km, sendo
  // 1.520,8 elétricos (304,2 kWh) e 912,5 a gasolina (45,6 L, R$ 273,75).
  const { veiculos } = comparar([plugin(), gasolina(10, 15)], 80);
  const a = veiculos[0].cenarios.find(c => c.chave === 'recarga_diaria');
  assert.equal(a.consumo_mes, 304.2);
  assert.equal(a.consumo_combustivel_mes, 45.6);
  assert.equal(a.unidade_combustivel, 'L');
  assert.equal(a.custo_mes, 577.92);
});

test('plug-in tem também o cenário sem recarga, só no combustível', () => {
  const { veiculos } = comparar([plugin(), gasolina(10, 15)], 80);
  const b = veiculos[0].cenarios.find(c => c.chave === 'sem_recarga_gasolina');
  assert.equal(b.custo_mes, 730); // 2.433,3 km / 20 km/L = 121,7 L
  assert.equal(veiculos[0].cenario_recomendado,
    veiculos[0].cenarios.find(c => c.chave === 'recarga_diaria').nome);
});

test('plug-in sem autonomia ou sem consumo elétrico publicado só tem o cenário sem recarga', () => {
  const semAutonomia = plugin({ autonomia_eletrica_km: undefined });
  const { veiculos } = comparar([semAutonomia, gasolina(10, 15)], 30);
  assert.deepEqual(veiculos[0].cenarios.map(c => c.chave), ['sem_recarga_gasolina']);
  assert.match(veiculos[0].observacao, /recarga/i);
});

// ── Dados incompletos ───────────────────────────────────────────────────────

test('elétrico sem km/Le publicado é estimado pela energia em MJ/km e sinalizado', () => {
  // VW ID.4: 0,57 MJ/km de laboratório. 0,57 / 3,6 / 0,7 = 0,2262 kWh por km.
  const id4 = carro({ tipo: 'BEV', combustivel: 'Elétrico', consumo: {}, energia_mj_km: 0.57 });
  const { veiculos } = comparar([gasolina(10, 15), id4], 30);
  assert.equal(veiculos[1].estimado, true);
  assert.equal(veiculos[1].cenarios[0].custo_km, 0.2262);
  assert.match(veiculos[1].observacao, /estimad/i);
});

test('veículo com consumo publicado não é marcado como estimado', () => {
  const { veiculos } = comparar([gasolina(10, 15), eletrico(58.59, 41.9)], 30);
  assert.equal(veiculos[1].estimado, undefined);
});

test('veículo sem nenhum dado de consumo é recusado com o nome dele', () => {
  const vazio = carro({ marca: 'X', modelo: 'Y', versao: 'Z', consumo: {} });
  assert.throws(() => comparar([gasolina(10, 15), vazio], 30),
    e => e.codigo === 'SEM_CONSUMO' && /X Y Z/.test(e.message));
});

test('quilometragem fora de 1 a 1000 km por dia é recusada', () => {
  for (const km of [0, -5, 1001, NaN, '40']) {
    assert.throws(() => comparar([gasolina(10, 15), gasolina(12, 16)], km),
      e => e.codigo === 'KM_INVALIDO', String(km));
  }
});

test('menos de dois veículos é recusado', () => {
  assert.throws(() => comparar([gasolina(10, 15)], 30), e => e.codigo === 'VEICULOS_INSUFICIENTES');
});

// ── Apresentação ────────────────────────────────────────────────────────────

test('o nome do veículo junta marca, modelo e versão', () => {
  const { veiculos } = comparar([gasolina(10, 15), gasolina(12, 16)], 30);
  assert.equal(veiculos[0].nome, 'MARCA MODELO VERSAO');
});

test('o consumo oficial exibido é o do cenário recomendado, na unidade do Inmetro', () => {
  const { veiculos } = comparar([flex(7, 10), eletrico(58.59, 41.9)], 30);
  assert.deepEqual(veiculos[0].consumo_oficial,
    { cidade: 7, estrada: 7, unidade: 'km/L', fonte: 'PBEV Inmetro' });
  assert.equal(veiculos[1].consumo_oficial.unidade, 'km/Le');
});

test('em inglês os cenários e o ciclo saem traduzidos', () => {
  const { veiculos, parametros } = comparar([flex(7, 10), eletrico(58.59, 41.9)], 40, 'en');
  assert.deepEqual(veiculos[0].cenarios.map(c => c.nome).sort(), ['Ethanol', 'Gasoline']);
  assert.equal(veiculos[1].cenarios[0].nome, 'Electric');
  assert.equal(parametros.ciclo, '70% city + 30% highway');
});

test('os parâmetros levam os preços usados e a paridade do etanol', () => {
  const { parametros } = comparar([gasolina(10, 15), gasolina(12, 16)], 30);
  assert.equal(parametros.preco_gasolina, 6);
  assert.equal(parametros.preco_etanol, 4);
  assert.equal(parametros.preco_diesel, 6.5);
  assert.equal(parametros.preco_kwh, 1);
  assert.equal(parametros.paridade_etanol, 0.667);
  assert.equal(parametros.etanol_compensa, true);
});
