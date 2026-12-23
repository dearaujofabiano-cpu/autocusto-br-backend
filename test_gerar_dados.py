#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Testes do extrator do PBEV. Rodar com:  python -m unittest test_gerar_dados

Cada caso abaixo e uma linha real da tabela de 9 de dezembro de 2026 que o
extrator perdia ou lia errado. Nao dependem do PDF nem do pdfplumber.
"""

import unittest

import gerar_dados as g

IDX = g.LAYOUTS[33]


def linha(**campos):
    """Linha de 33 colunas, com '\\' (celula vazia do PDF) no que nao for dado."""
    r = ['\\'] * 33
    for indice, valor in campos.items():
        r[int(indice[1:])] = valor
    return r


class Partes(unittest.TestCase):
    def test_nome_quebrado_em_duas_linhas_de_um_unico_veiculo_vira_um_nome(self):
        # VW Taos: a versao nao cabe na celula e o PDF quebra a linha. Antes a
        # linha inteira era descartada e o Taos sumia do app.
        self.assertEqual(g._partes('HIGHLINE 250TSI\nAUTOMÁTICO', 1),
                         ['HIGHLINE 250TSI AUTOMÁTICO'])

    def test_dois_veiculos_empilhados_continuam_separados(self):
        self.assertEqual(g._partes('GS EV\nGL EV', 2), ['GS EV', 'GL EV'])

    def test_contagem_que_nao_bate_com_varios_veiculos_segue_recusada(self):
        self.assertIs(g._partes('A\nB\nC', 2), False)


class Expandir(unittest.TestCase):
    def test_marca_escrita_em_duas_linhas_e_um_veiculo_so(self):
        # 'CAOA' + 'CHANGAN' na celula da marca fazia o extrator contar dois
        # veiculos e descartar a linha por nao bater com as outras celulas.
        r = linha(c0='Grande', c1='CAOA\nCHANGAN', c2='UNI-T', c3='INFINITY',
                  c4='1.5T', c5='Combustão', c6='A-7', c9='G',
                  c21='10,5', c22='12,3', c28='1,90')
        registros, descartadas = g._expandir([r], 33, IDX)
        self.assertEqual(descartadas, [])
        self.assertEqual(len(registros), 1)
        self.assertEqual(registros[0][1], 'CAOA CHANGAN')


class Consumo(unittest.TestCase):
    def test_zero_publicado_conta_como_ausente(self):
        # VW ID.4 e Lotus Eletre saem com 0,0 km/Le no proprio PDF. Zero de
        # consumo viraria custo infinito na conta.
        self.assertIsNone(g._consumo('0,0'))

    def test_valor_normal_e_lido(self):
        self.assertEqual(g._consumo('9,1'), 9.1)


class MontarEntrada(unittest.TestCase):
    def test_codigo_ehr_e_etanol(self):
        # Onix ALC e Saveiro CS RB: codigo novo na revisao de dezembro.
        r = linha(c0='Compacto', c1='CHEVROLET', c2='ONIX', c3='10TAT HB ALC',
                  c4='1.0T - 12V', c5='Combustão', c6='A-6', c9='EHR',
                  c18='9,1', c19='11,0', c28='1,55')
        e = g._montar_entrada(r, IDX)
        self.assertEqual(e['combustivel'], 'Etanol')
        self.assertEqual(e['consumo'], {'etanol': {'cidade': 9.1, 'estrada': 11.0,
                                                   'unidade': 'km/L'}})

    def test_eletrico_com_consumo_zero_fica_sem_consumo_mas_guarda_a_energia(self):
        r = linha(c0='Utilitário Esportivo Grande', c1='VW', c2='ID.4',
                  c3='PRO PERFORMANCE', c4='Elétrico', c5='Elétrico', c6='A',
                  c9='E', c24='0,0', c25='0,0', c28='0,57', c29='-')
        e = g._montar_entrada(r, IDX)
        self.assertEqual(e['tipo'], 'BEV')
        self.assertEqual(e['consumo'], {})
        self.assertEqual(e['energia_mj_km'], 0.57)
        self.assertNotIn('autonomia_eletrica_km', e)

    def test_eletrico_normal_guarda_consumo_energia_e_autonomia(self):
        r = linha(c0='Sub Compacto', c1='BYD', c2='DOLPHIN MINI', c3='GS EV',
                  c4='Elétrico', c5='Elétrico', c6='A', c9='E',
                  c24='58,6', c25='41,9', c28='0,41', c29='280')
        e = g._montar_entrada(r, IDX)
        self.assertEqual(e['consumo']['eletrico'],
                         {'cidade': 58.6, 'estrada': 41.9, 'unidade': 'km/Le'})
        self.assertEqual(e['energia_mj_km'], 0.41)
        self.assertEqual(e['autonomia_eletrica_km'], 280)

    def test_cambio_e_gravado_sem_os_espacos_do_pdf(self):
        # O PDF escreve o mesmo cambio como 'A-8' e 'A - 8'. Creta, HB20, i20 e
        # Ranger tem versoes de mesmo nome que so se distinguem pelo cambio.
        r = linha(c1='VW', c2='TAOS', c3='HIGHLINE', c4='1.4 - 16V',
                  c5='Combustão', c6='A - 8', c9='F', c18='7,7', c19='9,3',
                  c21='11,1', c22='13,3')
        self.assertEqual(g._montar_entrada(r, IDX)['transmissao'], 'A-8')

    def test_cambio_nao_informado_fica_de_fora(self):
        for vazio in ('--', 'N.A.', '\\', None):
            r = linha(c1='BYD', c2='X', c3='Y', c4='Elétrico', c5='Elétrico',
                      c6=vazio, c9='E', c24='50,0', c25='40,0')
            self.assertNotIn('transmissao', g._montar_entrada(r, IDX), vazio)

    def test_tipo_ilegivel_devolve_none(self):
        r = linha(c1='VW', c2='X', c5='CCoommbbuusstt', c9='F')
        self.assertIsNone(g._montar_entrada(r, IDX))


class CoerenciaEletricos(unittest.TestCase):
    """km/Le e MJ/km sao a mesma medida vista de dois lados. Se o produto
    deles foge da faixa, as colunas estao trocadas."""

    def _bev(self, cidade, estrada, mj):
        return {'tipo': 'BEV', 'marca': 'X', 'modelo': 'Y', 'versao': 'Z',
                'consumo': {'eletrico': {'cidade': cidade, 'estrada': estrada,
                                         'unidade': 'km/Le'}},
                'energia_mj_km': mj}

    def test_eletrico_coerente_nao_e_apontado(self):
        self.assertEqual(g._eletricos_incoerentes([self._bev(58.6, 41.9, 0.41)]), [])

    def test_coluna_trocada_e_apontada(self):
        # Autonomia (280) lida no lugar do consumo de cidade.
        ruim = self._bev(280, 41.9, 0.41)
        self.assertEqual(g._eletricos_incoerentes([ruim]), [ruim])


if __name__ == '__main__':
    unittest.main()
