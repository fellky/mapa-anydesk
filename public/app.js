let _grafo=null;
const norm=s=>String(s??'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
const comparar=new Intl.Collator('pt',{numeric:true,sensitivity:'base'}).compare;
const CAMPOS={
  maquinas:['setor_nome','nome','referencia','anydesk_id','hostname','ip','obs','impressora_nome'],
  impressoras:['setor_nome','nome','modelo','ip','referencia','obs']
};
function app(){return{
  pronto:false,configurado:false,autenticado:false,lg:{usuario:'',senha:'',codigo:''},erroLogin:'',
  setores:[],maquinas:[],impressoras:[],aba:'maquinas',noSel:null,im:null,erroIm:'',setorSel:null,busca:'',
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
    this.$watch('busca',()=>{if(this.aba==='mapa'){this.noSel=null;_grafo?.select(null);this.destacarMapa()}});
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
    const q=norm(this.busca).trim();if(!q)return true;
    const id=q.replace(/[\s-]/g,'');
    if(/^\d{3,}$/.test(id)&&x.anydesk_id?.includes(id))return true;
    const t=norm(CAMPOS[tipo].map(k=>x[k]).join(' '));return q.split(/\s+/).every(p=>t.includes(p));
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
    try{this.rede=await this.api('GET','status');if(this.aba==='mapa')this.montarGrafo()}catch{}
  },
  noAr(ip){return ip in this.rede?(this.rede[ip]?'on':'off'):''},
  noArTxt(ip){return{on:'Responde na rede',off:'Sem resposta na rede (desligado ou bloqueando ping)'}[this.noAr(ip)]||(ip?'Ainda não verificado':'Sem IP cadastrado')},

  pcsDa(id){return this.maquinas.filter(m=>m.impressora_id===id)},

  // impressoras
  editarImpressora(i){this.erroIm='';this.im=i?{...i}:{setor_id:this.setorSel||this.setores[0]?.id,nome:'',modelo:'',ip:'',referencia:'',obs:''}},
  async salvarImpressora(){
    try{this.im.id?await this.api('PUT','impressoras/'+this.im.id,this.im):await this.api('POST','impressoras',this.im);this.im=null;await this.carregar();this.aviso('Salvo')}
    catch(e){this.erroIm=e.message}
  },
  async excluirImpressora(i){
    const n=this.pcsDa(i.id).length;
    if(!confirm(`Excluir ${i.nome}?`+(n?` ${n} PC(s) ficarão sem impressora.`:'')))return;
    await this.api('DELETE','impressoras/'+i.id);await this.carregar();this.aviso('Excluído')
  },

  // mapa
  montarGrafo(){
    if(this.aba!=='mapa'){_grafo=null;return}
    const svg=this.$refs.svg;if(!svg)return;
    if(!_grafo||_grafo.svg!==svg)_grafo=Grafo(svg,id=>{this.noSel=id});
    const grupos=new Map(),ligacoes=[];
    const bloco=(id,nome)=>{if(!grupos.has(id))grupos.set(id,{id:'s'+id,label:nome,itens:[]});return grupos.get(id)};
    const porNome=(a,b)=>comparar(a.nome,b.nome),visivel=x=>!this.setorSel||x.setor_id===this.setorSel;
    for(const s of this.setores)if(!this.setorSel||s.id===this.setorSel)bloco(s.id,s.nome);
    const pcs=this.maquinas.filter(visivel).sort(porNome),usadas=new Set(pcs.map(m=>m.impressora_id));
    for(const m of pcs){bloco(m.setor_id,m.setor_nome).itens.push({id:'p'+m.id,tipo:'p',label:m.nome,rede:this.noAr(m.ip)});if(m.impressora_id)ligacoes.push(['p'+m.id,'i'+m.impressora_id])}
    // com um setor filtrado, mostra também a impressora de outro setor que ele usa
    for(const i of [...this.impressoras].sort(porNome))if(visivel(i)||usadas.has(i.id))bloco(i.setor_id,i.setor_nome).itens.push({id:'i'+i.id,tipo:'i',label:i.nome,rede:this.noAr(i.ip)});
    _grafo.set({grupos:[...grupos.values()],ligacoes});
    if(this.noSel&&!_grafo.tem(this.noSel))this.noSel=null;
    _grafo.select(this.noSel);this.destacarMapa();
  },
  achadosMapa(){return [...this.maquinas.filter(m=>this.achou('maquinas',m)).map(m=>'p'+m.id),...this.impressoras.filter(i=>this.achou('impressoras',i)).map(i=>'i'+i.id)].filter(id=>_grafo?.tem(id))},
  destacarMapa(){_grafo&&_grafo.destacar(this.busca.trim()?new Set(this.achadosMapa()):null)},
  irPrimeiro(){if(this.aba!=='mapa'||!this.busca.trim())return;const id=this.achadosMapa()[0];id?this.irPara(id):this.aviso('Nada encontrado no mapa')},
  resetMapa(){_grafo&&_grafo.reset()},
  irPara(id){this.noSel=id;if(_grafo){_grafo.select(id);_grafo.focar(id)}},
  get det(){
    const n=this.noSel;if(!n)return null;const id=Number(n.slice(1));
    if(n[0]==='p'){
      const m=this.maquinas.find(x=>x.id===id);if(!m)return null;
      return{titulo:m.nome,subtitulo:'PC · '+m.setor_nome,anydesk:m.anydesk_id,ip:m.ip,
        campos:[['Referência',m.referencia],['Nome da máquina',m.hostname],['IP',m.ip],['Observações',m.obs]].filter(c=>c[1]).map(([k,v])=>({k,v})),
        ligTitulo:'Ligado a',ligacoes:[{id:'s'+m.setor_id,texto:'Setor: '+m.setor_nome},...(m.impressora_id?[{id:'i'+m.impressora_id,texto:'Impressora: '+m.impressora_nome}]:[])],
        editar:()=>this.editarMaquina(m)};
    }
    if(n[0]==='i'){
      const i=this.impressoras.find(x=>x.id===id);if(!i)return null;
      return{titulo:i.nome,subtitulo:'Impressora · '+i.setor_nome,ip:i.ip,
        campos:[['Modelo',i.modelo],['IP',i.ip],['Referência',i.referencia],['Observações',i.obs]].filter(c=>c[1]).map(([k,v])=>({k,v})),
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
    try{await navigator.clipboard.writeText(id)}
    catch{const t=document.createElement('textarea');t.value=id;document.body.appendChild(t);t.select();document.execCommand('copy');t.remove()}
    this.aviso('ID copiado')
  },

  // máquinas
  editarMaquina(m){this.erroMq='';this.mq=m?{...m,impressora_id:m.impressora_id||''}:{setor_id:this.setorSel||this.setores[0]?.id,nome:'',referencia:'',anydesk_id:'',hostname:'',ip:'',obs:'',impressora_id:''}},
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
    if(!confirm(`Excluir o setor ${this.st.nome}?`))return;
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
