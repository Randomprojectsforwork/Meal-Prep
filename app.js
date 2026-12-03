/* ============================================================
 * MEAL PREP COORDINATOR — app.js
 * Contains: state, router, utils, setup, generate, meal cards,
 *           week-state helpers, history archiving
 * ============================================================ */

/* ----- STATE ------------------------------------------------ */
const STORAGE_KEY = 'mealprep.v2';

const DEFAULT_PANTRY = [
  { item: 'greek yogurt',           amount: 32, unit: 'oz',     aisle: 'dairy',  enabled: true },
  { item: 'coffee',                 amount: 1,  unit: 'bag',    aisle: 'pantry', enabled: true },
  { item: 'dark chocolate almonds', amount: 1,  unit: 'bag',    aisle: 'pantry', enabled: true },
  { item: 'sparkling water',        amount: 1,  unit: 'case',   aisle: 'pantry', enabled: true },
  { item: 'milk',                   amount: 1,  unit: 'gallon', aisle: 'dairy',  enabled: true },
];
const KCAL_SHARES = { breakfast: 0.25, lunch: 0.30, dinner: 0.30, snack: 0.15 };
const PREP_DAYS = 5;
const AISLES = ['produce','meat','seafood','dairy','eggs','bakery','pantry','spices','frozen','condiments','other'];

/* Claude models offered in Setup. Saved model IDs not in this list are migrated to DEFAULT_MODEL. */
const MODELS = [
  ['claude-sonnet-5-5', 'Claude Sonnet 5.5 (recommended)'],
  ['claude-opus-5-5',   'Claude Opus 5.5 (slower, smarter)'],
  ['claude-haiku-5-5',  'Claude Haiku 5.5 (fastest, cheapest)'],
  ['claude-fable-5-2',  'Claude Fable 5.2 (most capable, priciest)'],
];
const DEFAULT_MODEL = 'claude-sonnet-5-5';

/* All meal categories. 'dessert' is special: it is portioned as whole batches
 * for the week rather than auto-scaled to each person's daily kcal target. */
const CATEGORIES = ['breakfast','lunch','dinner','snack','dessert'];
const MEAL_CATEGORIES = ['breakfast','lunch','dinner','snack']; // per-person kcal serving math
const CATEGORY_META = [
  ['breakfast','Breakfast','☕'],
  ['lunch','Lunch','🥙'],
  ['dinner','Dinner','🍽️'],
  ['snack','Snacks','🍎'],
  ['dessert','Dessert','🍰'],
];
const CAT_LABELS = { breakfast:'☕ Breakfast', lunch:'🥙 Lunch', dinner:'🍽️ Dinner', snack:'🍎 Snacks', dessert:'🍰 Dessert' };
const DIET_META = {
  vegetarian:  { label: 'Vegetarian',  cls: 'bg-lime-100 text-lime-800' },
  flexitarian: { label: 'Flexitarian', cls: 'bg-sky-100 text-sky-800' },
  meat:        { label: 'Meat/Fish',   cls: 'bg-orange-100 text-orange-800' },
};
const RECENT_MEALS_CAP = 60;
const HISTORY_CAP = 20;          // past weeks kept in history
const OPTIONS_PER_CATEGORY = 7;  // how many options Claude returns per category at Generate
const DEFAULT_CLEMENTINE_NOTE = `Please add these items to my Instacart cart for this week's meal prep. Quantities are what our recipes need, so pick the closest package size that covers each amount (round up). Only add what's listed. If something is unavailable, suggest a close substitute.`;

/** Active categories for this week, sanitized against CATEGORIES. */
function activeCats() {
  const a = Array.isArray(state.activeCategories) ? state.activeCategories.filter(c => CATEGORIES.includes(c)) : [];
  return a.length ? a : ['breakfast','lunch','dinner','snack'];
}
const emptyMeals = () => CATEGORIES.reduce((o, c) => (o[c] = [], o), {});
const clone = x => JSON.parse(JSON.stringify(x));

const defaultState = () => ({
  apiKey: '', model: DEFAULT_MODEL,
  profiles: {
    a: { name: 'Person A', weightLbs: 220, gender: 'male',
         activity: 'Daily exercise 45 min + 10k steps', goal: 'Lose 1 lb/week',
         kcalTarget: 2400, proteinTarget: 330, carbRangeLow: 150, carbRangeHigh: 250,
         notes: 'Emphasize whole foods and lean protein. Higher protein.' },
    b: { name: 'Person B', weightLbs: 150, gender: 'female',
         activity: 'Runs 2-3x/wk + lifts 1-2x/wk + 10k steps', goal: 'Lose weight gradually',
         kcalTarget: 1700, proteinTarget: 130, carbRangeLow: 150, carbRangeHigh: 220,
         notes: 'Prefers balanced meals; smaller portions than Person A.' },
  },
  styleNotes: '',
  favorites: [],
  pantryStaples: DEFAULT_PANTRY.map(x => ({ ...x })),
  weeklyExtrasA: [],
  lastGeneration: null,
  picks: emptyMeals(),
  activeCategories: ['breakfast','lunch','dinner','snack'],
  recentMeals: [],          // rolling list of recently suggested meal names (anti-repetition)
  importedMeals: [],        // user-pasted recipes: [{ meal, category }] (persist across regeneration)
  includeFavoritesInGen: false,
  finalPlan: null,
  history: [],              // past weeks: [{ id, createdAt, savedAt, prompt, activeCategories, meals, selections, weeklyExtrasA, weeklyExtrasB }]
  // ---- per-week shopping state (cleared by resetWeekState) ----
  checkedItems: {},         // in-store mode: item name -> bought
  weekHave: {},             // item name -> true (have it, don't buy) | false (need it, overrides alwaysHave)
  scaledRecipes: {},        // mealId -> { targetServings, name, ingredients, instructions, prepNotes, prep/cook/totalMinutes }
  consolidatedShopping: {}, // { hash, items: [...] }
  // ---- persistent shopping preferences ----
  alwaysHave: [],           // item names always on hand -> default to "have it" every week
  shopMode: 'plan',         // 'plan' (need/have) | 'store' (check off while shopping)
  clementineNote: DEFAULT_CLEMENTINE_NOTE,
});

let state = loadState();
function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const merged = { ...defaultState(), ...JSON.parse(raw) };
    // Ensure picks has an array for every category (older saves predate 'dessert').
    merged.picks = merged.picks || {};
    CATEGORIES.forEach(c => { if (!Array.isArray(merged.picks[c])) merged.picks[c] = []; });
    ['recentMeals','importedMeals','history','alwaysHave','favorites'].forEach(k => { if (!Array.isArray(merged[k])) merged[k] = []; });
    ['checkedItems','weekHave','scaledRecipes','consolidatedShopping'].forEach(k => { if (!merged[k] || typeof merged[k] !== 'object') merged[k] = {}; });
    if (!Array.isArray(merged.activeCategories) || merged.activeCategories.length === 0)
      merged.activeCategories = ['breakfast','lunch','dinner','snack'];
    // Migrate retired model IDs (e.g. claude-sonnet-4-5) to the current default.
    if (!MODELS.some(([id]) => id === merged.model)) merged.model = DEFAULT_MODEL;
    if (typeof merged.clementineNote !== 'string') merged.clementineNote = DEFAULT_CLEMENTINE_NOTE;
    return merged;
  } catch (e) { return defaultState(); }
}
function saveState() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
  catch (e) { console.error(e); toast('Could not save — browser storage may be full. Delete some old weeks in History.', 4000); }
}

/* ----- WEEK STATE & HISTORY --------------------------------- */
/** Clear everything that belongs to one week's shopping/recipes so it never leaks into the next. */
function resetWeekState() {
  state.checkedItems = {};
  state.weekHave = {};
  state.scaledRecipes = {};
  state.consolidatedShopping = {};
}
/** Selected meals of a final plan, each tagged with its category. */
function selectedMealsOf(fp) {
  const out = [];
  if (!fp || !fp.picks) return out;
  CATEGORIES.forEach(cat => (fp.picks[cat] || []).forEach(m => {
    const sel = fp.selections?.[m.id];
    if (sel && sel.selected) out.push({ ...m, category: cat });
  }));
  return out;
}
/** Save (or update) the current final plan in history. No-op until at least one meal is selected. */
function archiveCurrentWeek({ silent = true } = {}) {
  const fp = state.finalPlan;
  const meals = selectedMealsOf(fp);
  if (!meals.length) return null;
  if (!fp.historyId) fp.historyId = uid();
  const existing = state.history.find(h => h.id === fp.historyId);
  const selections = {};
  meals.forEach(m => { selections[m.id] = clone(fp.selections[m.id]); });
  const entry = {
    id: fp.historyId,
    createdAt: existing?.createdAt || Date.now(),
    savedAt: Date.now(),
    prompt: fp.prompt || '',
    activeCategories: fp.activeCategories || [],
    meals: clone(meals),
    selections,
    weeklyExtrasA: clone(fp.weeklyExtrasA || []),
    weeklyExtrasB: clone(fp.weeklyExtrasB || []),
  };
  state.history = [entry, ...state.history.filter(h => h.id !== entry.id)]
    .sort((x, y) => y.createdAt - x.createdAt)
    .slice(0, HISTORY_CAP);
  saveState();
  if (!silent) toast('Week saved to History');
  return entry;
}
/** Make `fp` the current final plan. Archives the previous week unless it's the same generation. */
function startNewFinalPlan(fp) {
  const prev = state.finalPlan;
  if (prev && prev.genTs && fp.genTs && prev.genTs === fp.genTs && prev.historyId) {
    fp.historyId = prev.historyId; // same week, re-finalized — keep one history entry
  } else {
    archiveCurrentWeek();
    fp.historyId = fp.historyId || uid();
  }
  resetWeekState();
  state.finalPlan = fp;
  saveState();
}
/** Patch a meal (by id) wherever it is stored: plan, generation, favorites, imports, history. */
function updateMealEverywhere(id, patch) {
  const apply = m => { if (m && m.id === id) Object.assign(m, patch); };
  CATEGORIES.forEach(c => {
    (state.finalPlan?.picks?.[c] || []).forEach(apply);
    (state.lastGeneration?.meals?.[c] || []).forEach(apply);
  });
  state.favorites.forEach(apply);
  state.importedMeals.forEach(x => apply(x.meal));
  state.history.forEach(h => (h.meals || []).forEach(apply));
}

/* ----- ROUTER ----------------------------------------------- */
const routes = ['setup','generate','picks','share','review','shopping','recipes','history','favorites','pantry'];
function currentRoute() {
  const h = location.hash.replace(/^#/, '');
  const base = h.split('?')[0] || 'setup';
  return routes.includes(base) ? base : 'setup';
}
function routeParams() {
  const h = location.hash;
  const qIdx = h.indexOf('?');
  if (qIdx < 0) return {};
  const out = {};
  h.slice(qIdx + 1).split('&').forEach(pair => {
    if (!pair) return;
    const eq = pair.indexOf('=');
    if (eq < 0) out[pair] = '';
    else out[pair.slice(0, eq)] = pair.slice(eq + 1);
  });
  return out;
}
function go(route, params = {}) {
  const qs = Object.entries(params).map(([k,v]) => `${k}=${v}`).join('&');
  const target = qs ? `${route}?${qs}` : route;
  if (location.hash.replace(/^#/, '') === target) render(); else location.hash = target;
}
window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });

/* ----- UTIL ------------------------------------------------- */
let toastTimer = null;
function toast(msg, ms = 2200) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.style.opacity = '1';
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.style.opacity = '0'), ms);
}
const escapeHtml = s => String(s ?? '').replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
const round = (n, p = 0) => { const f = Math.pow(10, p); return Math.round(n * f) / f; };
const uid = () => Math.random().toString(36).slice(2, 10);
function copyToClipboard(text, okMsg = 'Copied to clipboard') {
  if (!navigator.clipboard) { toast('Copy failed — select & copy manually'); return Promise.resolve(false); }
  return navigator.clipboard.writeText(text).then(
    () => { toast(okMsg); return true; },
    () => { toast('Copy failed — select & copy manually'); return false; }
  );
}
function fmtDate(ts) {
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

/* ----- RECIPE TIMES ----------------------------------------- */
function mealTimes(m) {
  if (!m) return null;
  const prep = Number(m.prepMinutes) || 0, cook = Number(m.cookMinutes) || 0;
  const total = Number(m.totalMinutes) || (prep + cook);
  return total > 0 ? { prep, cook, total } : null;
}
function fmtMinutes(n) {
  n = Math.round(Number(n) || 0);
  if (n < 60) return `${n} min`;
  const h = Math.floor(n / 60), r = n % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}
function timePill(m) {
  const t = mealTimes(m);
  if (!t) return '';
  const detail = t.prep ? ` · ${t.prep} hands-on` : '';
  return `<span class="pill bg-sky-50 text-sky-800 border border-sky-200" title="Prep ${t.prep} min · cook ${t.cook} min">⏱ ${fmtMinutes(t.total)}${detail}</span>`;
}

/* ----- RENDER DISPATCH -------------------------------------- */
function render() {
  const route = currentRoute();
  const params = routeParams();
  renderNav(route);
  const app = document.getElementById('app');
  app.innerHTML = '';
  if (route === 'setup')     return renderSetup(app);
  if (route === 'generate')  return renderGenerate(app);
  if (route === 'picks')     return renderPicks(app);
  if (route === 'share')     return renderShare(app);
  if (route === 'review')    return renderReview(app, params.d, params.u);
  if (route === 'shopping')  return renderShopping(app, params.d, params.p);
  if (route === 'recipes')   return renderRecipes(app, params.d, params.p);
  if (route === 'history')   return renderHistory(app);
  if (route === 'favorites') return renderFavorites(app);
  if (route === 'pantry')    return renderPantry(app);
}
function renderNav(active) {
  const links = [
    ['setup','Setup'],['generate','1. Generate'],['picks','2. Pick'],
    ['share','3. Share'],['shopping','4. Shop'],['recipes','📖 Recipes'],
    ['history','🗓 History'],['favorites','★ Favs'],['pantry','🧺 Pantry'],
  ];
  const nav = document.getElementById('nav-links');
  nav.innerHTML = links
    .map(([id,label]) => {
      const cls = id === active ? 'bg-emerald-100 text-emerald-900' : 'text-stone-600 hover:bg-stone-100';
      return `<a href="#${id}" data-nav="${id}" class="px-2.5 py-1.5 rounded-md shrink-0 ${cls}">${label}</a>`;
    }).join('');
  const act = nav.querySelector(`[data-nav="${active}"]`);
  if (act && act.scrollIntoView) act.scrollIntoView({ block: 'nearest', inline: 'center' });
}

/* ----- SETUP VIEW ------------------------------------------- */
function renderSetup(root) {
  const p = state.profiles;
  root.innerHTML = `
    <div class="space-y-6">
      <header><h2 class="text-2xl font-semibold">Setup</h2>
        <p class="text-stone-600 mt-1">Configure profiles, API key, and preferences. Everything is stored only in this browser.</p></header>
      <section class="bg-white p-5 rounded-lg border border-stone-200">
        <h3 class="font-semibold mb-3">Claude API</h3>
        <label class="block text-sm font-medium text-stone-700 mb-1">Anthropic API key</label>
        <input id="api-key" type="password" placeholder="sk-ant-..." value="${escapeHtml(state.apiKey)}"
          class="w-full px-3 py-2 border border-stone-300 rounded-md font-mono text-sm" />
        <p class="text-xs text-stone-500 mt-1">Stored in localStorage. Get one at console.anthropic.com.</p>
        <label class="block text-sm font-medium text-stone-700 mb-1 mt-4">Model</label>
        <select id="model" class="w-full sm:w-auto px-3 py-2 border border-stone-300 rounded-md text-sm">
          ${MODELS.map(([id, label]) => `<option value="${id}" ${state.model === id ? 'selected' : ''}>${label}</option>`).join('')}
        </select>
      </section>
      ${profileCard('a', p.a, 'Person A')}
      ${profileCard('b', p.b, 'Person B')}
      <section class="bg-white p-5 rounded-lg border border-stone-200">
        <h3 class="font-semibold mb-3">Cooking style preferences (optional)</h3>
        <textarea id="style-notes" rows="3" placeholder="e.g., Mediterranean-leaning, easy bulk prep on Sundays, no shellfish, love spicy food..."
          class="w-full px-3 py-2 border border-stone-300 rounded-md text-sm">${escapeHtml(state.styleNotes)}</textarea>
      </section>
      <div class="flex gap-3 flex-wrap">
        <button id="save-setup" class="px-5 py-2.5 bg-emerald-700 text-white rounded-md font-medium hover:bg-emerald-800">Save & continue</button>
        <button id="reset-state" class="px-5 py-2.5 bg-white border border-stone-300 text-stone-700 rounded-md hover:bg-stone-100">Reset all data</button>
      </div>
    </div>`;
  document.getElementById('save-setup').onclick = () => {
    state.apiKey = document.getElementById('api-key').value.trim();
    state.model = document.getElementById('model').value;
    state.styleNotes = document.getElementById('style-notes').value;
    ['a','b'].forEach(k => { state.profiles[k] = readProfile(k); });
    saveState(); toast('Saved'); go('generate');
  };
  document.getElementById('reset-state').onclick = () => {
    if (!confirm('Wipe all data (profiles, API key, picks, favorites, pantry, history)?')) return;
    localStorage.removeItem(STORAGE_KEY); state = defaultState(); render();
  };
}
function profileCard(key, p, fallback) {
  return `<section class="bg-white p-5 rounded-lg border border-stone-200">
    <h3 class="font-semibold mb-3">${escapeHtml(p.name || fallback)} — profile</h3>
    <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
      <label class="block text-sm">Name<br><input data-pf="${key}.name" value="${escapeHtml(p.name)}" class="w-full mt-1 px-3 py-2 border border-stone-300 rounded-md"></label>
      <label class="block text-sm">Weight (lbs)<br><input data-pf="${key}.weightLbs" type="number" value="${p.weightLbs}" class="w-full mt-1 px-3 py-2 border border-stone-300 rounded-md"></label>
      <label class="block text-sm">Activity<br><input data-pf="${key}.activity" value="${escapeHtml(p.activity)}" class="w-full mt-1 px-3 py-2 border border-stone-300 rounded-md"></label>
      <label class="block text-sm">Goal<br><input data-pf="${key}.goal" value="${escapeHtml(p.goal)}" class="w-full mt-1 px-3 py-2 border border-stone-300 rounded-md"></label>
      <label class="block text-sm">Daily kcal target<br><input data-pf="${key}.kcalTarget" type="number" value="${p.kcalTarget}" class="w-full mt-1 px-3 py-2 border border-stone-300 rounded-md"></label>
      <label class="block text-sm">Daily protein target (g)<br><input data-pf="${key}.proteinTarget" type="number" value="${p.proteinTarget}" class="w-full mt-1 px-3 py-2 border border-stone-300 rounded-md"></label>
      <label class="block text-sm">Carb range low (g)<br><input data-pf="${key}.carbRangeLow" type="number" value="${p.carbRangeLow}" class="w-full mt-1 px-3 py-2 border border-stone-300 rounded-md"></label>
      <label class="block text-sm">Carb range high (g)<br><input data-pf="${key}.carbRangeHigh" type="number" value="${p.carbRangeHigh}" class="w-full mt-1 px-3 py-2 border border-stone-300 rounded-md"></label>
      <label class="block text-sm md:col-span-2">Notes / preferences<br><textarea data-pf="${key}.notes" rows="2" class="w-full mt-1 px-3 py-2 border border-stone-300 rounded-md">${escapeHtml(p.notes)}</textarea></label>
    </div>
  </section>`;
}
function readProfile(k) {
  const get = f => { const el = document.querySelector(`[data-pf="${k}.${f}"]`); return el ? el.value : ''; };
  return {
    name: get('name'), weightLbs: Number(get('weightLbs'))||0, gender: state.profiles[k].gender,
    activity: get('activity'), goal: get('goal'),
    kcalTarget: Number(get('kcalTarget'))||0, proteinTarget: Number(get('proteinTarget'))||0,
    carbRangeLow: Number(get('carbRangeLow'))||0, carbRangeHigh: Number(get('carbRangeHigh'))||0,
    notes: get('notes'),
  };
}

/* ----- GENERATE VIEW ---------------------------------------- */
function renderGenerate(root) {
  const lastPrompt = state.lastGeneration?.prompt || '';
  const favCount = state.favorites.length;
  const active = activeCats();
  const recentCount = (state.recentMeals || []).length;
  const catToggles = CATEGORY_META.map(([id,label,emoji]) => {
    const on = active.includes(id);
    return `<label class="flex items-center gap-2 px-3 py-1.5 rounded-full border cursor-pointer text-sm ${on ? 'bg-emerald-50 border-emerald-300 text-emerald-900' : 'bg-white border-stone-300 text-stone-600'}">
      <input type="checkbox" class="cat-toggle accent-emerald-600" data-cat="${id}" ${on?'checked':''}> ${emoji} ${label}</label>`;
  }).join('');
  root.innerHTML = `
    <div class="space-y-5">
      <header><h2 class="text-2xl font-semibold">Generate meal ideas</h2>
        <p class="text-stone-600 mt-1">Choose which meals you're planning this week, describe the menu you want, and Claude returns ${OPTIONS_PER_CATEGORY} tailored options in each selected category.</p></header>
      ${state.history.length ? `<div class="bg-sky-50 border border-sky-200 rounded-lg p-3 text-sm text-sky-900">Want a week you've already done? <a href="#history" class="underline font-medium">Re-use one from History</a> instead of generating.</div>` : ''}
      <section class="bg-white p-5 rounded-lg border border-stone-200">
        <label class="block text-sm font-medium mb-2">Which meals are you planning this week?</label>
        <div id="cat-toggles" class="flex flex-wrap gap-2">${catToggles}</div>
        <p class="text-xs text-stone-500 mt-2">Unchecked categories are skipped everywhere — no options, picks, or shopping items for them.</p>
      </section>
      <section class="bg-white p-5 rounded-lg border border-stone-200">
        <label class="block text-sm font-medium mb-1">Menu prompt</label>
        <textarea id="prompt" rows="5" placeholder="e.g., Mediterranean theme this week, big batch prep on Sunday. Lean toward bowls and sheet-pan dinners. Include one breakfast that travels well."
          class="w-full px-3 py-2 border border-stone-300 rounded-md text-sm">${escapeHtml(lastPrompt)}</textarea>
        <div class="flex flex-wrap gap-2 mt-3">
          ${['Mediterranean','Tex-Mex bowls','Asian-inspired','Sheet-pan & one-pot','Comfort food, lighter','Under 45 min total']
            .map(t => `<button class="quick-prompt text-xs px-3 py-1 bg-stone-100 hover:bg-stone-200 rounded-full">${t}</button>`).join('')}
        </div>
        ${favCount > 0 ? `<label class="flex items-center gap-2 text-sm mt-3 text-stone-700">
          <input id="include-favs" type="checkbox" ${state.includeFavoritesInGen?'checked':''} class="accent-emerald-600">
          Bias toward my <a href="#favorites" class="underline text-emerald-700">${favCount} favorite${favCount===1?'':'s'}</a>
        </label>` : ''}
        <div class="mt-4 flex items-center gap-3 flex-wrap">
          <button id="generate-btn" class="px-5 py-2.5 bg-emerald-700 text-white rounded-md font-medium hover:bg-emerald-800 disabled:opacity-60 flex items-center gap-2">
            <span id="gen-spinner" class="hidden"><span class="spinner"></span></span>
            <span id="gen-label">Generate meals</span>
          </button>
          <span id="gen-status" class="text-sm text-stone-600"></span>
        </div>
        ${!state.apiKey ? `<p class="mt-3 text-sm text-amber-700">No API key set. <a href="#setup" class="underline">Add one in Setup</a> first.</p>` : ''}
        ${state.finalPlan ? `<p class="mt-3 text-xs text-stone-500">Generating starts a new week: the current plan is saved to History and its shopping list is cleared.</p>` : ''}
        <p class="mt-2 text-xs text-stone-500">Variety memory: avoiding repeats of ${recentCount} recently suggested meal${recentCount===1?'':'s'}.${recentCount ? ` <button id="clear-recent" class="underline hover:text-stone-700">Clear</button>` : ''}</p>
      </section>
      ${renderImportCard()}
      <div id="results"></div>
    </div>`;
  document.querySelectorAll('.quick-prompt').forEach(btn => {
    btn.onclick = () => { const ta = document.getElementById('prompt'); ta.value = (ta.value ? ta.value + ' ' : '') + btn.textContent + '.'; };
  });
  if (document.getElementById('include-favs')) {
    document.getElementById('include-favs').onchange = e => { state.includeFavoritesInGen = e.target.checked; saveState(); };
  }
  document.querySelectorAll('.cat-toggle').forEach(cb => {
    cb.onchange = () => {
      const set = new Set(activeCats());
      if (cb.checked) set.add(cb.getAttribute('data-cat')); else set.delete(cb.getAttribute('data-cat'));
      // preserve canonical order
      state.activeCategories = CATEGORIES.filter(c => set.has(c));
      if (state.activeCategories.length === 0) { state.activeCategories = [cb.getAttribute('data-cat')]; cb.checked = true; toast('Keep at least one meal type'); }
      saveState();
      renderGenerate(root);
    };
  });
  const clearRecent = document.getElementById('clear-recent');
  if (clearRecent) clearRecent.onclick = () => { state.recentMeals = []; saveState(); toast('Variety memory cleared'); renderGenerate(root); };
  attachImportHandlers(root);
  document.getElementById('generate-btn').onclick = onGenerate;
  if (state.lastGeneration) renderResults(state.lastGeneration.meals);
}

/* ----- IMPORT-YOUR-OWN-RECIPE ------------------------------- */
function renderImportCard() {
  const imported = state.importedMeals || [];
  const cats = CATEGORY_META.map(([id,label]) => `<option value="${id}">${label}</option>`).join('');
  const list = imported.length ? `<div class="mt-3 text-sm">
      <div class="font-medium text-stone-700 mb-1">Your imported recipes (${imported.length}):</div>
      <ul class="space-y-1">${imported.map((x,i) => `<li class="flex items-center gap-2">
        <span class="pill ${DIET_META[x.meal.diet]?.cls || 'bg-stone-100 text-stone-700'}">${CAT_LABELS[x.category] || x.category}</span>
        <span class="flex-1">${escapeHtml(x.meal.name)}</span>
        <button data-remove-import="${i}" class="text-red-600 hover:bg-red-50 rounded px-2">✕</button></li>`).join('')}</ul>
    </div>` : '';
  return `<section class="bg-white p-5 rounded-lg border border-stone-200">
    <details>
      <summary class="font-semibold cursor-pointer">➕ Add your own recipe <span class="text-sm font-normal text-stone-500">(paste one you found online)</span></summary>
      <div class="mt-3 space-y-3">
        <p class="text-sm text-stone-600">Paste the full recipe text — ingredients and steps. Claude structures it, estimates macros and times, and adds it as an option in the category you choose. It stays available even when you regenerate.</p>
        <div class="flex flex-wrap items-center gap-2">
          <label class="text-sm">Category
            <select id="import-cat" class="ml-1 px-2 py-1.5 border border-stone-300 rounded-md text-sm">${cats}</select>
          </label>
        </div>
        <textarea id="import-text" rows="6" placeholder="Paste the recipe here — title, ingredients with amounts, and instructions. The more complete, the better the macro estimate."
          class="w-full px-3 py-2 border border-stone-300 rounded-md text-sm"></textarea>
        <div class="flex items-center gap-3">
          <button id="import-btn" class="px-4 py-2 bg-emerald-700 text-white rounded-md font-medium hover:bg-emerald-800 disabled:opacity-60 flex items-center gap-2">
            <span id="import-spinner" class="hidden"><span class="spinner"></span></span>
            <span id="import-label">Add to options</span>
          </button>
          <span id="import-status" class="text-sm text-stone-600"></span>
        </div>
        ${list}
      </div>
    </details>
  </section>`;
}
function attachImportHandlers(root) {
  const btn = document.getElementById('import-btn');
  if (btn) btn.onclick = async () => {
    if (!state.apiKey) { toast('Set an API key in Setup'); return; }
    const text = document.getElementById('import-text').value.trim();
    const category = document.getElementById('import-cat').value;
    if (!text) { toast('Paste a recipe first'); return; }
    const sp = document.getElementById('import-spinner'), lbl = document.getElementById('import-label'), stat = document.getElementById('import-status');
    sp.classList.remove('hidden'); lbl.textContent = 'Reading recipe…'; btn.disabled = true; stat.textContent = '';
    try {
      const meal = await callClaudeForImportedRecipe(text, category);
      meal.id = uid(); meal.category = category; meal.imported = true;
      state.importedMeals.push({ meal, category });
      // make sure the category is active so the import is visible downstream
      if (!activeCats().includes(category)) { const set = new Set(activeCats()); set.add(category); state.activeCategories = CATEGORIES.filter(c => set.has(c)); }
      // inject into the current generation set if one exists
      if (state.lastGeneration) {
        if (!state.lastGeneration.meals[category]) state.lastGeneration.meals[category] = [];
        state.lastGeneration.meals[category].push(meal);
      }
      saveState();
      toast(`Added "${meal.name}" to ${category}`);
      renderGenerate(root);
    } catch (e) {
      console.error(e);
      stat.innerHTML = `<span class="text-red-700">Error: ${escapeHtml(e.message)}</span>`;
    } finally { sp.classList.add('hidden'); lbl.textContent = 'Add to options'; btn.disabled = false; }
  };
  document.querySelectorAll('[data-remove-import]').forEach(b => {
    b.onclick = () => {
      const i = Number(b.getAttribute('data-remove-import'));
      const removed = state.importedMeals[i];
      state.importedMeals.splice(i, 1);
      // also remove from current generation set if present
      if (removed && state.lastGeneration && state.lastGeneration.meals[removed.category]) {
        state.lastGeneration.meals[removed.category] = state.lastGeneration.meals[removed.category].filter(m => m.id !== removed.meal.id);
      }
      saveState(); renderGenerate(root);
    };
  });
}
function setGenerateLoading(loading, label = '') {
  const sp = document.getElementById('gen-spinner');
  const btn = document.getElementById('generate-btn');
  const lbl = document.getElementById('gen-label');
  const stat = document.getElementById('gen-status');
  if (sp) sp.classList.toggle('hidden', !loading);
  if (btn) btn.disabled = loading;
  if (lbl) lbl.textContent = loading ? (label || 'Calling Claude…') : 'Generate meals';
  if (stat && !loading) stat.innerHTML = '';
}
let genTimer = null;
async function onGenerate() {
  const userPrompt = document.getElementById('prompt').value.trim();
  if (!state.apiKey) { toast('Set an API key in Setup'); return; }
  if (!userPrompt) { toast('Enter a prompt'); return; }
  setGenerateLoading(true);
  const started = Date.now();
  let last = null;
  const paint = () => {
    const stat = document.getElementById('gen-status'); if (!stat) return;
    const secs = Math.round((Date.now() - started) / 1000);
    const elapsed = secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${String(secs % 60).padStart(2, '0')}s`;
    const parts = last ? Object.entries(last).map(([cat, p]) => {
      const icon = p.status === 'done' ? '✓' : p.status === 'failed' ? '✕' : '…';
      const cls = p.status === 'done' ? 'text-emerald-700' : p.status === 'failed' ? 'text-red-700' : 'text-stone-500';
      return `<span class="${cls}">${icon} ${cat} ${p.done}/${OPTIONS_PER_CATEGORY}</span>`;
    }).join(' · ') : '';
    stat.innerHTML = `<span class="text-stone-500">${elapsed} — usually 1–3 min.</span> ${parts}`;
    if (last) {
      const total = Object.values(last).reduce((s, p) => s + p.done, 0);
      const lbl = document.getElementById('gen-label');
      if (lbl) lbl.textContent = `Writing recipes… ${total}/${Object.keys(last).length * OPTIONS_PER_CATEGORY}`;
    }
  };
  clearInterval(genTimer);
  genTimer = setInterval(paint, 1000);
  paint();
  try {
    const result = await callClaudeForMeals(userPrompt, p => { last = p; paint(); });
    const failures = result._failures || []; delete result._failures;
    if (failures.length) toast(`Some categories failed (${failures.map(f => f.split(':')[0]).join(', ')}). Try "Generate" again for those.`, 6000);
    recordRecentMeals(result);
    injectImportedMeals(result);
    // New week: file the old plan in History, then clear its plan + shopping state.
    archiveCurrentWeek();
    state.finalPlan = null;
    resetWeekState();
    state.lastGeneration = { prompt: userPrompt, timestamp: Date.now(), meals: result };
    state.picks = emptyMeals();
    saveState();
    renderResults(result);
  } catch (e) {
    console.error(e);
    const stat = document.getElementById('gen-status');
    clearInterval(genTimer);
    setGenerateLoading(false);
    if (stat) stat.innerHTML = `<span class="text-red-700">Error: ${escapeHtml(e.message)}</span>`;
    return;
  } finally { clearInterval(genTimer); }
  setGenerateLoading(false);
}
function renderResults(meals) {
  const root = document.getElementById('results');
  if (!root) return;
  const order = CATEGORY_META.filter(([k]) => activeCats().includes(k) || (meals[k] || []).length > 0);
  root.innerHTML = `<div class="space-y-6 mt-2">
    ${order.map(([key,label,emoji]) => `
      <section data-category="${key}">
        <div class="flex items-center justify-between mb-3">
          <h3 class="text-lg font-semibold">${emoji} ${label} <span class="text-stone-400 text-sm font-normal" id="count-${key}">(${(meals[key]||[]).length})</span></h3>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3" id="grid-${key}">
          ${(meals[key] || []).map(m => mealCard(m, key, false)).join('')}
        </div>
      </section>`).join('')}
    <div class="pt-4 border-t border-stone-200">
      <button id="go-pick" class="px-5 py-2.5 bg-emerald-700 text-white rounded-md font-medium hover:bg-emerald-800">Next: pick my top 3 in each category →</button>
    </div>
  </div>`;
  attachMealCardHandlers();
  const gp = document.getElementById('go-pick'); if (gp) gp.onclick = () => go('picks');
}

/* Collect meal names from a generation (object of category->meals) or an array,
 * and prepend them to the rolling recent-meals memory (deduped, capped). */
function recordRecentMeals(mealsOrArray) {
  const names = [];
  if (Array.isArray(mealsOrArray)) mealsOrArray.forEach(m => m && m.name && names.push(m.name));
  else CATEGORIES.forEach(cat => (mealsOrArray[cat] || []).forEach(m => m && m.name && names.push(m.name)));
  const seen = new Set();
  const merged = [];
  [...names, ...(state.recentMeals || [])].forEach(n => {
    const key = String(n).toLowerCase().trim();
    if (key && !seen.has(key)) { seen.add(key); merged.push(n); }
  });
  state.recentMeals = merged.slice(0, RECENT_MEALS_CAP);
}

/* Re-add any user-imported recipes into a fresh generation result so they
 * survive regeneration and keep showing up as options in their category. */
function injectImportedMeals(result) {
  (state.importedMeals || []).forEach(({ meal, category }) => {
    if (!result[category]) result[category] = [];
    // avoid duplicating if already present by id
    if (!result[category].some(m => m.id === meal.id)) result[category].push(meal);
  });
}

/* ----- MEAL CARD -------------------------------------------- */
function isFavorite(meal) { return state.favorites.some(f => f.name === meal.name && f.category === meal.category); }
function mealCard(m, category, pickable, isPicked) {
  const macros = m.macrosPerServing || {};
  const ringClass = pickable && isPicked ? 'ring-2 ring-emerald-500 bg-emerald-50' : 'bg-white';
  const fav = isFavorite(m);
  const starColor = fav ? 'text-amber-400' : 'text-stone-300 hover:text-amber-400';
  const checkboxHtml = pickable ? `<label class="flex items-center gap-2 cursor-pointer ml-2">
       <input type="checkbox" data-pick="${m.id}" data-cat="${category}" ${isPicked?'checked':''} class="w-5 h-5 accent-emerald-600">
       <span class="text-sm font-medium">${isPicked?'Picked':'Pick'}</span></label>` : '';
  const linkHtml = m.recipeUrl ? `<a href="${escapeHtml(m.recipeUrl)}" target="_blank" rel="noopener" class="text-sm text-emerald-700 underline">Recipe link ↗</a>` : '';
  const diet = DIET_META[m.diet];
  const dietPill = diet ? `<span class="pill ${diet.cls}">${diet.label}</span>` : '';
  const importedPill = m.imported ? `<span class="pill bg-violet-100 text-violet-800">Imported</span>` : '';
  return `<article class="rounded-lg border border-stone-200 ${ringClass} p-4 shadow-sm" data-meal-id="${m.id}">
    <div class="flex items-start justify-between gap-2">
      <div class="flex items-start gap-2 flex-1 min-w-0">
        <button class="star-btn ${starColor} text-xl leading-none mt-0.5" data-fav="${m.id}" title="${fav?'Unfavorite':'Save to favorites'}">★</button>
        <div class="flex-1 min-w-0">
          <h4 class="font-semibold text-base">${escapeHtml(m.name)}</h4>
          <p class="text-sm text-stone-600 mt-0.5">${escapeHtml(m.description || '')}</p>
        </div>
      </div>
      ${checkboxHtml}
    </div>
    <div class="mt-2 flex flex-wrap gap-2 macro text-xs">
      <span class="pill bg-stone-100 text-stone-700">${macros.kcal||'?'} kcal</span>
      <span class="pill bg-rose-100 text-rose-800">${macros.protein||'?'}g P</span>
      <span class="pill bg-amber-100 text-amber-800">${macros.carbs||'?'}g C</span>
      <span class="pill bg-yellow-100 text-yellow-800">${macros.fat||'?'}g F</span>
      <span class="pill bg-emerald-100 text-emerald-800">batch of ${m.servings||'?'}</span>
      ${timePill(m)}
      ${dietPill}
      ${importedPill}
    </div>
    <details class="mt-3">
      <summary class="text-sm font-medium text-emerald-700 hover:text-emerald-900">Show ingredients & recipe</summary>
      <div class="mt-2 text-sm space-y-2">
        <div><div class="font-medium text-stone-700">Ingredients (for batch of ${m.servings||'?'}):</div>
          <ul class="list-disc list-inside text-stone-700">
            ${(m.ingredients || []).map(i => `<li>${escapeHtml(i.amount)} ${escapeHtml(i.unit)} ${escapeHtml(i.item)}${i.notes ? ' <span class="text-stone-500">('+escapeHtml(i.notes)+')</span>' : ''}</li>`).join('')}
          </ul>
        </div>
        <div><div class="font-medium text-stone-700">Instructions:</div>
          <div class="text-stone-700 recipe-body">${escapeHtml(m.instructions || '')}</div>
        </div>
        ${m.prepNotes ? `<div class="text-stone-600 italic">Prep tip: ${escapeHtml(m.prepNotes)}</div>` : ''}
        ${linkHtml ? `<div>${linkHtml}</div>` : ''}
      </div>
    </details>
    <div class="mt-3 flex justify-end">
      <button data-more="${m.id}" data-more-cat="${category}" class="text-xs px-3 py-1 bg-white border border-emerald-300 text-emerald-700 rounded-full hover:bg-emerald-50 flex items-center gap-1.5">
        <span class="more-spinner-${m.id} hidden"><span class="spinner" style="width:0.9em;height:0.9em"></span></span>
        More like this
      </button>
    </div>
  </article>`;
}
function attachMealCardHandlers() {
  document.querySelectorAll('[data-fav]').forEach(btn => {
    btn.onclick = () => {
      const id = btn.getAttribute('data-fav');
      const meal = findMealById(id); if (!meal) return;
      toggleFavorite(meal);
      const fav = isFavorite(meal);
      btn.className = `star-btn ${fav?'text-amber-400':'text-stone-300 hover:text-amber-400'} text-xl leading-none mt-0.5`;
      btn.title = fav ? 'Unfavorite' : 'Save to favorites';
    };
  });
  document.querySelectorAll('[data-more]').forEach(btn => {
    btn.onclick = async () => {
      const id = btn.getAttribute('data-more');
      const cat = btn.getAttribute('data-more-cat');
      const meal = findMealById(id); if (!meal) return;
      await onMoreLikeThis(meal, cat, btn);
    };
  });
  document.querySelectorAll('input[data-pick]').forEach(cb => {
    cb.onchange = () => {
      const id = cb.getAttribute('data-pick'); const cat = cb.getAttribute('data-cat');
      const picks = state.picks[cat]; const i = picks.indexOf(id);
      if (cb.checked) {
        if (picks.length >= 3) { cb.checked = false; toast(`Max 3 ${cat}s — uncheck one first`); return; }
        if (i < 0) picks.push(id);
      } else { if (i >= 0) picks.splice(i, 1); }
      saveState();
      if (currentRoute() === 'picks') renderPicks(document.getElementById('app'));
    };
  });
}
function findMealById(id) {
  const meals = state.lastGeneration?.meals || {};
  for (const cat of CATEGORIES) {
    const m = (meals[cat] || []).find(x => x.id === id); if (m) return m;
  }
  return state.favorites.find(f => f.id === id);
}
function toggleFavorite(meal) {
  const idx = state.favorites.findIndex(f => f.name === meal.name && f.category === meal.category);
  if (idx >= 0) { state.favorites.splice(idx, 1); toast('Removed from favorites'); }
  else { const c = clone(meal); if (!c.id) c.id = uid(); state.favorites.push(c); toast('Saved to favorites ★'); }
  saveState();
}
async function onMoreLikeThis(meal, category, btn) {
  if (!state.apiKey) { toast('Set an API key in Setup'); return; }
  const spin = document.querySelector(`.more-spinner-${meal.id}`);
  if (spin) spin.classList.remove('hidden');
  btn.disabled = true;
  try {
    const newMeals = await callClaudeForMoreLikeThis(meal, category, 2);
    if (!state.lastGeneration) state.lastGeneration = { prompt: '', timestamp: Date.now(), meals: emptyMeals() };
    if (!state.lastGeneration.meals[category]) state.lastGeneration.meals[category] = [];
    newMeals.forEach(m => { m.id = uid(); m.category = category; });
    recordRecentMeals(newMeals);
    state.lastGeneration.meals[category].push(...newMeals);
    saveState();
    const grid = document.getElementById(`grid-${category}`);
    if (grid) {
      const pickable = currentRoute() === 'picks';
      const wrap = document.createElement('div');
      wrap.innerHTML = newMeals.map(m => mealCard(m, category, pickable, false)).join('');
      Array.from(wrap.children).forEach(c => grid.appendChild(c));
      attachMealCardHandlers();
      const c = document.getElementById(`count-${category}`); if (c) c.textContent = `(${state.lastGeneration.meals[category].length})`;
    }
    toast(`Added ${newMeals.length} more ${category}${newMeals.length===1?'':'s'}`);
  } catch (e) { console.error(e); toast('Error: ' + e.message); }
  finally { if (spin) spin.classList.add('hidden'); btn.disabled = false; }
}
