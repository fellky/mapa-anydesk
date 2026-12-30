// Mapa em rede (estilo Obsidian): os nós se organizam por física, com cada setor puxando os seus itens.
// Arrastar um nó leva os vizinhos junto; arrastar o fundo move a tela; a roda do mouse dá zoom.
window.Grafo = function (tela, onSelect) {
  const ctx = tela.getContext('2d');
  const parado = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const CORES = ['#d97757', '#6fb3a6', '#d0a857', '#a58bc4', '#d18aa0', '#b8ad90', '#8e9fd6', '#a9b665'];
  const FUNDO = '#1f1e1d', TEXTO = '#ece9e0', IMPRESSORA = '#8fb4d0', OK = '#8fb573', AVISO = '#e0b36b', MUDO = '#a09e94', PAINEL = 300;

  let nos = [], links = [], mapa = new Map(), setores = [], chave = '';
  let sel = null, hov = null, achados = null, arrasto = null, pan = null;
  let alfa = 0, rodando = false, mexeu = false, antes = 0, resto = 0, W = 1, H = 1;
  const v = { x: 0, y: 0, k: 1 }, alvo = { x: 0, y: 0, k: 1 }; // câmera atual e para onde ela desliza

  // ---------- física ----------
  function passo() {
    for (let i = 0; i < nos.length; i++) {
      const a = nos[i];
      a.vx -= a.x * 0.012 * alfa * Math.min(1, H / W); a.vy -= a.y * 0.012 * alfa * Math.min(1, W / H); // ocupa o formato da tela
      for (let j = i + 1; j < nos.length; j++) {
        const b = nos[j]; let dx = b.x - a.x, dy = b.y - a.y, d = Math.sqrt(dx * dx + dy * dy);
        if (d < 0.1) { dx = Math.random() - .5; dy = Math.random() - .5; d = 0.5; }
        let f = Math.min(a.carga * b.carga / (d * d), 8) * alfa;          // todos se repelem
        const min = a.tipo === 's' && b.tipo === 's' ? a.raio + b.raio + 40 : a.esp + b.esp;
        if (d < min) f += (min - d) * (a.tipo === 's' && b.tipo === 's' ? 0.05 * alfa : 0.12 * Math.min(1, alfa * 4)); // e não se sobrepõem
        dx *= f / d; dy *= f / d;
        const m = a.massa + b.massa;
        a.vx -= dx * 2 * b.massa / m; a.vy -= dy * 2 * b.massa / m; b.vx += dx * 2 * a.massa / m; b.vy += dy * 2 * a.massa / m;
      }
    }
    for (const l of links) {
      const dx = l.b.x - l.a.x, dy = l.b.y - l.a.y, d = Math.hypot(dx, dy) || 1, f = (d - l.len) / d * l.forca * alfa, m = l.a.massa + l.b.massa;
      l.a.vx += dx * f * 2 * l.b.massa / m; l.a.vy += dy * f * 2 * l.b.massa / m; l.b.vx -= dx * f * 2 * l.a.massa / m; l.b.vy -= dy * f * 2 * l.a.massa / m;
    }
    for (const n of nos) {
      if (n === arrasto?.no) { n.vx = n.vy = 0; continue; }
      n.vx *= 0.62; n.vy *= 0.62; n.x += n.vx; n.y += n.vy;
    }
    alfa += ((arrasto?.andou ? 0.25 : 0) - alfa) * 0.018;
  }

  // ---------- câmera ----------
  const larguraLivre = () => sel && W > 700 ? W - PAINEL : W; // o painel de detalhes cobre a direita
  function enquadrar() {
    if (!nos.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of nos) { x0 = Math.min(x0, n.x - n.r - 30); x1 = Math.max(x1, n.x + n.r + 30); y0 = Math.min(y0, n.y - n.r - 14); y1 = Math.max(y1, n.y + n.r + 26); }
    const L = larguraLivre();
    alvo.k = Math.min(1.7, (L - 40) / (x1 - x0), (H - 70) / (y1 - y0));
    alvo.x = L / 2 - (x0 + x1) / 2 * alvo.k; alvo.y = (H - 30) / 2 - (y0 + y1) / 2 * alvo.k;
  }
  function centrar(n) { alvo.k = Math.max(v.k, 1.2); alvo.x = larguraLivre() / 2 - n.x * alvo.k; alvo.y = H / 2 - n.y * alvo.k; mexeu = true; }

  // ---------- desenho ----------
  const ativo = () => arrasto?.no.id || hov || sel;
  function vivosAgora() {
    const a = ativo(); if (!a) return achados;
    const s = new Set([a]); for (const l of links) { if (l.a.id === a) s.add(l.b.id); if (l.b.id === a) s.add(l.a.id); } return s;
  }
  const bola = (x, y, r) => { ctx.beginPath(); ctx.arc(x, y, r, 0, 7); };

  // do PC para a impressora: pontos pequenos e lentos, que andam mesmo com as animações do Windows desligadas
  function sentido(l, t, on, vis) {
    const dx = l.b.x - l.a.x, dy = l.b.y - l.a.y, d = Math.hypot(dx, dy) || 1;
    ctx.setLineDash([]); ctx.fillStyle = l.cor; ctx.globalAlpha = (on ? 1 : ativo() || achados ? 0.5 : 0.85) * vis;
    const n = Math.max(1, Math.round(d / 80)), q0 = (t * 0.032 / d + l.fase) % 1; // mesma velocidade em linhas curtas e longas
    for (let i = 0; i < n; i++) { const q = (q0 + i / n) % 1; bola(l.a.x + dx * q, l.a.y + dy * q, on ? 2.4 : 1.8); ctx.fill(); }
  }

  const fonte = (n, px) => n.tipo === 's' ? `${px}px Georgia, serif` : `${px}px system-ui, "Segoe UI", sans-serif`;
  const medidaNome = n => ({
    px: (n.tipo === 's' ? Math.min(21, Math.max(14, 16 * v.k)) : Math.min(15, Math.max(11, 11.5 * v.k))) / v.k,
    y: n.y + n.r * (1 + 0.22 * n.foco) + 5
  });
  // escolhe os nomes que cabem sem encavalar: primeiro os em destaque, depois setores, impressoras e PCs
  function escolherNomes(vivos) {
    const ocupado = [], peso = n => (vivos?.has(n.id) ? 0 : 10) + (n.id === ativo() ? -5 : 0) + 's i p'.indexOf(n.tipo);
    for (const n of [...nos].sort((a, b) => peso(a) - peso(b))) {
      const { px, y } = medidaNome(n), destaque = !!vivos?.has(n.id);
      if (n.larg == null) { ctx.font = fonte(n, 10); n.larg = ctx.measureText(n.curto).width / 10; }
      const w = n.larg * px / 2, c = [n.x - w, y, n.x + w, y + px];
      const bate = ocupado.some(o => c[0] < o[2] && c[2] > o[0] && c[1] < o[3] && c[3] > o[1]);
      n.mostra = n.tipo === 's' || n.id === ativo() || (!bate && (destaque || v.k > 0.5)) ? 1 : 0;
      if (n.mostra) ocupado.push(c);
    }
  }

  function desenhar(t) {
    const dpr = devicePixelRatio || 1, a = ativo(), k = v.k;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * v.x, dpr * v.y);

    for (const l of links) {
      const on = !!a && (l.a.id === a || l.b.id === a), vis = Math.min(l.a.vis, l.b.vis);
      ctx.globalAlpha = on ? 0.9 : (a || achados ? 0.35 : 0.42) * vis; ctx.strokeStyle = on ? l.cor : '#8a877d'; ctx.lineWidth = (on ? 1.8 : 1) / Math.sqrt(k);
      ctx.setLineDash([]);
      if (l.tipo === 'fica') { ctx.setLineDash([2, 4]); ctx.lineWidth *= 1.7; ctx.globalAlpha = Math.min(1, ctx.globalAlpha * 1.9); } // pontilhada: a impressora fica neste setor
      ctx.beginPath(); ctx.moveTo(l.a.x, l.a.y); ctx.lineTo(l.b.x, l.b.y); ctx.stroke();
      if (l.tipo === 'imprime') sentido(l, t, on, vis);
    }
    ctx.setLineDash([]);

    for (const n of nos) {
      const r = n.r * (1 + 0.22 * n.foco);
      ctx.globalAlpha = 1; ctx.fillStyle = FUNDO; bola(n.x, n.y, r); ctx.fill(); // esconde as linhas atrás do nó
      ctx.globalAlpha = n.vis;
      if (n.tipo === 'i') { ctx.strokeStyle = n.cor; ctx.lineWidth = 3; bola(n.x, n.y, r - 1.5); ctx.stroke(); bola(n.x, n.y, 2); ctx.fillStyle = n.cor; ctx.fill(); }
      else { ctx.fillStyle = n.cor; ctx.fill(); }
      if (n.id === sel) { ctx.strokeStyle = TEXTO; ctx.lineWidth = 1.6; bola(n.x, n.y, r + 3.5); ctx.stroke(); }
      if (n.rede) {
        const x = n.x + r * 0.75, y = n.y - r * 0.75;
        ctx.fillStyle = FUNDO; bola(x, y, 4.2); ctx.fill();
        if (n.rede !== 'off') { ctx.fillStyle = n.rede === 'aviso' ? AVISO : OK; bola(x, y, 2.9); ctx.fill(); } else { ctx.strokeStyle = MUDO; ctx.lineWidth = 1.2; bola(x, y, 2.4); ctx.stroke(); }
      }
    }

    // nomes por último; os dos itens somem ao afastar o zoom, os dos setores ficam sempre
    ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.lineJoin = 'round'; ctx.strokeStyle = FUNDO;
    for (const n of nos) {
      const op = n.vis * n.txt; if (op < 0.03) continue;
      const { px, y } = medidaNome(n);
      ctx.font = fonte(n, px); ctx.globalAlpha = op; ctx.lineWidth = 3.5 / k; ctx.fillStyle = TEXTO;
      ctx.strokeText(n.curto, n.x, y); ctx.fillText(n.curto, n.x, y);
    }
    ctx.globalAlpha = 1;
  }

  // ---------- animação: 60 quadros por segundo enquanto o mapa se mexe, 30 quando só os pontos andam e zero sem nada em movimento ----------
  function quadro(t) {
    if (!tela.isConnected) { rodando = false; return; }
    resto = Math.min(50, resto + (antes ? t - antes : 17)); antes = t;
    while (resto >= 16) { if (alfa > 0.004 || arrasto?.andou) passo(); resto -= 16; }
    if (!mexeu && !arrasto) enquadrar();

    let vivo = alfa > 0.004 || !!arrasto;
    const s = parado ? 1 : 0.14;
    for (const c of ['x', 'y', 'k']) { const d = alvo[c] - v[c]; v[c] += d * s; if (Math.abs(d) > (c === 'k' ? 0.0005 : 0.2)) vivo = true; }
    const vivos = vivosAgora(), a = ativo(); escolherNomes(vivos);
    for (const n of nos) {
      const dv = (!vivos || vivos.has(n.id) ? 1 : 0.13) - n.vis, df = (n.id === a ? 1 : 0) - n.foco, dt = n.mostra - n.txt;
      n.vis += dv * s; n.foco += df * s; n.txt += dt * s; if (Math.abs(dt) > 0.01 || Math.abs(dv) > 0.01 || Math.abs(df) > 0.01) vivo = true;
    }
    desenhar(t);
    if (vivo) requestAnimationFrame(quadro);
    else if (links.some(l => l.tipo === 'imprime')) setTimeout(() => requestAnimationFrame(quadro), 25);
    else { rodando = false; antes = 0; }
  }
  const acordar = () => { if (!rodando) { rodando = true; antes = 0; requestAnimationFrame(quadro); } };

  // ---------- mouse ----------
  const pos = e => { const b = tela.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
  const mundo = (x, y) => [(x - v.x) / v.k, (y - v.y) / v.k];
  function noEm(x, y) {
    const [mx, my] = mundo(x, y); let melhor = null, dm = Infinity;
    for (const n of nos) { const d = Math.hypot(n.x - mx, n.y - my) - n.r; if (d < 7 / v.k && d < dm) { dm = d; melhor = n; } }
    return melhor;
  }
  tela.addEventListener('pointerdown', e => {
    const [x, y] = pos(e), n = noEm(x, y); tela.setPointerCapture(e.pointerId);
    Object.assign(alvo, v); // interrompe a câmera onde está
    if (n) { const [mx, my] = mundo(x, y); arrasto = { no: n, x, y, dx: n.x - mx, dy: n.y - my, andou: false }; }
    else pan = { x, y, vx: v.x, vy: v.y, andou: false };
    acordar();
  });
  tela.addEventListener('pointermove', e => {
    const [x, y] = pos(e), g = arrasto || pan;
    if (!g) { const id = noEm(x, y)?.id || null; if (id !== hov) { hov = id; tela.style.cursor = id ? 'pointer' : 'grab'; acordar(); } return; }
    if (Math.hypot(x - g.x, y - g.y) > 4) { g.andou = mexeu = true; tela.style.cursor = 'grabbing'; }
    if (!g.andou) return;
    if (arrasto) { const [mx, my] = mundo(x, y); arrasto.no.x = mx + arrasto.dx; arrasto.no.y = my + arrasto.dy; alfa = Math.max(alfa, 0.25); }
    else { v.x = alvo.x = pan.vx + x - pan.x; v.y = alvo.y = pan.vy + y - pan.y; }
    acordar();
  });
  const soltar = e => {
    const g = arrasto || pan; if (!g) return;
    if (e.type === 'pointerup' && !g.andou) {
      sel = arrasto ? arrasto.no.id : null; onSelect(sel);
      if (sel && mexeu) { const n = arrasto.no, sobra = v.x + n.x * v.k + 80 - larguraLivre(); if (sobra > 0) alvo.x = v.x - sobra; }
    }
    arrasto = pan = null; tela.style.cursor = hov ? 'pointer' : 'grab'; acordar();
  };
  tela.addEventListener('pointerup', soltar); tela.addEventListener('pointercancel', soltar);
  tela.addEventListener('pointerleave', () => { if (hov && !arrasto) { hov = null; acordar(); } });
  tela.addEventListener('wheel', e => {
    e.preventDefault(); const [x, y] = pos(e);
    const k = Math.min(4, Math.max(0.15, alvo.k * Math.exp(-e.deltaY * (e.deltaMode ? 0.04 : 0.0015))));
    alvo.x = x - (x - alvo.x) * k / alvo.k; alvo.y = y - (y - alvo.y) * k / alvo.k; alvo.k = k; mexeu = true; acordar();
  }, { passive: false });

  function medir() {
    const dpr = devicePixelRatio || 1; W = tela.clientWidth || 800; H = tela.clientHeight || 500;
    tela.width = Math.round(W * dpr); tela.height = Math.round(H * dpr);
    desenhar(performance.now()); acordar();
  }
  new ResizeObserver(medir).observe(tela);

  return {
    tela,
    // grupos: [{id, label, itens: [{id, tipo: 'p'|'i', label, rede, solta}]}]; ligacoes: [[idPc, idImpressora]]
    set({ grupos, ligacoes }) {
      const velhos = mapa, novo = nos.length === 0;
      W = tela.clientWidth || W; H = tela.clientHeight || H;
      mapa = new Map(); nos = []; links = []; setores = [];
      const no = (d, x, y) => {
        const o = velhos.get(d.id), n = { vx: 0, vy: 0, vis: 0, foco: 0, txt: 0, x, y, ...(o && { x: o.x, y: o.y, vx: o.vx, vy: o.vy, vis: o.vis, foco: o.foco, txt: o.txt }), ...d };
        n.curto = d.label.length > 22 ? d.label.slice(0, 21) + '…' : d.label;
        if (arrasto?.no === o && o) arrasto.no = n;
        mapa.set(n.id, n); nos.push(n); return n;
      };
      const liga = (a, b, len, forca, cor, tipo) => links.push({ a, b, len, forca, cor, tipo, fase: Math.random() });
      grupos.forEach((g, i) => {
        // cada setor nasce em um ponto do círculo e seus itens se abrem a partir dele
        const q = g.itens.length, ang = i / grupos.length * 2 * Math.PI, dist = grupos.length > 1 ? 70 * Math.sqrt(grupos.length) + 60 : 0;
        const cor = CORES[Number(g.id.slice(1)) % CORES.length], x = Math.cos(ang) * dist * 1.4, y = Math.sin(ang) * dist;
        const s = no({ id: g.id, tipo: 's', label: g.label, cor, r: Math.min(26, 13 + Math.sqrt(q) * 2), raio: 50 + Math.sqrt(q) * 24, esp: 30, carga: 26, massa: 4 }, x, y);
        setores.push(s);
        g.itens.forEach((it, j) => {
          const t = j * 2.4, imp = it.tipo === 'i', d = 14 + 4 * Math.sqrt(j);
          const n = no({ ...it, setor: g.id, cor: imp ? IMPRESSORA : cor, r: imp ? 9 : 7, esp: Math.min(imp ? 46 : 34, Math.max(19, it.label.length * 3)), carga: 15, massa: 1 }, s.x + Math.cos(t) * d, s.y + Math.sin(t) * d);
          if (!it.solta) liga(s, n, imp ? 88 : 62 + Math.sqrt(q) * 7, 0.22, cor, imp ? 'fica' : ''); // USB se prende só ao PC
        });
      });
      for (const [a, b] of ligacoes) {
        const A = mapa.get(a), B = mapa.get(b); if (!A || !B) continue;
        const perto = A.setor === B.setor; B.solta ? liga(A, B, 46, 0.3, IMPRESSORA, 'imprime') : liga(A, B, perto ? 70 : 160, perto ? 0.05 : 0.006, IMPRESSORA, 'imprime');
      }
      const nova = nos.map(n => n.id).join() + '|' + links.map(l => l.a.id + l.b.id).join();
      if (nova !== chave) { // status novo não mexe na posição; só mudança de itens reorganiza
        chave = nova; mexeu = false; alfa = novo ? 1 : Math.max(alfa, 0.5);
        if (novo) for (let i = 0; i < 10; i++) passo();
        if (parado) while (alfa > 0.004) passo();
        if (novo) { enquadrar(); Object.assign(v, alvo); v.x += larguraLivre() / 2 * 0.15; v.y += H / 2 * 0.15; v.k *= 0.85; }
      }
      if (hov && !mapa.has(hov)) hov = null;
      acordar();
    },
    tem: id => mapa.has(id),
    select(id) { sel = id && mapa.has(id) ? id : null; acordar(); },
    destacar(ids) { achados = ids; acordar(); },
    focar(id) { const n = mapa.get(id); if (n) { centrar(n); acordar(); } },
    reset() { mexeu = false; alfa = Math.max(alfa, 0.3); acordar(); }
  };
};
