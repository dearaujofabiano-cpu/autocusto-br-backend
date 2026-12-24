/**
 * Quais endereços podem chamar a API pelo navegador (CORS).
 *
 * ALLOWED_ORIGIN aceita um endereço, vários separados por vírgula, ou "*".
 * Sem valor, libera tudo, que é o caso do desenvolvimento local.
 */

function lerOrigens(texto) {
  const lista = String(texto || '')
    .split(',')
    .map(item => item.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return lista.length ? lista : ['*'];
}

function origemPermitida(origem, lista) {
  if (!origem) return true;
  return lista.includes('*') || lista.includes(origem);
}

module.exports = { lerOrigens, origemPermitida };
