/**
 * AutoCusto BR, parágrafo de análise do comparativo.
 *
 * Duas coisas vivem aqui:
 *
 * 1. montarAnalise: o parágrafo padrão, escrito em código a partir dos
 *    números de calculo.js. Sai junto com o resultado, na hora, e é o que a
 *    tela mostra quando a IA não responde.
 *
 * 2. textoFielAosNumeros: o filtro do texto que a IA devolve. A IA só reescreve
 *    o parágrafo com outras palavras. Se o texto dela trouxer qualquer número
 *    que não esteja no resultado, ele é descartado e fica o parágrafo padrão.
 *    A regra existe porque era a IA fazendo conta que errava: R$ 16,91 por mês
 *    para um elétrico que gasta perto de R$ 190.
 */

const LOCALE = { pt: 'pt-BR', en: 'en-US' };

const dinheiro = (n, idioma) =>
  `R$ ${Number(n).toLocaleString(LOCALE[idioma] || LOCALE.pt, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const inteiro = (n, idioma) =>
  Number(n).toLocaleString(LOCALE[idioma] || LOCALE.pt, { maximumFractionDigits: 0 });

const recomendado = v => v.cenarios.find(c => c.nome === v.cenario_recomendado) || v.cenarios[0];

/** '13 a 19/12/2026' quando a semana cabe num mês; as duas datas inteiras se não. */
function periodoPorExtenso(periodo, idioma) {
  if (!periodo) return '';
  if (idioma === 'en') return `${periodo.inicio} to ${periodo.fim}`;
  const [ai, mi, di] = periodo.inicio.split('-');
  const [af, mf, df] = periodo.fim.split('-');
  return ai === af && mi === mf
    ? `${Number(di)} a ${Number(df)}/${mf}/${af}`
    : `${di}/${mi}/${ai} a ${df}/${mf}/${af}`;
}

/** Veículos do mais barato para o mais caro, pelo cenário recomendado de cada um. */
function ranking(comparativo) {
  return comparativo.veiculos
    .map(v => ({ v, c: recomendado(v) }))
    .sort((a, b) => a.c.custo_mes - b.c.custo_mes);
}

/**
 * Parágrafo padrão. Não usa travessão, por regra de texto da Navitas Core.
 */
function montarAnalise(comparativo, { idioma = 'pt', precos } = {}) {
  const en = idioma === 'en';
  const p = comparativo.parametros;
  const ordem = ranking(comparativo);
  const [primeiro, ...demais] = ordem;
  const usaEnergia = comparativo.veiculos.some(v => v.cenarios.some(c => c.unidade_consumo === 'kWh'));
  const periodo = periodoPorExtenso(precos && precos.combustiveis && precos.combustiveis.periodo, idioma);
  const frases = [];

  const empate = demais.length > 0 && demais.every(d => d.c.custo_mes === primeiro.c.custo_mes);
  const uso = en
    ? `At ${inteiro(p.km_dia, idioma)} km per day, about ${inteiro(p.km_mes, idioma)} km per month,`
    : `Rodando ${inteiro(p.km_dia, idioma)} km por dia, cerca de ${inteiro(p.km_mes, idioma)} km por mês,`;

  if (empate) {
    frases.push(en
      ? `${uso} the vehicles have the same cost: ${dinheiro(primeiro.c.custo_mes, idioma)} per month.`
      : `${uso} os veículos têm o mesmo custo: ${dinheiro(primeiro.c.custo_mes, idioma)} por mês.`);
  } else {
    frases.push(en
      ? `${uso} the cheapest to run is the ${primeiro.v.nome}: ${dinheiro(primeiro.c.custo_mes, idioma)} per month (${primeiro.c.nome}).`
      : `${uso} o mais econômico é o ${primeiro.v.nome}: ${dinheiro(primeiro.c.custo_mes, idioma)} por mês (${primeiro.c.nome}).`);
    for (const { v, c } of demais) {
      const difMes = c.custo_mes - primeiro.c.custo_mes;
      const difAno = c.custo_ano - primeiro.c.custo_ano;
      frases.push(en
        ? `The ${v.nome} comes to ${dinheiro(c.custo_mes, idioma)} per month (${c.nome}), ${dinheiro(difMes, idioma)} more per month and ${dinheiro(difAno, idioma)} more per year.`
        : `O ${v.nome} fica em ${dinheiro(c.custo_mes, idioma)} por mês (${c.nome}), ${dinheiro(difMes, idioma)} a mais por mês e ${dinheiro(difAno, idioma)} a mais por ano.`);
    }
  }

  const energia = usaEnergia
    ? (en ? `, with electricity at ${dinheiro(p.preco_kwh, idioma)} per kWh` : `, com a energia a ${dinheiro(p.preco_kwh, idioma)} por kWh`)
    : '';
  frases.push(en
    ? `Calculated with consumption from Inmetro's PBEV table and ANP average prices${periodo ? ` for ${periodo}` : ''}${energia}.`
    : `Conta feita com o consumo da tabela PBEV do Inmetro e os preços médios da ANP${periodo ? ` de ${periodo}` : ''}${energia}.`);
  frases.push(en
    ? 'Your real spending varies with traffic, driving style and the prices in your city.'
    : 'O gasto real varia com o trânsito, o jeito de dirigir e os preços da sua cidade.');

  return frases.join(' ');
}

/** Travessão e meia-risca viram vírgula. Vale para qualquer texto que vá à tela. */
function limparTexto(texto) {
  return String(texto == null ? '' : texto)
    .replace(/\s*[\u2013\u2014]\s*/g, ', ')
    .replace(/\s+/g, ' ')
    .replace(/,\s*([.,;:!?])/g, '$1')
    .trim();
}

// ── Conferência dos números de um texto ────────────────────────────────────

const MILHAR = { pt: /^\d{1,3}(\.\d{3})+(,\d+)?$/, en: /^\d{1,3}(,\d{3})+(\.\d+)?$/ };

/** Números escritos em um texto, com quantas casas decimais cada um mostra. */
function numerosDoTexto(texto, idioma = 'pt') {
  const en = idioma === 'en';
  return (String(texto).match(/\d[\d.,]*/g) || []).map(bruto => {
    let s = bruto.replace(/[.,]+$/, ''); // ponto ou vírgula de fim de frase
    if ((en ? MILHAR.en : MILHAR.pt).test(s)) {
      s = en ? s.replace(/,/g, '') : s.replace(/\./g, '').replace(',', '.');
    } else {
      s = s.replace(',', '.');
    }
    const ponto = s.indexOf('.');
    return { n: Number(s), casas: ponto < 0 ? 0 : s.length - ponto - 1 };
  }).filter(x => Number.isFinite(x.n));
}

/** Tudo o que o resultado autoriza um texto a citar. */
function numerosAutorizados(comparativo, { idioma, precos }) {
  const p = comparativo.parametros;
  const ok = [12, 30, 70, 100, 365,
    p.km_dia, p.km_mes, p.km_ano, p.preco_gasolina, p.preco_etanol, p.preco_diesel, p.preco_kwh,
    (p.paridade_etanol || 0) * 100];

  const periodo = precos && precos.combustiveis && precos.combustiveis.periodo;
  if (periodo) ok.push(...numerosDoTexto(`${periodo.inicio} ${periodo.fim}`.replace(/-/g, ' ')).map(x => x.n));

  const melhores = [];
  for (const v of comparativo.veiculos) {
    // Números que fazem parte do nome do carro: 208, HB20, 1.0, A-6.
    ok.push(...numerosDoTexto(`${v.nome} ${v.motor || ''} ${v.transmissao || ''}`, idioma).map(x => x.n));
    ok.push(v.consumo_oficial.cidade, v.consumo_oficial.estrada, v.autonomia_eletrica_km || 0);
    for (const c of v.cenarios) {
      ok.push(c.consumo_mes, c.consumo_combustivel_mes || 0, c.custo_mes, c.custo_ano, c.custo_km,
        Math.abs(c.economia_mes_vs_veiculo_a), Math.abs(c.economia_ano_vs_veiculo_a));
    }
    melhores.push(recomendado(v));
  }
  // Diferença entre quaisquer dois veículos, por mês e por ano.
  for (const a of melhores) {
    for (const b of melhores) {
      ok.push(Math.abs(a.custo_mes - b.custo_mes), Math.abs(a.custo_ano - b.custo_ano));
    }
  }
  return ok.filter(n => typeof n === 'number' && Number.isFinite(n));
}

/**
 * true quando todo número do texto está no resultado, admitindo o
 * arredondamento com que foi escrito (R$ 4.380 para 4.380,00). Inteiros até
 * 12 passam, porque são contagens: "os 2 veículos", "12 meses".
 */
function textoFielAosNumeros(texto, comparativo, { idioma = 'pt', precos } = {}) {
  if (typeof texto !== 'string' || texto.trim().length < 40) return false;
  const autorizados = numerosAutorizados(comparativo, { idioma, precos });
  return numerosDoTexto(texto, idioma).every(({ n, casas }) => {
    if (casas === 0 && n <= 12) return true;
    const f = 10 ** casas;
    return autorizados.some(a =>
      Math.abs(Math.round(a * f) / f - n) < 1e-9 || Math.abs(Math.trunc(a * f) / f - n) < 1e-9);
  });
}

/**
 * Os números do resultado, por extenso, para a IA reescrever em texto corrido.
 * Tudo já calculado: a IA não recebe consumo nem preço para fazer conta.
 */
function fatosParaIA(comparativo, { idioma = 'pt', precos } = {}) {
  const en = idioma === 'en';
  const p = comparativo.parametros;
  const ordem = ranking(comparativo);
  const linhas = [];

  linhas.push(en
    ? `Usage: ${inteiro(p.km_dia, idioma)} km per day, ${inteiro(p.km_mes, idioma)} km per month. Cycle: ${p.ciclo}.`
    : `Uso: ${inteiro(p.km_dia, idioma)} km por dia, ${inteiro(p.km_mes, idioma)} km por mês. Ciclo: ${p.ciclo}.`);
  ordem.forEach(({ v, c }, i) => {
    const difMes = c.custo_mes - ordem[0].c.custo_mes;
    const difAno = c.custo_ano - ordem[0].c.custo_ano;
    const posicao = en ? `#${i + 1}` : `${i + 1}º`;
    const diferenca = i === 0 ? '' : (en
      ? ` That is ${dinheiro(difMes, idioma)} more per month and ${dinheiro(difAno, idioma)} more per year than the cheapest.`
      : ` São ${dinheiro(difMes, idioma)} a mais por mês e ${dinheiro(difAno, idioma)} a mais por ano que o mais econômico.`);
    linhas.push(en
      ? `${posicao}: ${v.nome} (${v.tipo}), scenario ${c.nome}: ${dinheiro(c.custo_mes, idioma)} per month, ${dinheiro(c.custo_ano, idioma)} per year.${diferenca}`
      : `${posicao}: ${v.nome} (${v.tipo}), cenário ${c.nome}: ${dinheiro(c.custo_mes, idioma)} por mês, ${dinheiro(c.custo_ano, idioma)} por ano.${diferenca}`);
    if (v.observacao) linhas.push(`   ${v.observacao}`);
  });
  const periodo = periodoPorExtenso(precos && precos.combustiveis && precos.combustiveis.periodo, idioma);
  linhas.push(en
    ? `Source: Inmetro PBEV table and ANP average prices${periodo ? ` for ${periodo}` : ''}.`
    : `Fonte: tabela PBEV do Inmetro e preços médios da ANP${periodo ? ` de ${periodo}` : ''}.`);
  return linhas.join('\n');
}

module.exports = { montarAnalise, limparTexto, textoFielAosNumeros, numerosDoTexto, fatosParaIA };
