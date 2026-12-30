const express = require('express');
const { DatabaseSync } = require('node:sqlite');
const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { lerImpressora } = require('./snmp-impressora');
const ind = require('./indicadores');

const PORT = Number(process.argv[2] || process.env.PORT) || 3030;
const DATA = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, 'data');
fs.mkdirSync(DATA, { recursive: true });

// ---------- log (rodando como tarefa do Windows não há console para olhar) ----------
const LOG = path.join(DATA, 'servidor.log');
try { if (fs.statSync(LOG).size > 2e6) fs.renameSync(LOG, LOG + '.antigo'); } catch {}
const log = (...a) => {
  const linha = `${new Date().toLocaleString('sv-SE')} ${a.map(x => x instanceof Error ? x.stack : String(x)).join(' ')}`;
  console.log(linha);
  try { fs.appendFileSync(LOG, linha + '\n'); } catch {}
};
for (const ev of ['uncaughtException', 'unhandledRejection']) process.on(ev, e => { log('ERRO FATAL', e); process.exit(1); });

// ---------- config (usuário, senha, pasta de backup) ----------
const CFG = path.join(DATA, 'config.json');
let cfg = {};
// Arquivo ilegível interrompe a inicialização: seguir em frente apagaria o acesso já configurado.
if (fs.existsSync(CFG)) cfg = JSON.parse(fs.readFileSync(CFG, 'utf8'));
const saveCfg = () => { fs.writeFileSync(CFG + '.tmp', JSON.stringify(cfg, null, 2)); fs.renameSync(CFG + '.tmp', CFG); };

// Primeiro acesso exige um código que só quem está no servidor consegue ler.
const ARQ_CODIGO = path.join(DATA, 'codigo-primeiro-acesso.txt');
let codigoSetup = null;
if (!cfg.hash) {
  codigoSetup = crypto.randomBytes(5).toString('hex').toUpperCase();
  fs.writeFileSync(ARQ_CODIGO, codigoSetup);
} else fs.rmSync(ARQ_CODIGO, { force: true });

// ---------- banco ----------
const BANCO = path.join(DATA, 'mapa.db');
let db;
function abrirBanco() {
  db = new DatabaseSync(BANCO);
  db.exec('PRAGMA foreign_keys = ON');
  const semLigacoes = !db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'maquina_impressoras'").get();
  db.exec(`BEGIN;
CREATE TABLE IF NOT EXISTS setores (
  id INTEGER PRIMARY KEY, nome TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS impressoras (
  id INTEGER PRIMARY KEY,
  setor_id INTEGER NOT NULL REFERENCES setores(id) ON DELETE RESTRICT,
  nome TEXT NOT NULL,
  modelo TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  usb INTEGER NOT NULL DEFAULT 0,
  referencia TEXT NOT NULL DEFAULT '',
  obs TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS maquinas (
  id INTEGER PRIMARY KEY,
  setor_id INTEGER NOT NULL REFERENCES setores(id) ON DELETE RESTRICT,
  nome TEXT NOT NULL,
  referencia TEXT NOT NULL DEFAULT '',
  anydesk_id TEXT NOT NULL DEFAULT '',
  hostname TEXT NOT NULL DEFAULT '',
  obs TEXT NOT NULL DEFAULT '',
  atualizado_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS maquina_impressoras (
  maquina_id INTEGER NOT NULL REFERENCES maquinas(id) ON DELETE CASCADE,
  impressora_id INTEGER NOT NULL REFERENCES impressoras(id) ON DELETE CASCADE,
  PRIMARY KEY (maquina_id, impressora_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sessoes (hash TEXT PRIMARY KEY, expira INTEGER NOT NULL);
${ind.SQL}`);
  // bancos criados antes: 'posicao' virou 'referencia' (colunas antigas sem uso ficam no arquivo, sem problema)
  try { db.exec('ALTER TABLE maquinas RENAME COLUMN posicao TO referencia'); } catch {}
  if (!db.prepare("SELECT 1 FROM pragma_table_info('impressoras') WHERE name = 'usb'").get()) db.exec('ALTER TABLE impressoras ADD COLUMN usb INTEGER NOT NULL DEFAULT 0');
  // antes cada máquina tinha uma só impressora, em maquinas.impressora_id
  if (semLigacoes && db.prepare("SELECT 1 FROM pragma_table_info('maquinas') WHERE name = 'impressora_id'").get())
    db.exec('INSERT INTO maquina_impressoras SELECT id, impressora_id FROM maquinas WHERE impressora_id IS NOT NULL');
  db.exec('COMMIT'); // tudo ou nada: uma falha no meio não perde as ligações antigas
}
abrirBanco();

// ---------- sessão (guardada no banco, então "Sair" e a troca de senha encerram de verdade) ----------
const DURACAO = 12 * 3600e3;
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');
const hashToken = t => crypto.createHash('sha256').update(t).digest('hex');
const getCookie = req => (req.headers.cookie || '').split('; ').find(c => c.startsWith('mapa_sid='))?.slice(9);
const cookie = (valor, idade) => `mapa_sid=${valor}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${idade}`;
const logado = req => {
  const t = getCookie(req);
  return !!t && !!db.prepare('SELECT 1 FROM sessoes WHERE hash = ? AND expira > ?').get(hashToken(t), Date.now());
};
const setSession = res => {
  const t = crypto.randomBytes(32).toString('hex');
  db.prepare('DELETE FROM sessoes WHERE expira <= ?').run(Date.now());
  db.prepare('INSERT INTO sessoes (hash, expira) VALUES (?, ?)').run(hashToken(t), Date.now() + DURACAO);
  res.setHeader('Set-Cookie', cookie(t, DURACAO / 1000));
};
const auth = (req, res, next) => logado(req) ? next() : res.status(401).json({ erro: 'Sessão expirada. Entre novamente.' });
const senhaConfere = senha => crypto.timingSafeEqual(Buffer.from(hashPw(String(senha || ''), cfg.salt)), Buffer.from(cfg.hash));
const definirSenha = senha => { cfg.salt = crypto.randomBytes(16).toString('hex'); cfg.hash = hashPw(senha, cfg.salt); saveCfg(); };
const senhaValida = s => typeof s === 'string' && s.length >= 6;

// 5 erros em 10 minutos bloqueiam novas tentativas daquele computador
const fails = new Map();
const bloqueado = req => {
  const f = fails.get(req.ip);
  if (f && Date.now() - f.t > 600e3) { fails.delete(req.ip); return false; }
  return !!f && f.n >= 5;
};
const falhou = req => { const f = fails.get(req.ip) || { n: 0, t: Date.now() }; f.n++; fails.set(req.ip, f); };
const MUITAS = { erro: 'Muitas tentativas. Aguarde 10 minutos.' };

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' });
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
  next();
});
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.get('/vendor/alpine.js', (_, res) => res.sendFile(path.join(__dirname, 'node_modules/alpinejs/dist/cdn.min.js')));

app.get('/api/estado', (req, res) => res.json({ configurado: !!cfg.hash, autenticado: logado(req) }));

app.post('/api/setup', (req, res) => {
  if (cfg.hash) return res.status(403).json({ erro: 'Acesso já configurado.' });
  if (bloqueado(req)) return res.status(429).json(MUITAS);
  const { usuario, senha, codigo } = req.body;
  if (String(codigo || '').trim().toUpperCase() !== codigoSetup) {
    falhou(req); return res.status(403).json({ erro: 'Código incorreto. Ele está no servidor, em data\\codigo-primeiro-acesso.txt.' });
  }
  if (typeof usuario !== 'string' || !usuario.trim() || !senhaValida(senha)) return res.status(400).json({ erro: 'Informe usuário e uma senha com 6 caracteres ou mais.' });
  cfg.user = usuario.trim(); definirSenha(senha);
  codigoSetup = null; fs.rmSync(ARQ_CODIGO, { force: true });
  setSession(res); res.json({ ok: true });
});

app.post('/api/login', (req, res) => {
  if (bloqueado(req)) return res.status(429).json(MUITAS);
  const { usuario, senha } = req.body;
  if (!cfg.hash || usuario !== cfg.user || !senhaConfere(senha)) { falhou(req); return res.status(401).json({ erro: 'Usuário ou senha incorretos.' }); }
  fails.delete(req.ip); setSession(res); res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  const t = getCookie(req);
  if (t) db.prepare('DELETE FROM sessoes WHERE hash = ?').run(hashToken(t));
  res.setHeader('Set-Cookie', cookie('', 0)); res.json({ ok: true });
});

app.put('/api/senha', auth, (req, res) => {
  if (bloqueado(req)) return res.status(429).json(MUITAS);
  if (!senhaConfere(req.body.atual)) { falhou(req); return res.status(400).json({ erro: 'A senha atual está incorreta.' }); }
  if (!senhaValida(req.body.nova)) return res.status(400).json({ erro: 'A nova senha precisa ter 6 caracteres ou mais.' });
  fails.delete(req.ip); definirSenha(req.body.nova);
  db.exec('DELETE FROM sessoes'); setSession(res); res.json({ ok: true });
});

// ---------- setores ----------
const norm = s => String(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
app.get('/api/setores', auth, (_, res) => res.json(db.prepare(
  `SELECT s.*, (SELECT COUNT(*) FROM maquinas m WHERE m.setor_id = s.id) AS total FROM setores s ORDER BY s.nome COLLATE NOCASE`).all()));

const lerSetor = (req, id = 0) => {
  const nome = String(req.body.nome || '').trim();
  if (!nome) return { status: 400, erro: 'Informe o nome do setor.' };
  const igual = db.prepare('SELECT id, nome FROM setores').all().find(s => s.id !== id && norm(s.nome) === norm(nome));
  return igual ? { status: 409, erro: `Já existe o setor "${igual.nome}".` } : { nome };
};
const naoAchou = res => res.status(404).json({ erro: 'Este item não existe mais. Atualize a página.' });
app.post('/api/setores', auth, (req, res) => {
  const s = lerSetor(req); if (s.erro) return res.status(s.status).json({ erro: s.erro });
  res.json({ id: db.prepare('INSERT INTO setores (nome) VALUES (?)').run(s.nome).lastInsertRowid });
});
app.put('/api/setores/:id', auth, (req, res) => {
  const s = lerSetor(req, Number(req.params.id)); if (s.erro) return res.status(s.status).json({ erro: s.erro });
  if (!db.prepare('UPDATE setores SET nome = ? WHERE id = ?').run(s.nome, req.params.id).changes) return naoAchou(res);
  res.json({ ok: true });
});
app.delete('/api/setores/:id', auth, (req, res) => {
  const { n } = db.prepare('SELECT (SELECT COUNT(*) FROM maquinas WHERE setor_id = @id) + (SELECT COUNT(*) FROM impressoras WHERE setor_id = @id) AS n').get({ id: req.params.id });
  if (n) return res.status(409).json({ erro: 'Este setor ainda tem máquinas ou impressoras. Mova ou exclua esses itens primeiro.' });
  transacao(() => { db.prepare('DELETE FROM setores WHERE id = ?').run(req.params.id); ind.excluirSetor(db, Number(req.params.id)); }); res.json({ ok: true });
});

// ---------- máquinas e impressoras ----------
const existe = (tabela, id) => !!db.prepare(`SELECT 1 FROM ${tabela} WHERE id = ?`).get(id);
// Só valida IP e ID quando mudam, para cadastros antigos continuarem editáveis.
const validaComum = (d, antes) => !existe('setores', d.setor_id) ? 'Escolha o setor.' :
  d.ip && d.ip !== antes?.ip && !net.isIP(d.ip) ? 'IP inválido. Exemplo: 192.168.0.10.' : null;

const TIPOS = {
  maquinas: {
    campos: ['setor_id', 'nome', 'referencia', 'anydesk_id', 'hostname', 'obs'],
    ligacao: { campo: 'impressoras', eu: 'maquina_id', outro: 'impressora_id', erro: 'Uma das impressoras escolhidas não existe mais.' },
    lista: `SELECT m.id, m.setor_id, m.nome, m.referencia, m.anydesk_id, m.hostname, m.obs, s.nome AS setor_nome,
      (SELECT json_group_array(i.id) FROM maquina_impressoras l JOIN impressoras i ON i.id = l.impressora_id WHERE l.maquina_id = m.id) AS impressoras,
      (SELECT group_concat(nome, ', ') FROM (SELECT i.nome FROM maquina_impressoras l JOIN impressoras i ON i.id = l.impressora_id WHERE l.maquina_id = m.id ORDER BY i.nome COLLATE NOCASE)) AS impressora_nome
      FROM maquinas m JOIN setores s ON s.id = m.setor_id`,
    extra: ', atualizado_em=CURRENT_TIMESTAMP',
    limpar: d => { d.anydesk_id = d.anydesk_id.replace(/[\s.-]/g, ''); },
    valida(d, antes) {
      if (!d.nome) return 'Informe o nome do PC (ex.: PC1).';
      if (d.anydesk_id && d.anydesk_id !== antes?.anydesk_id) {
        if (!/^\d{9,10}$/.test(d.anydesk_id)) return 'O ID do AnyDesk deve ter 9 ou 10 números.';
        const dup = db.prepare('SELECT m.nome, s.nome AS setor FROM maquinas m JOIN setores s ON s.id = m.setor_id WHERE m.anydesk_id = ? AND m.id <> ?').get(d.anydesk_id, antes?.id ?? 0);
        if (dup) return `Este ID do AnyDesk já está cadastrado em ${dup.nome} (${dup.setor}).`;
      }
      return null;
    },
    // impressora USB fica em um PC só
    validaLigacao(d, ids, antes) {
      const l = db.prepare(`SELECT i.nome, m.nome AS pc, s.nome AS setor FROM impressoras i JOIN maquina_impressoras l ON l.impressora_id = i.id
        JOIN maquinas m ON m.id = l.maquina_id JOIN setores s ON s.id = m.setor_id WHERE i.id = ? AND i.usb AND m.id <> ?`);
      for (const id of ids || []) { const x = l.get(id, antes?.id ?? 0); if (x) return `A impressora ${x.nome} é USB e já está ligada ao ${x.pc} (${x.setor}).`; }
      return null;
    },
    csv: [['Setor', 'setor_nome'], ['PC', 'nome'], ['ID AnyDesk', 'anydesk_id'], ['Hostname', 'hostname'], ['Referência', 'referencia'], ['Impressoras', 'impressora_nome'], ['Observações', 'obs']],
  },
  impressoras: {
    campos: ['setor_id', 'nome', 'modelo', 'ip', 'usb', 'referencia', 'obs'],
    ligacao: { campo: 'maquinas', eu: 'impressora_id', outro: 'maquina_id', erro: 'Um dos PCs escolhidos não existe mais.' },
    lista: `SELECT i.*, s.nome AS setor_nome, iif(i.usb, 'USB', 'Rede') AS conexao FROM impressoras i JOIN setores s ON s.id = i.setor_id`,
    extra: '',
    limpar: d => { d.usb = d.usb === '1' || d.usb === 'true' ? 1 : 0; if (d.usb) d.ip = ''; },
    valida: d => d.nome ? null : 'Informe o nome da impressora.',
    validaLigacao: (d, ids, antes) => d.usb && (ids ? ids.length : antes ? db.prepare('SELECT COUNT(*) AS n FROM maquina_impressoras WHERE impressora_id = ?').get(antes.id).n : 0) > 1
      ? 'Uma impressora USB fica ligada a um PC só.' : null,
    depois: d => { if (net.isIP(d.ip)) verificar(d.ip).catch(e => log(e)); }, // IP novo não espera a próxima rodada
    aoExcluir: id => ind.excluirImpressora(db, id),
    csv: [['Setor', 'setor_nome'], ['Impressora', 'nome'], ['Modelo', 'modelo'], ['Conexão', 'conexao'], ['IP', 'ip'], ['Referência', 'referencia'], ['Observações', 'obs']],
  },
};

// Excel em português separa por ';'. O apóstrofo impede que um texto cadastrado vire fórmula.
const celula = v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
const ordem = new Intl.Collator('pt', { numeric: true, sensitivity: 'base' });

const transacao = f => { db.exec('BEGIN'); try { const r = f(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };

for (const [tipo, T] of Object.entries(TIPOS)) {
  const L = T.ligacao;
  const ler = (req, antes) => {
    const d = Object.fromEntries(T.campos.map(k => [k, String(req.body[k] ?? '').trim()]));
    d.setor_id = Number(d.setor_id) || 0; T.limpar(d);
    // sem a lista na requisição, as ligações atuais ficam como estão
    const ids = Array.isArray(req.body[L.campo]) ? [...new Set(req.body[L.campo].map(Number))] : null;
    return { d, ids, erro: validaComum(d, antes) || T.valida(d, antes) || (ids?.some(id => !Number.isInteger(id) || !existe(L.campo, id)) ? L.erro : null) || T.validaLigacao(d, ids, antes) };
  };
  const ligar = (id, ids) => {
    if (!ids) return;
    db.prepare(`DELETE FROM maquina_impressoras WHERE ${L.eu} = ?`).run(id);
    const ins = db.prepare(`INSERT INTO maquina_impressoras (${L.eu}, ${L.outro}) VALUES (?, ?)`);
    for (const o of ids) ins.run(id, o);
  };
  app.get(`/api/${tipo}`, auth, (_, res) => res.json(db.prepare(T.lista).all().map(x => x.impressoras ? { ...x, impressoras: JSON.parse(x.impressoras) } : x)));
  app.post(`/api/${tipo}`, auth, (req, res) => {
    const { d, ids, erro } = ler(req); if (erro) return res.status(400).json({ erro });
    const novoId = transacao(() => {
      const id = db.prepare(`INSERT INTO ${tipo} (${T.campos}) VALUES (${T.campos.map(k => '@' + k)})`).run(d).lastInsertRowid;
      ligar(id, ids); return id;
    });
    T.depois?.(d); res.json({ id: novoId });
  });
  app.put(`/api/${tipo}/:id`, auth, (req, res) => {
    const antes = db.prepare(`SELECT * FROM ${tipo} WHERE id = ?`).get(req.params.id); if (!antes) return naoAchou(res);
    const { d, ids, erro } = ler(req, antes); if (erro) return res.status(400).json({ erro });
    transacao(() => {
      db.prepare(`UPDATE ${tipo} SET ${T.campos.map(k => `${k}=@${k}`)}${T.extra} WHERE id=@id`).run({ ...d, id: antes.id });
      ligar(antes.id, ids);
    });
    if (d.ip !== antes.ip) T.depois?.(d);
    res.json({ ok: true });
  });
  app.delete(`/api/${tipo}/:id`, auth, (req, res) => {
    transacao(() => { if (db.prepare(`DELETE FROM ${tipo} WHERE id = ?`).run(req.params.id).changes) T.aoExcluir?.(Number(req.params.id)); }); res.json({ ok: true });
  });
  app.get(`/api/exportar/${tipo}`, auth, (_, res) => {
    const linhas = db.prepare(T.lista).all().sort((a, b) => ordem.compare(a.setor_nome, b.setor_nome) || ordem.compare(a.nome, b.nome));
    res.attachment(`${tipo}-${hoje()}.csv`).type('text/csv; charset=utf-8')
      .send('\uFEFF' + [T.csv.map(c => celula(c[0])), ...linhas.map(l => T.csv.map(c => celula(l[c[1]])))].map(l => l.join(';')).join('\r\n'));
  });
}

// ---------- monitoramento das impressoras (ping e SNMP feitos pelo servidor) ----------
// Cada impressora é verificada a cada 5 minutos, em duas metades que se alternam a cada 2,5, uma por vez.
const CICLO = 5 * 60e3;
const WIN = process.platform === 'win32';
// o ping do Windows devolve sucesso até para "host inacessível"; só a resposta de verdade traz TTL
const pingar = ip => new Promise(ok => execFile('ping', WIN ? ['-n', '1', '-w', '1000', ip] : ['-c', '1', '-W', '1', ip],
  { windowsHide: true, timeout: 5000 }, (e, saida) => ok(!e && (!WIN || net.isIPv6(ip) || /TTL=/i.test(saida)))));
const statusIps = new Map(); // ip -> { ok, em, info, infoEm }
async function verificar(ip) {
  const ok = await pingar(ip) || await pingar(ip); // tenta de novo antes de dar como sem resposta
  const info = ok ? await lerImpressora(ip) : null, em = Date.now(), antes = statusIps.get(ip);
  statusIps.set(ip, info ? { ok, em, info, infoEm: em } : { ok, em, info: antes?.info || null, infoEm: antes?.infoEm }); // sem leitura nova, mantém a última
  const imp = info && db.prepare('SELECT id, setor_id, ip FROM impressoras WHERE ip = ? ORDER BY id').get(ip);
  if (imp) try { transacao(() => ind.registrar(db, imp, info, em)); } catch (e) { log('Falha ao registrar impressões:', e); }
}
const ipsImpressoras = () => [...new Set(db.prepare("SELECT ip FROM impressoras WHERE ip <> '' ORDER BY id").all().map(x => x.ip))].filter(ip => net.isIP(ip));

let metade = 0, verificando = false;
async function monitorar(filtro) {
  if (verificando) return; // a rodada anterior ainda não terminou
  verificando = true;
  try {
    const ips = ipsImpressoras();
    for (const ip of statusIps.keys()) if (!ips.includes(ip)) statusIps.delete(ip);
    for (const ip of ips.filter(filtro)) await verificar(ip);
  } catch (e) { log('Falha ao verificar impressoras:', e); } finally { verificando = false; }
}
monitorar(() => true); // ao iniciar, verifica todas para já mostrar o estado
setInterval(() => { const m = metade; metade = 1 - metade; monitorar((_, i) => i % 2 === m); }, CICLO / 2);
app.get('/api/status', auth, (_, res) => res.json(Object.fromEntries(statusIps)));

// ---------- indicadores de impressão ----------
const pedido = q => ({ periodo: q.periodo === 'mes' ? 'mes' : 'semana', setor: Number(q.setor) || null,
  dia: /^20\d\d-\d\d-\d\d$/.test(q.dia || '') && !isNaN(Date.parse(q.dia)) ? q.dia : undefined });
app.get('/api/indicadores', auth, (req, res) => res.json(ind.resumo(db, pedido(req.query))));
app.get('/api/exportar/indicadores', auth, (req, res) => {
  const p = pedido(req.query), r = ind.resumo(db, p), num = v => v == null ? '' : String(Math.round(v * 10) / 10).replace('.', ',');
  const linhas = [['Setor', 'Início', 'Fim', 'Páginas', 'Páginas por dia', 'Páginas nos dias comparados', 'Média do setor nos mesmos dias', 'Diferença %', 'PCs', 'Páginas por PC'].map(celula),
    ...r.setores.filter(s => !p.setor || s.id === p.setor).map(s => [celula(s.nome), celula(r.ini), celula(r.fim), ...[s.paginas, s.porDia, s.media == null ? null : s.comparado, s.media, s.variacao, s.pcs, s.porPc].map(num)])];
  res.attachment(`indicadores-${p.periodo}-${r.ini}.csv`).type('text/csv; charset=utf-8').send('\uFEFF' + linhas.map(l => l.join(';')).join('\r\n'));
});
app.get('/api/anomalias', auth, (_, res) => res.json(db.prepare(`SELECT a.*, i.nome AS impressora_nome, s.nome AS setor_nome FROM anomalias a
  JOIN impressoras i ON i.id = a.impressora_id JOIN setores s ON s.id = a.setor_id WHERE a.dia >= ? AND NOT a.visto ORDER BY a.em DESC`).all(ind.somar(hoje(), -30))));
app.put('/api/anomalias/:id/visto', auth, (req, res) => { db.prepare('UPDATE anomalias SET visto = 1 WHERE id = ?').run(req.params.id); res.json({ ok: true }); });

// ---------- backup ----------
const MANTER = 30;
const DIARIO = /^mapa-\d{4}-\d\d-\d\d\.db$/, SEGURANCA = /^antes-de-restaurar-[\d-]+\.db$/;
const hoje = () => new Date().toLocaleDateString('sv-SE'); // AAAA-MM-DD no horário local
const backupDir = () => cfg.backupDir || path.join(DATA, 'backups');

function conferirBanco(arquivo) {
  const b = new DatabaseSync(arquivo, { readOnly: true });
  try {
    if (b.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('arquivo corrompido');
    for (const t of ['setores', 'maquinas', 'impressoras']) b.prepare(`SELECT COUNT(*) FROM ${t}`).get();
  } finally { b.close(); }
}
// Grava ao lado, confere e só então troca: uma falha nunca destrói a cópia anterior.
function copiarBanco(destino) {
  const tmp = destino + '.tmp';
  fs.rmSync(tmp, { force: true });
  try {
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    conferirBanco(tmp);
    fs.renameSync(tmp, destino);
  } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; }
}
const limparAntigos = (dir, padrao, manter) => fs.readdirSync(dir).filter(f => padrao.test(f)).sort().slice(0, -manter).forEach(f => fs.unlinkSync(path.join(dir, f)));
function fazerBackup() {
  try {
    const dir = backupDir(); fs.mkdirSync(dir, { recursive: true });
    const arquivo = path.join(dir, `mapa-${hoje()}.db`);
    copiarBanco(arquivo);
    cfg.ultimoBackup = { em: new Date().toISOString(), dia: hoje(), arquivo }; delete cfg.erroBackup; saveCfg();
    limparAntigos(dir, DIARIO, MANTER);
  } catch (e) {
    log('Falha no backup:', e);
    cfg.erroBackup = { em: new Date().toISOString(), msg: e.message }; saveCfg(); throw e;
  }
}
const listarBackups = () => {
  try {
    return fs.readdirSync(backupDir()).filter(f => DIARIO.test(f) || SEGURANCA.test(f))
      .map(nome => ({ nome, em: fs.statSync(path.join(backupDir(), nome)).mtime.toISOString() })).sort((a, b) => b.em.localeCompare(a.em));
  } catch { return []; }
};
const backupInfo = () => ({ dir: backupDir(), padrao: !cfg.backupDir, manter: MANTER, ultimo: cfg.ultimoBackup || null, erro: cfg.erroBackup || null, copias: listarBackups() });

app.get('/api/backup', auth, (_, res) => res.json(backupInfo()));
app.put('/api/backup', auth, (req, res) => {
  const dir = String(req.body.dir || '').trim();
  if (dir && !path.isAbsolute(dir)) return res.status(400).json({ erro: 'Use o caminho completo, como D:\\backups\\anydesk.' });
  try {
    if (dir && path.resolve(dir) !== path.join(DATA, 'backups')) {
      // grava um arquivo de verdade: no Windows, accessSync não confere as permissões da pasta
      fs.mkdirSync(dir, { recursive: true });
      const teste = path.join(dir, `.teste-${process.pid}`); fs.writeFileSync(teste, ''); fs.rmSync(teste);
      cfg.backupDir = dir;
    } else delete cfg.backupDir;
    saveCfg(); res.json(backupInfo());
  } catch { res.status(400).json({ erro: 'Não foi possível usar essa pasta. Confira o caminho e a permissão de escrita.' }); }
});
app.post('/api/backup/agora', auth, (_, res) => {
  try { fazerBackup(); res.json(backupInfo()); } catch (e) { res.status(500).json({ erro: 'Falha ao gravar o backup: ' + e.message }); }
});
app.post('/api/backup/restaurar', auth, (req, res) => {
  const nome = String(req.body.arquivo || '');
  if (!listarBackups().some(b => b.nome === nome)) return res.status(404).json({ erro: 'Cópia não encontrada na pasta de backup.' });
  const dir = backupDir(), novo = BANCO + '.novo', carimbo = new Date().toLocaleString('sv-SE').replace(/\D/g, '-');
  try {
    fs.copyFileSync(path.join(dir, nome), novo); conferirBanco(novo);
    copiarBanco(path.join(dir, `antes-de-restaurar-${carimbo}.db`));
  } catch (e) {
    fs.rmSync(novo, { force: true }); log('Falha ao restaurar:', e);
    return res.status(500).json({ erro: 'Nada foi alterado. Falha ao restaurar: ' + e.message });
  }
  db.close();
  try { fs.renameSync(novo, BANCO); } finally { abrirBanco(); }
  db.exec('DELETE FROM sessoes'); setSession(res); // sessões antigas da cópia não podem voltar a valer
  limparAntigos(dir, SEGURANCA, 5);
  log('Banco restaurado de', nome); res.json(backupInfo());
});
const backupDiario = () => { if (cfg.ultimoBackup?.dia !== hoje()) try { fazerBackup(); } catch {} };
backupDiario(); setInterval(backupDiario, 3600e3);

// ---------- erros: detalhes só no log, nunca na resposta ----------
app.use('/api', (_, res) => res.status(404).json({ erro: 'Recurso não encontrado.' }));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) log(req.method, req.path, err);
  res.status(status).json({ erro: status === 500 ? 'Erro interno. Tente novamente.' : 'Requisição inválida.' });
});

app.listen(PORT, () => {
  log(`Mapa AnyDesk em http://localhost:${PORT}`);
  if (codigoSetup) console.log(`Primeiro acesso: use o código ${codigoSetup}`);
});
