// Guarda quanto cada impressora imprimiu (diferença do contador entre leituras), compara os setores e aponta anomalias.
const SQL = `
CREATE TABLE IF NOT EXISTS contadores (
  impressora_id INTEGER PRIMARY KEY, contador INTEGER NOT NULL, serie TEXT NOT NULL, ip TEXT NOT NULL, em INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS impressoes_dia (
  impressora_id INTEGER NOT NULL, setor_id INTEGER NOT NULL, dia TEXT NOT NULL, paginas INTEGER NOT NULL DEFAULT 0,
  estimado INTEGER NOT NULL DEFAULT 0, toner INTEGER, cilindro INTEGER, PRIMARY KEY (impressora_id, setor_id, dia)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_impressoes_dia ON impressoes_dia (dia);
CREATE TABLE IF NOT EXISTS impressoes_hora (
  impressora_id INTEGER NOT NULL, hora TEXT NOT NULL, paginas INTEGER NOT NULL DEFAULT 0, toner INTEGER, cilindro INTEGER,
  PRIMARY KEY (impressora_id, hora)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS anomalias (
  id INTEGER PRIMARY KEY, impressora_id INTEGER NOT NULL, setor_id INTEGER NOT NULL, tipo TEXT NOT NULL, dia TEXT NOT NULL,
  texto TEXT NOT NULL, em INTEGER NOT NULL, visto INTEGER NOT NULL DEFAULT 0, UNIQUE (impressora_id, tipo, dia));
`;
const H = 3600e3, D = 24 * H, DIAS_HORA = 30; // o detalhe por hora só serve às anomalias; o diário fica para sempre

// datas como texto AAAA-MM-DD, no horário do servidor
const local = ms => new Date(ms).toLocaleString('sv-SE');
const diaDe = ms => local(ms).slice(0, 10), horaDe = ms => local(ms).slice(0, 13);
const somar = (dia, n) => new Date(Date.parse(dia) + n * D).toISOString().slice(0, 10);
const entre = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / D);
const semanaDe = dia => (new Date(dia).getUTCDay() + 6) % 7; // 0 = segunda, 6 = domingo
const br = n => Math.round(n).toLocaleString('pt-BR');
const media = l => l.reduce((a, b) => a + b, 0) / l.length;
const desvio = l => { const m = media(l); return Math.sqrt(media(l.map(x => (x - m) ** 2))); };

// ---------- registro ----------
const nivel = (info, nome) => { const p = info.suprimentos.filter(s => s.nome.startsWith(nome) && s.pct != null).map(s => s.pct); return p.length ? Math.min(...p) : null; };

function registrar(db, imp, info, agora = Date.now()) {
  const toner = nivel(info, 'Toner'), cilindro = nivel(info, 'Cilindro'), dia = diaDe(agora), hora = horaDe(agora), serie = info.serie || '';
  const antes = db.prepare('SELECT * FROM contadores WHERE impressora_id = ?').get(imp.id);
  let delta = 0, dias = [dia], passou = 0;
  if (info.paginas) {
    if (antes) {
      passou = agora - antes.em;
      delta = info.paginas - antes.contador;
      const outro = serie && antes.serie ? serie !== antes.serie : imp.ip !== antes.ip; // aparelho trocado: o contador recomeça de outro ponto
      if (outro) db.prepare('DELETE FROM impressoes_hora WHERE impressora_id = ?').run(imp.id); // o toner do outro aparelho não serve de comparação
      if (outro || delta < 0 || delta > 200 + passou / 60e3 * 120) delta = 0; // nenhuma impressora faz mais que 120 por minuto
      else if (passou > 26 * H) dias = Array.from({ length: entre(diaDe(antes.em), dia) + 1 }, (_, i) => somar(diaDe(antes.em), i)); // ficou sem leitura: divide pelos dias
    }
    db.prepare('INSERT OR REPLACE INTO contadores VALUES (?, ?, ?, ?, ?)').run(imp.id, info.paginas, serie, imp.ip, agora);
    const grava = db.prepare(`INSERT INTO impressoes_dia (impressora_id, setor_id, dia, paginas, estimado, toner, cilindro) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET paginas = paginas + excluded.paginas, estimado = max(estimado, excluded.estimado), toner = coalesce(excluded.toner, toner), cilindro = coalesce(excluded.cilindro, cilindro)`);
    const parte = Math.floor(delta / dias.length), sobra = delta - parte * dias.length;
    dias.forEach((d, i) => grava.run(imp.id, imp.setor_id, d, parte + (i < sobra ? 1 : 0), dias.length > 1 ? 1 : 0, d === dia ? toner : null, d === dia ? cilindro : null));
  }
  const naHora = passou <= 1.5 * H ? delta : 0; // depois de muito tempo sem leitura não dá para saber em que hora foi
  db.prepare(`INSERT INTO impressoes_hora VALUES (?, ?, ?, ?, ?)
    ON CONFLICT DO UPDATE SET paginas = paginas + excluded.paginas, toner = coalesce(excluded.toner, toner), cilindro = coalesce(excluded.cilindro, cilindro)`).run(imp.id, hora, naHora, toner, cilindro);
  db.prepare('DELETE FROM impressoes_hora WHERE impressora_id = ? AND hora < ?').run(imp.id, diaDe(agora - DIAS_HORA * D));
  procurarAnomalias(db, imp, agora);
}

// ---------- anomalias: cada impressora é comparada com o próprio costume ----------
function procurarAnomalias(db, imp, agora) {
  const dia = diaDe(agora), hora = horaDe(agora);
  const avisar = (tipo, texto) => db.prepare(`INSERT INTO anomalias (impressora_id, setor_id, tipo, dia, texto, em) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (impressora_id, tipo, dia) DO UPDATE SET texto = excluded.texto`).run(imp.id, imp.setor_id, tipo, dia, texto, agora);

  // 1. dia muito acima do normal; dias úteis e fins de semana têm médias separadas quando já há dados
  const porDia = db.prepare('SELECT dia, SUM(paginas) AS n, MAX(estimado) AS e, MIN(toner) AS toner, MIN(cilindro) AS cilindro FROM impressoes_dia WHERE impressora_id = ? AND dia >= ? GROUP BY dia ORDER BY dia').all(imp.id, somar(dia, -56));
  const deHoje = porDia.find(x => x.dia === dia), passado = porDia.filter(x => x.dia < dia && !x.e), fds = d => semanaDe(d) > 4;
  if (deHoje && !deHoje.e && passado.length >= 7) {
    const iguais = passado.filter(x => fds(x.dia) === fds(dia)), usa = iguais.length >= 4 ? iguais : passado, l = usa.map(x => x.n), m = media(l);
    if (deHoje.n > Math.max(2 * m, m + 3 * desvio(l), m + 100))
      avisar('dia', `${br(deHoje.n)} páginas no dia. O normal em ${usa === passado ? 'um dia' : fds(dia) ? 'fim de semana' : 'dia útil'} é ${br(m)}.`);
  }
  // 2. muitas páginas em uma hora
  const horas = db.prepare('SELECT hora, paginas, toner, cilindro FROM impressoes_hora WHERE impressora_id = ? ORDER BY hora').all(imp.id);
  const nesta = horas.find(x => x.hora === hora)?.paginas || 0, ativas = horas.filter(x => x.hora < hora && x.paginas > 0).map(x => x.paginas), sabe = ativas.length >= 20;
  if (nesta > (sabe ? Math.max(150, 4 * media(ativas), media(ativas) + 3 * desvio(ativas)) : 300)) {
    const h = Number(hora.slice(11));
    avisar('hora', `${br(nesta)} páginas entre ${h}h e ${h + 1}h.${sabe ? ` O normal é ${br(media(ativas))} por hora de uso.` : ''}`);
  }
  // 3. toner ou cilindro caindo rápido demais em 24 horas
  const ultimas = horas.filter(x => x.hora >= horaDe(agora - D));
  for (const [campo, nome] of [['toner', 'Toner'], ['cilindro', 'Cilindro']]) {
    let topo = null, atual = null, pags = 0;
    for (const x of ultimas) {
      if (topo != null) pags += x.paginas;
      if (x[campo] == null) continue;
      if (topo == null || x[campo] > atual + 5) { topo = x[campo]; pags = 0; } // subiu: foi trocado, recomeça a conta
      atual = x[campo];
    }
    const queda = topo - atual, n = passado.map(x => x[campo]).filter(x => x != null);
    const quedas = n.slice(1).map((v, i) => Math.max(0, n[i] - v)), normal = quedas.length >= 6 ? media(quedas) : 0;
    if (queda >= Math.max(15, 3 * normal))
      avisar(campo, `${nome} caiu de ${topo}% para ${atual}% em menos de 24 horas, com ${br(pags)} páginas.${pags < queda * 5 ? ' São poucas páginas para essa queda: confira o cartucho.' : ''}`);
  }
}

// ---------- indicadores ----------
const PERIODOS = {
  semana: { base: 4, ini: d => somar(d, -semanaDe(d)), mover: (i, n) => somar(i, 7 * n) }, // segunda a domingo
  mes: { base: 3, ini: d => d.slice(0, 8) + '01', mover: (i, n) => { const [a, m] = i.split('-').map(Number); return new Date(Date.UTC(a, m - 1 + n, 1)).toISOString().slice(0, 10); } },
};

function resumo(db, { periodo = 'semana', dia, setor = null, hoje = diaDe(Date.now()) } = {}) {
  const P = PERIODOS[periodo], ini = P.ini(dia && dia <= hoje ? dia : hoje), prox = P.mover(ini, 1), tam = entre(ini, prox);
  const aberto = prox > hoje, completos = aberto ? entre(ini, hoje) : tam; // hoje ainda não terminou, então fica fora da comparação
  const linhas = db.prepare('SELECT impressora_id AS i, setor_id AS s, dia, paginas AS n, estimado AS e FROM impressoes_dia WHERE dia >= ? AND dia < ?').all(P.mover(ini, -7), prox);
  const inicio = new Map(db.prepare('SELECT impressora_id AS i, setor_id AS s, MIN(dia) AS d FROM impressoes_dia GROUP BY 1, 2').all().map(x => [x.i + '|' + x.s, x.d]));
  const pares = new Map();
  for (const l of linhas) { const k = l.i + '|' + l.s; if (!pares.has(k)) pares.set(k, { i: l.i, s: l.s, dias: new Map() }); pares.get(k).dias.set(l.dia, l.n); }
  const somaDias = (p, de, n) => { let t = 0, tem = 0; for (let j = 0; j < n; j++) { const v = p.dias.get(somar(de, j)); if (v != null) { t += v; tem++; } } return { t, tem }; };

  const nomes = new Map(db.prepare('SELECT id, nome FROM impressoras').all().map(x => [x.id, x.nome]));
  const pcs = new Map(db.prepare('SELECT i.setor_id AS s, COUNT(DISTINCT l.maquina_id) AS n FROM impressoras i JOIN maquina_impressoras l ON l.impressora_id = i.id GROUP BY 1').all().map(x => [x.s, x.n]));
  const setores = db.prepare('SELECT id, nome FROM setores').all().map(s => {
    const seus = [...pares.values()].filter(p => p.s === s.id), r = { id: s.id, nome: s.nome, paginas: 0, comparado: 0, media: 0, impressoras: [] };
    for (const p of seus) {
      const { t, tem } = somaDias(p, ini, tam); r.paginas += t;
      if (tem) r.impressoras.push({ nome: nomes.get(p.i) || 'Impressora excluída', paginas: t });
      // só entra na comparação a impressora que tem leitura agora e em períodos completos anteriores;
      // assim, cadastrar mais uma impressora não parece aumento do setor
      const c = somaDias(p, ini, completos), bases = [];
      if (p.i < 0 || !completos || c.tem < completos * 0.8) continue;
      for (let b = 1; b <= P.base; b++) {
        const bi = P.mover(ini, -b), bt = entre(bi, P.mover(bi, 1)), n = aberto ? Math.min(completos, bt) : bt;
        if (inicio.get(p.i + '|' + p.s) < bi) bases.push(somaDias(p, bi, n).t / n);
      }
      if (bases.length) { r.comparado += c.t; r.media += media(bases) * completos; r.temMedia = true; }
    }
    r.impressoras.sort((a, b) => b.paginas - a.paginas);
    r.pcs = pcs.get(s.id) || 0; r.porPc = r.pcs ? r.paginas / r.pcs : null;
    r.porDia = r.paginas / (aberto ? completos + 1 : tam);
    r.media = r.temMedia ? Math.round(r.media) : null;
    r.variacao = r.media ? Math.round((r.comparado / r.media - 1) * 100) : null;
    r.fora = r.variacao >= 50 && r.comparado - r.media >= 100;
    return { ...r, tem: seus.length > 0 };
  }).filter(r => r.tem).sort((a, b) => b.paginas - a.paginas);

  const visiveis = [...pares.values()].filter(p => !setor || p.s === setor);
  const noDia = d => visiveis.reduce((t, p) => t + (p.dias.get(d) || 0), 0), primeiro = visiveis.reduce((m, p) => { const d = inicio.get(p.i + '|' + p.s); return !m || d < m ? d : m; }, null);
  const dias = Array.from({ length: tam }, (_, j) => somar(ini, j)).map(d => ({ dia: d, paginas: d > hoje || !primeiro || d < primeiro ? null : noDia(d) }));
  const historico = Array.from({ length: 8 }, (_, j) => P.mover(ini, j - 7)).map(i => {
    const f = P.mover(i, 1); return { ini: i, fim: somar(f, -1), parcial: f > hoje || (primeiro > i && primeiro < f), paginas: !primeiro || f <= primeiro ? null : visiveis.reduce((t, p) => t + somaDias(p, i, entre(i, f)).t, 0) };
  });
  return { periodo, ini, fim: somar(prox, -1), aberto, completos, anterior: P.mover(ini, -1), proximo: aberto ? null : prox, setores, dias, historico,
    estimado: linhas.some(l => l.e && l.dia >= ini && (!setor || l.s === setor)), hoje: noDia(hoje), total: dias.reduce((t, d) => t + (d.paginas || 0), 0) };
}

// ---------- exclusões ----------
// O que a impressora imprimiu continua no total do setor, sob um número negativo (o SQLite reaproveita os positivos).
function excluirImpressora(db, id) {
  const novo = Math.min(0, db.prepare('SELECT MIN(impressora_id) AS m FROM impressoes_dia').get().m ?? 0) - 1;
  db.prepare('UPDATE impressoes_dia SET impressora_id = ? WHERE impressora_id = ?').run(novo, id);
  for (const t of ['contadores', 'impressoes_hora', 'anomalias']) db.prepare(`DELETE FROM ${t} WHERE impressora_id = ?`).run(id);
}
const excluirSetor = (db, id) => { for (const t of ['impressoes_dia', 'anomalias']) db.prepare(`DELETE FROM ${t} WHERE setor_id = ?`).run(id); };

module.exports = { SQL, PERIODOS, registrar, resumo, excluirImpressora, excluirSetor, diaDe, somar };
