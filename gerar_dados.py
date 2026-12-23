#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
gerar_dados.py, regenera os JSONs de dados oficiais do AutoCusto BR.

    pip install pdfplumber
    python gerar_dados.py --pbev "Tabela PBEV 2026_9_DEZ.pdf"
    python gerar_dados.py --pbev "Tabela PBEV 2026_9_DEZ.pdf" --edicao 09/12/2026 --aplicar

  Sem --aplicar o script so le o PDF e mostra o relatorio: o que entra, o que
  sai e o que foi descartado, comparado com o dados/pbev.json atual. Nada e
  gravado. Confira o relatorio e so entao rode de novo com --aplicar.

  Testes do extrator, sem PDF:  python -m unittest test_gerar_dados

FONTE
  PDF do PBEV, Inmetro, gov.br/inmetro. Publicado com revisoes ao longo do
  ano (JAN-REV04, JUN, AGO...). Use sempre a mais recente.

  O script tambem gerava dados/wltp.json, da VCA britanica, para a regiao
  Uniao Europeia. Essa regiao saiu do app em 23/09/2026 e o gerador dela foi
  removido junto. O historico esta no commit que a retirou.

POR QUE pdfplumber E NAO pypdf
  O pypdf embaralha as colunas da tabela do Inmetro, o que gera consumo
  trocado entre gasolina e etanol. O pdfplumber preserva a grade.

LAYOUTS SUPORTADOS
  O Inmetro mudou a tabela entre as revisoes de 2026. O script detecta pela
  largura, ver LAYOUTS, e aceita as duas que circulam:
    28 colunas (revisao de janeiro): uma linha e um veiculo.
    33 colunas (revisao de agosto):  uma linha traz ate 4 veiculos
                                     empilhados dentro das celulas.
  Revisao com outra largura para o script; nunca grava dado adivinhado.
"""

import argparse
import json
import re
from collections import Counter
from pathlib import Path


# ══════════════════════════════════════════════════════════════════════════
#  BRASIL, PBEV Inmetro
# ══════════════════════════════════════════════════════════════════════════

TIPO_MAP = {
    'Combustão': 'ICE',  'Combustao': 'ICE',
    'Híbrido':   'HEV',  'Hibrido':   'HEV',
    'Plug-in':   'PHEV', 'Plug-In':   'PHEV',
    'Elétrico':  'BEV',  'Eletrico':  'BEV',
}
# E100 apareceu na revisao de agosto de 2026, nas versoes ALC do Onix, que
# rodam so com etanol e nao trazem coluna de gasolina. Na revisao de dezembro
# o mesmo caso passou a vir como EHR, tambem no VW Saveiro CS RB: sem este
# codigo no mapa as 9 versoes eram descartadas em silencio.
COMB_MAP = {'E': 'Etanol', 'E100': 'Etanol', 'EHR': 'Etanol', 'G': 'Gasolina',
            'F': 'Flex', 'D': 'Diesel'}


def _num(s):
    """Numero da celula do PDF. Vazio, barra, ND e traco viram None."""
    s = (s or '').strip()
    if not s or s in ('\\', 'ND', '-'):
        return None
    try:
        return float(s.replace(',', '.'))
    except ValueError:
        return None


def _consumo(s):
    """
    Consumo ou autonomia: so vale numero positivo. A revisao de dezembro de
    2026 traz 0,0 km/Le em quatro eletricos (VW ID.4, Jaecoo 5 EV e os dois
    Lotus Eletre). Zero nao e consumo, e ausencia de medida, e gravado como
    numero viraria divisao por zero na conta de custo.
    """
    v = _num(s)
    return v if v is not None and v > 0 else None


def _txt(s):
    return ' '.join((s or '').split())


COMB_VALIDOS = {'Etanol', 'Gasolina', 'Flex', 'Diesel', 'Elétrico'}
TIPOS_VALIDOS = {'ICE', 'HEV', 'PHEV', 'BEV'}


def _conferir_sanidade_pbev(registros, pdf_path):
    """
    Barra a gravacao quando a extracao saiu embaralhada.

    Ultima rede de protecao, depois da deteccao de layout e do filtro por
    vocabulario fechado. Medido em 23/09/2026: ler o PDF de agosto com a
    grade de janeiro devolvia marca duplicada e modelo trocado ('AUDI AUDI
    SQ6 Sportback e-tron Quattro Q7 - S Line') e metade dos registros.

    Sem esta conferencia, esse lixo era gravado por cima de dados/pbev.json
    sem um aviso sequer, o que e pior do que nao ter script nenhum: o app
    passaria a comparar veiculos com consumo de outro carro.
    """
    problemas = []

    combs = Counter(e['combustivel'] for e in registros)
    invalidos = {c: n for c, n in combs.items() if c not in COMB_VALIDOS}
    if invalidos:
        problemas.append('combustiveis fora do esperado: %r' % invalidos)

    tipos = Counter(e['tipo'] for e in registros)
    tipos_inv = {t: n for t, n in tipos.items() if t not in TIPOS_VALIDOS}
    if tipos_inv:
        problemas.append('tipos fora do esperado: %r' % tipos_inv)

    # Coluna deslocada faz a marca virar 'AUDI AUDI' ou 'CHEVROLET FIAT'.
    repetidos = [e for e in registros
                 if len(e['marca'].split()) > 1
                 and len(set(e['marca'].upper().split())) < len(e['marca'].split())]
    if repetidos:
        problemas.append('%d registros com marca repetida, ex: %r'
                         % (len(repetidos), repetidos[0]['marca']))

    vazios = [e for e in registros if not e['consumo']]
    if registros and len(vazios) / len(registros) > 0.02:
        problemas.append('%d de %d registros sem consumo nenhum'
                         % (len(vazios), len(registros)))

    if problemas:
        raise SystemExit(
            'ERRO: a extracao de %s saiu embaralhada, NADA foi gravado.\n' % pdf_path
            + ''.join('  - %s\n' % p for p in problemas)
            + '\nO layout deste PDF nao bate com nenhum dos suportados.\n'
              'Inspecione a tabela real antes de ajustar:\n'
              '  import pdfplumber\n'
              '  with pdfplumber.open(PDF) as pdf:\n'
              '      for t in pdf.pages[3].extract_tables():\n'
              '          print(len(t[0]), t[0]); print(t[1])\n'
              'Depois acrescente a largura e os indices em LAYOUTS.\n'
        )


def _partes(celula, n):
    """
    Uma celula do layout de 33 colunas guarda N veiculos empilhados, separados
    por quebra de linha. Devolve as N partes, ou uma lista de None quando a
    celula esta vazia (linha de eletrico nao tem coluna de gasolina). Devolve
    False quando a contagem nao bate, sinal de linha corrompida.
    """
    if celula is None or not str(celula).strip():
        return [None] * n
    partes = str(celula).split('\n')
    if len(partes) == n:
        return partes
    # Um veiculo so na linha: quebra dentro da celula e texto que nao coube na
    # largura ('HIGHLINE 250TSI' + 'AUTOMATICO'), nao um segundo veiculo.
    # Descartar aqui tirou do app o VW Taos inteiro e 17 outras versoes da
    # revisao de dezembro de 2026.
    if n == 1:
        return [' '.join(p.strip() for p in partes if p.strip())]
    return False


# Texto sobreposto vira letra repetida: 'HHHH YYYY UUUU NNNN DDDD AAAA IIII'.
LIXO_SOBREPOSTO = re.compile(r'(.)\1{3,}')


def _colunas_usadas(idx):
    """Indices que gerar_pbev() de fato le. Uma coluna que o script ignora
    nao pode derrubar a linha inteira so por vir mal formada."""
    usadas = {0, 1, 2, 3, 4, 5, 6, 9, idx['autonomia']}
    if idx.get('energia') is not None:
        usadas.add(idx['energia'])
    for par in ('etanol', 'fossil', 'eletrico'):
        usadas.update(idx[par])
    usadas.update(range(*idx['emissoes'].indices(10 ** 6)))
    return sorted(usadas)


def _rotulo(r):
    """Marca, modelo e versao de uma linha bruta, para o relatorio dizer o que
    foi descartado em vez de so quantas linhas."""
    return ' | '.join(_txt(str(c)) if c is not None else '?' for c in r[1:4])


def _expandir(linhas, largura, idx):
    """
    Layout de 28 colunas (PDF de janeiro): uma linha e um veiculo.
    Layout de 33 colunas (PDF de agosto): uma linha traz de 1 a 4 veiculos
    empilhados dentro das celulas, separados por quebra de linha. Foi essa
    mudanca que fez o extrator antigo devolver marca duplicada e consumo de
    outro carro, e nao apenas o deslocamento dos indices.
    """
    if largura == 28:
        return [list(r) for r in linhas], []

    usadas = _colunas_usadas(idx)
    registros, descartadas = [], []
    for r in linhas:
        marca = r[1]
        if marca is None:
            descartadas.append(_rotulo(r))
            continue
        # Algumas linhas saem com o texto desenhado varias vezes uma sobre a
        # outra. dedupe_chars nao resolve, porque nao sao duplicatas de mesma
        # posicao. A checagem pela marca so pega sobreposicao de 3 copias ou
        # mais; a de 2 copias ('CCoommbbuusstt') cai no filtro por vocabulario
        # fechado de 'tipo', em gerar_pbev().
        if LIXO_SOBREPOSTO.search(str(marca)):
            descartadas.append(_rotulo(r))
            continue
        # Quantos veiculos a linha empilha. Conta pela coluna de propulsao,
        # que e uma palavra so por veiculo e nunca quebra. Contar pela marca
        # errava em 'CAOA' + 'CHANGAN', marca de um veiculo so escrita em duas
        # linhas, e a linha era descartada por nao bater com as demais celulas.
        guia = r[5] if r[5] is not None and str(r[5]).strip() else marca
        n = len(str(guia).split('\n'))
        colunas = [_partes(c, n) for c in r]
        # So as colunas lidas precisam bater. Exigir isso das 33 derrubava
        # linhas inteiras por causa de coluna que nem entra no JSON: medido em
        # 23/09/2026, 24 linhas descartadas contra 2 realmente ilegiveis.
        if any(colunas[j] is False for j in usadas):
            descartadas.append(_rotulo(r))
            continue
        colunas = [c if c is not False else [None] * n for c in colunas]
        for i in range(n):
            registros.append([c[i] for c in colunas])
    return registros, descartadas


# Indice de cada campo por largura de tabela. O Inmetro mudou o layout entre a
# revisao de janeiro e a de agosto de 2026, e as duas circulam, entao o script
# detecta pela largura em vez de assumir uma.
# Opcoes de extracao. Com o padrao do pdfplumber, o PDF de agosto devolvia
# 481 linhas com ate 4 veiculos empilhados por celula e 20 linhas com o texto
# desenhado umas sobre as outras, ilegiveis. Com a grade de linhas e
# snap_tolerance 1, o mesmo PDF devolve 968 linhas, uma por veiculo, e
# nenhuma corrompida. Medido em 23/09/2026:
#   padrao          481 linhas, 20 corrompidas, 856 veiculos
#   lines+snap=1    968 linhas,  0 corrompidas, 968 veiculos
# O desdobramento por quebra de linha continua no codigo porque nao custa
# nada e cobre revisao futura que volte a empilhar.
EXTRACAO = {
    'vertical_strategy': 'lines',
    'horizontal_strategy': 'lines',
    'snap_tolerance': 1,
}

# 'energia' e a coluna Consumo Energetico, em MJ/km. So esta mapeada no layout
# de 33 colunas; no de 28 fica None e o campo nao e gravado.
LAYOUTS = {
    28: {'etanol': (17, 18), 'fossil': (19, 20), 'eletrico': (21, 22),
         'autonomia': 24, 'emissoes': slice(10, 16), 'energia': None},
    33: {'etanol': (18, 19), 'fossil': (21, 22), 'eletrico': (24, 25),
         'autonomia': 29, 'emissoes': slice(10, 14), 'energia': 28},
}

# Peso de cidade e estrada no consumo combinado do PBEV.
PESO_CIDADE, PESO_ESTRADA = 0.55, 0.45
# km/Le combinado vezes MJ/km. Nos 204 eletricos da revisao de dezembro de
# 2026 o produto fica entre 20,06 e 20,53: sao a mesma medida vista de dois
# lados (28,99 MJ por litro de gasolina, com o ajuste de 0,7 do Inmetro para
# uso real). A faixa abaixo tem folga para o arredondamento de duas casas.
PRODUTO_KMLE_MJ = (19.0, 21.6)


def _eletricos_incoerentes(registros):
    """Eletricos cujo km/Le nao bate com o proprio MJ/km. Um caso isolado e
    erro de digitacao do Inmetro; varios e coluna deslocada na extracao."""
    ruins = []
    for e in registros:
        ele = e['consumo'].get('eletrico')
        mj = e.get('energia_mj_km')
        if e['tipo'] != 'BEV' or not ele or not mj:
            continue
        combinado = 1 / (PESO_CIDADE / ele['cidade'] + PESO_ESTRADA / ele['estrada'])
        if not PRODUTO_KMLE_MJ[0] <= combinado * mj <= PRODUTO_KMLE_MJ[1]:
            ruins.append(e)
    return ruins


def _montar_entrada(r, idx):
    """
    Uma linha da tabela, ja com um veiculo so, vira um registro do JSON.
    Devolve None quando tipo ou combustivel nao sao legiveis.
    """
    # 'tipo' e 'combustivel' tem vocabulario fechado, entao servem de
    # peneira confiavel contra texto sobreposto: 'CCoommbbuussttããoo' e
    # 'FF' nao passam, e nenhum valor legitimo e barrado por engano.
    tipo = TIPO_MAP.get((r[5] or '').strip())
    if tipo is None:
        return None
    if tipo == 'BEV':
        combustivel = 'Elétrico'
    else:
        combustivel = COMB_MAP.get((r[9] or '').strip())
        if combustivel is None:
            return None

    etanol = (_consumo(r[idx['etanol'][0]]), _consumo(r[idx['etanol'][1]]))
    fossil = (_consumo(r[idx['fossil'][0]]), _consumo(r[idx['fossil'][1]]))
    eletrico = (_consumo(r[idx['eletrico'][0]]), _consumo(r[idx['eletrico'][1]]))
    autonomia = _consumo(r[idx['autonomia']])

    consumo = {}
    if None not in etanol:
        consumo['etanol'] = {'cidade': etanol[0], 'estrada': etanol[1], 'unidade': 'km/L'}
    if None not in fossil:
        chave = 'diesel' if combustivel == 'Diesel' else 'gasolina'
        consumo[chave] = {'cidade': fossil[0], 'estrada': fossil[1], 'unidade': 'km/L'}
    if None not in eletrico:
        # km/Le, quilometro por litro equivalente, como o Inmetro publica.
        consumo['eletrico'] = {'cidade': eletrico[0], 'estrada': eletrico[1], 'unidade': 'km/Le'}

    entrada = {
        'fonte': 'PBEV Inmetro',
        'regiao': 'BR',
        'categoria': _txt(r[0]),
        # Caixa alta sempre. A revisao de agosto traz a mesma marca em duas
        # grafias ('HYUNDAI' e 'Hyundai', 'NISSAN' e 'Nissan'), e quem ler o
        # JSON sem normalizar acaba com a marca partida em duas.
        'marca': _txt(r[1]).upper(),
        'modelo': _txt(r[2]),
        'versao': _txt(r[3]),
        'motor': _txt(r[4]),
        'tipo': tipo,
        'combustivel': combustivel,
        'consumo': consumo,
    }
    if autonomia is not None:
        entrada['autonomia_eletrica_km'] = autonomia
    # Cambio como o Inmetro publica (A-6, M-5, CVT, DCT-7), so sem os espacos
    # que variam de linha para linha. Ha 34 versoes de mesmo nome que so se
    # distinguem por ele ou pelo motor, e sem o campo o app escolhia uma delas
    # sem avisar.
    cambio = re.sub(r'\s*-\s*', '-', _txt(r[6]))
    if cambio and cambio not in ('--', '-', 'N.A.', '\\'):
        entrada['transmissao'] = cambio
    if idx.get('energia') is not None:
        energia = _consumo(r[idx['energia']])
        if energia is not None:
            # Consumo energetico de laboratorio, em MJ/km. E o que permite
            # estimar o custo dos eletricos que o Inmetro publicou com km/Le
            # zerado, e conferir os demais, ver _eletricos_incoerentes.
            entrada['energia_mj_km'] = energia
    # Assinatura do irmao tecnico: mesmo motor, transmissao, emissoes e consumo
    # energetico. A energia entra porque em eletrico as emissoes sao todas
    # vazias e o motor e sempre 'Eletrico': sem ela, duas versoes com baterias
    # diferentes passavam por irmas e uma herdava o consumo da outra.
    entrada['_sig'] = (entrada['marca'], entrada['modelo'], entrada['motor'],
                       r[6], tuple(r[idx['emissoes']]), entrada.get('energia_mj_km'))
    return entrada


def gerar_pbev(pdf_path):
    import pdfplumber

    por_largura = {}
    with pdfplumber.open(pdf_path) as pdf:
        for pagina in pdf.pages:
            for tabela in pagina.extract_tables(EXTRACAO):
                for linha in tabela:
                    if not linha or linha[0] in ('Categoria', None):
                        continue
                    if len(linha) in LAYOUTS:
                        por_largura.setdefault(len(linha), []).append(linha)

    if not por_largura:
        raise SystemExit(
            'ERRO: nenhuma tabela reconhecida em %s.\n'
            'Larguras suportadas: %s. Inspecione o PDF com:\n'
            '  import pdfplumber\n'
            '  with pdfplumber.open(PDF) as pdf:\n'
            '      for t in pdf.pages[0].extract_tables(): print(len(t[0]))'
            % (pdf_path, sorted(LAYOUTS))
        )

    largura = max(por_largura, key=lambda k: len(por_largura[k]))
    brutas = [r for r in por_largura[largura]
              if r[1] is not None and str(r[1]).strip() and 'Marca' not in str(r[1])]
    idx = LAYOUTS[largura]
    print('  layout detectado: %d colunas, %d linhas de tabela' % (largura, len(brutas)))

    linhas, descartadas = _expandir(brutas, largura, idx)
    if descartadas:
        proporcao = len(descartadas) / len(brutas)
        print('  %d linhas descartadas por texto corrompido (%.1f%%)'
              % (len(descartadas), proporcao * 100))
        for rotulo in descartadas:
            print('    descartada: %s' % rotulo)
        if proporcao > 0.05:
            raise SystemExit(
                'ERRO: %.1f%% das linhas sairam corrompidas, alto demais para\n'
                'ignorar. A extracao deste PDF nao esta confiavel, nada foi gravado.'
                % (proporcao * 100)
            )

    registros = []
    corrompidos = []
    for r in linhas:
        entrada = _montar_entrada(r, idx)
        if entrada is None:
            corrompidos.append('%s (propulsao %r, combustivel %r)'
                               % (_rotulo(r), r[5], r[9]))
            continue
        registros.append(entrada)

    if corrompidos:
        proporcao = len(corrompidos) / (len(registros) + len(corrompidos))
        print('  %d registros descartados por tipo ou combustivel ilegivel (%.1f%%)'
              % (len(corrompidos), proporcao * 100))
        for rotulo in corrompidos:
            print('    descartado: %s' % rotulo)
        if proporcao > 0.05:
            raise SystemExit(
                'ERRO: %.1f%% dos registros sairam ilegiveis, alto demais para\n'
                'ignorar. A extracao deste PDF nao esta confiavel, nada foi gravado.'
                % (proporcao * 100)
            )

    # O PDF traz celulas de consumo em branco em algumas versoes, glitch de
    # extracao. O registro irmao de mesma ficha tecnica tem os mesmos numeros.
    por_sig = {}
    for e in registros:
        por_sig.setdefault(e['_sig'], []).append(e)
    preenchidos = 0
    for e in registros:
        if e['consumo']:
            continue
        for irmao in por_sig.get(e['_sig'], []):
            if irmao is not e and irmao['consumo']:
                e['consumo'] = json.loads(json.dumps(irmao['consumo']))
                preenchidos += 1
                break
    for e in registros:
        del e['_sig']

    # O PDF repete linhas identicas; mantem a primeira ocorrencia.
    vistos, saida = set(), []
    for e in registros:
        chave = json.dumps(e, sort_keys=True, ensure_ascii=False)
        if chave in vistos:
            continue
        vistos.add(chave)
        saida.append(e)

    _conferir_sanidade_pbev(saida, pdf_path)

    incoerentes = _eletricos_incoerentes(saida)
    eletricos = [e for e in saida if e['tipo'] == 'BEV']
    for e in incoerentes:
        print('    ATENCAO, km/Le nao bate com MJ/km: %s %s %s'
              % (e['marca'], e['modelo'], e['versao']))
    if eletricos and len(incoerentes) / len(eletricos) > 0.02:
        raise SystemExit(
            'ERRO: %d de %d eletricos com km/Le incoerente com o MJ/km da mesma\n'
            'linha. Sinal de coluna deslocada na extracao, nada foi gravado.'
            % (len(incoerentes), len(eletricos))
        )

    vazios = [e for e in saida if not e['consumo']]
    print('  PBEV: %d registros, %d duplicados removidos, %d preenchidos a partir de irmao, %d sem consumo'
          % (len(saida), len(registros) - len(saida), preenchidos, len(vazios)))
    print('    tipos: %s' % dict(Counter(e['tipo'] for e in saida)))
    print('    combustiveis: %s' % dict(Counter(e['combustivel'] for e in saida)))
    for e in vazios:
        print('    sem consumo publicado: %s %s %s (energia %s MJ/km)'
              % (e['marca'], e['modelo'], e['versao'], e.get('energia_mj_km', '?')))
    return saida


def _chave(e):
    return (e['marca'], e['modelo'], e['versao'])


def relatorio_diferencas(novos, atuais):
    """Compara a extracao com o pbev.json que esta em uso e imprime o que
    muda para quem usa o app: versoes e modelos que entram e que saem."""
    antes = {_chave(e): e for e in atuais}
    depois = {_chave(e): e for e in novos}
    entram = sorted(set(depois) - set(antes))
    saem = sorted(set(antes) - set(depois))
    mudam = sorted(k for k in set(antes) & set(depois)
                   if antes[k]['consumo'] != depois[k]['consumo'])

    modelos_antes = {k[:2] for k in antes}
    modelos_depois = {k[:2] for k in depois}
    print('\nCOMPARACAO COM O ARQUIVO EM USO')
    print('  versoes: %d -> %d  (entram %d, saem %d, mudam de consumo %d)'
          % (len(antes), len(depois), len(entram), len(saem), len(mudam)))
    print('  marcas:  %d -> %d' % (len({k[0] for k in antes}), len({k[0] for k in depois})))
    print('  modelos: %d -> %d' % (len(modelos_antes), len(modelos_depois)))
    for rotulo, grupo in (('modelos novos', modelos_depois - modelos_antes),
                          ('modelos que saem', modelos_antes - modelos_depois)):
        print('  %s (%d): %s' % (rotulo, len(grupo),
                                 ', '.join(' '.join(m) for m in sorted(grupo)) or 'nenhum'))

    # Mesma marca, modelo e versao em mais de um registro: o seletor do app nao
    # consegue distinguir, entao a conta precisa de outro criterio de escolha.
    contagem = Counter(_chave(e) for e in novos)
    repetidas = sorted(k for k, n in contagem.items() if n > 1)
    print('  versoes com o mesmo nome em mais de um registro: %d' % len(repetidas))
    for k in repetidas[:10]:
        print('    %s' % ' '.join(k))


# ══════════════════════════════════════════════════════════════════════════

def main():
    ap = argparse.ArgumentParser(
        description='Regenera os JSONs de dados oficiais do AutoCusto BR.')
    ap.add_argument('--pbev', required=True,
                    help='PDF da tabela PBEV do Inmetro')
    ap.add_argument('--out', default='./dados', help='pasta de saida (padrao: ./dados)')
    ap.add_argument('--edicao', default=None,
                    help='data da revisao do Inmetro, ex: 09/12/2026. Vai para '
                         'pbev.meta.json e aparece no app ao lado da fonte.')
    ap.add_argument('--aplicar', action='store_true',
                    help='grava pbev.json. Sem esta opcao o script so mostra o '
                         'relatorio e nao altera nenhum arquivo.')
    args = ap.parse_args()

    destino = Path(args.out)
    if not Path(args.pbev).exists():
        raise SystemExit('ERRO: arquivo nao encontrado: %s' % args.pbev)
    print('Lendo %s' % args.pbev)
    dados = gerar_pbev(args.pbev)

    alvo = destino / 'pbev.json'
    if alvo.exists():
        with open(alvo, encoding='utf-8') as f:
            relatorio_diferencas(dados, json.load(f))

    if not args.aplicar:
        print('\nMODO RELATORIO: nada foi gravado. Depois de conferir, rode de novo '
              'com --aplicar.')
        return
    if not args.edicao:
        raise SystemExit('ERRO: para gravar, informe a data da revisao com --edicao, '
                         'ex: --edicao 09/12/2026')

    destino.mkdir(parents=True, exist_ok=True)
    # indent=1 acompanha o formato ja versionado dos JSONs de dados, para o
    # diff de uma regeracao mostrar so o que mudou de fato.
    with open(alvo, 'w', encoding='utf-8') as f:
        json.dump(dados, f, ensure_ascii=False, indent=1)
    print('\n  gravado: %s' % alvo)

    meta = destino / 'pbev.meta.json'
    with open(meta, 'w', encoding='utf-8') as f:
        json.dump({'fonte': 'PBEV Inmetro', 'edicao': args.edicao,
                   'registros': len(dados)}, f, ensure_ascii=False, indent=1)
    print('  gravado: %s\n' % meta)


if __name__ == '__main__':
    main()
