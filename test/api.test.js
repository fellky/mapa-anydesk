const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

const PORTA = 3941, B = `http://127.0.0.1:${PORTA}/api/`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mapa-teste-'));
let proc, ck = '';
async function api(m, u, b, cookie = ck) {
  const r = await fetch(B + u, { method: m, headers: { 'Content-Type': 'application/json', cookie }, body: b === undefined ? undefined : typeof b === 'string' ? b : JSON.stringify(b) });
  const t = await r.text(); let d; try { d = JSON.parse(t); } catch { d = t; }
  const c = r.headers.get('set-cookie')?.split(';')[0]; if (c && r.ok) ck = c;
  return { s: r.status, d };
}
before(async () => {
  proc = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: PORTA, DATA_DIR: dir }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { await fetch(B + 'estado'); return; } catch { await new Promise(r => setTimeout(r, 100)); } }
  throw new Error('servidor não subiu');
});
after(async () => { const fim = new Promise(r => proc.once('exit', r)); proc.kill(); await fim; fs.rmSync(dir, { recursive: true, force: true }); });

test('primeiro acesso exige o código do servidor', async () => {
  const arq = path.join(dir, 'codigo-primeiro-acesso.txt'), codigo = fs.readFileSync(arq, 'utf8');
  assert.equal((await api('POST', 'setup', { usuario: 'ti', senha: 'segredo1' })).s, 403);
  assert.equal((await api('POST', 'setup', { usuario: 'ti', senha: 'segredo1', codigo })).s, 200);
  assert.equal(fs.existsSync(arq), false);
  assert.equal((await api('GET', 'setores')).s, 200);
});
test('validações e duplicados', async () => {
  const f = (await api('POST', 'setores', { nome: 'Farmácia' })).d.id;
  assert.equal((await api('POST', 'setores', { nome: ' farmacia ' })).s, 409);
  assert.equal((await api('PUT', 'setores/' + f, { nome: 'FARMÁCIA' })).s, 200);
  const pc = { setor_id: f, nome: 'PC1', anydesk_id: '123 456 789', ip: '10.0.0.5', obs: '=1+1' };
  const id = (await api('POST', 'maquinas', pc)).d.id;
  assert.match((await api('POST', 'maquinas', pc)).d.erro, /já está cadastrado em PC1/);
  assert.equal((await api('PUT', 'maquinas/' + id, { ...pc, nome: 'PC1 novo' })).s, 200);
  assert.equal((await api('POST', 'impressoras', { setor_id: f, nome: 'I', ip: '10.0.0.999' })).s, 400);
  assert.equal('ip' in (await api('GET', 'maquinas')).d[0], false);
  assert.equal((await api('POST', 'maquinas', { ...pc, anydesk_id: 'pc1@ad' })).s, 400);
  assert.equal((await api('POST', 'maquinas', { setor_id: 999, nome: 'x' })).s, 400);
  assert.equal((await api('PUT', 'maquinas/999', pc)).s, 404);
  assert.equal((await api('DELETE', 'setores/' + f)).s, 409);
});
test('erros não expõem detalhes internos', async () => {
  const r = await api('POST', 'login', '{x');
  assert.equal(r.s, 400); assert.deepEqual(r.d, { erro: 'Requisição inválida.' });
});
test('exportação CSV', async () => {
  const r = await fetch(B + 'exportar/maquinas', { headers: { cookie: ck } });
  const b = Buffer.from(await r.arrayBuffer()), t = b.toString('utf8');
  assert.deepEqual([...b.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.match(t, /"FARMÁCIA";"PC1 novo";"123456789"/); assert.match(t, /"'=1\+1"/);
  assert.equal((await fetch(B + 'exportar/maquinas')).status, 401);
});
test('backup e restauração', async () => {
  const info = (await api('POST', 'backup/agora')).d, copia = info.copias[0].nome;
  const m = (await api('GET', 'maquinas')).d[0];
  await api('DELETE', 'maquinas/' + m.id);
  assert.equal((await api('POST', 'backup/restaurar', { arquivo: '..\\mapa.db' })).s, 404);
  fs.writeFileSync(path.join(dir, 'backups', 'mapa-2020-01-01.db'), 'lixo');
  assert.equal((await api('POST', 'backup/restaurar', { arquivo: 'mapa-2020-01-01.db' })).s, 500);
  assert.equal((await api('GET', 'maquinas')).d.length, 0);
  const antiga = ck, r = await api('POST', 'backup/restaurar', { arquivo: copia });
  assert.equal(r.s, 200); assert.ok(r.d.copias.some(c => c.nome.startsWith('antes-de-restaurar-')));
  assert.equal((await api('GET', 'maquinas')).d[0].nome, 'PC1 novo');
  assert.equal((await api('GET', 'maquinas', undefined, antiga)).s, 401);
});
test('backup que falha preserva a cópia anterior', async () => {
  const bdir = path.join(dir, 'backups'), arq = fs.readdirSync(bdir).filter(f => /^mapa-.*\.db$/.test(f)).sort().at(-1);
  const antes = fs.readFileSync(path.join(bdir, arq));
  fs.mkdirSync(path.join(bdir, arq + '.tmp')); // impede a gravação
  assert.equal((await api('POST', 'backup/agora')).s, 500);
  assert.deepEqual(fs.readFileSync(path.join(bdir, arq)), antes);
  assert.ok((await api('GET', 'backup')).d.erro);
  fs.rmSync(path.join(bdir, arq + '.tmp'), { recursive: true });
});
test('várias impressoras por PC, inclusive de outro setor', async () => {
  const posto = (await api('POST', 'setores', { nome: 'Posto 1' })).d.id, uti = (await api('POST', 'setores', { nome: 'UTI' })).d.id;
  const pc = (await api('POST', 'maquinas', { setor_id: uti, nome: 'PC UTI' })).d.id;
  const a = (await api('POST', 'impressoras', { setor_id: posto, nome: 'A', maquinas: [pc] })).d.id; // ligada pela tela da impressora
  const b = (await api('POST', 'impressoras', { setor_id: uti, nome: 'B' })).d.id;
  const ver = async () => (await api('GET', 'maquinas')).d.find(m => m.id === pc);
  assert.deepEqual((await ver()).impressoras, [a]);
  await api('PUT', 'maquinas/' + pc, { setor_id: uti, nome: 'PC UTI', impressoras: [b, a, a] });
  assert.deepEqual((await ver()).impressoras.sort(), [a, b].sort()); assert.equal((await ver()).impressora_nome, 'A, B');
  await api('PUT', 'maquinas/' + pc, { setor_id: uti, nome: 'PC UTI 2' }); // sem a lista, preserva
  assert.equal((await ver()).impressoras.length, 2);
  assert.equal((await api('PUT', 'maquinas/' + pc, { setor_id: uti, nome: 'x', impressoras: [999] })).s, 400);
  assert.equal((await ver()).nome, 'PC UTI 2');
  await api('DELETE', 'impressoras/' + a); assert.deepEqual((await ver()).impressoras, [b]);
  await api('PUT', 'impressoras/' + b, { setor_id: uti, nome: 'B', maquinas: [] }); assert.deepEqual((await ver()).impressoras, []);
});
test('impressora com IP novo é verificada na hora', async () => {
  const setor_id = (await api('GET', 'setores')).d[0].id;
  await api('POST', 'impressoras', { setor_id, nome: 'Rede', ip: '127.0.0.1' });
  let st; for (let i = 0; i < 40 && !st; i++) { await new Promise(r => setTimeout(r, 100)); st = (await api('GET', 'status')).d['127.0.0.1']; }
  assert.equal(st.ok, true); assert.ok(Date.now() - st.em < 10e3);
});
test('impressora USB fica em um PC só e sem IP', async () => {
  const setor_id = (await api('GET', 'setores')).d[0].id, pc = async nome => (await api('POST', 'maquinas', { setor_id, nome })).d.id;
  const a = await pc('U1'), b = await pc('U2'), usb = { setor_id, nome: 'USB', usb: 1, ip: '10.0.0.7' };
  assert.match((await api('POST', 'impressoras', { ...usb, maquinas: [a, b] })).d.erro, /um PC só/);
  const id = (await api('POST', 'impressoras', { ...usb, maquinas: [a] })).d.id, l = (await api('GET', 'impressoras')).d.find(i => i.id === id);
  assert.deepEqual([l.usb, l.ip, l.conexao], [1, '', 'USB']);
  assert.match((await api('PUT', 'maquinas/' + b, { setor_id, nome: 'U2', impressoras: [id] })).d.erro, /já está ligada ao U1/);
  assert.equal((await api('PUT', 'maquinas/' + a, { setor_id, nome: 'U1', impressoras: [id] })).s, 200);
  const rede = (await api('POST', 'impressoras', { setor_id, nome: 'R', maquinas: [a, b] })).d.id;
  assert.match((await api('PUT', 'impressoras/' + rede, { setor_id, nome: 'R', usb: 1 })).d.erro, /um PC só/);
});
test('indicadores, anomalias e exportação', async () => {
  const r = await api('GET', 'indicadores?periodo=mes&dia=2026-02-30x'); assert.equal(r.s, 200); assert.equal(r.d.periodo, 'mes'); assert.equal(r.d.aberto, true);
  assert.deepEqual((await api('GET', 'anomalias')).d, []);
  assert.match((await api('GET', 'exportar/indicadores?periodo=semana')).d, /Setor.*Páginas por PC/);
  assert.equal((await api('GET', 'indicadores', undefined, 'x=1')).s, 401);
});
test('banco antigo mantém a impressora de cada PC', async () => {
  const { DatabaseSync } = require('node:sqlite'), d = new DatabaseSync(path.join(dir, 'backups', 'mapa-2019-01-01.db'));
  d.exec(`CREATE TABLE setores (id INTEGER PRIMARY KEY, nome TEXT NOT NULL UNIQUE);
    CREATE TABLE impressoras (id INTEGER PRIMARY KEY, setor_id INTEGER NOT NULL, nome TEXT NOT NULL, modelo TEXT DEFAULT '', ip TEXT DEFAULT '', referencia TEXT DEFAULT '', obs TEXT DEFAULT '');
    CREATE TABLE maquinas (id INTEGER PRIMARY KEY, setor_id INTEGER NOT NULL, nome TEXT NOT NULL, referencia TEXT DEFAULT '', anydesk_id TEXT DEFAULT '', hostname TEXT DEFAULT '', ip TEXT DEFAULT '', obs TEXT DEFAULT '', impressora_id INTEGER REFERENCES impressoras(id) ON DELETE SET NULL, atualizado_em TEXT);
    INSERT INTO setores VALUES (1, 'S'); INSERT INTO impressoras (id, setor_id, nome) VALUES (7, 1, 'Velha');
    INSERT INTO maquinas (setor_id, nome, impressora_id) VALUES (1, 'com', 7), (1, 'sem', NULL)`); d.close();
  assert.equal((await api('POST', 'backup/restaurar', { arquivo: 'mapa-2019-01-01.db' })).s, 200);
  assert.deepEqual((await api('GET', 'maquinas')).d.map(m => m.impressoras), [[7], []]);
});
test('troca de senha e saída encerram sessões', async () => {
  const antiga = ck;
  assert.equal((await api('PUT', 'senha', { atual: 'errada', nova: 'segredo2' })).s, 400);
  assert.equal((await api('PUT', 'senha', { atual: 'segredo1', nova: 'segredo2' })).s, 200);
  assert.equal((await api('GET', 'setores', undefined, antiga)).s, 401);
  const atual = ck; await api('POST', 'logout');
  assert.equal((await api('GET', 'setores', undefined, atual)).s, 401);
  assert.equal((await api('POST', 'login', { usuario: 'ti', senha: 'segredo2' })).s, 200);
});
test('bloqueio após cinco erros', async () => {
  const s = []; for (let i = 0; i < 6; i++) s.push((await api('POST', 'login', { usuario: 'ti', senha: 'x' })).s);
  assert.deepEqual(s, [401, 401, 401, 401, 401, 429]);
});
