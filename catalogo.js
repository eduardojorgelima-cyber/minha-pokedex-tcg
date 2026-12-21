import {getApp} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import {getAuth,onAuthStateChanged} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import {getFirestore,collection,doc,getDoc,getDocs,getDocFromServer,getDocsFromServer,query,where,runTransaction,onSnapshot,setDoc,deleteDoc,writeBatch} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';

/* Catálogo de cartas, cadastro de versões e coleção pública — V2.5.0 */
const $ = id => document.getElementById(id);
const idOk = s => /^[a-zA-Z0-9_.-]{1,180}$/.test(s);
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const num = s => String(s || '').toUpperCase().replace(/^([A-Z]*)0+(?=\d)/, '$1');
const base = location.origin + location.pathname;
const DATA_ROOT = 'https://raw.githubusercontent.com/PokemonTCG/pokemon-tcg-data/master/';
const SIZE = 24;

let db, auth, user = null, owned = [], unsub = null;
let current = {id: 1, name: 'Bulbasaur'}, cards = [], page = 0, searchSeq = 0, ownedReady = false;
let itemCache = new Map();
const pendingData = new Map();

function addEl(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
function msg(s) { $('tcgMessage').textContent = s; }
function toast(s) { window.dispatchEvent(new CustomEvent('pokedex:toast', {detail: s})); }
function speciesName(id) { return (window.pokedexName && window.pokedexName(id)) || ''; }
// Quantidade total e versão são persistidas na mesma transação.
function countInt(v){const n=Number(v);return Number.isInteger(n)&&n>=0?n:0}
function totalAfter(manual,identified,oldQty,newQty,mode){
 const total=Math.max(countInt(manual),identified),delta=newQty-oldQty,nextIdentified=identified+delta;
 if(!Number.isInteger(nextIdentified)||nextIdentified<0)throw Error('Quantidade inconsistente.');
 const next=mode==='identify'?total:total+delta;
 if(nextIdentified>next)throw Error('Não há cartas sem versão suficientes. Escolha Nova aquisição ou ajuste a quantidade total.');
 if(next<0||next>9999)throw Error('O total deve ficar entre 0 e 9999.');
 return next;
}
function sameRow(a,b){return a.exists()===b.exists()&&(!a.exists()||['qty','note','updatedAt'].every(k=>a.data()[k]===b.data()[k]))}
async function speciesState(uid,pid){
 const ref=doc(db,'users',uid,'cards',String(pid));
 const base=await getDocFromServer(ref);
 const versions=await getDocsFromServer(query(collection(db,'users',uid,'ownedCards'),where('pokemonId','==',pid)));
 return {ref,base,versions,identified:versions.docs.reduce((sum,d)=>sum+countInt(d.data().quantity),0)};
}
async function commitVersion(uid,pid,key,expected,answer,c){
 const state=await speciesState(uid,pid);
 const ref=doc(db,'users',uid,'ownedCards',key);
 if(user?.uid!==uid)throw Error('A conta mudou. Abra a carta novamente.');
 await runTransaction(db,async tx=>{
   const [species,version]=await Promise.all([tx.get(state.ref),tx.get(ref)]);
   if(!sameRow(state.base,species)||version.exists()!==!!expected||(expected&&(countInt(version.data().quantity)!==countInt(expected.quantity)||version.data().updatedAt!==expected.updatedAt)))throw Error('A coleção mudou em outro dispositivo. Reabra a carta e tente novamente.');
   const actual=countInt(version.data()?.quantity),nextQty=answer.remove?0:answer.quantity;
   const total=totalAfter(species.data()?.qty,state.identified,actual,nextQty,answer.mode);
   const stamp=Math.max(Date.now(),countInt(species.data()?.updatedAt)+1);
   tx.set(state.ref,{qty:total,note:String(species.data()?.note||'').slice(0,1500),updatedAt:stamp});
   if(answer.remove)tx.delete(ref);
   else tx.set(ref,{pokemonId:pid,catalogId:c.catalogId,name:String(c.name||c.catalogId),image:c.image||'',quantity:nextQty,binder:answer.binder,position:answer.position,updatedAt:stamp});
 });
}


/* ---------- coleção do usuário ---------- */
function emitOwned() {
  const counts = {};
  for (const c of owned) {
    const n = Number(c.pokemonId), q = Number(c.quantity);
    if (Number.isInteger(n) && n >= 1 && n <= 1025 && Number.isInteger(q) && q > 0) { counts[n] ??= {quantity: 0, versions: 0}; counts[n].quantity += q; counts[n].versions++; }
  }
  window.dispatchEvent(new CustomEvent('pokedex:owned', {detail: {counts, ready: ownedReady}}));
  refreshBadges();
}
function ownedQuantity(cardId) {
  return owned.filter(x => x.catalogId === cardId && (current.id === 0 || Number(x.pokemonId) === current.id)).reduce((a, x) => a + (Number(x.quantity) || 0), 0);
}
function refreshBadges() {
  for (const [cardId, item] of itemCache) {
    const q = ownedQuantity(cardId);
    item.root.classList.toggle('registered', q > 0);
    item.badge.textContent = q ? '✓ ' + q + (q > 1 ? ' unidades' : ' unidade') : ownedReady ? 'Não registrada' : user ? 'Consultando…' : 'Entre para consultar';
    item.btn.textContent = q ? 'Editar quantidade' : 'Tenho esta carta';
    item.btn.classList.toggle('primary', !q);
    item.btn.disabled = !!user && !ownedReady;
  }
  if ($('tcgResults') && cards.length && $('tcgOwnFilter').value !== 'all' && ownedReady) renderCatalog(true);
  else updateCounter();
}
function updateCounter() {
  if (!cards.length) return;
  const have = ownedReady ? cards.filter(c => ownedQuantity(c.id) > 0).length : null;
  $('tcgCount').textContent = cards.length + ' cartas encontradas' + (have === null ? '' : ' · ' + have + ' já registrada' + (have === 1 ? '' : 's')) + '. Confira edição e número.';
}

/* ---------- imagens: fonte principal primeiro, alternativa só se falhar ---------- */
async function dataJSON(url) {
  if (pendingData.has(url)) return pendingData.get(url);
  const task = (async () => {
    const cache = await (globalThis.caches?.open('pokedex-tcg-data-v22').catch(() => null));
    const cached = await cache?.match(url);
    if (cached) { try { return await cached.json(); } catch {} }
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(url, {signal: controller.signal}); if (!res.ok) throw Error('HTTP ' + res.status);
      const copy = res.clone(); const data = await res.json();
      if (cache) await cache.put(url, copy).catch(() => {});
      return data;
    } finally { clearTimeout(timer); }
  })();
  pendingData.set(url, task);
  try { return await task; } catch (e) { pendingData.delete(url); throw e; }
}
function cardParts(c) { const id = String(c.id || c.catalogId || ''); const i = id.lastIndexOf('-'); return i > 0 ? [id.slice(0, i), id.slice(i + 1)] : []; }
async function alternate(c) {
  const [setId, number] = cardParts(c); if (!setId || !number) return [];
  const [dex, sets] = await Promise.all([dataJSON('https://api.tcgdex.net/v2/en/sets/' + encodeURIComponent(setId)), dataJSON(DATA_ROOT + 'sets/en.json')]);
  const matches = sets.filter(s => norm(s.name) === norm(dex.name)); if (matches.length !== 1) return [];
  const source = await dataJSON(DATA_ROOT + 'cards/en/' + encodeURIComponent(matches[0].id) + '.json');
  const hits = source.filter(x => num(x.number) === num(number) && norm(x.name) === norm(c.name)); if (hits.length !== 1) return [];
  return [hits[0].images?.small, hits[0].images?.large].filter(x => typeof x === 'string' && x.startsWith('https://images.pokemontcg.io/'));
}
function primaryImages(raw) {
  try {
    const u = new URL(raw); if (u.protocol !== 'https:') return [];
    if (u.hostname !== 'assets.tcgdex.net') return [u.href];
    const root = u.origin + u.pathname.replace(/\/(low|high)\.(webp|png)$/i, '').replace(/\/$/, '');
    return ['low.webp', 'low.png', 'high.webp', 'high.png'].map(s => root + '/' + s);
  } catch { return []; }
}
function imageElement(c) {
  const box = addEl('div', 'tcg-image-recovery'); box.dataset.imageState = 'pending';
  const frame = addEl('div', 'img-frame');
  const img = document.createElement('img'); img.alt = 'Carta ' + (c.name || c.catalogId || c.id); img.referrerPolicy = 'no-referrer'; img.decoding = 'async';
  frame.append(img);
  const status = addEl('small', '', 'Carregando imagem…'); status.setAttribute('role', 'status');
  const retry = addEl('button', '', 'Tentar novamente'); retry.type = 'button'; retry.hidden = true;
  const zoom = addEl('button', 'zoom-btn', 'Ampliar'); zoom.type = 'button'; zoom.hidden = true;
  let generation = 0, loaded = '', timer;
  function run() {
    const token = ++generation; clearTimeout(timer);
    img.hidden = false; retry.hidden = true; zoom.hidden = true; box.dataset.imageState = 'pending'; status.textContent = 'Carregando imagem…';
    const urls = [...new Set(primaryImages(c.image))]; let i = 0, altTried = false;
    function next() {
      if (token !== generation) return; clearTimeout(timer);
      if (i < urls.length) { img.src = urls[i++]; timer = setTimeout(next, 8000); return; }
      if (!altTried) {
        altTried = true;
        alternate(c).then(list => { if (token !== generation) return; for (const u of list) if (!urls.includes(u)) urls.push(u); next(); }).catch(() => { if (token === generation) next(); });
        return;
      }
      img.hidden = true; box.dataset.imageState = 'missing'; status.textContent = 'Imagem indisponível nas fontes'; retry.hidden = false;
    }
    img.onload = () => { if (token !== generation) return; clearTimeout(timer); loaded = img.currentSrc || img.src; status.textContent = ''; box.dataset.imageState = 'available'; zoom.hidden = false; retry.hidden = true; };
    img.onerror = next; next();
  }
  retry.onclick = run;
  zoom.onclick = () => {
    if (!loaded) return;
    const overlay = addEl('dialog', 'tcg-zoom'); const full = document.createElement('img'); full.src = loaded; full.alt = img.alt;
    const close = addEl('button', '', 'Fechar'); close.onclick = () => overlay.close();
    overlay.addEventListener('close', () => overlay.remove(), {once: true});
    overlay.addEventListener('click', e => { if (e.target === overlay) overlay.close(); });
    overlay.append(full, close); document.body.append(overlay); overlay.showModal();
  };
  box.append(frame, status, retry, zoom); run(); return box;
}

/* ---------- janela de cadastro (substitui os três prompt()) ---------- */
function askRegister({card, old}) {
  return new Promise(resolve => {
    const dlg = addEl('dialog', 'reg-dialog');
    const form = addEl('form'); form.method = 'dialog';
    const head = addEl('div', 'reg-head');
    if (card.image || old?.image) head.append(imageElement({name: card.name, image: card.image || old.image, id: card.catalogId || card.id}));
    const text = addEl('div');
    text.append(addEl('h2', '', old ? 'Editar carta' : 'Registrar carta'), addEl('strong', '', card.name || card.catalogId), addEl('small', '', card.catalogId + (speciesName(card.pokemonId) ? ' · ' + speciesName(card.pokemonId) : '')));
    head.append(text);

    const qtyLabel = addEl('label', '', 'Quantidade desta versão');
    const stepper = addEl('div', 'stepper');
    const minus = addEl('button', '', '−'); minus.type = 'button'; minus.setAttribute('aria-label', 'Diminuir');
    const q = document.createElement('input'); q.type = 'number'; q.min = 1; q.max = 9999; q.value = String(old?.quantity || card.quantity || 1);
    const plus = addEl('button', '', '+'); plus.type = 'button'; plus.setAttribute('aria-label', 'Aumentar');
    minus.onclick = () => { q.value = Math.max(1, (Number(q.value) || 1) - 1); };
    plus.onclick = () => { q.value = Math.min(9999, (Number(q.value) || 0) + 1); };
    stepper.append(minus, q, plus); qtyLabel.append(stepper);

    const modeLabel=addEl('label','reg-mode','Como contabilizar esta alteração?');
    const mode=document.createElement('select');mode.required=true;
    mode.append(new Option('Selecione uma opção',''),new Option('Compra ou saída de cartas físicas','physical'),new Option('Identificar / desidentificar cartas já contadas','identify'));modeLabel.append(mode);
    const modeHelp=addEl('small','muted','Uma identificação altera apenas a versão, sem aumentar ou diminuir a quantidade total.');modeLabel.append(modeHelp);
    const syncMode=()=>{const delta=Number(q.value)-countInt(old?.quantity);modeLabel.hidden=delta===0;mode.required=delta!==0;mode.options[1].textContent=delta>=0?'Nova aquisição (somar ao total)':'Retirar cartas da coleção (reduzir total)';mode.options[2].textContent=delta>=0?'Identificar cartas existentes (manter total)':'Retirar apenas a identificação (manter total)'};
    q.addEventListener('input',syncMode);minus.addEventListener('click',syncMode);plus.addEventListener('click',syncMode);syncMode();
    const binderLabel = addEl('label', '', 'Álbum / binder (opcional)'); const binder = document.createElement('input'); binder.maxLength = 100; binder.value = old?.binder || (window.pokedexBinder&&card.pokemonId ? 'Fichário '+window.pokedexBinder(card.pokemonId).number+' · '+window.pokedexBinder(card.pokemonId).color : ''); binderLabel.append(binder);
    const posLabel = addEl('label', '', 'Página e posição (opcional)'); const pos = document.createElement('input'); pos.maxLength = 100; pos.value = old?.position || ''; posLabel.append(pos);
    const error = addEl('p', 'reg-error'); error.setAttribute('role', 'alert');

    const actions = addEl('div', 'bottom');
    const cancel = addEl('button', '', 'Cancelar'); cancel.type = 'button';
    let remove = null;
    if (old) { remove = addEl('button', 'danger', 'Excluir'); remove.type = 'button'; }
    const save = addEl('button', 'primary', 'Salvar'); save.type = 'submit';
    actions.append(cancel); if (remove) actions.append(remove); actions.append(save);
    form.append(head, qtyLabel, modeLabel, binderLabel, posLabel, error, actions); dlg.append(form);

    let result = null;
    cancel.onclick = () => dlg.close();
    if (remove) remove.onclick = () => {
      const choice=prompt('Excluir a versão: digite 1 para retirar as cartas físicas do total, ou 2 para remover apenas a identificação (manter o total).');
      if(choice!=='1'&&choice!=='2')return;
      result={remove:true,mode:choice==='1'?'physical':'identify'};dlg.close();
    };
    form.onsubmit = e => {
      e.preventDefault(); const n = Number(q.value);
      if (!Number.isInteger(n) || n < 1 || n > 9999) { error.textContent = 'Informe uma quantidade inteira entre 1 e 9999.'; q.focus(); return; }
      if(n!==countInt(old?.quantity)&&!mode.value){error.textContent='Escolha como contabilizar a alteração.';return;}
      result = {quantity: n, mode:mode.value||'identify', binder: binder.value.trim().slice(0, 100), position: pos.value.trim().slice(0, 100)}; dlg.close();
    };
    dlg.addEventListener('close', () => { dlg.remove(); resolve(result); }, {once: true});
    document.body.append(dlg); dlg.showModal(); q.focus(); q.select();
  });
}

/* ---------- busca no catálogo ---------- */
function variants(name) {
  const list = [name, name.replace(/[♀♂.'’:]/g, '').replace(/\s+/g, ' ').trim(), name.replace(/\s*[♀♂]/, '').trim()];
  return [...new Set(list.filter(Boolean))];
}
async function listCards(q, artist, signal) {
  const params = new URLSearchParams();
  if (q) params.set('name', q);
  if (artist) params.set('illustrator', artist);
  params.set('category', 'Pokemon');
  const res = await fetch('https://api.tcgdex.net/v2/en/cards?' + params, {signal});
  if (!res.ok) throw Error('HTTP ' + res.status);
  const data = await res.json(); if (!Array.isArray(data)) throw Error('Resposta inesperada');
  return data.filter(x => x.id);
}
async function search() {
  const seq = ++searchSeq; tab('catalog'); cards = []; page = 0; itemCache = new Map();
  $('tcgTitle').textContent = current.id ? '#' + String(current.id).padStart(4, '0') + ' ' + current.name : 'Catálogo por ilustrador';
  $('tcgResults').replaceChildren(); $('tcgMore').classList.add('hidden'); $('tcgCount').textContent = '';
  const q = $('tcgQuery').value.trim(), artist = $('tcgArtist').value.trim();
  if (!q && !artist) { msg('Digite o nome de uma carta ou de um ilustrador.'); return; }
  msg('Consultando catálogo…'); $('tcgSearch').disabled = true;
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20000);
  try {
    let data = [];
    // Nomes compostos (Mr. Mime, Nidoran ♀…) são tentados em mais de uma grafia até haver resultado.
    for (const term of (q ? variants(q) : [''])) { data = await listCards(term, artist, controller.signal); if (data.length || seq !== searchSeq) break; }
    if (seq !== searchSeq) return;
    cards = [...new Map(data.map(x => [x.id, x])).values()];
    if (!cards.length) { msg('Nenhuma carta encontrada. Tente outra grafia do nome ou do ilustrador (o catálogo usa nomes em inglês).'); return; }
    msg(''); renderCatalog(); updateCounter();
  } catch (e) { if (seq === searchSeq) msg(e.name === 'AbortError' ? 'O catálogo demorou demais para responder. Tente novamente.' : 'Não foi possível consultar o catálogo: ' + e.message); }
  finally { clearTimeout(timer); if (seq === searchSeq) $('tcgSearch').disabled = false; }
}
async function getCardInfo(c) { return dataJSON('https://api.tcgdex.net/v2/en/cards/' + encodeURIComponent(c.id)); }

function createItem(c, selection, withArtist) {
  const root = addEl('div', 'tcg-item'); root.dataset.cardId = c.id;
  const badge = addEl('small', 'owned-badge', '');
  const name = addEl('strong', 'tcg-card-name', c.name || c.id);
  const code = addEl('small', 'tcg-code', c.id);
  const artist = addEl('small', 'tcg-artist-line', '');
  const btn = addEl('button', 'register-card', 'Tenho esta carta'); btn.type = 'button';
  btn.onclick = () => registerResult(c, selection, btn);
  root.append(badge, imageElement(c), name, code, artist, btn);
  if (withArtist) getCardInfo(c).then(d => { artist.textContent = [d.illustrator, d.set?.name].filter(Boolean).join(' · '); }).catch(() => {});
  return {root, badge, btn};
}
function renderCatalog(keepPage) {
  const area = $('tcgResults'), selection = {...current}, withArtist = !!$('tcgArtist').value.trim();
  const f =ownedReady ? $('tcgOwnFilter').value : 'all';
  const visible = cards.filter(c => f === 'all' || (f === 'owned') === (ownedQuantity(c.id) > 0));
  const shown = visible.slice(0, (page + 1) * SIZE);
  for (const c of shown) if (!itemCache.has(c.id)) itemCache.set(c.id, createItem(c, selection, withArtist));
  area.replaceChildren(...shown.map(c => itemCache.get(c.id).root));
  if (!shown.length) area.append(addEl('p', 'muted empty', f === 'owned' ? 'Você ainda não registrou nenhuma carta deste resultado.' : 'Todas as cartas deste resultado já estão registradas.'));
  $('tcgMore').classList.toggle('hidden', shown.length >= visible.length);
  for (const c of shown) { const it = itemCache.get(c.id); const q = ownedQuantity(c.id); it.root.classList.toggle('registered', q > 0); it.badge.textContent = q ? '✓ ' + q + (q > 1 ? ' unidades' : ' unidade') : ownedReady ? 'Não registrada' : user ? 'Consultando…' : 'Entre para consultar'; it.btn.textContent = q ? 'Editar quantidade' : 'Tenho esta carta'; it.btn.classList.toggle('primary', !q); it.btn.disabled = !!user && !ownedReady; }
  if (!keepPage) updateCounter();
}

/* ---------- cadastro ---------- */
async function registerResult(c, selection, btn) {
  if (!user) { msg('Entre com sua conta antes de cadastrar cartas.'); return; }
  if (!ownedReady) { msg('Aguarde a consulta das cartas já cadastradas.'); return; }
  btn.disabled = true; const uid = user.uid;
  try {
    const existing = owned.filter(x => x.catalogId === c.id && (!selection.id || Number(x.pokemonId) === selection.id));
    if (existing.length === 1) { await saveCard(existing[0]); return; }
    const info = await getCardInfo(c);
    const ids = [...new Set((Array.isArray(info.dexId) ? info.dexId : []).map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= 1025))];
    if (user?.uid !== uid) return;
    let n = selection.id;
    if (n && !ids.includes(n)) {
      if (ids.length) { msg('Esta carta pertence a outro Pokémon. Abra a espécie correta ou pesquise por ilustrador.'); return; }
      if (!confirm('O catálogo não informa o número nacional. Confirma que esta carta pertence a #' + n + ' ' + selection.name + '?')) return;
    }
    if (!n) {
      if (ids.length === 1) n = ids[0];
      else if (ids.length > 1) {
        const raw = prompt('Escolha o número nacional desta carta: ' + ids.join(', ')); if (raw === null) return;
        n = Number(raw); if (!ids.includes(n)) { msg('Número não corresponde à carta.'); return; }
      } else { msg('O catálogo não informa o número nacional. Abra o Pokémon na Pokédex e cadastre a versão por lá.'); return; }
    }
    await saveCard({catalogId: c.id, name: c.name || info.name, image: c.image || info.image, pokemonId: n, quantity: 1});
  } catch (e) { msg('Não foi possível conferir esta carta: ' + e.message); }
  finally { btn.disabled = !!user && !ownedReady; refreshBadges(); }
}
async function saveCard(c) {
  if (!user) { msg('Entre com sua conta antes de cadastrar cartas.'); return; }
  if (!ownedReady) { msg('Aguarde a sincronização das cartas cadastradas.'); return; }
  const pid = Number(c.pokemonId);
  if (!Number.isInteger(pid) || pid < 1 || pid > 1025) { msg('Selecione um Pokémon da Pokédex para cadastrar.'); return; }
  if (!idOk(c.catalogId)) { msg('Identificador de carta inválido.'); return; }
  const key = `${String(pid).padStart(4, '0')}_${c.catalogId}`; const old = owned.find(x => x.key === key);
  const uid = user.uid;
  const answer = await askRegister({card: {...c, pokemonId: pid}, old}); if (!answer || user?.uid !== uid) return;
  try {
    await commitVersion(uid,pid,key,old,answer,c);
    toast(answer.remove?'Versão excluída.':'Carta salva na coleção.');
    msg('Alteração sincronizada. Para atualizar o link público, use Publicar coleção.');
  }catch(e){msg('Não foi possível salvar. Nenhuma alteração parcial foi gravada: '+e.message);toast('Falha na gravação. Confira a mensagem.')}
}
async function removeCard(c) {
  if(!user||!ownedReady){msg('Entre e aguarde a sincronização.');return}
  const choice=prompt('Digite 1 para retirar as cartas físicas ou 2 para remover apenas a identificação.');
  if(choice!=='1'&&choice!=='2')return;
  try{await commitVersion(user.uid,Number(c.pokemonId),c.key,c,{remove:true,mode:choice==='1'?'physical':'identify'},c);toast('Versão excluída.');msg('Versão excluída. Republique a coleção se desejar atualizar o link.')}
  catch(e){msg('Não foi possível excluir: '+e.message)}
}
function manualAdd() {
  if (!current.id) { msg('Abra um Pokémon da Pokédex para cadastro manual.'); return; }
  const catalogId = $('manualId').value.trim(), name = $('manualName').value.trim() || current.name, image = $('manualImage').value.trim();
  if (!idOk(catalogId)) { msg('Informe um identificador com letras, números, hífen ou sublinhado.'); return; }
  if (image && !/^https:\/\//i.test(image)) { msg('A URL da imagem deve começar com https://'); return; }
  saveCard({catalogId, name, image, pokemonId: current.id, quantity: 1});
}

/* ---------- minhas cartas ---------- */
function openOwned() { searchSeq++; $('tcgSearch').disabled=false; cards = []; page = 0; itemCache = new Map(); $('tcgResults').replaceChildren(); $('tcgMore').classList.add('hidden'); $('tcgTitle').textContent = 'Minhas cartas cadastradas'; $('tcgDialog').showModal(); tab('owned'); }
function renderOwned() {
  const area = $('tcgOwned'); area.replaceChildren();
  const items = owned.filter(c => current.id === 0 || Number(c.pokemonId) === current.id).sort((a, b) => a.pokemonId - b.pokemonId);
  const total = items.reduce((a, c) => a + (Number(c.quantity) || 0), 0);
  area.append(addEl('p', 'tcg-notice', items.length ? `${items.length} versões · ${total} cartas` : 'Nenhuma versão cadastrada para esta seleção.'));
  for (const c of items) {
    const row = addEl('div', 'tcg-owned'); if (c.image) row.append(imageElement(c));
    const details = addEl('div');
    details.append(addEl('strong', '', `${c.name} · ${c.catalogId}`), addEl('small', '', `#${c.pokemonId} ${speciesName(c.pokemonId)} · ${c.quantity} unidade(s) · ${c.binder || 'Sem álbum'} ${c.position || ''}`));
    const edit = addEl('button', '', 'Editar'); edit.onclick = () => saveCard(c);
    const del = addEl('button', 'danger', 'Excluir'); del.onclick = async () => { await removeCard(c); };
    row.append(details, edit, del); area.append(row);
  }
}
function tab(t) {
  $('tcgCatalog').classList.toggle('hidden', t !== 'catalog'); $('tcgOwned').classList.toggle('hidden', t !== 'owned');
  $('tcgTabCatalog').classList.toggle('primary', t === 'catalog'); $('tcgTabOwned').classList.toggle('primary', t === 'owned');
  if (t === 'owned') renderOwned();
}

/* Backup de versões: exportação autenticada e restauração explícita sem sobrescrever cartas existentes. */
window.pokedexExportVersions=async()=>{
 if(!user||!ownedReady)throw Error('Entre e aguarde a sincronização das versões.');
 const uid=user.uid;
 const snap=await getDocsFromServer(collection(db,'users',uid,'ownedCards'));
 if(user?.uid!==uid)throw Error('A conta foi alterada.');
 return snap.docs.map(d=>({key:d.id,...d.data()}));
};
function validBackupVersion(c){
 const pid=Number(c?.pokemonId),quantity=Number(c?.quantity),catalogId=String(c?.catalogId||'');
 if(!Number.isInteger(pid)||pid<1||pid>1025||!Number.isInteger(quantity)||quantity<1||quantity>9999||!idOk(catalogId))throw Error('Versão inválida no backup.');
 const image=String(c.image||'');if(image&&!/^https:\/\//i.test(image))throw Error('Imagem inválida no backup.');
 return {pokemonId:pid,catalogId,quantity,name:String(c.name||catalogId).slice(0,200),image,binder:String(c.binder||'').slice(0,100),position:String(c.position||'').slice(0,100)};
}
window.pokedexRestoreVersions=async(obj)=>{
 if(!user||!ownedReady)throw Error('Entre e aguarde a sincronização.');
 if(!Array.isArray(obj?.ownedCards))throw Error('Este backup não contém versões individuais.');
 const uid=user.uid,groups=new Map();
 for(const c of obj.ownedCards.map(validBackupVersion)){
   const key=String(c.pokemonId).padStart(4,'0')+'_'+c.catalogId;
   if(!groups.has(c.pokemonId))groups.set(c.pokemonId,new Map());
   groups.get(c.pokemonId).set(key,c);
 }
 let added=0,skipped=0,failed=[];
 for(const [pid,group] of groups){
   if(user?.uid!==uid)throw Error('A conta foi alterada. Restauração interrompida.');
   try{
     if(group.size>400)throw Error('Mais de 400 versões da espécie num backup; importe em lotes menores.');
     const state=await speciesState(uid,pid),entries=[...group],refs=entries.map(([key])=>doc(db,'users',uid,'ownedCards',key));
     const count=await runTransaction(db,async tx=>{
       const species=await tx.get(state.ref),snaps=await Promise.all(refs.map(ref=>tx.get(ref)));
       if(!sameRow(state.base,species))throw Error('Coleção alterada; repita a restauração.');
       const missing=entries.filter((_,i)=>!snaps[i].exists());
       if(!missing.length)return 0;
       const backupQty=countInt((obj.data||obj.rows||{})[pid]?.qty);
       const total=Math.max(countInt(species.data()?.qty),backupQty,state.identified+missing.reduce((n,[,c])=>n+c.quantity,0));
       if(total>9999)throw Error('Total excede 9999.');
       const stamp=Math.max(Date.now(),countInt(species.data()?.updatedAt)+1);
       tx.set(state.ref,{qty:total,note:String(species.data()?.note||'').slice(0,1500),updatedAt:stamp});
       entries.forEach(([,c],i)=>{if(!snaps[i].exists())tx.set(refs[i],{...c,updatedAt:stamp})});
       return missing.length;
     });
     added+=count;skipped+=group.size-count;
   }catch(e){failed.push('#'+pid+': '+e.message)}
 }
 return {added,skipped,failed};
};
/* ---------- publicação ---------- */
async function publish() {
  if (!user) { $('tcgPanelMessage').textContent = 'Entre com sua conta antes de compartilhar.'; return; }
  const name = $('tcgPublicName').value.trim() || 'Minha coleção Pokémon'; const btn = $('tcgPublish'); btn.disabled = true;
  $('tcgPanelMessage').textContent = 'Publicando uma cópia somente de leitura...';
  try {
    const target = collection(db, 'publicCollections', user.uid, 'cards'); const previous = await getDocs(target);
    const all = owned.filter(c => c.quantity > 0); const desired = new Set(all.map(c => c.key));
    const operations = [...previous.docs.filter(d => !desired.has(d.id)).map(d => ({type: 'delete', ref: d.ref})), ...all.map(c => ({type: 'set', ref: doc(target, c.key), data: {pokemonId: c.pokemonId, catalogId: c.catalogId, name: c.name, image: c.image || '', quantity: c.quantity}}))];
    for (let i = 0; i < operations.length; i += 400) { const batch = writeBatch(db); for (const op of operations.slice(i, i + 400)) { if (op.type === 'delete') batch.delete(op.ref); else batch.set(op.ref, op.data); } await batch.commit(); }
    await setDoc(doc(db, 'publicCollections', user.uid), {enabled: true, displayName: name.slice(0, 60), updatedAt: Date.now(), cardCount: all.length});
    $('tcgShareLink').value = `${base}?colecao=${encodeURIComponent(user.uid)}`;
    $('tcgPanelMessage').textContent = `Coleção publicada: ${all.length} versões de cartas. Compartilhe o link acima.`;
  } catch (e) { $('tcgPanelMessage').textContent = 'Falha ao publicar: ' + e.message; } finally { btn.disabled = false; }
}
async function unpublish() {
  if (!user) return; if (!confirm('Desativar o acesso público à sua coleção?')) return;
  try { await setDoc(doc(db, 'publicCollections', user.uid), {enabled: false, displayName: $('tcgPublicName').value.trim().slice(0, 60), updatedAt: Date.now(), cardCount: 0}); $('tcgShareLink').value = ''; $('tcgPanelMessage').textContent = 'Compartilhamento desativado. Seus registros privados permanecem intactos.'; }
  catch (e) { $('tcgPanelMessage').textContent = 'Erro: ' + e.message; }
}
async function showPublic(id) {
  if (!/^[a-zA-Z0-9_-]{1,180}$/.test(id)) return;
  document.querySelector('main').classList.add('hidden');
  const view = addEl('main', 'tcg-public');
  view.innerHTML = '<h1>Coleção Pokémon compartilhada</h1><p id="tcgPublicStatus">Carregando coleção...</p><div id="tcgPublicCards" class="tcg-list"></div><p><a href="./">Abrir minha Pokédex</a></p>';
  document.body.append(view);
  const timer = setInterval(async () => {
    try {
      const database = getFirestore(getApp()); clearInterval(timer);
      try {
        const profile = await getDoc(doc(database, 'publicCollections', id));
        if (!profile.exists() || !profile.data().enabled) { $('tcgPublicStatus').textContent = 'Coleção privada ou link indisponível.'; return; }
        view.querySelector('h1').textContent = profile.data().displayName || 'Coleção Pokémon';
        const snap = await getDocs(collection(database, 'publicCollections', id, 'cards'));
        $('tcgPublicStatus').textContent = `${snap.size} versões de cartas compartilhadas (somente leitura).`;
        for (const d of snap.docs) {
          const c = d.data(), item = addEl('div', 'tcg-item'); if (c.image) item.append(imageElement(c));
          item.append(addEl('small', '', `#${c.pokemonId} · ${c.name || ''} · ${c.catalogId || ''} · Quantidade: ${c.quantity || 1}`)); $('tcgPublicCards').append(item);
        }
      } catch (e) { $('tcgPublicStatus').textContent = 'Não foi possível abrir a coleção: ' + e.message; }
    } catch {}
  }, 250);
}

/* ---------- montagem da interface ---------- */
function start() {
  const dialog = document.createElement('dialog'); dialog.id = 'tcgDialog'; dialog.className = 'tcg-dialog';
  dialog.innerHTML = `
  <div class="tcg-head"><h2 id="tcgTitle">Cartas</h2><button class="tcg-close" id="tcgClose" aria-label="Fechar">✕</button></div>
  <p class="tcg-notice" id="tcgMessage"></p><p class="tcg-count" id="tcgCount"></p>
  <div class="tcg-tabs"><button id="tcgTabCatalog" class="primary">Buscar cartas</button><button id="tcgTabOwned">Minhas versões</button></div>
  <div id="tcgCatalog">
    <div class="tcg-form">
      <input id="tcgQuery" placeholder="Nome da carta" aria-label="Nome da carta">
      <input id="tcgArtist" placeholder="Ilustrador (ex.: Mitsuhiro Arita)" aria-label="Ilustrador">
      <button id="tcgSearch" class="primary">Pesquisar</button>
    </div>
    <div class="tcg-options">
      <label>Mostrar <select id="tcgOwnFilter"><option value="all">todas as cartas</option><option value="owned">só as que tenho</option><option value="missing">só as que ainda não tenho</option></select></label>
      <label class="tcg-check"><input type="checkbox" id="tcgOnlyImages"> Ocultar cartas sem imagem</label>
    </div>
    <div id="tcgResults" class="tcg-list"></div>
    <div class="tcg-bar tcg-more"><button id="tcgMore">Carregar mais</button></div>
    <details class="manual"><summary>Não encontrou a carta? Cadastro manual</summary>
      <div class="tcg-form"><input id="manualId" placeholder="Identificador (ex.: coleção-123)"><input id="manualName" placeholder="Nome da carta"><input id="manualImage" placeholder="URL da imagem (opcional)"><button id="manualAdd">Adicionar</button></div>
    </details>
  </div>
  <div id="tcgOwned" class="hidden"></div>`;
  document.body.append(dialog);

  const panel = document.createElement('section'); panel.id = 'tcgPanel'; panel.className = 'tcg-panel';
  panel.innerHTML = `
  <div class="panel-head">
    <div><h2>Cartas ilustradas</h2><p class="muted">Toque na arte de um Pokémon para registrar as cartas que você tem. As marcações antigas por espécie são preservadas.</p></div>
    <div class="tcg-bar"><button id="tcgMyCards">Minhas cartas</button><button id="tcgFindArtist" class="primary">Buscar por ilustrador</button></div>
  </div>
  <details class="share"><summary>Compartilhar coleção</summary>
    <div class="tcg-form"><input id="tcgPublicName" maxlength="60" placeholder="Nome público da coleção"><button id="tcgPublish" class="primary">Publicar coleção</button><button id="tcgUnpublish">Desativar</button></div>
    <div class="tcg-form"><input id="tcgShareLink" class="tcg-share-url" readonly placeholder="O link aparecerá após publicar"><button id="tcgCopy">Copiar link</button></div>
  </details>
  <p id="tcgPanelMessage" class="tcg-notice">Entre com sua conta para salvar cartas e compartilhar.</p>`;
  const slot = $('tcgSlot'), main = document.querySelector('main');
  if (slot) slot.append(panel); else main.insertBefore(panel, main.querySelector('section'));

  $('tcgClose').onclick = () => dialog.close();
  dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
  $('tcgOnlyImages').onchange = e => $('tcgResults').classList.toggle('tcg-only-available', e.target.checked);
  $('tcgOwnFilter').onchange = () => { page = 0; if (cards.length) renderCatalog(); };
  $('tcgTabCatalog').onclick = () => tab('catalog'); $('tcgTabOwned').onclick = () => tab('owned');
  $('tcgSearch').onclick = () => search();
  for (const id of ['tcgQuery', 'tcgArtist']) $(id).onkeydown = e => { if (e.key === 'Enter') search(); };
  $('tcgMore').onclick = () => { page++; renderCatalog(true); updateCounter(); };
  $('manualAdd').onclick = manualAdd;
  $('tcgMyCards').onclick = () => { current = {id: 0, name: 'Todas as cartas'}; openOwned(); };
  $('tcgFindArtist').onclick = () => {
    current = {id: 0, name: 'Catálogo por ilustrador'}; cards = []; page = 0; searchSeq++; $('tcgSearch').disabled=false; itemCache = new Map();
    $('tcgResults').replaceChildren(); $('tcgMore').classList.add('hidden'); $('tcgQuery').value = ''; $('tcgArtist').value = '';
    $('tcgTitle').textContent = 'Buscar por ilustrador'; tab('catalog'); msg('Digite o nome do ilustrador para pesquisar o catálogo internacional.');
    dialog.showModal(); $('tcgArtist').focus();
  };
  window.addEventListener('pokedex:open', e => {
    const {id, name, pretty} = e.detail; current = {id, name: pretty || name};
    $('tcgQuery').value = pretty || name; $('tcgArtist').value = '';
    if (!dialog.open) dialog.showModal(); search();
  });
  $('tcgPublish').onclick = publish; $('tcgUnpublish').onclick = unpublish;
  $('tcgCopy').onclick = () => navigator.clipboard.writeText($('tcgShareLink').value).then(() => $('tcgPanelMessage').textContent = 'Link copiado.').catch(() => $('tcgPanelMessage').textContent = 'Selecione o endereço e copie manualmente.');

  const publicId = new URLSearchParams(location.search).get('colecao'); if (publicId) showPublic(publicId);
  const wait = setInterval(() => {
    try {
      auth = getAuth(getApp()); db = getFirestore(getApp()); clearInterval(wait);
      onAuthStateChanged(auth, u => {
        user = u; if (unsub) { unsub(); unsub = null; }
        owned = []; ownedReady = false; emitOwned();
        if (u) {
          unsub = onSnapshot(collection(db, 'users', u.uid, 'ownedCards'), snap => {
            owned = snap.docs.map(d => ({key: d.id, ...d.data()})); ownedReady = true; emitOwned();
            if (dialog.open && !$('tcgOwned').classList.contains('hidden')) renderOwned();
          }, e => { ownedReady = false; emitOwned(); $('tcgPanelMessage').textContent = 'Não foi possível consultar as cartas cadastradas: ' + e.message; });
          getDoc(doc(db, 'publicCollections', u.uid)).then(s => { if (s.exists() && s.data().enabled) { $('tcgShareLink').value = `${base}?colecao=${encodeURIComponent(u.uid)}`; $('tcgPublicName').value = s.data().displayName || ''; } }).catch(() => {});
          $('tcgPanelMessage').textContent = 'Conectado. As cartas individuais são sincronizadas pelo Firebase.';
        } else $('tcgPanelMessage').textContent = 'Faça login para cadastrar cartas individuais.';
      });
    } catch {}
  }, 250);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
