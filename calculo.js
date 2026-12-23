/**
 * AutoCusto BR, conta de custo por quilômetro, mês e ano.
 *
 * Até dezembro de 2026 esta conta era feita pela IA, a partir de um texto.
 * Medido em produção em 23/12/2026: nas comparações que completavam, o modelo
 * lia o consumo do elétrico (km/Le, quilômetro por litro equivalente) como se
 * fosse quilômetro por kWh, e o custo do elétrico saía cerca de oito vezes
 * menor que o real (BYD Dolphin Mini a 40 km por dia: 22,5 kWh por mês, contra
 * 187 kWh pela fórmula do Inmetro). Uma em cada três chamadas terminava em
 * erro depois de 40 segundos.
 *
 * Todo veículo vem dos seletores, que só oferecem o que está em pbev.json,
 * então não há nada aqui que precise de IA: é aritmética sobre dado oficial.
 * Este arquivo não lê disco, rede nem relógio. Recebe os registros e os
 * preços, devolve os números. É o que permite testar cada regra, ver
 * test/calculo.test.js.
 */

// ── Conversão do elétrico ──────────────────────────────────────────────────
// O Inmetro publica o consumo do elétrico em km/Le: quantos quilômetros o
// carro roda com a energia contida em um litro de gasolina. A fórmula oficial
// é Aeqg = DEg / CEel, com DEg = 28,99 MJ por litro (gasolina comercial).
// Fonte: gov.br/inmetro, perguntas frequentes da etiquetagem de veículos
// leves, "Como é calculado o consumo dos carros elétricos?".
// Um kWh são 3,6 MJ, logo um litro equivalente são 28,99 / 3,6 = 8,05 kWh.
const MJ_POR_LITRO_GASOLINA = 28.99;
const MJ_POR_KWH = 3.6;
const KWH_POR_LITRO_EQUIVALENTE = MJ_POR_LITRO_GASOLINA / MJ_POR_KWH;

// A coluna de consumo energético (MJ/km) é valor de laboratório. O km/Le
// publicado já traz o ajuste do Inmetro para uso real: nos 204 elétricos da
// revisão de dezembro de 2026, km/Le combinado vezes MJ/km dá entre 20,06 e
// 20,53, isto é, 28,99 vezes 0,70. Só é usado para o elétrico que o Inmetro
// publicou com km/Le zerado, e o resultado sai marcado como estimativa.
const AJUSTE_USO_REAL = 0.7;

const DIAS_NO_ANO = 365;
const MESES_NO_ANO = 12;
const KM_DIA_MIN = 1;
const KM_DIA_MAX = 1000;

// Regra histórica do etanol: compensa quando custa menos de 70% da gasolina.
// Vale como referência geral. A recomendação de cada flex usa o consumo do
// próprio carro, que é mais preciso do que a regra.
const PARIDADE_ETANOL = 0.7;

const TEXTOS = {
  pt: {
    ciclo: { cidade: 'Cidade', misto: '70% cidade + 30% estrada', estrada: 'Estrada' },
    gasolina: 'Gasolina', etanol: 'Etanol', diesel: 'Diesel', eletrico: 'Elétrico',
    recarga_diaria: 'Recarga diária',
    sem_recarga: { gasolina: 'Sem recarga, na gasolina', etanol: 'Sem recarga, no etanol', diesel: 'Sem recarga, no diesel' },
    obsEstimado: 'O Inmetro publicou este modelo sem o consumo em km/Le. O custo foi estimado a partir do consumo energético da mesma tabela, em MJ/km.',
    obsSemRecarga: 'O Inmetro não publicou a autonomia ou o consumo elétrico deste modelo, por isso não há cenário com recarga.',
  },
  en: {
    ciclo: { cidade: 'City', misto: '70% city + 30% highway', estrada: 'Highway' },
    gasolina: 'Gasoline', etanol: 'Ethanol', diesel: 'Diesel', eletrico: 'Electric',
    recarga_diaria: 'Daily charging',
    sem_recarga: { gasolina: 'No charging, on gasoline', etanol: 'No charging, on ethanol', diesel: 'No charging, on diesel' },
    obsEstimado: 'Inmetro published this model without a km/Le figure. The cost was estimated from the energy consumption in the same table, in MJ/km.',
    obsSemRecarga: 'Inmetro did not publish the electric range or consumption for this model, so there is no charging scenario.',
  },
};

class ErroCalculo extends Error {
  constructor(codigo, mensagem) {
    super(mensagem);
    this.name = 'ErroCalculo';
    this.codigo = codigo;
  }
}

function arredondar(valor, casas) {
  const f = 10 ** casas;
  return Math.round((valor + Number.EPSILON) * f) / f;
}

/**
 * Peso de cidade e de estrada conforme a quilometragem diária. Regra do
 * produto desde a primeira versão: quem roda pouco roda na cidade.
 */
function pesosDoCiclo(kmDia) {
  if (kmDia <= 30) return { cidade: 1, estrada: 0 };
  if (kmDia <= 100) return { cidade: 0.7, estrada: 0.3 };
  return { cidade: 0, estrada: 1 };
}

function nomeDoCiclo(pesos, t) {
  if (pesos.estrada === 0) return t.ciclo.cidade;
  if (pesos.cidade === 0) return t.ciclo.estrada;
  return t.ciclo.misto;
}

/**
 * Litros (ou litros equivalentes) gastos por quilômetro. A ponderação é sobre
 * o gasto por km, e não sobre o km/L: 70% a 10 km/L e 30% a 15 km/L gastam
 * 0,09 L por km, e não o que a média de 11,5 km/L sugere.
 */
function unidadesPorKm(consumo, pesos) {
  let total = 0;
  if (pesos.cidade > 0) total += pesos.cidade / consumo.cidade;
  if (pesos.estrada > 0) total += pesos.estrada / consumo.estrada;
  return total;
}

const temConsumo = c => !!c && c.cidade > 0 && c.estrada > 0;

/**
 * Gasto por km de cada fonte de energia que o veículo aceita, já em reais.
 * Devolve { gasolina: {porKm, custoKm, unidade}, eletrico: {...}, ... }.
 */
function fontesDoVeiculo(registro, pesos, precos) {
  const fontes = {};
  const c = registro.consumo || {};

  for (const comb of ['gasolina', 'etanol', 'diesel']) {
    if (!temConsumo(c[comb])) continue;
    const porKm = unidadesPorKm(c[comb], pesos);
    fontes[comb] = { porKm, custoKm: porKm * precos[comb], unidade: 'L', consumo: c[comb] };
  }

  if (temConsumo(c.eletrico)) {
    const porKm = unidadesPorKm(c.eletrico, pesos) * KWH_POR_LITRO_EQUIVALENTE;
    fontes.eletrico = { porKm, custoKm: porKm * precos.kwh, unidade: 'kWh', consumo: c.eletrico };
  } else if (registro.tipo === 'BEV' && registro.energia_mj_km > 0) {
    const porKm = registro.energia_mj_km / MJ_POR_KWH / AJUSTE_USO_REAL;
    fontes.eletrico = {
      porKm, custoKm: porKm * precos.kwh, unidade: 'kWh', estimado: true,
      consumo: { cidade: registro.energia_mj_km, estrada: registro.energia_mj_km, unidade: 'MJ/km' },
    };
  }
  return fontes;
}

function montarCenario({ chave, nome, kmMes, fonte, parcelas }) {
  // 'parcelas' só existe no plug-in com recarga: parte dos km na tomada e o
  // resto no combustível. Nos demais casos o cenário tem uma fonte só.
  const partes = parcelas || [{ fonte, fracao: 1 }];
  const custoKm = partes.reduce((s, p) => s + p.fonte.custoKm * p.fracao, 0);
  const custoMes = arredondar(custoKm * kmMes, 2);
  const principal = partes[0];

  const cenario = {
    chave,
    nome,
    consumo_mes: arredondar(principal.fonte.porKm * principal.fracao * kmMes, 1),
    unidade_consumo: principal.fonte.unidade,
    custo_mes: custoMes,
    // Doze vezes o mensal já arredondado, para a tela nunca mostrar um anual
    // que não bate com o mensal que está logo acima dele.
    custo_ano: arredondar(custoMes * MESES_NO_ANO, 2),
    custo_km: arredondar(custoKm, 4),
    _consumo: principal.fonte.consumo,
  };
  if (partes.length > 1) {
    const comp = partes[1];
    cenario.consumo_combustivel_mes = arredondar(comp.fonte.porKm * comp.fracao * kmMes, 1);
    cenario.unidade_combustivel = comp.fonte.unidade;
    cenario.combustivel_complementar = comp.nome;
  }
  return cenario;
}

function cenariosDoVeiculo(registro, { kmDia, kmMes, pesos, precos, t }) {
  const fontes = fontesDoVeiculo(registro, pesos, precos);
  const combustiveis = ['etanol', 'gasolina', 'diesel'].filter(k => fontes[k]);
  const cenarios = [];
  let observacao;

  if (registro.tipo === 'PHEV') {
    const autonomia = registro.autonomia_eletrica_km;
    if (fontes.eletrico && autonomia > 0 && combustiveis.length > 0) {
      // No que passa da autonomia, vale o combustível mais barato por km.
      const melhor = combustiveis.reduce((a, b) => (fontes[b].custoKm < fontes[a].custoKm ? b : a));
      const fracaoEletrica = Math.min(kmDia, autonomia) / kmDia;
      cenarios.push(montarCenario({
        chave: 'recarga_diaria', nome: t.recarga_diaria, kmMes,
        parcelas: [
          { fonte: fontes.eletrico, fracao: fracaoEletrica },
          { fonte: fontes[melhor], fracao: 1 - fracaoEletrica, nome: t[melhor] },
        ],
      }));
    } else if (combustiveis.length > 0) {
      observacao = t.obsSemRecarga;
    }
    for (const comb of combustiveis) {
      cenarios.push(montarCenario({
        chave: `sem_recarga_${comb}`, nome: t.sem_recarga[comb], kmMes, fonte: fontes[comb],
      }));
    }
  } else {
    for (const comb of combustiveis) {
      cenarios.push(montarCenario({ chave: comb, nome: t[comb], kmMes, fonte: fontes[comb] }));
    }
    if (fontes.eletrico && combustiveis.length === 0) {
      cenarios.push(montarCenario({ chave: 'eletrico', nome: t.eletrico, kmMes, fonte: fontes.eletrico }));
      if (fontes.eletrico.estimado) observacao = t.obsEstimado;
    }
  }

  return { cenarios, observacao, estimado: !!(fontes.eletrico && fontes.eletrico.estimado && combustiveis.length === 0) };
}

/**
 * @param {object}   entrada
 * @param {object[]} entrada.veiculos registros de pbev.json, na ordem A, B, C
 * @param {number}   entrada.kmDia    quilômetros rodados por dia
 * @param {object}   entrada.precos   { gasolina, etanol, diesel, kwh } em reais
 * @param {string}   [entrada.idioma] 'pt' (padrão) ou 'en'
 * @returns {{parametros: object, veiculos: object[]}}
 */
function calcularComparativo({ veiculos, kmDia, precos, idioma = 'pt' }) {
  if (!Array.isArray(veiculos) || veiculos.length < 2) {
    throw new ErroCalculo('VEICULOS_INSUFICIENTES', 'São necessários ao menos dois veículos para comparar.');
  }
  if (typeof kmDia !== 'number' || !Number.isFinite(kmDia) || kmDia < KM_DIA_MIN || kmDia > KM_DIA_MAX) {
    throw new ErroCalculo('KM_INVALIDO', `Informe os quilômetros por dia, entre ${KM_DIA_MIN} e ${KM_DIA_MAX}.`);
  }

  const t = TEXTOS[idioma] || TEXTOS.pt;
  const pesos = pesosDoCiclo(kmDia);
  const kmAno = kmDia * DIAS_NO_ANO;
  const kmMes = kmAno / MESES_NO_ANO;

  const saida = veiculos.map(registro => {
    const nome = [registro.marca, registro.modelo, registro.versao].filter(Boolean).join(' ');
    const { cenarios, observacao, estimado } = cenariosDoVeiculo(registro, { kmDia, kmMes, pesos, precos, t });
    if (cenarios.length === 0) {
      throw new ErroCalculo('SEM_CONSUMO', `O Inmetro não publicou o consumo de ${nome}, por isso não é possível calcular o custo deste veículo.`);
    }
    const melhor = cenarios.reduce((a, b) => (b.custo_km < a.custo_km ? b : a));

    const veiculo = {
      nome,
      ano: '',
      tipo: registro.tipo,
      motor: registro.motor || '',
      combustivel: registro.combustivel || '',
      consumo_oficial: {
        cidade: melhor._consumo.cidade,
        estrada: melhor._consumo.estrada,
        unidade: melhor._consumo.unidade,
        fonte: registro.fonte || 'PBEV Inmetro',
      },
      autonomia_eletrica_km: registro.autonomia_eletrica_km > 0 ? registro.autonomia_eletrica_km : null,
      cenarios,
      cenario_recomendado: melhor.nome,
    };
    if (registro.transmissao) veiculo.transmissao = registro.transmissao;
    if (estimado) veiculo.estimado = true;
    if (observacao) veiculo.observacao = observacao;
    return veiculo;
  });

  // Economia de todos contra o melhor cenário do veículo A, que é a referência
  // escolhida por quem preencheu o formulário.
  const base = saida[0].cenarios.find(c => c.nome === saida[0].cenario_recomendado);
  for (const v of saida) {
    for (const c of v.cenarios) {
      c.economia_mes_vs_veiculo_a = arredondar(base.custo_mes - c.custo_mes, 2);
      c.economia_ano_vs_veiculo_a = arredondar(base.custo_ano - c.custo_ano, 2);
      delete c._consumo;
    }
  }

  const paridade = precos.etanol / precos.gasolina;
  return {
    parametros: {
      km_dia: kmDia,
      km_mes: arredondar(kmMes, 1),
      km_ano: arredondar(kmAno, 1),
      ciclo: nomeDoCiclo(pesos, t),
      preco_gasolina: precos.gasolina,
      preco_etanol: precos.etanol,
      preco_diesel: precos.diesel,
      preco_kwh: precos.kwh,
      paridade_etanol: arredondar(paridade, 3),
      etanol_compensa: paridade < PARIDADE_ETANOL,
    },
    veiculos: saida,
  };
}

module.exports = {
  KWH_POR_LITRO_EQUIVALENTE,
  AJUSTE_USO_REAL,
  KM_DIA_MIN,
  KM_DIA_MAX,
  ErroCalculo,
  pesosDoCiclo,
  calcularComparativo,
};
