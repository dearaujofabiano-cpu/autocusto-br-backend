/**
 * Quais endereços podem chamar a API pelo navegador.
 *
 * A ferramenta atende em mais de um endereço (o da Navitas Core e o antigo da
 * Vercel), então ALLOWED_ORIGIN aceita uma lista separada por vírgula.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { lerOrigens, origemPermitida } = require('../origens');

const NAVITAS = 'https://autocusto.navitascore.com';
const VERCEL = 'https://autocusto-podevcast.vercel.app';

test('lê um endereço só, como era antes', () => {
  assert.deepEqual(lerOrigens(VERCEL), [VERCEL]);
});

test('lê vários endereços separados por vírgula', () => {
  assert.deepEqual(lerOrigens(`${NAVITAS},${VERCEL}`), [NAVITAS, VERCEL]);
});

test('ignora espaço, barra no fim e item vazio', () => {
  assert.deepEqual(lerOrigens(` ${NAVITAS}/ , ,${VERCEL} `), [NAVITAS, VERCEL]);
});

test('sem valor, libera tudo', () => {
  assert.deepEqual(lerOrigens(undefined), ['*']);
  assert.deepEqual(lerOrigens(''), ['*']);
});

test('aceita cada endereço da lista', () => {
  const lista = lerOrigens(`${NAVITAS},${VERCEL}`);
  assert.equal(origemPermitida(NAVITAS, lista), true);
  assert.equal(origemPermitida(VERCEL, lista), true);
});

test('recusa endereço fora da lista', () => {
  const lista = lerOrigens(`${NAVITAS},${VERCEL}`);
  assert.equal(origemPermitida('https://outro.exemplo.com', lista), false);
  assert.equal(origemPermitida('https://autocusto.navitascore.com.exemplo.com', lista), false);
  assert.equal(origemPermitida('http://autocusto.navitascore.com', lista), false);
});

test('chamada sem origem passa (servidor para servidor, curl)', () => {
  assert.equal(origemPermitida(undefined, lerOrigens(NAVITAS)), true);
});

test('asterisco libera qualquer endereço', () => {
  assert.equal(origemPermitida('https://qualquer.exemplo.com', lerOrigens('*')), true);
});
