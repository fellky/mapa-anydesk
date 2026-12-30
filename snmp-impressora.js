// Lê toner, cilindro, papel e avisos de uma impressora de rede por SNMP (somente leitura).
// Usa a tabela padrão de impressoras (Printer-MIB) e, nas Brother, o campo próprio que traz a porcentagem do toner.
const net = require('net');
const snmp = require('net-snmp');

const TABELAS = {
  estado: '1.3.6.1.2.1.25.3.5.1',          // .1 situação, .2 bits de erro
  paginas: '1.3.6.1.2.1.43.10.2.1.4',
  suprimentos: '1.3.6.1.2.1.43.11.1.1',
  bandejas: '1.3.6.1.2.1.43.8.2.1',
  visor: '1.3.6.1.2.1.43.16.5.1.2',
  serie: '1.3.6.1.2.1.43.5.1.1.17',
  brother: '1.3.6.1.4.1.2435.2.3.9.4.2.1.5.5.8',
  historico: '1.3.6.1.4.1.2435.2.3.9.4.2.1.5.5.51.2.1.2',
};

// bits do hrPrinterDetectedErrorState, na ordem definida pelo padrão
const ERROS = { 0: ['atencao', 'Papel acabando'], 1: ['grave', 'Sem papel'], 2: ['atencao', 'Pouco toner'], 3: ['grave', 'Trocar toner'], 4: ['grave', 'Tampa aberta'],
  5: ['grave', 'Papel preso'], 7: ['grave', 'Precisa de manutenção'], 8: ['grave', 'Bandeja ausente'], 10: ['grave', 'Falta toner ou cilindro'], 12: ['atencao', 'Saída de papel cheia'], 13: ['grave', 'Bandeja vazia'] };
const SITUACAO = { 3: 'Pronta', 4: 'Imprimindo', 5: 'Aquecendo' };
const TIPO = { 3: 'Toner', 21: 'Toner', 4: 'Coletor de toner', 5: 'Tinta', 6: 'Tinta', 9: 'Cilindro', 10: 'Revelador', 15: 'Fusor', 20: 'Transferência' };
const COR = [[/black|preto/i, 'preto'], [/cyan|ciano/i, 'ciano'], [/magenta/i, 'magenta'], [/yellow|amarelo/i, 'amarelo']];

const texto = v => (Buffer.isBuffer(v) ? v.toString('latin1') : String(v ?? '')).replace(/Æ/g, 'ó').replace(/Ä/g, 'á').replace(/Õ/g, 'í') // as Brother usam estes códigos para as letras acentuadas
  .replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').replace(/\s+/g, ' ').trim();

// blocos de 7 bytes: código, 01, 04 e um número de 4 bytes
function camposBrother(b) {
  const c = {};
  if (Buffer.isBuffer(b)) for (let i = 0; i + 7 <= b.length && b[i] !== 0xff; i += 7) c[b[i]] = b.readUInt32BE(i + 3);
  return c;
}

// t: { tabela: { 'coluna.índice': valor } }
function interpretar(t) {
  const col = (tab, c) => Object.entries(t[tab] || {}).filter(([k]) => k.startsWith(c + '.')).map(([k, v]) => [k.slice(c.length + 1), v]);
  const bro = camposBrother(t.brother?.['0']), pctBrother = cod => bro[cod] <= 10000 ? Math.round(bro[cod] / 100) : null;

  let suprimentos = col('suprimentos', '5').map(([i, tipo]) => {
    const s = t.suprimentos, desc = texto(s['6.' + i]), max = Number(s['8.' + i]), nivel = Number(s['9.' + i]);
    let pct = max > 0 && nivel >= 0 ? Math.min(100, Math.round(nivel / max * 100)) : null;
    const nome = TIPO[tipo] || desc || 'Suprimento';
    if (nome === 'Toner' && pct == null) pct = pctBrother(0x6f);
    if (nome === 'Cilindro') pct = pctBrother(0x41) ?? pct;
    return { nome, cor: COR.find(([r]) => r.test(desc))?.[1] || '', pct, ok: pct == null && nivel === -3 }; // -3: ainda há, sem dizer quanto
  });
  const repetido = n => suprimentos.filter(s => s.nome === n).length > 1;
  suprimentos = suprimentos.map(({ cor, ...s }) => ({ ...s, nome: repetido(s.nome) && cor ? `${s.nome} ${cor}` : s.nome }));

  const niveis = col('bandejas', '10').map(([, v]) => Number(v)), conhecidos = niveis.filter(n => n >= 0 || n === -3);
  const vazia = conhecidos.length > 0 && conhecidos.every(n => n === 0);
  const avisos = [], avisar = (nivel, txt) => { if (!avisos.some(a => a.texto === txt)) avisos.push({ nivel, texto: txt }); };
  const bits = col('estado', '2')[0]?.[1];
  if (Buffer.isBuffer(bits)) for (const [n, [nivel, txt]] of Object.entries(ERROS)) if (bits[n >> 3] & (0x80 >> (n & 7))) avisar(nivel, txt);
  if (vazia) avisar('grave', 'Sem papel');
  for (const s of suprimentos) if (s.pct != null && s.pct <= 10) avisar(s.pct <= 2 ? 'grave' : 'atencao', s.pct <= 2 ? `Trocar ${s.nome.toLowerCase()}` : `${s.nome} acabando`);

  const semPapel = avisos.some(a => a.texto === 'Sem papel');
  return {
    situacao: SITUACAO[col('estado', '1')[0]?.[1]] || '',
    visor: Object.values(t.visor || {}).map(texto).filter(Boolean).join(' · '),
    papel: semPapel ? 'vazio' : conhecidos.length ? 'ok' : '',
    serie: texto(Object.values(t.serie || {})[0]),
    paginas: Number(Object.values(t.paginas || {})[0]) || null,
    suprimentos, avisos,
    historico: Object.values(t.historico || {}).map(texto).filter(Boolean).slice(0, 5),
  };
}

// Devolve null se a impressora não responder a SNMP.
async function lerImpressora(ip, opcoes = {}) {
  const s = snmp.createSession(ip, 'public', { version: snmp.Version1, timeout: 2000, retries: 1, transport: net.isIPv6(ip) ? 'udp6' : 'udp4', ...opcoes });
  s.on('error', () => {});
  const tabela = oid => new Promise((ok, falha) => {
    const r = {};
    s.subtree(oid, 10, vs => { for (const v of vs) if (!snmp.isVarbindError(v)) r[v.oid.slice(oid.length + 1)] = v.value; }, e => e ? falha(e) : ok(r));
  });
  try {
    const t = {};
    for (const [nome, oid] of Object.entries(TABELAS)) t[nome] = await tabela(oid);
    return Object.values(t).some(x => Object.keys(x).length) ? interpretar(t) : null;
  } catch { return null; } finally { try { s.close(); } catch {} }
}

module.exports = { lerImpressora, interpretar };
