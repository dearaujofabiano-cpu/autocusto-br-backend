/**
 * AutoCusto BR, catálogo de veículos do PBEV Inmetro.
 *
 * Monta os seletores de marca, modelo e versão a partir de dados/pbev.json e
 * devolve o registro exato da versão escolhida, que é a entrada de calculo.js.
 *
 * A busca é exata de propósito. Até dezembro de 2026 era aproximada, por
 * pontuação de semelhança, porque o texto seguia para uma IA e bastava chegar
 * perto. Com a conta feita em código, chegar perto é comparar o carro errado:
 * a tabela repete o mesmo nome de versão em registros de motor, câmbio ou
 * consumo diferentes (34 casos na revisão de dezembro de 2026, entre eles
 * Hyundai Creta, HB20 e i20, VW T-Cross e Ford Ranger), e a busca antiga
 * ficava com o primeiro que aparecia.
 *
 * O app cobria também a União Europeia, com wltp.json. A região foi retirada
 * em 23/09/2026, junto com esse conjunto de dados: a fonte era a VCA, agência
 * do Reino Unido, e não da UE, e não se achou base europeia com a estrutura de
 * marca, modelo e versão que os seletores em cascata exigem.
 */

const path = require('path');
const fs   = require('fs');

const VERSAO_UNICA = 'Versão única';
const ord = (a, b) => a.localeCompare(b, 'pt-BR');

/**
 * Normaliza texto para comparação: maiúsculo, sem acento, pontuação vira espaço.
 */
function norm(s) {
  if (!s) return '';
  return String(s)
    .toUpperCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const limpo = s => String(s || '').replace(/\s+/g, ' ').trim();

/** Nome da versão como o Inmetro publica. Em branco ou só um traço não é nome. */
function versaoBase(registro) {
  const v = limpo(registro.versao);
  return v && !/^[-\u2013\u2014]+$/.test(v) ? v : VERSAO_UNICA;
}

function agrupar(itens, chave) {
  const grupos = new Map();
  for (const item of itens) {
    const k = chave(item);
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k).push(item);
  }
  return grupos;
}

/** O que faz dois registros serem o mesmo carro para a conta de custo. */
function fichaTecnica(r) {
  return JSON.stringify([norm(r.motor), norm(r.transmissao), r.consumo,
    r.energia_mj_km || null, r.autonomia_eletrica_km || null]);
}

const virgula = n => Number(n).toFixed(1).replace('.', ',');

/** Consumo de cidade e estrada, para distinguir versões iguais em tudo o mais. */
function consumoResumido(r) {
  const c = r.consumo || {};
  const principal = c.gasolina || c.diesel || c.etanol || c.eletrico;
  if (principal) return `${virgula(principal.cidade)}/${virgula(principal.estrada)} ${principal.unidade}`;
  return r.energia_mj_km ? `${String(r.energia_mj_km).replace('.', ',')} MJ/km` : '';
}

/**
 * Dá a cada registro de um modelo um nome de versão que não se repete.
 * Só acrescenta detalhe quando o nome puro não basta, e só o detalhe
 * necessário: primeiro motor e câmbio, depois o consumo.
 */
function rotularVersoes(registrosDoModelo) {
  const itens = [];
  for (const mesmoNome of agrupar(registrosDoModelo, r => norm(versaoBase(r))).values()) {
    // Linhas repetidas que não mudam a conta (o Inmetro lista o Porsche
    // Cayenne E em duas categorias, com o mesmo consumo) contam como uma.
    const distintos = [...agrupar(mesmoNome, fichaTecnica).values()].map(g => g[0]);
    const base = versaoBase(distintos[0]);
    if (distintos.length === 1) {
      itens.push({ rotulo: base, registro: distintos[0] });
      continue;
    }
    const porMotorECambio = agrupar(distintos, r => `${norm(r.motor)}|${norm(r.transmissao)}`);
    for (const grupo of porMotorECambio.values()) {
      for (const r of grupo) {
        const detalhe = [limpo(r.motor), limpo(r.transmissao)].filter(Boolean);
        if (grupo.length > 1 || detalhe.length === 0) detalhe.push(consumoResumido(r));
        itens.push({ rotulo: `${base} (${detalhe.filter(Boolean).join(', ')})`, registro: r });
      }
    }
  }

  // Rede de segurança: dois nomes que ainda coincidam ganham um número.
  const vistos = new Map();
  for (const item of itens) {
    const k = norm(item.rotulo);
    const n = (vistos.get(k) || 0) + 1;
    vistos.set(k, n);
    if (n > 1) item.rotulo = `${item.rotulo} #${n}`;
  }
  return itens;
}

/**
 * Catálogo sobre uma lista de registros. Os testes passam listas pequenas; o
 * app usa o catálogo de dados/pbev.json, ver catalogoPadrao().
 */
function criarCatalogo(registros) {
  const marcas = new Map();

  const validos = registros.filter(r => r && r.marca && r.modelo);
  for (const [chaveMarca, daMarca] of agrupar(validos, r => norm(r.marca))) {
    const modelos = new Map();
    for (const [chaveModelo, doModelo] of agrupar(daMarca, r => norm(r.modelo))) {
      const versoes = new Map();
      for (const item of rotularVersoes(doModelo)) versoes.set(norm(item.rotulo), item);
      modelos.set(chaveModelo, { nome: limpo(doModelo[0].modelo), versoes });
    }
    // A tabela traz a mesma marca em caixas diferentes ('NISSAN' e 'Nissan').
    marcas.set(chaveMarca, { nome: limpo(daMarca[0].marca).toUpperCase(), modelos });
  }

  /** Árvore marca → modelo → [versões], em ordem alfabética, para os seletores. */
  function taxonomia() {
    const arvore = {};
    for (const marca of [...marcas.values()].sort((a, b) => ord(a.nome, b.nome))) {
      arvore[marca.nome] = {};
      for (const modelo of [...marca.modelos.values()].sort((a, b) => ord(a.nome, b.nome))) {
        arvore[marca.nome][modelo.nome] = [...modelo.versoes.values()].map(v => v.rotulo).sort(ord);
      }
    }
    return arvore;
  }

  /**
   * Registro da versão escolhida no seletor, ou null. Nunca aproxima: nome
   * que não existe, ou que serve a mais de um registro, não devolve nada.
   */
  function buscar(marca, modelo, versao) {
    const m = marcas.get(norm(marca));
    const mod = m && m.modelos.get(norm(modelo));
    if (!mod) return null;
    const chave = norm(versao);
    if (!chave) {
      return mod.versoes.size === 1 ? mod.versoes.values().next().value.registro : null;
    }
    const achado = mod.versoes.get(chave);
    return achado ? achado.registro : null;
  }

  return { taxonomia, buscar };
}

// ── Catálogo do app ────────────────────────────────────────────────────────

// Caminhos escritos por extenso, um por arquivo: é assim que o empacotador da
// Vercel descobre que precisa levar os arquivos de dados junto com o código.
const ARQUIVO_PBEV = path.join(__dirname, 'dados', 'pbev.json');
const ARQUIVO_META = path.join(__dirname, 'dados', 'pbev.meta.json');

let _padrao = null;
let _meta;

/**
 * Registros da tabela. Arquivo ausente é erro: antes o app subia com a lista
 * vazia, e o sintoma era só um seletor sem marcas.
 */
function lerRegistros(arquivo = ARQUIVO_PBEV) {
  if (!fs.existsSync(arquivo)) {
    throw new Error(`Tabela do Inmetro não encontrada em ${arquivo}. Gere o arquivo com gerar_dados.py.`);
  }
  return JSON.parse(fs.readFileSync(arquivo, 'utf-8'));
}

function catalogoPadrao() {
  if (!_padrao) _padrao = criarCatalogo(lerRegistros());
  return _padrao;
}

const obterTaxonomia = () => catalogoPadrao().taxonomia();
const buscarVeiculo = (marca, modelo, versao) => catalogoPadrao().buscar(marca, modelo, versao);

/** Qual revisão da tabela do Inmetro está em uso, gravada por gerar_dados.py. */
function obterMeta() {
  if (_meta === undefined) {
    _meta = fs.existsSync(ARQUIVO_META) ? JSON.parse(fs.readFileSync(ARQUIVO_META, 'utf-8')) : null;
  }
  return _meta;
}

module.exports = { criarCatalogo, obterTaxonomia, buscarVeiculo, obterMeta, lerRegistros };
