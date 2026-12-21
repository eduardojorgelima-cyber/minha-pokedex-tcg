import {firebaseConfig} from './firebase-config.js';
import {seeds,confirmed} from './acervo-anterior.js';
import {initializeApp} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import {getAuth,GoogleAuthProvider,signInWithPopup,signInWithRedirect,getRedirectResult,onAuthStateChanged,signOut,createUserWithEmailAndPassword,signInWithEmailAndPassword} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import {initializeFirestore,persistentLocalCache,persistentMultipleTabManager,collection,doc,onSnapshot,setDoc,writeBatch,getDocsFromServer,runTransaction} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';

/* Minha Pokédex TCG V2.6.0 */
const $ = id => document.getElementById(id);
const ends = [151, 251, 386, 493, 649, 721, 809, 905, 1025];
const TOTAL = 1025;
const BINDERS = [
  ['Verde','#16834b'],['Vermelho','#d33d40'],['Azul','#2563eb'],['Amarelo','#eab308'],
  ['Roxo','#8b5cf6'],['Laranja','#f97316'],['Branco','#ffffff']
];
const CAPACITY = 160;
function binderInfo(n) {
  const index = Math.floor((n-1)/CAPACITY), slot = (n-1)%CAPACITY+1;
  const [color,hex] = BINDERS[index];
  return {number:index+1, color, hex, slot, face:Math.ceil(slot/4), pocket:(slot-1)%4+1};
}
window.pokedexBinder = binderInfo;
let chineseCount = 0;
window.addEventListener('pokedex:chinese', e => {
  chineseCount = Number(e.detail?.quantity)||0;
  updateBinders();
});
function updateBinders(){
  for(let i=0;i<BINDERS.length;i++){
    const start=i*CAPACITY+1,end=Math.min((i+1)*CAPACITY,TOTAL);
    let have=0;for(let n=start;n<=end;n++)if(qty(n)>0)have++;
    const b=$('binderCount'+(i+1));if(b)b.textContent=have+' / '+(end-start+1)+' espécies';
  }
  const b=$('binderCount8');if(b)b.textContent=chineseCount+' / 160 cartas';
}
function buildBinders(){
  const area=$('binderGrid');
  [...BINDERS,['Azul','#2563eb']].forEach(([color,hex],i)=>{
    const button=el('button','binder-tile');button.type='button';
    button.style.setProperty('--binder-color',hex);
    const dot=el('span','binder-swatch');dot.setAttribute('aria-hidden','true');
    const title=el('strong','', i===7?'8 · Azul (chinês)':(i+1)+' · '+color);
    const range=el('small','muted',i===7?'Cartas chinesas':String(i*CAPACITY+1).padStart(4,'0')+'–'+String(Math.min((i+1)*CAPACITY,TOTAL)).padStart(4,'0'));
    const count=el('small','');count.id='binderCount'+(i+1);
    button.append(dot,title,range,count);button.onclick=()=>{ $('album').value=String(i+1);page=0;render();$('album').scrollIntoView({block:'start',behavior:'smooth'});};
    area.append(button);
  });
}
const configured = !!firebaseConfig.apiKey && !firebaseConfig.apiKey.startsWith('COLE_') && !!firebaseConfig.projectId && !firebaseConfig.projectId.startsWith('SEU-');

let auth = null, db = null, user = null, unsubscribe = null, cloudRows = {};
let rows = {}, names = {}, page = 0, selected = 1;
let detailed = {}, favorites = new Set();

try { rows = JSON.parse(localStorage.getItem('dexcheck-data') || '{}'); names = JSON.parse(localStorage.getItem('dexcheck-names') || '{}'); } catch {}
const localKey = 'pokedex-firebase-local-v1';
try {
  const newer = JSON.parse(localStorage.getItem(localKey) || 'null');
  if (newer?.rows) rows = {...rows, ...newer.rows};
  if (newer?.names) names = {...names, ...newer.names};
} catch {}

/* ---------- utilidades ---------- */
function status(s) { $('status').textContent = s; }
let toastTimer;
function toast(s) {
  const t = $('toast'); t.textContent = s; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}
window.addEventListener('pokedex:toast', e => toast(String(e.detail || '')));
function persist() {
  try {
    localStorage.setItem(localKey, JSON.stringify({rows, names}));
    localStorage.setItem('dexcheck-data', JSON.stringify(rows));
    localStorage.setItem('dexcheck-names', JSON.stringify(names));
  } catch { status('Sem espaço no armazenamento local. Exporte um backup.'); }
}
function norm(s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
function loc(n) { const b=binderInfo(n);return `Fichário ${b.number} · ${b.color} · Face ${b.face} · Bolso ${b.pocket}`; }
function gen(n) { return ends.findIndex(e => n <= e) + 1; }

/* Nomes: o nome salvo continua sendo o da PokéAPI; só a exibição e a busca no catálogo usam o nome "bonito". */
const KEEP_HYPHEN = new Set(['ho-oh', 'porygon-z', 'jangmo-o', 'hakamo-o', 'kommo-o', 'wo-chien', 'chien-pao', 'ting-lu', 'chi-yu']);
const SPECIAL = {'nidoran-f': 'Nidoran ♀', 'nidoran-m': 'Nidoran ♂', 'farfetchd': "Farfetch'd", 'sirfetchd': "Sirfetch'd", 'mr-mime': 'Mr. Mime', 'mr-rime': 'Mr. Rime', 'mime-jr': 'Mime Jr.', 'type-null': 'Type: Null', 'flabebe': 'Flabébé', 'jangmo-o': 'Jangmo-o', 'hakamo-o': 'Hakamo-o', 'kommo-o': 'Kommo-o'};
function pretty(n) {
  const raw = String(names[n] || '');
  if (!raw) return '';
  const key = raw.toLowerCase();
  if (SPECIAL[key]) return SPECIAL[key];
  return KEEP_HYPHEN.has(key) ? raw : raw.replace(/-/g, ' ');
}

/* ---------- quantidades ---------- */
// qty() = total de cartas da espécie: maior valor entre a quantidade manual (histórica) e a soma das versões cadastradas.
// A coleção detalhada e o total são atualizados em uma transação pelo catálogo.
const legacyQty = n => Math.max(0, Number(rows[n]?.qty) || 0);
const detailQty = n => detailed[n]?.quantity || 0;
const qty = n => Math.max(legacyQty(n), detailQty(n));

/* ---------- favoritos (um conjunto por aparelho; migra os da V2.3) ---------- */
const FAV_KEY = 'pokedex-favorites-v24';
function validFav(list) { return (Array.isArray(list) ? list : []).filter(n => Number.isInteger(n) && n >= 1 && n <= TOTAL); }
function loadFavorites() {
  const all = new Set();
  try { validFav(JSON.parse(localStorage.getItem(FAV_KEY) || '[]')).forEach(n => all.add(n)); } catch {}
  try {
    // Importa os favoritos antigos uma única vez. A versão V2.4 já pode ter um conjunto válido, inclusive vazio.
    if(localStorage.getItem(FAV_KEY)===null){
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('pokedex-favorites-v23:')) validFav(JSON.parse(localStorage.getItem(k) || '[]')).forEach(n => all.add(n));
      }
    }
  } catch {}
  favorites = all; persistFavorites();
}
function persistFavorites() { try { localStorage.setItem(FAV_KEY, JSON.stringify([...favorites])); } catch { status('Não foi possível salvar favoritos neste aparelho.'); } }
function toggleFavorite(n) {
  favorites.has(n) ? favorites.delete(n) : favorites.add(n);
  persistFavorites();
  if ($('filter').value === 'favorites') render(); else { const c = cardEls.get(n); if (c) updateCard(c, n); updateStats(); }
}
loadFavorites();

window.addEventListener('pokedex:owned', e => { detailed = e.detail?.counts || {}; render(); });
/* ---------- estatísticas ---------- */
function updateStats() {
  let have = 0, total = 0, registered = 0;
  for (let n = 1; n <= TOTAL; n++) { const q = qty(n); if (q > 0) have++; total += q; registered += detailQty(n); }
  const pct = have / TOTAL * 100;
  const tile = (value, label, cls = '') => `<div class="${cls}"><b>${value}</b><small>${label}</small></div>`;
  $('stats').innerHTML =
    tile(`${have}<span class="of">/${TOTAL}</span>`, 'Espécies') +
    tile(total, 'Cartas na coleção', 'accent') +
    tile(TOTAL - have, 'Faltam') +
    tile(registered, 'Cartas identificadas') +
    tile(favorites.size, 'Favoritos ♥');
  $('progress').value = have;
  $('ring').style.setProperty('--p', pct.toFixed(2));
  $('ringValue').textContent = pct.toFixed(1).replace('.', ',') + '%';
  $('ring').setAttribute('aria-label', `Pokédex ${pct.toFixed(1)}% completa`);
  $('generations').innerHTML = ends.map((end, k) => {
    const start = k ? ends[k - 1] + 1 : 1; let x = 0;
    for (let n = start; n <= end; n++) if (qty(n) > 0) x++;
    const size = end - start + 1;
    return `<div class="gen" title="Geração ${k + 1}: ${x} de ${size}"><span>G${k + 1}</span><i style="--v:${(x / size * 100).toFixed(1)}%"></i><em>${x}/${size}</em></div>`;
  }).join('');
}

/* ---------- cartões da lista (criados uma vez e reaproveitados) ---------- */
const cardEls = new Map();
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }

function buildCard(n) {
  const root = el('article', 'poke'); root.dataset.pokemonId = n;
  const art = el('button', 'poke-art'); art.type = 'button';
  const img = document.createElement('img'); img.loading = 'lazy'; img.decoding = 'async';
  img.src = `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/official-artwork/${n}.png`;
  img.onerror = () => { img.onerror = null; img.src = `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/${n}.png`; };
  art.append(img);
  const openCards = () => window.dispatchEvent(new CustomEvent('pokedex:open', {detail: {id: n, name: names[n] || '', pretty: pretty(n)}}));
  art.onclick = openCards;

  const info = el('div', 'details');
  const head = el('div', 'poke-title');
  const num = el('span', 'dex-no', '#' + String(n).padStart(4, '0'));
  const title = el('strong');
  const fav = el('button', 'favorite'); fav.type = 'button';
  fav.onclick = () => toggleFavorite(n);
  head.append(num, title, fav);

  const meta = el('div', 'meta binder-meta', loc(n)); meta.style.setProperty('--binder-color',binderInfo(n).hex);
  const count = el('div', 'poke-count');

  const ctrl = el('div', 'ctrl');
  const checkLabel = el('label', 'check');
  const check = document.createElement('input'); check.type = 'checkbox';
  check.onchange = () => change(n, check.checked ? Math.max(1, legacyQty(n)) : 0);
  checkLabel.append(check, document.createTextNode(' Tenho'));
  const manual = el('label', 'manual-qty', 'Total informado');
  const input = document.createElement('input'); input.type = 'number'; input.min = 0; input.max = 9999;
  input.title = 'Total de cartas físicas. Não pode ser menor que a quantidade de versões identificadas.';
  input.setAttribute('aria-label', 'Quantidade manual');
  input.onchange = () => change(n, input.value);
  manual.append(input);
  ctrl.append(checkLabel, manual);

  const actions = el('div', 'actions');
  const browse = el('button', 'browse-cards primary', 'Ver cartas'); browse.type = 'button'; browse.onclick = openCards;
  const detail = el('button', 'note-btn'); detail.type = 'button';
  detail.onclick = () => { selected = n; $('noteTitle').textContent = `#${n} ${pretty(n)}`; $('note').value = rows[n]?.note || ''; $('noteDialog').showModal(); };
  actions.append(browse, detail);
  const noteLine = el('div', 'note-line');

  info.append(head, meta, count, ctrl, actions, noteLine);
  root.append(art, info);
  return {root, img, title, fav, count, check, input, detail, noteLine, art};
}

function updateCard(c, n) {
  const q = qty(n), d = detailQty(n), l = legacyQty(n), name = pretty(n) || 'Pokémon';
  c.root.classList.toggle('have', q > 0);
  c.root.classList.toggle('is-fav', favorites.has(n));
  c.img.alt = name; c.art.setAttribute('aria-label', `Ver cartas de ${name}`);
  c.title.textContent = name;
  const f = favorites.has(n);
  c.fav.textContent = f ? '♥' : '♡'; c.fav.classList.toggle('selected', f);
  c.fav.setAttribute('aria-pressed', String(f)); c.fav.setAttribute('aria-label', (f ? 'Remover dos favoritos: ' : 'Adicionar aos favoritos: ') + name);
  c.count.textContent = q ? `${q} carta${q > 1 ? 's' : ''}` + (d ? ` · ${d} identificada${d > 1 ? 's' : ''}` : '') + (l > d ? ` · ${l - d} sem versão` : '') : 'Sem cartas';
  c.check.checked = q > 0; c.check.disabled = d > 0;
  c.check.title = d > 0 ? 'Há versões cadastradas. Edite-as em Ver cartas.' : 'Marcar espécie';
  c.check.setAttribute('aria-label', `Tenho ${name}`);
  if (document.activeElement !== c.input) c.input.value = q;c.input.min=d;
  const note = rows[n]?.note || '';
  c.detail.textContent = note ? 'Ver nota' : 'Nota';
  c.noteLine.textContent = note.slice(0, 90); c.noteLine.hidden = !note;
}

function filtered() {
  const q = norm($('search').value), a = +$('album').value, g = +$('gen').value, f = $('filter').value, arr = [];
  for (let n = 1; n <= TOTAL; n++) {
    if (a && binderInfo(n).number !== a) continue;
    if (g && gen(n) !== g) continue;
    if (q && !norm(names[n] || '').includes(q) && !norm(pretty(n)).includes(q) && !String(n).padStart(4, '0').includes(q)) continue;
    if (f === 'have' && !qty(n)) continue;
    if (f === 'missing' && qty(n)) continue;
    if (f === 'favorites' && !favorites.has(n)) continue;
    arr.push(n);
  }
  const s = $('sort').value;
  if (s === 'name') arr.sort((x, y) => pretty(x).localeCompare(pretty(y), 'pt-BR'));
  else if (s === 'cards') arr.sort((x, y) => qty(y) - qty(x) || x - y);
  return arr;
}

let rendering = false, rerender = false;
function render() {
  // Evita reentrância (ex.: 'change' disparado pelo navegador ao remover um campo focado durante a troca dos cartões).
  if (rendering) { rerender = true; return; }
  rendering = true;
  try { renderNow(); } finally { rendering = false; }
  if (rerender) { rerender = false; render(); }
}
function renderNow() {
  updateStats();updateBinders();
  const china=$('album').value==='8';
  $('chinaSection').classList.toggle('hidden',!china);
  $('ptResults').classList.toggle('hidden',china);
  for(const id of ['search','gen','filter','sort']) $(id).classList.toggle('hidden',china);
  for(let i=0;i<8;i++){const b=$('binderGrid').children[i];if(b)b.setAttribute('aria-pressed',String($('album').value===String(i+1)));}
  if(china)return;
  const arr = filtered(), pageSize = 60, pages = Math.max(1, Math.ceil(arr.length / pageSize));
  page = Math.max(0, Math.min(page, pages - 1));
  const els = [];
  for (const n of arr.slice(page * pageSize, (page + 1) * pageSize)) {
    let c = cardEls.get(n);
    if (!c) { c = buildCard(n); cardEls.set(n, c); }
    updateCard(c, n); els.push(c.root);
  }
  const box = $('cards');
  if (!els.length) {
    const empty = el('p', 'empty', $('filter').value === 'favorites' ? 'Nenhum favorito ainda. Toque no coração de um Pokémon.' : 'Nenhuma espécie encontrada com esses filtros.');
    box.replaceChildren(empty);
  } else if (box.children.length !== els.length || els.some((e, i) => box.children[i] !== e)) box.replaceChildren(...els);
  $('summary').textContent = `${arr.length} espécies · página ${page + 1} de ${pages}`;
  $('pageLabel').textContent = `${page + 1} / ${pages}`;
  $('prev').disabled = page === 0; $('next').disabled = page >= pages - 1;
}

/* ---------- gravação ---------- */
async function change(n, v, note) {
  const previous=rows[n]||{}, proposed=Math.max(0,Math.min(9999,Math.floor(Number(v)||0)));
  if(note===undefined && proposed<detailQty(n)){status('O total não pode ser menor que as cartas identificadas. Edite as versões em Ver cartas.');render();return}
  if(user&&db){
    const uid=user.uid,ref=doc(db,'users',uid,'cards',String(n)),expected=cloudRows[n];
    try{
      await runTransaction(db,async tx=>{
        const snap=await tx.get(ref),r=snap.data()||{};
        if(user?.uid!==uid)throw Error('Conta alterada.');
        if(note===undefined && ((snap.exists()!==!!expected)||(expected&&r.updatedAt!==expected.updatedAt)))throw Error('A coleção foi alterada. Aguarde a sincronização e tente novamente.');
        const amount=note===undefined?proposed:Math.max(Number(r.qty)||0,detailQty(n));
        tx.set(ref,{qty:amount,note:String(note??r.note??'').slice(0,1500),updatedAt:Math.max(Date.now(),(Number(r.updatedAt)||0)+1)});
      });
      status('Alteração sincronizada com a nuvem.');
    }catch(e){status('Não foi possível gravar: '+e.message);const card=cardEls.get(n);if(card)card.input.value=qty(n);render()}
    return;
  }
  rows[n]={qty:note===undefined?proposed:Math.max(Number(previous.qty)||0,detailQty(n)),note:String(note??previous.note??'').slice(0,1500),updatedAt:Date.now()};
  persist();render();
}

async function loadNames() {
  if (Object.keys(names).length >= TOTAL) return;
  try {
    const response = await fetch('https://pokeapi.co/api/v2/pokemon-species?limit=1025');
    if (!response.ok) throw Error('PokéAPI indisponível');
    const j = await response.json();
    for (const item of j.results) {
      const n = Number(item.url.split('/').filter(Boolean).pop());
      if (n >= 1 && n <= TOTAL) names[n] = item.name.split('-').map(s => s[0].toUpperCase() + s.slice(1)).join('-');
    }
    persist(); render();
  } catch { status('Não foi possível carregar os nomes. Conecte-se à internet e reabra o aplicativo.'); }
}

function importOld() {
  if (Object.keys(names).length < 1000) { alert('Aguarde carregar os nomes da Pokédex.'); return; }
  const map = Object.fromEntries(Object.entries(names).map(([k, v]) => [norm(v), Number(k)]));
  let added = 0;
  for (const entry of [...seeds.map(x => x.name), ...confirmed]) {
    let s = entry.replace(/^Mega /i, '').replace(/ ex$| VMAX$| V$/i, '').replace(/ (da Misty|da Érica|do N|do Ethan|de Alola|de Paldea)$/i, '');
    if (s === 'Juba Sopro') s = 'Flutter Mane';
    const n = map[norm(s)];
    if (n && !qty(n)) { rows[n] = {qty: 1, note: 'Importado do inventário anterior; conferir quantidade e versão.', updatedAt: Date.now()}; added++; }
  }
  persist(); render();
  status(`${added} espécies acrescentadas localmente. Confira os dados e, se estiver conectado, clique em Enviar dados locais para a nuvem.`);
  updateMigrate();
}
function updateMigrate() { $('migrate').classList.toggle('hidden', !user); }

async function migrate() {
  if (!user || !db) return;
  const entries = Object.entries(rows).filter(([n, r]) => +n >= 1 && +n <= TOTAL && r.qty > 0);
  if (!entries.length) { status('Nenhuma carta local para enviar.'); return; }
  if (!confirm(`Enviar ${entries.length} registros locais para sua conta? Registros da nuvem mais recentes serão preservados.`)) return;
  const btn = $('migrate'); btn.disabled = true;
  try {
    for (let offset = 0; offset < entries.length; offset += 350) {
      const batch = writeBatch(db); let count = 0;
      for (const [n, r] of entries.slice(offset, offset + 350)) {
        const cloud = cloudRows[n];
        if (cloud && cloud.updatedAt >= r.updatedAt) continue;
        batch.set(doc(db, 'users', user.uid, 'cards', n), {qty: Math.max(0, Math.min(9999, Math.floor(Number(r.qty) || 0))), note: String(r.note || '').slice(0, 1500), updatedAt: Number(r.updatedAt) || Date.now()});
        count++;
      }
      if (count) await batch.commit();
    }
    status('Envio concluído. Os dados serão atualizados pela sincronização.');
  } catch (e) { status('Erro no envio: ' + e.message); } finally { btn.disabled = false; }
}

/* ---------- nuvem / login ---------- */
function setAuthUI(loggedIn, label) {
  $('authState').textContent = label;
  $('authForms').classList.toggle('hidden', loggedIn);
  $('logout').classList.toggle('hidden', !loggedIn);
}
function startCloud(u) {
  detailed = {};
  if (unsubscribe) { unsubscribe(); unsubscribe = null; }
  cloudRows = {};
  if (!u) { user = null; setAuthUI(false, 'Modo local'); updateMigrate(); render(); return; }
  user = u; setAuthUI(true, u.email || 'Conectado'); updateMigrate();
  unsubscribe = onSnapshot(collection(db, 'users', u.uid, 'cards'), snap => {
    cloudRows = {};
    snap.forEach(d => { cloudRows[d.id] = d.data(); });
    for (const [n, r] of Object.entries(cloudRows)) { if (!rows[n] || Number(r.updatedAt) >= Number(rows[n].updatedAt || 0)) rows[n] = r; }
    persist(); render();
    status(snap.metadata.fromCache ? 'Dados carregados do cache; aguardando conexão.' : 'Conectado: coleção sincronizada com Firebase.');
  }, e => status('Erro ao carregar coleção: ' + e.message));
}

async function setup() {
  if (!configured) {
    $('authState').textContent = 'Modo local — configure Firebase';
    for (const id of ['google', 'email', 'password', 'login', 'signup']) $(id).disabled = true;
    status('Configure o arquivo firebase-config.js e publique em HTTPS para ativar o login e a sincronização.');
    return;
  }
  try {
    const app = initializeApp(firebaseConfig);
    auth = getAuth(app);
    db = initializeFirestore(app, {localCache: persistentLocalCache({tabManager: persistentMultipleTabManager()})});
    onAuthStateChanged(auth, startCloud);
    getRedirectResult(auth).catch(e => status('Login Google: ' + e.message));
    $('google').onclick = async () => {
      const provider = new GoogleAuthProvider();
      try { await signInWithPopup(auth, provider); }
      catch (e) {
        if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment'].includes(e.code)) await signInWithRedirect(auth, provider);
        else status('Login Google: ' + e.message);
      }
    };
    $('login').onclick = async () => { try { await signInWithEmailAndPassword(auth, $('email').value, $('password').value); } catch (e) { status('Não foi possível entrar: ' + e.message); } };
    $('signup').onclick = async () => { try { await createUserWithEmailAndPassword(auth, $('email').value, $('password').value); } catch (e) { status('Não foi possível criar conta: ' + e.message); } };
    $('logout').onclick = () => signOut(auth);
  } catch (e) { status('Falha na configuração do Firebase: ' + e.message); }
}

window.pokedexName = n => pretty(n);

/* ---------- eventos da página ---------- */
$('importOld').onclick = importOld;
$('migrate').onclick = migrate;
$('backup').onclick = async () => {
  const btn=$('backup');btn.disabled=true;
  try{
    let versions=null;const backupUid=user?.uid;
    if(user){
      if(!window.pokedexExportVersions)throw Error('Aguarde o carregamento do catálogo.');
      versions=await window.pokedexExportVersions();
    }
    let data={...rows};
    if(versions){
      if(user?.uid!==backupUid)throw Error('A conta mudou durante o backup.');
      const snapshot=await getDocsFromServer(collection(db,'users',backupUid,'cards'));
      if(user?.uid!==backupUid)throw Error('A conta mudou durante o backup.');
      data={};snapshot.forEach(d=>{data[d.id]=d.data()});
      const totals={};for(const c of versions)totals[c.pokemonId]=(totals[c.pokemonId]||0)+Number(c.quantity||0);
      for(const [n,q] of Object.entries(totals))data[n]={qty:Math.max(Number(data[n]?.qty)||0,q),note:data[n]?.note||'',updatedAt:data[n]?.updatedAt||Date.now()};
    }
    const payload={format:'pokedex-2.6.0',data,names,favorites:[...favorites],exportedAt:new Date().toISOString()};
    if(versions!==null){
      payload.ownedCards=versions;
      if(!window.pokedexExportChinese)throw Error('Aguarde o carregamento do fichário chinês.');
      try{payload.chineseCards=await window.pokedexExportChinese()}catch(e){payload.chineseBackupWarning='Fichário chinês não exportado: '+e.message;}
      if(user?.uid!==backupUid)throw Error('A conta mudou durante o backup.');
    }
    const blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json'});
    const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='backup-pokedex-'+new Date().toISOString().slice(0,10)+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
    status(versions!==null?'Backup exportado com '+versions.length+' versões individuais. '+(payload.chineseBackupWarning||('Chinesas: '+payload.chineseCards.length+' versões.')):'Backup local exportado; entre para incluir as versões individuais.');
  }catch(e){status('Falha ao exportar backup completo: '+e.message)}finally{btn.disabled=false}
};
$('restoreVersions').onclick=()=>$('versionsFile').click();
$('versionsFile').onchange=async e=>{
 const btn=$('restoreVersions');const file=e.target.files[0];if(!file)return;btn.disabled=true;
 try{
   if(!user||!window.pokedexRestoreVersions)throw Error('Entre com a conta antes de restaurar versões.');
   const obj=JSON.parse(await file.text());if(!Array.isArray(obj.ownedCards)&&!Array.isArray(obj.chineseCards))throw Error('Backup sem versões individuais.');
   if(!confirm('Importar versões ausentes para a conta conectada? As versões que já existem serão mantidas. Nenhuma carta será excluída.'))return;
   status('Restaurando versões…');
   const r=Array.isArray(obj.ownedCards)?await window.pokedexRestoreVersions(obj):{added:0,skipped:0,failed:[]};
   let cn='';if(Array.isArray(obj.chineseCards)&&window.pokedexRestoreChinese){try{const c=await window.pokedexRestoreChinese(obj.chineseCards);cn=' Chinesas: '+c.added+' adicionadas, '+c.skipped+' preservadas.';}catch(e){cn=' Falha nas chinesas: '+e.message;}}
   status(r.added+' versões adicionadas; '+r.skipped+' existentes preservadas. '+(r.failed.length?r.failed.length+' espécies com falha: '+r.failed.join('; '):'Concluído.')+cn);
 }catch(err){status('Falha na restauração: '+err.message)}finally{btn.disabled=false;e.target.value=''}
};
$('restore').onclick = () => $('file').click();
$('file').onchange = async e => {
  try {
    const file = e.target.files[0]; if (!file) return;
    const obj = JSON.parse(await file.text());
    const incoming = obj.data || obj.rows;
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) throw Error('Formato inválido');
    if (!confirm('Importar o backup para este aparelho? Os registros do arquivo substituirão os locais correspondentes. Para enviar à nuvem, use o botão específico.')) return;
    for (const [n, r] of Object.entries(incoming)) {
      if (+n < 1 || +n > TOTAL) continue;
      rows[n] = {qty: Math.max(0, Math.min(9999, Math.floor(Number(r.qty) || 0))), note: String(r.note || '').slice(0, 1500), updatedAt: Date.now()};
    }
    if (obj.names && typeof obj.names === 'object') names = {...names, ...obj.names};
    if (Array.isArray(obj.favorites)) { validFav(obj.favorites).forEach(n => favorites.add(n)); persistFavorites(); }
    persist(); render(); updateMigrate(); status('Backup importado localmente. Se contém versões, use Restaurar versões na nuvem separadamente.');
  } catch (e) { status('Erro no backup: ' + e.message); } finally { e.target.value = ''; }
};
$('noteDialog').addEventListener('close', () => { if ($('noteDialog').returnValue === 'save') change(selected, legacyQty(selected), $('note').value); });
let searchTimer;
$('search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { page = 0; render(); }, 120); });
for (const id of ['album', 'gen', 'filter', 'sort']) $(id).addEventListener('change', () => { page = 0; render(); });
$('prev').onclick = () => { page--; render(); window.scrollTo({top: $('cards').offsetTop - 80, behavior: 'smooth'}); };
$('next').onclick = () => { page++; render(); window.scrollTo({top: $('cards').offsetTop - 80, behavior: 'smooth'}); };
for (let n = 1; n <= 7; n++) $('album').add(new Option(`Fichário ${n} · ${BINDERS[n-1][0]}: ${(n-1)*CAPACITY+1}–${Math.min(n*CAPACITY,TOTAL)}`, n));
$('album').add(new Option('Fichário 8 · Azul (chinês)',8));
buildBinders();
ends.forEach((_, i) => $('gen').add(new Option(`Geração ${i + 1}`, i + 1)));
let deferred;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; $('install').classList.remove('hidden'); });
$('install').onclick = async () => { if (deferred) { await deferred.prompt(); deferred = null; $('install').classList.add('hidden'); } };
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('./sw.js').catch(() => {});
render(); loadNames(); setup();
