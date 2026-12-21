import {CATALOG,SETS,sourceFor,matchesCard,waveMatch} from './chinese-catalog.js?v=2.6.0';
import {getApp} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import {getAuth,onAuthStateChanged} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import {getFirestore,collection,doc,onSnapshot,getDocsFromServer,runTransaction} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';

const $=id=>document.getElementById(id);
const CAP=160;
const FINISHES=['Regular','Energy Holo','Poké Ball','Glitter Foil','Prismatic Foil','Master Ball','Gem Pack Stamp','Illustration Rare','Outro'];
let db,user=null,unsub=null,ready=false,editing=null,items=[],busy=false,page=0,wishes=new Set();
const PAGE_SIZE=24;
const rarityNames={'Common':'Comum','Uncommon':'Incomum','Rare':'Rara','Double Rare':'Rara dupla','Triple Rare':'Rara tripla','Shiny':'Shiny','Art Rare':'Arte rara','Super Rare':'Super rara','Shiny Super Rare':'Shiny super rara','Special Art Rare':'Arte especial rara','Ultra Rare':'Ultra rara'};
const finishNames={'Regular':'Regular','Energy Holo':'Holo energia','Poké Ball':'Poké Ball','Glitter Foil':'Glitter','Prismatic Foil':'Prismática','Master Ball':'Master Ball','Gem Pack Stamp':'Selo Gem Pack','Illustration Rare':'Ilustração rara','Outro':'Outro'};
const refFor=uid=>collection(db,'users',uid,'chineseCards');
const clean=v=>String(v??'').trim();
function validate(raw){
 const pokemonId=Number(raw.pokemonId), quantity=Number(raw.quantity), slot=Number(raw.slot||0);
 const name=clean(raw.name), set=clean(raw.set).toUpperCase(), number=clean(raw.number).toUpperCase().replace(/\s+/g,''), finish=clean(raw.finish),image=clean(raw.image);
 if(!Number.isInteger(pokemonId)||pokemonId<1||pokemonId>1025)throw Error('Informe um número da Pokédex entre 1 e 1025.');
 if(!name||name.length>100)throw Error('Informe o nome do Pokémon (até 100 caracteres).');
 if(!/^[A-Z0-9-]{1,30}$/.test(set))throw Error('Informe o código da coleção (ex.: CBB7C).');
 if(!/^[A-Z0-9./-]{1,30}$/.test(number))throw Error('Informe a numeração da carta (ex.: 0105/07).');
 if(!FINISHES.includes(finish))throw Error('Selecione o acabamento.');
 if(!Number.isInteger(quantity)||quantity<1||quantity>CAP)throw Error('Quantidade: 1 a 160.');
 if(!Number.isInteger(slot)||slot<0||slot>CAP||slot&&slot+quantity-1>CAP)throw Error('As posições devem caber no fichário de 160 espaços.');
 if(image&&(!/^https:\/\//i.test(image)||image.length>1000))throw Error('A imagem deve ter endereço HTTPS de até 1000 caracteres.');
 return {pokemonId,quantity,slot,name,set,number,finish,image};
}
function key(c){return [c.set,c.number.replace(/\//g,'_'),FINISHES.indexOf(c.finish)].join('__')}
function count(list){return list.reduce((n,c)=>n+Number(c.quantity||0),0)}
function overlaps(c,others){return c.slot>0&&others.some(x=>x.slot>0&&c.slot<=x.slot+x.quantity-1&&x.slot<=c.slot+c.quantity-1)}
function message(text){$('cnStatus').textContent=text}
function el(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e}
function changeBusy(v){busy=v;$('cnSave').disabled=v||!ready;$('cnCancel').disabled=v;document.querySelectorAll('[data-cn-register]').forEach(b=>b.disabled=v||!ready);}
function clearForm(){
 editing=null;$('cnForm').reset();$('cnQty').value='1';$('cnSet').value='CBB7C';$('cnTitle').textContent='Cadastrar carta';$('cnCancel').classList.add('hidden');$('cnSet').disabled=false;$('cnNumber').disabled=false;$('cnFinish').disabled=false;
}
function edit(c){
 $('cnManual').open=true;editing=c;$('cnTitle').textContent='Editar carta';$('cnPid').value=c.pokemonId;$('cnName').value=c.name;$('cnSet').value=c.set;$('cnNumber').value=c.number;$('cnFinish').value=c.finish;$('cnQty').value=c.quantity;$('cnSlot').value=c.slot||'';$('cnImage').value=c.image||'';
 $('cnCancel').classList.remove('hidden');$('cnSet').disabled=true;$('cnNumber').disabled=true;$('cnFinish').disabled=true;$('cnTitle').scrollIntoView({behavior:'smooth',block:'center'});
}
function render(){
 const total=count(items);$('cnTotal').textContent=total+' / '+CAP+' cartas · '+items.length+' versões'+(total>CAP?' · capacidade excedida':'');$('cnMeter').style.width=Math.min(100,total/CAP*100)+'%';$('cnSave').disabled=busy||!ready;
 window.dispatchEvent(new CustomEvent('pokedex:chinese',{detail:{quantity:total}}));
 const q=clean($('cnSearch').value).toLowerCase();const target=$('cnItems');target.replaceChildren();
 const visible=items.filter(c=>[c.name,c.set,c.number,c.finish,c.pokemonId].join(' ').toLowerCase().includes(q)).sort((a,b)=>(a.slot||999)-(b.slot||999)||a.pokemonId-b.pokemonId||a.number.localeCompare(b.number));
 if(!visible.length)target.append(el('p','muted small',ready?'Nenhuma carta nesta seleção.':'Entre e aguarde a sincronização.'));
 for(const c of visible){
  const row=el('article','cn-item');
  const linked=CATALOG.find(x=>matchesCard(c,x));const image=c.image||linked?.image;
  if(image){const img=el('img');img.src=image;img.alt=c.name;img.loading='lazy';img.referrerPolicy='no-referrer';img.onerror=()=>img.remove();row.append(img)}
  const details=el('div');details.append(el('strong','',c.name),el('small','',c.set+' · '+c.number+' · '+c.finish),el('small','', '#'+String(c.pokemonId).padStart(4,'0')+' · '+c.quantity+' unidade(s)'+(c.slot?' · Posição '+c.slot+(c.quantity>1?'–'+(c.slot+c.quantity-1):'')+' · Face '+Math.ceil(c.slot/4)+' · Bolso '+((c.slot-1)%4+1):' · Sem posição definida')));
  const ed=el('button','','Editar');ed.type='button';ed.disabled=!ready;ed.onclick=()=>edit(c);
  const del=el('button','danger','Excluir');del.type='button';del.disabled=!ready;del.onclick=()=>remove(c);
  row.append(details,ed,del);target.append(row);
 }
 renderCatalog();
}
async function save(e){
 e.preventDefault();return persist(null);
}
async function persist(selected){
 if(!user||!ready||busy)return;
 const uid=user.uid,old=selected?null:editing;changeBusy(true);
 try{
  const c=validate(selected||{pokemonId:$('cnPid').value,name:$('cnName').value,set:$('cnSet').value,number:$('cnNumber').value,finish:$('cnFinish').value,quantity:$('cnQty').value,slot:$('cnSlot').value,image:$('cnImage').value});
  const id=key(c),others=items.filter(x=>x.key!==old?.key);
  if(!old&&others.some(x=>matchesCard(x,c)))throw Error('Esta versão já está cadastrada. Edite o registro existente.');
  if(old&&old.key!==id)throw Error('Não é possível alterar o código de uma versão. Cadastre a nova versão separadamente.');
  if(count(others)+c.quantity>CAP)throw Error('Não há espaço suficiente no fichário de 160 cartas.');
  if(overlaps(c,others))throw Error('A posição indicada já está ocupada por outra carta.');
  await runTransaction(db,async tx=>{
    const ref=doc(refFor(uid),id),snap=await tx.get(ref);
    if(user?.uid!==uid)throw Error('A conta mudou.');
    if(snap.exists()!==!!old||old&&snap.data().updatedAt!==old.updatedAt)throw Error('Versão já cadastrada ou alterada. Atualize a lista e edite o registro existente.');
    tx.set(ref,{...c,updatedAt:Math.max(Date.now(),Number(old?.updatedAt||0)+1)});
  });
  if(user?.uid===uid){if(!selected)clearForm();message(c.name+' · '+c.number+' salva. O total PT-BR não foi alterado.');}
 }catch(err){message('Não foi possível salvar: '+err.message)}finally{changeBusy(false)}
}
async function remove(c){
 if(!user||!ready||!confirm('Excluir '+c.name+' desta coleção chinesa?'))return;
 const uid=user.uid;
 try{
  await runTransaction(db,async tx=>{
   const ref=doc(refFor(uid),c.key),snap=await tx.get(ref);
   if(user?.uid!==uid||!snap.exists()||snap.data().updatedAt!==c.updatedAt)throw Error('Registro alterado. Reabra a lista.');
   tx.delete(ref);
  });if(editing?.key===c.key)clearForm();message('Carta excluída do fichário chinês.');
 }catch(e){message('Falha na exclusão: '+e.message)}
}
window.pokedexExportChinese=async()=>{
 if(!user||!ready)throw Error('Entre e aguarde a sincronização das cartas chinesas.');
 const uid=user.uid,snap=await getDocsFromServer(refFor(uid));
 if(user?.uid!==uid)throw Error('A conta mudou.');
 return snap.docs.map(d=>({...d.data(),key:d.id}));
};
window.pokedexRestoreChinese=async(list)=>{
 if(!user||!ready)throw Error('Entre e aguarde a sincronização das cartas chinesas.');
 if(!Array.isArray(list))throw Error('Backup chinês inválido.');
 const entries=new Map(list.map(raw=>{const c=validate(raw);return [key(c),c]}));
 if(entries.size>CAP)throw Error('Backup maior que o fichário.');
 const uid=user.uid,existing=await getDocsFromServer(refFor(uid)),previous=existing.docs.map(d=>({key:d.id,...d.data()}));
 const missing=[...entries].filter(([id])=>!previous.some(x=>x.key===id));
 let next=[...previous];for(const [id,c] of missing){if(count(next)+c.quantity>CAP||overlaps(c,next))throw Error('Backup excede a capacidade ou tem posições ocupadas. Revise as posições antes de restaurar.');next.push({...c,key:id})}
 const added=await runTransaction(db,async tx=>{
  const refs=missing.map(([id])=>doc(refFor(uid),id)),snaps=await Promise.all(refs.map(r=>tx.get(r)));
  if(user?.uid!==uid)throw Error('A conta mudou.');
  let n=0;missing.forEach(([,c],i)=>{if(!snaps[i].exists()){tx.set(refs[i],{...c,updatedAt:Date.now()});n++}});return n;
 });
 return {added,skipped:entries.size-added};
};
function wishKey(c){return c.set+':'+c.number+':'+c.finish}
function wishStorage(){return 'pokedex-chinese-wishes:'+ (user?.uid||'device')}
function loadWishes(){try{wishes=new Set(JSON.parse(localStorage.getItem(wishStorage())||'[]'))}catch{wishes=new Set()}}
function toggleWish(c){const k=wishKey(c);if(wishes.has(k))wishes.delete(k);else wishes.add(k);try{localStorage.setItem(wishStorage(),JSON.stringify([...wishes]))}catch{message('Lista de desejos indisponível para salvar neste navegador.')}renderCatalog()}
function norm(v){return String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s/g,'')}
function matchesOwned(c){return items.filter(x=>matchesCard(x,c))}
function fillManual(c){
 clearForm();$('cnManual').open=true;$('cnPid').value=c.pokemonId;$('cnName').value=c.name;$('cnSet').value=c.set;$('cnNumber').value=c.number;$('cnFinish').value='Poké Ball';$('cnImage').value='';
 $('cnTitle').scrollIntoView({behavior:'smooth',block:'center'});message('Selecione o acabamento correto. A imagem não é preenchida para uma variante sem referência confirmada.');
}
function showImage(c){
 const d=$('cnPreview');$('cnPreviewTitle').textContent=c.name+' · '+c.number;
 const img=$('cnPreviewImage');img.hidden=false;img.alt=c.name+' '+c.number;img.src=c.image;
 $('cnPreviewSource').href=sourceFor(c.set);$('cnPreviewNote').textContent='Confira o código da coleção e a numeração impressa.';
 img.onerror=()=>{img.hidden=true;$('cnPreviewNote').textContent='Imagem indisponível. Consulte a lista original; nenhuma imagem de outra carta foi usada.'};
 if(typeof d.showModal==='function')d.showModal();else window.open(c.image,'_blank','noopener');
}
function renderCatalog(){
 if(!$('cnCatalog'))return;
 const set=$('cnCatalogSet').value, wave=$('cnWave').value,q=norm($('cnCatalogSearch').value),rarity=$('cnRarity').value,finish=$('cnFilterFinish').value,state=$('cnState').value;
 $('cnWave').hidden=set!=='151C';$('cnWaveLabel').hidden=set!=='151C';
 const all=CATALOG.filter(c=>(!set||c.set===set)&&waveMatch(c,set==='151C'?wave:''));
 const owned=new Map();for(const c of all){const qty=count(matchesOwned(c));if(qty)owned.set(wishKey(c),qty)}
 $('cnProgress').textContent=owned.size+' / '+all.length+' versões do catálogo registradas'+(!ready?' (aguardando sincronização)':'');
 const filtered=all.filter(c=>{const k=wishKey(c),has=owned.has(k);return (!q||norm([c.name,c.number,c.set,c.artist,c.pokemonId,'#'+String(c.pokemonId).padStart(4,'0'),SETS[c.set]].join(' ')).includes(q))&&(!rarity||c.rarity===rarity)&&(!finish||c.finish===finish)&&(!state||state==='owned'&&has||state==='missing'&&!has||state==='wish'&&wishes.has(k));});
 const pages=Math.max(1,Math.ceil(filtered.length/PAGE_SIZE));page=Math.min(page,pages-1);
 $('cnResults').textContent=filtered.length+' resultado(s) · Página '+(page+1)+' de '+pages;
 $('cnPrev').disabled=page===0;$('cnNext').disabled=page>=pages-1;
 const target=$('cnCatalog');target.replaceChildren();
 if(!filtered.length)target.append(el('p','muted','Nenhuma carta corresponde aos filtros.'));
 for(const c of filtered.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE)){
  const k=wishKey(c),mine=matchesOwned(c),qty=owned.get(k)||0;
  const item=el('article','cn-card'+(qty?' cn-owned':''));
  const visual=el('button','cn-art');visual.type='button';visual.setAttribute('aria-label','Ampliar '+c.name+' '+c.number);visual.onclick=()=>showImage(c);
  const img=el('img');img.src=c.image;img.alt=c.name+' '+c.number;img.loading='lazy';img.referrerPolicy='no-referrer';
  img.onerror=()=>{img.remove();visual.append(el('span','cn-noimage','Imagem indisponível'));};visual.append(img);item.append(visual);
  const desc=el('div','cn-card-info');desc.append(el('strong','',c.name),el('small','',SETS[c.set]+' · '+c.number),el('small','',rarityNames[c.rarity]+' · '+finishNames[c.finish]));if(c.artist)desc.append(el('small','',c.artist));
  if(qty)desc.append(el('span','cn-owned-label','Tenho · '+qty+' un.'));
  item.append(desc);
  const buttons=el('div','cn-card-buttons'), b=el('button',qty?'':'primary',qty?'Editar':'Tenho esta carta');b.type='button';b.dataset.cnRegister='1';b.disabled=!ready||busy;
  b.onclick=()=>{if(mine.length){if(mine.length>1){$('cnSearch').value=c.number;render();$('cnItems').scrollIntoView({behavior:'smooth'});message('Há vários registros anteriores para este número. Confira na lista.');}else edit(mine[0]);}else if(confirm('Registrar 1 unidade de '+c.name+' ('+c.set+' '+c.number+')?'))persist({...c,quantity:1,slot:0});};
  const w=el('button','cn-wish',wishes.has(k)?'★':'☆');w.type='button';w.setAttribute('aria-pressed',String(wishes.has(k)));w.setAttribute('aria-label',wishes.has(k)?'Remover dos desejos':'Adicionar aos desejos');w.onclick=()=>toggleWish(c);buttons.append(b,w);item.append(buttons);
  if(c.set==='151C'&&parseInt(c.number)<=151&&['Common','Uncommon','Rare'].includes(c.rarity)){const more=el('button','cn-alternate','Outra variante');more.type='button';more.disabled=!ready;more.onclick=()=>fillManual(c);item.append(more)}
  target.append(item);
 }
}
function start(){
 $('chinaSection').innerHTML=`<div class="cn-panel">
 <div class="cn-top"><div><h2>Fichário 8 · Azul — cartas chinesas</h2><p class="muted small">Coleção independente da Pokédex em português.</p></div><strong id="cnTotal">0 / 160 cartas</strong></div>
 <div class="cn-meter"><i id="cnMeter"></i></div><p id="cnStatus" class="tcg-notice" role="status">Entre na conta Firebase para cadastrar cartas.</p>
 <section class="cn-catalog-section">
 <div class="cn-list-header"><h2>Catálogo de cartas chinesas</h2><strong id="cnProgress" class="small"></strong></div>
 <div class="cn-catalog-controls">
 <label>Coleção<select id="cnCatalogSet"></select></label>
 <label id="cnWaveLabel" hidden>Edição 151<select id="cnWave" hidden><option value="">Todas</option><option>Journey</option><option>Hope</option><option>Surprise</option><option>Gathering</option></select></label>
 <label>Busca<input id="cnCatalogSearch" type="search" placeholder="Nome, número, Pokédex ou artista"></label>
 <label>Raridade<select id="cnRarity"><option value="">Todas</option></select></label>
 <label>Acabamento<select id="cnFilterFinish"><option value="">Todos</option></select></label>
 <label>Minha coleção<select id="cnState"><option value="">Todas</option><option value="owned">Tenho</option><option value="missing">Faltantes</option><option value="wish">Lista de desejos</option></select></label>
 </div>
 <p class="muted small">Compare o número impresso antes de registrar. Collect 151: imagens de referência da numeração base e secreta; variantes paralelas podem ser cadastradas separadamente. O filtro de edição distingue as exclusivas conhecidas. Desejos ficam neste aparelho.</p>
 <div class="cn-list-header"><span id="cnResults" class="muted small"></span><div class="cn-paging"><button id="cnPrev" type="button">Anterior</button><button id="cnNext" type="button">Próxima</button></div></div>
 <div id="cnCatalog" class="cn-catalog-grid"></div>
 <p class="muted small">Imagens e numeração: <a href="https://www.ebicollectibles.com/sets/chinese/gem-vol-7" target="_blank" rel="noopener noreferrer">EBI Collectibles</a>. Créditos de artistas: <a href="https://tcgguy.com/blogs/card-lists/pokemon-gem-pack-vol-7-card-list" target="_blank" rel="noopener noreferrer">TCGGuy (Vol. 7)</a>. Imagens externas requerem internet.</p>
 </section>
 <dialog id="cnPreview" class="cn-preview"><div class="cn-list-header"><strong id="cnPreviewTitle"></strong><button id="cnPreviewClose" type="button">Fechar</button></div><img id="cnPreviewImage" referrerpolicy="no-referrer"><p id="cnPreviewNote" class="small muted"></p><a id="cnPreviewSource" target="_blank" rel="noopener noreferrer">Consultar lista de referência</a></dialog>
 <details id="cnManual"><summary>Cadastro manual / editar carta</summary><h2 id="cnTitle">Cadastrar carta</h2>
 <form id="cnForm" class="cn-form">
 <label>Pokédex nacional<input id="cnPid" type="number" min="1" max="1025" required placeholder="1019"></label>
 <label>Nome da carta<input id="cnName" maxlength="100" required placeholder="Hydrapple"></label>
 <label>Código da coleção<input id="cnSet" maxlength="30" required value="CBB7C"></label>
 <label>Número da carta<input id="cnNumber" maxlength="30" required placeholder="2801/07"></label>
 <label>Acabamento<select id="cnFinish"></select></label>
 <label>Quantidade<input id="cnQty" type="number" min="1" max="160" required value="1"></label>
 <label>Posição inicial (opcional)<input id="cnSlot" type="number" min="1" max="160" placeholder="1 a 160"></label>
 <label>URL da imagem (opcional)<input id="cnImage" type="url" maxlength="1000" placeholder="https://…"></label>
 <div class="wide cn-actions"><button id="cnSave" class="primary" type="submit" disabled>Salvar carta</button><button id="cnCancel" class="hidden" type="button">Cancelar edição</button></div>
 </form></details><div class="cn-list-header"><h2>Minhas cartas chinesas</h2><input id="cnSearch" type="search" aria-label="Buscar cartas chinesas" placeholder="Pesquisar nome, coleção ou número"></div><div id="cnItems"></div></div>`;
 FINISHES.forEach(f=>{$('cnFinish').add(new Option(finishNames[f],f));$('cnFilterFinish').add(new Option(finishNames[f],f))});
 $('cnCatalogSet').add(new Option('Todas as coleções',''));Object.entries(SETS).forEach(([k,v])=>$('cnCatalogSet').add(new Option(v,k)));$('cnCatalogSet').value='CBB7C';
 Object.entries(rarityNames).forEach(([k,v])=>$('cnRarity').add(new Option(v,k)));
 for(const id of ['cnCatalogSet','cnWave','cnCatalogSearch','cnRarity','cnFilterFinish','cnState'])$(id).oninput=()=>{page=0;renderCatalog()};
 $('cnPrev').onclick=()=>{page--;renderCatalog()};$('cnNext').onclick=()=>{page++;renderCatalog()};
 $('cnPreviewClose').onclick=()=>$('cnPreview').close();loadWishes();
 $('cnForm').onsubmit=save;$('cnCancel').onclick=()=>clearForm();$('cnSearch').oninput=render;
 $('cnPid').onchange=()=>{if(!$('cnName').value)$('cnName').value=window.pokedexName?.(Number($('cnPid').value))||''};
 render();
 const wait=setInterval(()=>{try{
  const app=getApp();db=getFirestore(app);clearInterval(wait);
  onAuthStateChanged(getAuth(app),u=>{
   if(unsub)unsub();unsub=null;user=u;items=[];ready=false;loadWishes();clearForm();render();
   if(!u){message('Entre na conta Firebase para cadastrar cartas chinesas.');return}
   message('Sincronizando fichário chinês…');
   const uid=u.uid;
   unsub=onSnapshot(refFor(uid),snap=>{
    if(user?.uid!==uid)return;
    items=snap.docs.map(d=>({...d.data(),key:d.id}));ready=true;render();message('Cartas chinesas sincronizadas.');
   },e=>{ready=false;render();message('Não foi possível acessar o fichário chinês: '+e.message+'. Confira as regras Firebase do guia de atualização.')});
  });
 }catch{}},250);
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
