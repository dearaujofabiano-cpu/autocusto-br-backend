/**
 * AutoCusto BR, preços de referência de combustível e energia.
 *
 * dados/precos.json é a única fonte. Para atualizar, edite só aquele arquivo:
 * a conta, a tela e a análise leem daqui. Antes o mesmo preço estava escrito
 * em três lugares e nenhum dizia de quando era.
 *
 * O arquivo é conferido ao subir o servidor. Preço faltando ou fora da faixa
 * derruba a subida com a lista do que está errado, em vez de deixar o app
 * calculando com zero ou com um número digitado com uma casa a mais.
 */

const path = require('path');
const fs = require('fs');

// Faixas largas, em reais. Servem para pegar erro de digitação, não para
// opinar sobre o mercado.
const FAIXAS = {
  'combustiveis.gasolina': [3, 15],
  'combustiveis.etanol': [2, 12],
  'combustiveis.diesel': [3, 15],
  'energia.kwh': [0.3, 3],
};
const DATA = /^\d{4}-\d{2}-\d{2}$/;

const ler = (obj, caminho) => caminho.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
const ehNumero = v => typeof v === 'number' && Number.isFinite(v);

/**
 * @returns {string[]} problemas encontrados, vazio quando o arquivo serve
 */
function validarPrecos(precos) {
  const problemas = [];
  if (!precos || typeof precos !== 'object') return ['arquivo de preços vazio ou ilegível'];

  for (const [caminho, [min, max]] of Object.entries(FAIXAS)) {
    const v = ler(precos, caminho);
    if (!ehNumero(v)) problemas.push(`${caminho} ausente ou não numérico`);
    else if (v < min || v > max) problemas.push(`${caminho} = ${v}, fora da faixa de ${min} a ${max}`);
  }

  const periodo = ler(precos, 'combustiveis.periodo');
  if (!periodo || !DATA.test(periodo.inicio || '') || !DATA.test(periodo.fim || '')) {
    problemas.push('combustiveis.periodo precisa de inicio e fim no formato AAAA-MM-DD');
  }

  // O kWh é derivado: tarifa sem impostos dividida por (1 - impostos). Os três
  // números ficam no arquivo para a origem ser conferível, então precisam bater.
  const tarifa = ler(precos, 'energia.tarifa_sem_impostos');
  const impostos = ler(precos, 'energia.impostos_estimados');
  const kwh = ler(precos, 'energia.kwh');
  if (ehNumero(tarifa) && ehNumero(impostos) && ehNumero(kwh)) {
    const esperado = tarifa / (1 - impostos);
    if (Math.abs(kwh - esperado) > 0.011) {
      problemas.push(`energia.kwh = ${kwh} não bate com tarifa e impostos declarados, que dão ${esperado.toFixed(2)}`);
    }
  }
  return problemas;
}

let _precos = null;

/** Conteúdo de dados/precos.json, já conferido. Público: vai para a tela. */
function obterPrecos() {
  if (!_precos) {
    const arquivo = path.join(__dirname, 'dados', 'precos.json');
    const lido = JSON.parse(fs.readFileSync(arquivo, 'utf-8'));
    const problemas = validarPrecos(lido);
    if (problemas.length > 0) {
      throw new Error(`dados/precos.json inválido: ${problemas.join('; ')}`);
    }
    _precos = lido;
  }
  return _precos;
}

/** Os quatro preços que calculo.js usa. */
function precosParaConta(precos = obterPrecos()) {
  return {
    gasolina: precos.combustiveis.gasolina,
    etanol: precos.combustiveis.etanol,
    diesel: precos.combustiveis.diesel,
    kwh: precos.energia.kwh,
  };
}

module.exports = { validarPrecos, obterPrecos, precosParaConta };
