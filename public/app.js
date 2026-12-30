let _grafo=null;
const norm=s=>String(s??'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
const comparar=new Intl.Collator('pt',{numeric:true,sensitivity:'base'}).compare;
const CAMPOS={
  maquinas:['setor_nome','nome','referencia','anydesk_id','hostname','obs','impressora_nome'],
  impressoras:['setor_nome','nome','modelo','ip','conexao','referencia','obs']
};
// últimos PCs acessados: só os números do cadastro, guardados neste navegador
function lerRecentes(){try{const l=JSON.parse(localStorage.getItem('recentes'));return Array.isArray(l)?l:[]}catch{return[]}}
function app(){return{
  pronto:false,configurado:false,autenticado:false,lg:{usuario:'',senha:'',codigo:''},erroLogin:'',
  setores:[],maquinas:[],impressoras:[],aba:'painel',qa:'',recentes:lerRecentes(),falta:null,pn:null,anom:[],ind:null,per:'semana',ordInd:{k:'paginas',d:-1},abertoSet:null,noSel:null,im:null,erroIm:'',setorSel:null,busca:'',soOff:false,filtroLig:'',
  mq:null,erroMq:'',st:null,stNome:'',erroSt:'',bk:null,bkDir:'',bkSel:'',erroBk:'',pw:null,erroPw:'',msg:'',
  rede:{},ord:{maquinas:{k:'nome',d:1},impressoras:{k:'nome',d:1}},

  async api(m,u,b){
    const r=await fetch('/api/'+u,{method:m,headers:{'Content-Type':'application/json'},body:b?JSON.stringify(b):undefined});
    const d=await r.json().catch(()=>({}));
    if(r.status===401&&u!=='login'){this.autenticado=false}
    if(!r.ok)throw new Error(d.erro||'Algo deu errado.');
    return d;
  },
  async iniciar(){
    ['aba','setorSel'].forEach(k=>this.$watch(k,()=>this.$nextTick(()=>this.montarGrafo())));
    ['aba','setorSel','per'].forEach(k=>this.$watch(k,()=>{if(this.aba==='indicadores')this.verInd(k==='per'?null:this.ind?.ini)}));
    ['busca','soOff'].forEach(k=>this.$watch(k,()=>{if(this.aba==='mapa'){this.noSel=null;_grafo?.select(null);this.destacarMapa()}}));
    setInterval(()=>this.verRede(),60e3);document.addEventListener('visibilitychange',()=>this.verRede());
    const e=await this.api('GET','estado');this.configurado=e.configurado;this.autenticado=e.autenticado;this.pronto=true;if(e.autenticado)this.carregar()
  },
  async carregar(){[this.setores,this.maquinas,this.impressoras]=await Promise.all([this.api('GET','setores'),this.api('GET','maquinas'),this.api('GET','impressoras')]);this.$nextTick(()=>this.montarGrafo());this.verRede()},
  async entrar(){
    this.erroLogin='';
    try{await this.api('POST',this.configurado?'login':'setup',this.lg);this.lg.senha=this.lg.codigo='';this.autenticado=true;this.configurado=true;await this.carregar()}
    catch(e){this.erroLogin=e.message}
  },
  async sair(){await this.api('POST','logout');this.autenticado=false;this.setores=[];this.maquinas=[];this.impressoras=[]},
  aviso(t){this.msg=t;setTimeout(()=>this.msg='',1800)},

  // listagem
  // cada palavra digitada precisa aparecer em algum campo; acentos e maiúsculas não importam
  achou(tipo,x){
    // "sem resposta" vale só para impressoras; na lista de PCs o filtro não interfere
    if(this.soOff&&this.aba!=='maquinas'&&(tipo==='maquinas'||this.noAr(x.ip)!=='off'))return false;
    return this.casa(tipo,x,this.busca);
  },
  casa(tipo,x,texto,campos=CAMPOS[tipo]){
    const q=norm(texto).trim();if(!q)return true;
    const id=q.replace(/[\s-]/g,'');
    if(/^\d{3,}$/.test(id)&&x.anydesk_id?.includes(id))return true;
    const t=norm(campos.map(k=>x[k]).join(' '));return q.split(/\s+/).every(p=>t.includes(p));
  },
  agrupar(tipo){
    const {k,d}=this.ord[tipo],out=[];
    const l=this[tipo].filter(x=>(!this.setorSel||x.setor_id===this.setorSel)&&this.achou(tipo,x))
      .sort((a,b)=>comparar(a.setor_nome,b.setor_nome)||(!a[k]-!b[k])||d*comparar(a[k],b[k])||comparar(a.nome,b.nome));
    for(const x of l){if(out.at(-1)?.id!==x.setor_id)out.push({id:x.setor_id,setor:x.setor_nome,itens:[]});out.at(-1).itens.push(x)}
    return out;
  },
  get grupos(){return this.agrupar('maquinas')},
  get gruposImp(){return this.agrupar('impressoras')},
  ordenar(tipo,k){const o=this.ord[tipo];this.ord[tipo]={k,d:o.k===k?-o.d:1}},
  ariaOrd(tipo,k){const o=this.ord[tipo];return o.k!==k?'none':o.d>0?'ascending':'descending'},

  // rede
  async verRede(){
    if(!this.autenticado||document.hidden)return;
    try{this.rede=await this.api('GET','status');if(this.aba==='mapa')this.montarGrafo();[this.pn,this.anom]=await Promise.all([this.painelDados(),this.api('GET','anomalias')])}catch{}
  },
  noAr(ip){const r=this.rede[ip];return r?(r.ok?'on':'off'):''},
  get semResposta(){
    return this.impressoras.filter(x=>(!this.setorSel||x.setor_id===this.setorSel)&&this.noAr(x.ip)==='off').length;
  },
  info(ip){return this.rede[ip]?.info||null},
  avisos(ip){return this.rede[ip]?.ok&&this.info(ip)?.avisos||[]},
  hora(em){return new Date(em).toLocaleString('pt-BR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'})},
  faixa(p){return p<=10?'baixo':p<=20?'medio':''},

  // painel
  async painelDados(){const [semana,mes]=await Promise.all(['semana','mes'].map(p=>this.api('GET',this.urlInd(p))));return{semana,mes}},
  no(x){return !this.setorSel||x.setor_id===this.setorSel},
  // o que precisa de alguém: avisos da impressora, toner ou cilindro com 20% ou menos, e sem resposta
  get atencao(){
    const out=[];
    for(const i of this.impressoras.filter(i=>this.no(i))){
      const r=this.rede[i.ip];if(!r)continue;
      const s=(r.info?.suprimentos||[]).filter(s=>s.pct!=null&&s.pct<=20),av=this.avisos(i.ip).filter(a=>!s.some(x=>norm(a.texto).includes(norm(x.nome)))).map(a=>({...a}));
      for(const x of s)av.push(x.pct<=10?{nivel:'grave',texto:`Trocar ${x.nome.toLowerCase()} (${x.pct}%)`}:{nivel:'atencao',texto:`Providenciar ${x.nome.toLowerCase()} (${x.pct}%)`});
      if(!r.ok)av.push({nivel:'cinza',texto:'Sem resposta'});
      if(av.length)out.push({i,av:av.sort((a,b)=>(b.nivel==='grave')-(a.nivel==='grave')),peso:av.some(a=>a.nivel==='grave')?0:av.some(a=>a.nivel==='atencao')?1:2});
    }
    return out.sort((a,b)=>a.peso-b.peso||comparar(a.i.setor_nome,b.i.setor_nome)||comparar(a.i.nome,b.i.nome));
  },
  // acesso rápido: procura em todos os setores; sem texto, mostra os últimos acessados
  get rapidos(){
    if(!this.qa.trim())return this.recentes.map(id=>this.maquinas.find(m=>m.id===id)).filter(m=>m?.anydesk_id).slice(0,5);
    return this.maquinas.filter(m=>this.casa('maquinas',m,this.qa,['setor_nome','nome','referencia','hostname','anydesk_id'])).sort((a,b)=>!a.anydesk_id-!b.anydesk_id||comparar(a.setor_nome,b.setor_nome)||comparar(a.nome,b.nome));
  },
  lembrar(anydesk){
    const m=this.maquinas.find(m=>m.anydesk_id===anydesk);if(!m)return;
    this.recentes=[m.id,...this.recentes.filter(i=>i!==m.id)].slice(0,10);
    try{localStorage.setItem('recentes',JSON.stringify(this.recentes))}catch{}
  },
  get incompletos(){
    const ord=l=>l.filter(x=>this.no(x)).sort((a,b)=>comparar(a.setor_nome,b.setor_nome)||comparar(a.nome,b.nome));
    return[{k:'id',t:'PCs sem ID do AnyDesk',l:ord(this.maquinas.filter(m=>!m.anydesk_id))},
      {k:'imp',t:'PCs sem impressora ligada',l:ord(this.maquinas.filter(m=>!m.impressoras.length))},
      {k:'ip',t:'Impressoras de rede sem IP, que não são monitoradas',l:ord(this.impressoras.filter(i=>!i.ip&&!i.usb))},
      {k:'usb',t:'Impressoras USB sem PC ligado',l:ord(this.impressoras.filter(i=>i.usb&&!this.pcsDa(i.id).length))}].filter(g=>g.l.length);
  },
  get anomVis(){return this.anom.filter(a=>this.no(a))},
  get setoresFora(){return(this.pn?.semana.setores||[]).filter(s=>s.fora&&(!this.setorSel||s.id===this.setorSel))},
  get nAlertas(){return this.atencao.filter(a=>a.peso===0).length+this.anomVis.length+this.setoresFora.length},
  async visto(a){await this.api('PUT',`anomalias/${a.id}/visto`);this.anom=this.anom.filter(x=>x.id!==a.id)},

  // indicadores
  urlInd(per,dia,exportar){const q=new URLSearchParams({periodo:per});if(dia)q.set('dia',dia);if(this.setorSel)q.set('setor',this.setorSel);return(exportar?'exportar/':'')+'indicadores?'+q},
  async verInd(dia){try{this.ind=await this.api('GET',this.urlInd(this.per,dia))}catch(e){this.aviso(e.message)}},
  get indSet(){
    const {k,d}=this.ordInd;
    return(this.ind?.setores||[]).filter(s=>!this.setorSel||s.id===this.setorSel).sort((a,b)=>(a[k]==null)-(b[k]==null)||(k==='nome'?d*comparar(a.nome,b.nome):d*(a[k]-b[k]))||comparar(a.nome,b.nome));
  },
  ordenarInd(k){const o=this.ordInd;this.ordInd={k,d:o.k===k?-o.d:k==='paginas'?-1:1}},
  ariaInd(k){return this.ordInd.k!==k?'none':this.ordInd.d>0?'ascending':'descending'},
  get destaques(){
    const l=this.ind?.setores||[],v=l.filter(s=>s.variacao!=null),menor=[...v].sort((a,b)=>a.variacao-b.variacao)[0],maior=[...v].sort((a,b)=>b.variacao-a.variacao)[0];
    const falta=v.length?'Ninguém neste período':'Formando a média';
    return[['Mais imprimiu',l[0]?.paginas?l[0]:null,s=>this.n(s.paginas)+' páginas','Sem impressões'],
      ['Mais economizou',menor?.variacao<0?menor:null,s=>Math.abs(s.variacao)+'% abaixo da própria média',falta],
      ['Mais aumentou',maior?.variacao>0?maior:null,s=>s.variacao+'% acima da própria média',falta]].map(([t,s,f,nada])=>({t,nome:s?.nome||'—',sub:s?f(s):nada}));
  },
  n(x){return x==null?'—':Math.round(x).toLocaleString('pt-BR')},
  dm(d){return d.slice(8)+'/'+d.slice(5,7)},
  tituloPer(r){return !r?'':r.periodo==='mes'?new Date(r.ini+'T12:00').toLocaleDateString('pt-BR',{month:'long',year:'numeric'}):`${this.dm(r.ini)} a ${this.dm(r.fim)}`},
  difTxt(s){return s.variacao==null?'Formando a média':s.variacao===0?'Na média':`${s.variacao>0?'↑':'↓'} ${Math.abs(s.variacao)}% ${s.variacao>0?'acima':'abaixo'}`},
  // colunas dos dois gráficos: altura em % do maior valor
  colunas(tipo){
    const r=this.ind;if(!r)return[];
    const l=tipo==='dias'?r.dias.map(d=>{const t=new Date(d.dia+'T12:00');return{id:d.dia,v:d.paginas,rot:r.periodo==='mes'?String(+d.dia.slice(8)):t.toLocaleDateString('pt-BR',{weekday:'short'}).replace('.',''),nome:t.toLocaleDateString('pt-BR',{weekday:'long',day:'2-digit',month:'2-digit'}),on:true}})
      :r.historico.map(h=>({id:h.ini,v:h.paginas,rot:r.periodo==='mes'?new Date(h.ini+'T12:00').toLocaleDateString('pt-BR',{month:'short'}).replace('.',''):this.dm(h.ini),nome:this.tituloPer({periodo:r.periodo,ini:h.ini,fim:h.fim})+(h.parcial?' (incompleto)':''),on:h.ini===r.ini}));
    const max=Math.max(1,...l.map(x=>x.v||0));
    return l.map((x,i)=>({...x,alt:(x.v||0)/max*100,topo:x.v===max,ralo:l.length>12&&i%5!==0,dica:x.nome+': '+(x.v==null?'sem leitura':this.n(x.v)+' páginas')}));
  },
  pagina(ip){return /^\d+(\.\d+){3}$/.test(ip)?'http://'+ip:/^[\da-f:.]*:[\da-f:.]*$/i.test(ip)?`http://[${ip}]`:null},
  noArTxt(ip){
    const r=this.rede[ip];if(!r)return ip?'Ainda não verificada':'Sem IP cadastrado';
    return(r.ok?'Responde na rede':'Sem resposta (desligada, sem rede ou bloqueando ping)')+' · verificada às '+new Date(r.em).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'});
  },

  pcsDa(id){return this.maquinas.filter(m=>m.impressoras.includes(id))},
  // opções dos formulários: primeiro as do mesmo setor
  opcoes(tipo,setor){
    const q=norm(this.filtroLig).trim();
    // impressora USB que já está em outro PC não pode ser escolhida
    return this[tipo].filter(x=>!(tipo==='impressoras'&&x.usb&&this.pcsDa(x.id).some(m=>m.id!==this.mq?.id))).filter(x=>!q||norm(x.nome+' '+x.setor_nome).includes(q))
      .sort((a,b)=>(a.setor_id!==setor)-(b.setor_id!==setor)||comparar(a.setor_nome,b.setor_nome)||comparar(a.nome,b.nome));
  },
  marcarPc(id){if(this.im.usb)this.im.maquinas=this.im.maquinas.includes(id)?[]:[id];else this.marcar(this.im.maquinas,id)},
  marcar(lista,id){const i=lista.indexOf(id);i<0?lista.push(id):lista.splice(i,1)},

  // impressoras
  editarImpressora(i){this.erroIm=this.filtroLig='';this.im=i?{...i,maquinas:this.pcsDa(i.id).map(m=>m.id)}:{maquinas:[],setor_id:this.setorSel||this.setores[0]?.id,nome:'',modelo:'',ip:'',usb:0,referencia:'',obs:''}},
  async salvarImpressora(){
    try{this.im.id?await this.api('PUT','impressoras/'+this.im.id,this.im):await this.api('POST','impressoras',this.im);this.im=null;await this.carregar();this.aviso('Salvo');setTimeout(()=>this.verRede(),4000)}
    catch(e){this.erroIm=e.message}
  },
  async excluirImpressora(i){
    const n=this.pcsDa(i.id).length;
    if(!confirm(`Excluir ${i.nome}?`+(n?` ${n} PC(s) deixarão de usar esta impressora.`:'')+' O que ela já imprimiu continua no total do setor.'))return;
    await this.api('DELETE','impressoras/'+i.id);await this.carregar();this.aviso('Excluído')
  },

  // mapa
  montarGrafo(){
    if(this.aba!=='mapa'){_grafo=null;return}
    const tela=this.$refs.tela;if(!tela)return;
    if(!_grafo||_grafo.tela!==tela)_grafo=Grafo(tela,id=>{this.noSel=id});
    const grupos=new Map(),ligacoes=[];
    const bloco=(id,nome)=>{if(!grupos.has(id))grupos.set(id,{id:'s'+id,label:nome,itens:[]});return grupos.get(id)};
    const porNome=(a,b)=>comparar(a.nome,b.nome),visivel=x=>!this.setorSel||x.setor_id===this.setorSel;
    for(const s of this.setores)if(!this.setorSel||s.id===this.setorSel)bloco(s.id,s.nome);
    // com um setor filtrado, entram também os PCs de fora que usam as impressoras dele
    const doSetor=new Set(this.impressoras.filter(visivel).map(i=>i.id)),usadas=new Set(this.maquinas.filter(visivel).flatMap(m=>m.impressoras));
    const pcs=this.maquinas.filter(m=>visivel(m)||m.impressoras.some(i=>doSetor.has(i))).sort(porNome);
    for(const m of pcs){bloco(m.setor_id,m.setor_nome).itens.push({id:'p'+m.id,tipo:'p',label:m.nome,rede:''});for(const i of m.impressoras)ligacoes.push(['p'+m.id,'i'+i])}
    const comPc=new Set(pcs.flatMap(m=>m.impressoras));
    // e as impressoras de outros setores que ele usa
    for(const i of [...this.impressoras].sort(porNome))if(visivel(i)||usadas.has(i.id))bloco(i.setor_id,i.setor_nome).itens.push({id:'i'+i.id,tipo:'i',label:i.nome,solta:!!i.usb&&comPc.has(i.id),rede:this.avisos(i.ip).length?'aviso':this.noAr(i.ip)});
    _grafo.set({grupos:[...grupos.values()],ligacoes});
    if(this.noSel&&!_grafo.tem(this.noSel))this.noSel=null;
    _grafo.select(this.noSel);this.destacarMapa();
  },
  achadosMapa(){return [...this.maquinas.filter(m=>this.achou('maquinas',m)).map(m=>'p'+m.id),...this.impressoras.filter(i=>this.achou('impressoras',i)).map(i=>'i'+i.id)].filter(id=>_grafo?.tem(id))},
  destacarMapa(){_grafo&&_grafo.destacar(this.busca.trim()||this.soOff?new Set(this.achadosMapa()):null)},
  irPrimeiro(){if(this.aba!=='mapa'||!this.busca.trim())return;const id=this.achadosMapa()[0];id?this.irPara(id):this.aviso('Nada encontrado no mapa')},
  resetMapa(){_grafo&&_grafo.reset()},
  irPara(id){
    this.noSel=id;
    if(_grafo&&id&&!_grafo.tem(id)&&this.setorSel){this.setorSel=null;this.$nextTick(()=>_grafo?.focar(id));return} // está fora do setor filtrado
    if(_grafo){_grafo.select(id);_grafo.focar(id)}},
  get det(){
    const n=this.noSel;if(!n)return null;const id=Number(n.slice(1));
    if(n[0]==='p'){
      const m=this.maquinas.find(x=>x.id===id);if(!m)return null;
      return{titulo:m.nome,subtitulo:'PC · '+m.setor_nome,anydesk:m.anydesk_id,
        campos:[['Referência',m.referencia],['Nome da máquina',m.hostname],['Observações',m.obs]].filter(c=>c[1]).map(([k,v])=>({k,v})),
        ligTitulo:'Ligado a',ligacoes:[{id:'s'+m.setor_id,texto:'Setor: '+m.setor_nome},...this.impressoras.filter(i=>m.impressoras.includes(i.id)).map(i=>({id:'i'+i.id,texto:'Impressora: '+i.nome+(i.setor_id!==m.setor_id?' ('+i.setor_nome+')':'')}))],
        editar:()=>this.editarMaquina(m)};
    }
    if(n[0]==='i'){
      const i=this.impressoras.find(x=>x.id===id);if(!i)return null;
      return{titulo:i.nome,subtitulo:'Impressora · '+i.setor_nome,pagina:this.pagina(i.ip),ip:i.ip,
        campos:[['Modelo',i.modelo],['Conexão',i.usb?'USB, direto no PC':'Rede'],['IP',i.ip],['Referência',i.referencia],['Observações',i.obs]].filter(c=>c[1]).map(([k,v])=>({k,v})),
        ligTitulo:'PCs que usam',ligacoes:this.pcsDa(id).map(m=>({id:'p'+m.id,texto:m.nome+' ('+m.setor_nome+')'})),
        editar:()=>this.editarImpressora(i)};
    }
    const s=this.setores.find(x=>x.id===id);if(!s)return null;
    return{titulo:s.nome,subtitulo:'Setor · '+s.total+' máquina(s)',campos:[],
      ligTitulo:'PCs do setor',ligacoes:this.maquinas.filter(m=>m.setor_id===id).sort((a,b)=>a.nome.localeCompare(b.nome,'pt',{numeric:true})).map(m=>({id:'p'+m.id,texto:m.nome})),
      editar:()=>this.editarSetor(s)};
  },
  fmt(id){return String(id||'').replace(/(\d{3})(?=\d)/g,'$1 ')},
  async copiar(id){
    this.lembrar(id);
    try{await navigator.clipboard.writeText(id)}
    catch{const t=document.createElement('textarea');t.value=id;document.body.appendChild(t);t.select();document.execCommand('copy');t.remove()}
    this.aviso('ID copiado')
  },

  // máquinas
  editarMaquina(m){this.erroMq=this.filtroLig='';this.mq=m?{...m,impressoras:[...m.impressoras]}:{setor_id:this.setorSel||this.setores[0]?.id,nome:'',referencia:'',anydesk_id:'',hostname:'',obs:'',impressoras:[]}},
  async salvarMaquina(){
    try{this.mq.id?await this.api('PUT','maquinas/'+this.mq.id,this.mq):await this.api('POST','maquinas',this.mq);this.mq=null;await this.carregar();this.aviso('Salvo')}
    catch(e){this.erroMq=e.message}
  },
  async excluirMaquina(m){if(!confirm(`Excluir ${m.nome} (${m.setor_nome})?`))return;await this.api('DELETE','maquinas/'+m.id);await this.carregar();this.aviso('Excluído')},

  // setores
  editarSetor(s){this.erroSt='';this.st=s||{};this.stNome=s?s.nome:'';this.$nextTick(()=>this.$refs.stIn?.focus())},
  async salvarSetor(){
    try{this.st.id?await this.api('PUT','setores/'+this.st.id,{nome:this.stNome}):await this.api('POST','setores',{nome:this.stNome});this.st=null;await this.carregar();this.aviso('Salvo')}
    catch(e){this.erroSt=e.message}
  },
  async excluirSetor(){
    if(!confirm(`Excluir o setor ${this.st.nome}? O histórico de impressões dele também será apagado.`))return;
    try{await this.api('DELETE','setores/'+this.st.id);if(this.setorSel===this.st.id)this.setorSel=null;this.st=null;await this.carregar()}
    catch(e){this.erroSt=e.message}
  },

  // backup
  mostrarBackup(b){this.bk=b;this.bkDir=b.dir;this.bkSel=b.copias[0]?.nome||''},
  dataHora(d){return new Date(d).toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'})},
  async abrirBackup(){this.erroBk='';try{this.mostrarBackup(await this.api('GET','backup'))}catch(e){this.aviso(e.message)}},
  async salvarBackup(){this.erroBk='';try{this.mostrarBackup(await this.api('PUT','backup',{dir:this.bkDir}));this.aviso('Pasta salva')}catch(e){this.erroBk=e.message}},
  async backupAgora(){this.erroBk='';try{this.mostrarBackup(await this.api('POST','backup/agora'));this.aviso('Backup feito')}catch(e){this.erroBk=e.message}},
  async restaurar(){
    const c=this.bk.copias.find(c=>c.nome===this.bkSel);if(!c)return;
    if(!confirm(`Restaurar a cópia de ${this.dataHora(c.em)}?\n\nTodos os cadastros atuais serão substituídos pelos dessa cópia. Antes disso, o banco atual é salvo na pasta de backup.`))return;
    this.erroBk='';
    try{await this.api('POST','backup/restaurar',{arquivo:c.nome});this.bk=null;this.setorSel=null;this.noSel=null;await this.carregar();this.aviso('Cópia restaurada')}catch(e){this.erroBk=e.message}
  },

  // senha
  async trocarSenha(){
    if(this.pw.nova!==this.pw.repete){this.erroPw='As senhas novas não são iguais.';return}
    try{await this.api('PUT','senha',{atual:this.pw.atual,nova:this.pw.nova});this.pw=null;this.aviso('Senha alterada')}catch(e){this.erroPw=e.message}
  }
}}
