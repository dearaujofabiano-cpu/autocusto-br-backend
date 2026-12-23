/**
 * Testes dos preços de referência. O arquivo dados/precos.json é a única
 * fonte: até dezembro de 2026 o mesmo preço estava escrito em três lugares
 * (no texto enviado à IA, numa constante da tela e na mensagem do formulário),
 * com rótulo "mai/26", e o diesel estava 12% abaixo do preço da bomba.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { validarPrecos, obterPrecos, precosParaConta } = require('../precos');

const VALIDO = {
  atualizado_em: '2026-12-23',
  combustiveis: {
    fonte: 'ANP', periodo: { inicio: '2026-12-13', fim: '2026-12-19' },
    gasolina: 6.45, etanol: 4.38, diesel: 7.05,
  },
  energia: { fonte: 'ANEEL', tarifa_sem_impostos: 0.807, impostos_estimados: 0.23, kwh: 1.05 },
};
const com = (caminho, valor) => {
  const copia = JSON.parse(JSON.stringify(VALIDO));
  const partes = caminho.split('.');
  const ultimo = partes.pop();
  partes.reduce((o, k) => o[k], copia)[ultimo] = valor;
  return copia;
};

test('arquivo completo e coerente passa sem problema', () => {
  assert.deepEqual(validarPrecos(VALIDO), []);
});

test('preço ausente, zerado ou fora da faixa plausível é apontado', () => {
  assert.match(validarPrecos(com('combustiveis.gasolina', 0)).join(), /gasolina/);
  assert.match(validarPrecos(com('combustiveis.etanol', undefined)).join(), /etanol/);
  assert.match(validarPrecos(com('combustiveis.diesel', 70.5)).join(), /diesel/);
  assert.match(validarPrecos(com('energia.kwh', '1,05')).join(), /kwh/);
});

test('período da pesquisa de combustíveis é obrigatório', () => {
  assert.match(validarPrecos(com('combustiveis.periodo', undefined)).join(), /periodo/);
});

test('kWh que não bate com tarifa e impostos declarados é apontado', () => {
  // 0,807 / (1 - 0,23) = 1,048. Quem mudar um número e esquecer o outro
  // deixaria o app mostrando uma conta que o próprio arquivo desmente.
  assert.match(validarPrecos(com('energia.kwh', 0.75)).join(), /kwh/);
});

test('os preços reais em uso são válidos', () => {
  assert.deepEqual(validarPrecos(obterPrecos()), []);
});

test('a conta recebe só os quatro preços, com o nome que ela espera', () => {
  assert.deepEqual(precosParaConta(VALIDO), { gasolina: 6.45, etanol: 4.38, diesel: 7.05, kwh: 1.05 });
});
