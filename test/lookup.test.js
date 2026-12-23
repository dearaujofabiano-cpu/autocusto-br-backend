/**
 * Testes da busca de veículo e dos nomes de versão do seletor.
 *
 * A tabela do Inmetro repete o mesmo nome de versão em registros com motor,
 * câmbio ou consumo diferentes (34 casos na revisão de dezembro de 2026). A
 * busca antiga era aproximada e escolhia um deles sem avisar.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const path = require('node:path');
const { criarCatalogo, obterTaxonomia, buscarVeiculo, lerRegistros } = require('../lookup');

function reg(marca, modelo, versao, extra = {}) {
  return {
    fonte: 'PBEV Inmetro', marca, modelo, versao, motor: '1.0', tipo: 'ICE',
    combustivel: 'Gasolina',
    consumo: { gasolina: { cidade: 12, estrada: 14, unidade: 'km/L' } },
    ...extra,
  };
}
const gas = (cidade, estrada) => ({ gasolina: { cidade, estrada, unidade: 'km/L' } });

test('versão de nome único aparece no seletor com o próprio nome', () => {
  const c = criarCatalogo([reg('BYD', 'DOLPHIN MINI', 'GS EV'), reg('BYD', 'DOLPHIN MINI', 'GL EV')]);
  assert.deepEqual(c.taxonomia(), { BYD: { 'DOLPHIN MINI': ['GL EV', 'GS EV'] } });
});

test('a busca devolve o registro exato da versão escolhida', () => {
  const gs = reg('BYD', 'DOLPHIN MINI', 'GS EV', { consumo: gas(1, 1) });
  const c = criarCatalogo([reg('BYD', 'DOLPHIN MINI', 'GL EV'), gs]);
  assert.equal(c.buscar('BYD', 'DOLPHIN MINI', 'GS EV'), gs);
});

test('versão parecida mas inexistente não é aproximada para outra', () => {
  const c = criarCatalogo([reg('BYD', 'DOLPHIN MINI', 'GS EV'), reg('BYD', 'DOLPHIN MINI', 'GL EV')]);
  assert.equal(c.buscar('BYD', 'DOLPHIN MINI', 'GS'), null);
  assert.equal(c.buscar('BYD', 'DOLPHIN', 'GS EV'), null);
});

test('marca e modelo são achados sem depender de maiúsculas ou espaços', () => {
  const r = reg('BYD', 'DOLPHIN MINI', 'GS EV');
  const c = criarCatalogo([r, reg('BYD', 'KING', 'GS')]);
  assert.equal(c.buscar(' byd ', 'Dolphin Mini', 'gs ev'), r);
});

test('versão em branco ou com traço vira "Versão única"', () => {
  const r = reg('AUDI', 'Q7', '-');
  const c = criarCatalogo([r, reg('AUDI', 'A3', '')]);
  assert.deepEqual(c.taxonomia().AUDI, { A3: ['Versão única'], Q7: ['Versão única'] });
  assert.equal(c.buscar('AUDI', 'Q7', 'Versão única'), r);
});

test('mesmo nome com câmbio diferente ganha motor e câmbio no nome', () => {
  const manual = reg('HYUNDAI', 'HB20', 'Limited', { motor: '1.0-12V', transmissao: 'M-5', consumo: gas(13.3, 15.4) });
  const auto = reg('HYUNDAI', 'HB20', 'Limited', { motor: '1.0-12V T', transmissao: 'A-6', consumo: gas(13.2, 14.7) });
  const c = criarCatalogo([manual, auto]);
  assert.deepEqual(c.taxonomia().HYUNDAI.HB20, ['Limited (1.0-12V T, A-6)', 'Limited (1.0-12V, M-5)']);
  assert.equal(c.buscar('HYUNDAI', 'HB20', 'Limited (1.0-12V, M-5)'), manual);
  assert.equal(c.buscar('HYUNDAI', 'HB20', 'Limited (1.0-12V T, A-6)'), auto);
});

test('mesmo nome, motor e câmbio com consumo diferente ganha o consumo no nome', () => {
  const a = reg('HYUNDAI', 'CRETA', 'Comfort', { motor: '1.0-12V T', transmissao: 'A-6', consumo: gas(12, 12.7) });
  const b = reg('HYUNDAI', 'CRETA', 'Comfort', { motor: '1.0-12V T', transmissao: 'A-6', consumo: gas(11.9, 13) });
  const c = criarCatalogo([a, b]);
  assert.deepEqual(c.taxonomia().HYUNDAI.CRETA, [
    'Comfort (1.0-12V T, A-6, 11,9/13,0 km/L)',
    'Comfort (1.0-12V T, A-6, 12,0/12,7 km/L)',
  ]);
  assert.equal(c.buscar('HYUNDAI', 'CRETA', 'Comfort (1.0-12V T, A-6, 11,9/13,0 km/L)'), b);
});

test('registros repetidos com o mesmo consumo aparecem uma vez só', () => {
  // Porsche Cayenne E: duas linhas iguais em tudo, menos na categoria.
  const a = reg('PORSCHE', 'CAYENNE', 'E', { categoria: 'Extra Grande' });
  const b = reg('PORSCHE', 'CAYENNE', 'E', { categoria: 'Utilitário Esportivo Grande 4x4' });
  const c = criarCatalogo([a, b]);
  assert.deepEqual(c.taxonomia().PORSCHE.CAYENNE, ['E']);
  assert.equal(c.buscar('PORSCHE', 'CAYENNE', 'E'), a);
});

test('nome ambíguo sem o detalhe não devolve nenhum registro', () => {
  const c = criarCatalogo([
    reg('HYUNDAI', 'HB20', 'Limited', { transmissao: 'M-5', consumo: gas(13.3, 15.4) }),
    reg('HYUNDAI', 'HB20', 'Limited', { transmissao: 'A-6', consumo: gas(13.2, 14.7) }),
  ]);
  assert.equal(c.buscar('HYUNDAI', 'HB20', 'Limited'), null);
});

test('sem versão informada, só há resposta quando o modelo tem uma versão só', () => {
  const unico = reg('LOTUS', 'EMIRA', 'V6');
  const c = criarCatalogo([unico, reg('BYD', 'KING', 'GS'), reg('BYD', 'KING', 'GL')]);
  assert.equal(c.buscar('LOTUS', 'EMIRA', ''), unico);
  assert.equal(c.buscar('BYD', 'KING', ''), null);
});

test('marcas e modelos saem em ordem alfabética, com a marca em maiúsculas', () => {
  const c = criarCatalogo([reg('Vw', 'TAOS', 'X'), reg('BYD', 'KING', 'GS'), reg('BYD', 'ATTO 2', 'GS')]);
  assert.deepEqual(Object.keys(c.taxonomia()), ['BYD', 'VW']);
  assert.deepEqual(Object.keys(c.taxonomia().BYD), ['ATTO 2', 'KING']);
});

// ── Sobre o arquivo real ────────────────────────────────────────────────────

test('toda versão oferecida no seletor real leva a um registro com como calcular', () => {
  const taxonomia = obterTaxonomia();
  let total = 0;
  for (const [marca, modelos] of Object.entries(taxonomia)) {
    for (const [modelo, versoes] of Object.entries(modelos)) {
      assert.ok(versoes.length > 0, `${marca} ${modelo} sem versão`);
      assert.equal(new Set(versoes).size, versoes.length, `${marca} ${modelo} com versão repetida`);
      for (const versao of versoes) {
        const r = buscarVeiculo(marca, modelo, versao);
        assert.ok(r, `${marca} ${modelo} ${versao} não encontrado`);
        const calculavel = Object.keys(r.consumo).length > 0 || r.energia_mj_km > 0;
        assert.ok(calculavel, `${marca} ${modelo} ${versao} sem dado para a conta`);
        total += 1;
      }
    }
  }
  assert.ok(total > 1000, `só ${total} versões no seletor`);
});

test('os modelos que a extração antiga perdia estão no seletor', () => {
  const t = obterTaxonomia();
  assert.ok(t.VW.TAOS, 'VW Taos');
  assert.ok(t.VW['ID.4'], 'VW ID.4');
  assert.ok(t.CHEVROLET.ONIX.some(v => v.includes('ALC')), 'Onix ALC, só etanol');
  assert.equal(t.CAOACHANGAN, undefined, 'marca duplicada da revisão de agosto');
});

test('os atalhos de comparação da tela existem no catálogo', () => {
  // A tela traz três comparações prontas, com marca, modelo e versão escritos
  // nela. Se uma revisão da tabela renomear uma dessas versões, o atalho
  // passaria a dar "veículo não encontrado" sem ninguém perceber.
  const atalhos = [
    ['CHEVROLET', 'ONIX', 'PREMIER'], ['BYD', 'DOLPHIN MINI', 'GS EV'],
    ['TOYOTA', 'COROLLA', 'ALTIS HV'], ['BYD', 'KING', 'GS DM'],
    ['VW', 'POLO', 'TRACK 1.0 MPI'], ['GWM', 'ORA 03', 'BEV58'],
  ];
  for (const [marca, modelo, versao] of atalhos) {
    assert.ok(buscarVeiculo(marca, modelo, versao), `${marca} ${modelo} ${versao}`);
  }
});

test('tabela do Inmetro ausente é erro, não um seletor vazio', () => {
  // Antes, sem o arquivo, o app subia com lista vazia e nada avisava.
  assert.throws(() => lerRegistros(path.join(__dirname, 'nao-existe.json')), /não encontrada/);
});
