/* ============================================================
 * MEAL PREP COORDINATOR — views2.js (loaded after views.js)
 * Contains: review (finalize), shopping, recipes, history,
 *           favorites, pantry, boot
 * ============================================================ */

function decodeShare(d) {
  try { const json = LZString.decompressFromEncodedURIComponent(d); if (!json) return null; return JSON.parse(json); }
  catch (e) { return null; }
}
function computeAutoServings(profile, category, selectedMealsInCat) {
  if (!selectedMealsInCat || selectedMealsInCat.length === 0) return new Map();
  const share = KCAL_SHARES[category] ?? 0.25;
  const totalKcalNeeded = (profile?.kcalTarget || 2000) * share * PREP_DAYS;
  const kcalPerMeal = totalKcalNeeded / selectedMealsInCat.length;
  const out = new Map();
  selectedMealsInCat.forEach(m => {
    const perServ = m.macrosPerServing?.kcal || 500;
    out.set(m.id, Math.max(0, Math.round(kcalPerMeal / perServ)));
  });
  return out;
}
function planCategories(fp) {
  return (Array.isArray(fp.activeCategories) && fp.activeCategories.length)
    ? fp.activeCategories.filter(c => CATEGORIES.includes(c))
    : CATEGORIES.filter(c => (fp.picks?.[c] || []).length > 0);
}
function blankSelections(picks) {
  const sel = {};
  CATEGORIES.forEach(cat => (picks[cat] || []).forEach(m => {
    sel[m.id] = (cat === 'dessert')
      ? { selected: false, batches: 1 }
      : { selected: false, servingsA: null, servingsB: null, servingsManual: false };
  }));
  return sel;
}

/* ----- REVIEW VIEW ------------------------------------------ */
/* Works three ways: #review?d=<picks code> (new plan from picks), #review?u=<short id>,
 * or plain #review, which re-opens the current plan on this device (used by "Back to finalize"
 * and by History re-use, so it also works for plans that arrived via a short link). */
function renderReview(root, encodedData, shortId) {
  if (shortId && !encodedData) {
    root.innerHTML = `<div class="text-stone-600 flex items-center gap-2"><span class="spinner"></span> Fetching shared plan…</div>`;
    fetchFromPasteService(shortId).then(compressed => { location.hash = `review?d=${compressed}`; })
      .catch(e => { root.innerHTML = `<div class="bg-red-50 border border-red-200 p-4 rounded-md">Could not fetch: ${escapeHtml(e.message)}</div>`; });
    return;
  }
  if (encodedData && (!state.finalPlan || state.finalPlan.encoded !== encodedData)) {
    const payload = decodeShare(encodedData);
    if (!payload) { root.innerHTML = `<div class="bg-red-50 border border-red-200 p-4 rounded-md"><p>Could not decode share link.</p></div>`; return; }
    if (payload.kind === 'finalPlan') {
      applyIncomingFinalPlan(payload, encodedData);
    } else {
      const fp = { encoded: encodedData, from: payload.from, profiles: payload.profiles, prompt: payload.prompt,
                   picks: payload.picks || {}, activeCategories: [], pantryStaples: payload.pantryStaples || state.pantryStaples,
                   weeklyExtrasA: payload.weeklyExtrasA || [], weeklyExtrasB: [], selections: {}, genTs: payload.genTs || null };
      fp.activeCategories = planCategories({ activeCategories: payload.activeCategories, picks: fp.picks });
      fp.selections = blankSelections(fp.picks);
      startNewFinalPlan(fp);
    }
  }
  const fp = state.finalPlan;
  if (!fp) {
    root.innerHTML = `<div class="bg-amber-50 border border-amber-200 p-4 rounded-md"><p>No plan to finalize yet. <a href="#share" class="underline">Go to the share screen</a> to paste a code, or <a href="#history" class="underline">re-use a past week</a>.</p></div>`;
    return;
  }
  const autoServings = autoServingsForFinalPlan(fp);
  const order = CATEGORY_META.filter(([k]) => planCategories(fp).includes(k));

  root.innerHTML = `<div class="space-y-5">
    <header><h2 class="text-2xl font-semibold">Finalize the plan</h2>
      <p class="text-stone-600 mt-1">${escapeHtml(fp.from || 'Partner')} picked these. Check meals to cook — servings auto-calculate from each person's daily kcal target.</p>
      ${fp.prompt ? `<div class="mt-2 text-sm text-stone-500">Original prompt: <em>"${escapeHtml(fp.prompt)}"</em></div>` : ''}</header>
    ${order.map(([k,l,e]) => {
      const items = (fp.picks[k] || []);
      if (items.length === 0) return '';
      return `<section><h3 class="text-lg font-semibold mb-3">${e} ${l}</h3>
        <div class="space-y-3">${items.map(m => reviewMealCard(m, k, fp.selections[m.id], fp.profiles, autoServings)).join('')}</div></section>`;
    }).join('')}
    ${renderExtrasEditorForB(fp.weeklyExtrasA, fp.weeklyExtrasB)}
    <div class="pt-4 border-t border-stone-200 flex gap-3">
      <button id="build-shopping" class="px-5 py-2.5 bg-emerald-700 text-white rounded-md font-medium hover:bg-emerald-800">Generate shopping list →</button>
    </div>
  </div>`;

  document.querySelectorAll('[data-sel]').forEach(el => {
    el.onchange = () => {
      const id = el.getAttribute('data-sel'), field = el.getAttribute('data-field');
      const sel = fp.selections[id]; if (!sel) return;
      if (field === 'selected') sel.selected = el.checked;
      else if (field === 'batches') sel.batches = Math.max(1, Number(el.value)||1);
      else if (field === 'servingsA' || field === 'servingsB') { sel[field] = Math.max(0, Number(el.value)||0); sel.servingsManual = true; }
      saveState();
      if (field === 'selected') renderReview(root);
    };
  });
  attachExtrasHandlersForB();
  document.getElementById('build-shopping').onclick = () => {
    if (!selectedMealsOf(fp).length) { toast('Check at least one meal to cook'); return; }
    saveState(); go('shopping');
  };
}
function autoServingsForFinalPlan(fp) {
  const result = { a: new Map(), b: new Map() };
  MEAL_CATEGORIES.forEach(cat => {
    const sel = (fp.picks[cat] || []).filter(m => fp.selections[m.id]?.selected);
    computeAutoServings(fp.profiles?.a, cat, sel).forEach((v,k) => result.a.set(k,v));
    computeAutoServings(fp.profiles?.b, cat, sel).forEach((v,k) => result.b.set(k,v));
  });
  return result;
}
function getEffectiveServings(fp, autoServings, mealId, personKey) {
  const sel = fp.selections[mealId];
  if (!sel || !sel.selected) return 0;
  const K = personKey.toUpperCase();
  if (sel.servingsManual && sel[`servings${K}`] !== null && sel[`servings${K}`] !== undefined) return sel[`servings${K}`];
  return autoServings[personKey].get(mealId) || 0;
}
function reviewMealCard(m, category, sel, profiles, autoServings) {
  if (!sel) return '';
  const macros = m.macrosPerServing || {};
  const nameA = profiles?.a?.name || 'Person A', nameB = profiles?.b?.name || 'Person B';
  const isDessert = category === 'dessert';
  const aServ = sel.selected ? (sel.servingsManual && sel.servingsA !== null ? sel.servingsA : (autoServings.a.get(m.id) ?? 0)) : 0;
  const bServ = sel.selected ? (sel.servingsManual && sel.servingsB !== null ? sel.servingsB : (autoServings.b.get(m.id) ?? 0)) : 0;
  const diet = DIET_META[m.diet];
  const dietPill = diet ? `<span class="pill ${diet.cls}">${diet.label}</span>` : '';
  const servingsBlock = isDessert
    ? (sel.selected ? `<div class="mt-3 text-sm bg-emerald-50 border border-emerald-200 rounded p-2 flex items-center gap-2 flex-wrap">
          <span class="font-medium">Make</span>
          <input type="number" min="1" data-sel="${m.id}" data-field="batches" value="${sel.batches||1}" class="w-20 px-2 py-1 border border-stone-300 rounded">
          <span>batch${(sel.batches||1)===1?'':'es'} for the week (each makes ${m.servings||'?'} servings, shared).</span>
        </div>` : '')
    : (sel.selected ? `<div class="mt-3 text-sm bg-emerald-50 border border-emerald-200 rounded p-2">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <div><span class="font-medium">${escapeHtml(nameA)}:</span> ${aServ} servings · <span class="font-medium">${escapeHtml(nameB)}:</span> ${bServ} servings <span class="text-stone-500">(${sel.servingsManual?'manual':'auto'})</span></div>
            <button data-override-id="${m.id}" class="text-xs text-emerald-700 underline">${sel.servingsManual?'reset to auto':'override'}</button>
          </div>
          <div class="mt-2 grid grid-cols-2 gap-2 ${sel.servingsManual?'':'hidden'}">
            <label class="text-xs">Servings for ${escapeHtml(nameA)}<br><input type="number" min="0" data-sel="${m.id}" data-field="servingsA" value="${aServ}" class="w-20 mt-1 px-2 py-1 border border-stone-300 rounded"></label>
            <label class="text-xs">Servings for ${escapeHtml(nameB)}<br><input type="number" min="0" data-sel="${m.id}" data-field="servingsB" value="${bServ}" class="w-20 mt-1 px-2 py-1 border border-stone-300 rounded"></label>
          </div></div>` : '');
  return `<article class="rounded-lg border border-stone-200 bg-white p-4 ${sel.selected ? '' : 'opacity-70'}">
    <div class="flex items-start gap-3">
      <input type="checkbox" data-sel="${m.id}" data-field="selected" ${sel.selected?'checked':''} class="w-5 h-5 mt-1 accent-emerald-600 shrink-0">
      <div class="flex-1 min-w-0">
        <h4 class="font-semibold">${escapeHtml(m.name)}</h4>
        <div class="mt-1 flex flex-wrap gap-1.5 text-xs macro">
          <span class="pill bg-stone-100 text-stone-700">${macros.kcal||'?'} kcal · ${macros.protein||'?'}g P · ${macros.carbs||'?'}g C · ${macros.fat||'?'}g F</span>
          ${timePill(m)} ${dietPill}
        </div>
        <p class="text-sm text-stone-600 mt-1">${escapeHtml(m.description || '')}</p>
        ${servingsBlock}
        <details class="mt-3"><summary class="text-sm text-emerald-700 font-medium">View recipe</summary>
          <div class="mt-2 text-sm">
            <div class="font-medium">Ingredients (batch of ${m.servings||'?'}):</div>
            <ul class="list-disc list-inside text-stone-700">${(m.ingredients||[]).map(i => `<li>${escapeHtml(i.amount)} ${escapeHtml(i.unit)} ${escapeHtml(i.item)}</li>`).join('')}</ul>
            <div class="font-medium mt-2">Instructions:</div>
            <div class="text-stone-700 recipe-body">${escapeHtml(m.instructions || '')}</div>
            ${m.recipeUrl ? `<a href="${escapeHtml(m.recipeUrl)}" target="_blank" class="text-emerald-700 underline">Recipe link ↗</a>` : ''}
          </div></details>
      </div></div></article>`;
}
function renderExtrasEditorForB(extrasA, extrasB) {
  return `<section class="bg-white p-5 rounded-lg border border-stone-200">
    <h3 class="font-semibold mb-2">Additional shopping items</h3>
    <p class="text-sm text-stone-600 mb-3">Items not in any meal. Pantry staples are added separately in <a href="#pantry" class="underline">🧺 Pantry</a>.</p>
    <div class="text-sm bg-stone-50 border border-stone-200 rounded p-3 mb-3">
      <div class="font-medium text-stone-700 mb-1">${escapeHtml(state.finalPlan.profiles?.a?.name || 'Partner')} added:</div>
      ${(!extrasA || extrasA.length === 0) ? `<div class="text-stone-500 italic">(none)</div>` : `<ul class="list-disc list-inside text-stone-700">${extrasA.map(x => `<li>${escapeHtml(x.amount)} ${escapeHtml(x.unit)} ${escapeHtml(x.item)}</li>`).join('')}</ul>`}
    </div>
    <div class="font-medium text-sm mb-2">Your additions:</div>
    <div id="extras-list" class="space-y-2 mb-3">${(extrasB||[]).map((x,i) => extrasRow(x,i)).join('')}</div>
    <button id="add-extra" class="text-sm px-3 py-1.5 bg-white border border-emerald-300 text-emerald-700 rounded-md hover:bg-emerald-50">+ Add item</button>
  </section>`;
}
function attachExtrasHandlersForB() {
  attachExtrasHandlers('B');
  document.querySelectorAll('[data-override-id]').forEach(btn => {
    btn.onclick = () => {
      const id = btn.getAttribute('data-override-id'); const sel = state.finalPlan.selections[id]; if (!sel) return;
      sel.servingsManual = !sel.servingsManual;
      if (sel.servingsManual && (sel.servingsA === null || sel.servingsB === null)) {
        const auto = autoServingsForFinalPlan(state.finalPlan);
        if (sel.servingsA === null) sel.servingsA = auto.a.get(id) ?? 0;
        if (sel.servingsB === null) sel.servingsB = auto.b.get(id) ?? 0;
      }
      saveState();
      renderReview(document.getElementById('app'));
    };
  });
}

/* ----- SHARED FINAL-PLAN PAYLOAD ---------------------------- */
function buildFinalPlanPayload() {
  const fp = state.finalPlan; if (!fp) return null;
  return { v: 2, kind: 'finalPlan', from: state.profiles.a.name, profiles: shareProfiles(fp.profiles), prompt: fp.prompt,
           picks: fp.picks, activeCategories: fp.activeCategories, selections: fp.selections, weeklyExtrasA: fp.weeklyExtrasA,
           weeklyExtrasB: fp.weeklyExtrasB, pantryStaples: fp.pantryStaples,
           historyId: fp.historyId, genTs: fp.genTs || null,
           weekHave: state.weekHave || {},
           scaledRecipes: state.scaledRecipes || {},
           consolidatedShopping: state.consolidatedShopping || {} };
}
function applyIncomingFinalPlan(payload, encoded) {
  const prev = state.finalPlan;
  const sameWeek = prev && payload.historyId && prev.historyId === payload.historyId;
  if (!sameWeek) { archiveCurrentWeek(); resetWeekState(); }
  state.finalPlan = { encoded, from: payload.from, profiles: payload.profiles, prompt: payload.prompt,
                      picks: payload.picks || {}, activeCategories: planCategories(payload), selections: payload.selections || {},
                      weeklyExtrasA: payload.weeklyExtrasA || [], weeklyExtrasB: payload.weeklyExtrasB || [],
                      pantryStaples: payload.pantryStaples || state.pantryStaples,
                      historyId: payload.historyId || uid(), genTs: payload.genTs || null };
  if (payload.scaledRecipes && typeof payload.scaledRecipes === 'object') state.scaledRecipes = payload.scaledRecipes;
  if (payload.consolidatedShopping && typeof payload.consolidatedShopping === 'object') state.consolidatedShopping = payload.consolidatedShopping;
  if (payload.weekHave && typeof payload.weekHave === 'object') state.weekHave = payload.weekHave;
  saveState();
}

/* ----- SHOPPING: NEED / HAVE LOGIC -------------------------- */
const AISLE_EMOJI = { produce:'🥬', meat:'🥩', seafood:'🐟', dairy:'🥛', eggs:'🥚', bakery:'🍞', pantry:'🥫', spices:'🧂', frozen:'🧊', condiments:'🫙', other:'🛍️' };
const normItem = s => String(s || '').toLowerCase().trim().replace(/\s+/g, ' ').replace(/(es|s)$/, '');
function isAlwaysHave(item) { const n = normItem(item); return (state.alwaysHave || []).some(a => normItem(a) === n); }
/** true = put it in the cart. Per-week choice wins; otherwise "always on hand" items default to have-it. */
function shopItemNeeded(item) {
  const v = state.weekHave[item];
  if (v === true) return false;
  if (v === false) return true;
  return !isAlwaysHave(item);
}
function setItemNeeded(item, needed) {
  const byDefault = !isAlwaysHave(item);
  if (needed === byDefault) delete state.weekHave[item];
  else state.weekHave[item] = !needed;
}
function toggleAlwaysHave(item) {
  if (isAlwaysHave(item)) { const n = normItem(item); state.alwaysHave = state.alwaysHave.filter(a => normItem(a) !== n); toast(`"${item}" removed from always on hand`); }
  else { state.alwaysHave.push(item); toast(`📌 "${item}" is always on hand — skipped every week`); }
  delete state.weekHave[item];
  saveState();
}
function fmtQty(it) {
  const bare = !it.unit || it.unit === 'whole';
  const amt = bare ? round(it.amount, 1) : round(it.amount, 2);
  return bare ? `${amt}` : `${amt} ${it.unit}`;
}
const capWord = s => s.charAt(0).toUpperCase() + s.slice(1);
function buildClementineText(orderedGroups) {
  const lines = [];
  const note = (state.clementineNote || '').trim();
  if (note) lines.push(note, '');
  let count = 0;
  orderedGroups.forEach(([aisle, items]) => {
    const need = items.filter(it => shopItemNeeded(it.item));
    if (!need.length) return;
    lines.push(`${capWord(aisle)}:`);
    need.forEach(it => { lines.push(`- ${it.item} — ${fmtQty(it)}`); count++; });
    lines.push('');
  });
  return { text: lines.join('\n').trim(), count };
}
function buildPlainListText(orderedGroups) {
  const lines = [];
  orderedGroups.forEach(([, items]) => items.filter(it => shopItemNeeded(it.item))
    .forEach(it => lines.push(`${fmtQty(it)} ${it.item}`.trim())));
  return lines.join('\n');
}
/** Build the aisle-ordered list for the current plan (consolidated version if it's still valid). */
function buildShoppingGroups(fp) {
  const auto = autoServingsForFinalPlan(fp);
  const { groups, totalMacros, selectedMeals } = aggregateShoppingList(fp, auto);
  const consolHash = hashShoppingInput(groups);
  const consol = state.consolidatedShopping;
  let orderedGroups, isConsolidated = false;
  if (consol && consol.hash === consolHash && Array.isArray(consol.items) && consol.items.length > 0) {
    const cg = {};
    consol.items.forEach(it => {
      const a = AISLES.includes((it.aisle || '').toLowerCase()) ? it.aisle.toLowerCase() : 'other';
      (cg[a] = cg[a] || []).push({ item: (it.item || '').toLowerCase().trim(), unit: (it.unit || '').toLowerCase().trim(), amount: Number(it.amount) || 0, source: '' });
    });
    Object.keys(cg).forEach(a => cg[a].sort((x,y) => x.item.localeCompare(y.item)));
    orderedGroups = AISLES.map(a => [a, cg[a]]).filter(([,it]) => it && it.length);
    isConsolidated = true;
  } else {
    orderedGroups = AISLES.map(a => [a, groups[a]]).filter(([,it]) => it && it.length);
  }
  return { auto, groups, totalMacros, selectedMeals, consolHash, orderedGroups, isConsolidated };
}

/* ----- SHOPPING VIEW ---------------------------------------- */
function renderShopping(root, encodedD, shortP) {
  if (shortP && (!state.finalPlan || state.finalPlan.encoded !== '__SHORT__' + shortP)) {
    root.innerHTML = `<div class="text-stone-600 flex items-center gap-2"><span class="spinner"></span> Fetching shared shopping list…</div>`;
    fetchFromPasteService(shortP).then(compressed => {
      const payload = decodeShare(compressed);
      if (!payload) { root.innerHTML = `<div class="bg-red-50 border border-red-200 p-4 rounded-md">Could not decode.</div>`; return; }
      applyIncomingFinalPlan(payload, '__SHORT__' + shortP);
      renderShopping(root);
    }).catch(e => { root.innerHTML = `<div class="bg-red-50 border border-red-200 p-4 rounded-md">Could not fetch: ${escapeHtml(e.message)}</div>`; });
    return;
  }
  if (encodedD && (!state.finalPlan || state.finalPlan.encoded !== encodedD)) {
    const payload = decodeShare(encodedD);
    if (payload && payload.kind === 'finalPlan') applyIncomingFinalPlan(payload, encodedD);
    else if (payload && payload.picks) { go('review', { d: encodedD }); return; }
    else { root.innerHTML = `<div class="bg-red-50 border border-red-200 p-4 rounded-md">Could not decode shopping link.</div>`; return; }
  }
  const fp = state.finalPlan;
  if (!fp) {
    root.innerHTML = `<div class="bg-amber-50 border border-amber-200 p-4 rounded-md">
      <p>No finalized plan yet on this device.</p>
      <p class="mt-2 text-sm">If your partner sent a link, paste it here:</p>
      <textarea id="incoming-shop" rows="2" class="w-full mt-2 px-3 py-2 border border-stone-300 rounded-md font-mono text-xs" placeholder="Paste shopping link or code..."></textarea>
      <button id="open-incoming-shop" class="mt-2 px-4 py-2 bg-emerald-700 text-white rounded-md text-sm hover:bg-emerald-800">Open shopping list</button>
      <p class="mt-3 text-sm">Or <a href="#share" class="underline">go to share screen</a> to start your own, or <a href="#history" class="underline">re-use a past week</a>.</p></div>`;
    const btn = document.getElementById('open-incoming-shop');
    if (btn) btn.onclick = () => {
      const raw = document.getElementById('incoming-shop').value.trim();
      if (!raw) { toast('Paste a link or code first'); return; }
      handleIncomingShopping(raw);
    };
    return;
  }
  archiveCurrentWeek(); // keep History up to date with this week's plan

  const { auto, groups, totalMacros, selectedMeals, consolHash, orderedGroups, isConsolidated } = buildShoppingGroups(fp);
  const nameA = fp.profiles?.a?.name || 'Person A', nameB = fp.profiles?.b?.name || 'Person B';
  const mode = state.shopMode === 'store' ? 'store' : 'plan';
  const allItems = orderedGroups.flatMap(([, items]) => items);
  const neededCount = () => allItems.filter(it => shopItemNeeded(it.item)).length;
  const pantryNames = (fp.pantryStaples || []).filter(s => s.enabled).map(s => (s.item || '').toLowerCase().trim());
  const hasAisle = a => orderedGroups.some(([x]) => x === a);
  let rowIdx = 0;

  const chip = (id, label) => `<button data-chip="${id}" class="shrink-0 text-xs px-3 py-1.5 bg-white border border-stone-300 rounded-full hover:bg-stone-100">${label}</button>`;
  const planRow = (it) => {
    const needed = shopItemNeeded(it.item), always = isAlwaysHave(it.item), idx = rowIdx++;
    const src = it.source && it.source !== 'meals' ? ` · ${escapeHtml(it.source.replace(/\bA\b/, 'added').replace(/\bB\b/, 'added'))}` : '';
    return `<li class="flex items-center gap-3 px-4 py-2.5 ${needed ? '' : 'print-hide'}">
      <input type="checkbox" id="need-${idx}" data-need="${escapeHtml(it.item)}" ${needed ? 'checked' : ''} class="w-5 h-5 shrink-0 accent-emerald-600">
      <label for="need-${idx}" data-label class="flex-1 min-w-0 cursor-pointer ${needed ? '' : 'line-through text-stone-400'}">
        <div class="leading-snug">${escapeHtml(it.item)}</div>
        <div class="text-xs text-stone-500 macro">${escapeHtml(fmtQty(it))}${src}${always ? ' · 📌 always on hand' : ''}</div>
      </label>
      <button data-always="${escapeHtml(it.item)}" class="no-print shrink-0 w-9 h-9 grid place-items-center rounded-full hover:bg-stone-100 ${always ? '' : 'opacity-30 grayscale'}" title="${always ? 'Remove from always on hand' : 'Always on hand — skip every week'}">📌</button>
      <a href="https://www.instacart.com/store/s?k=${encodeURIComponent(it.item)}" target="_blank" rel="noopener" class="no-print shrink-0 w-9 h-9 grid place-items-center rounded-full hover:bg-stone-100" title="Search on Instacart">🛒</a>
    </li>`;
  };
  const storeRow = (it) => {
    const got = !!state.checkedItems[it.item], idx = rowIdx++;
    return `<li class="flex items-center gap-3 px-4 py-3">
      <input type="checkbox" id="got-${idx}" data-got="${escapeHtml(it.item)}" ${got ? 'checked' : ''} class="w-6 h-6 shrink-0 accent-emerald-600">
      <label for="got-${idx}" data-label class="flex-1 min-w-0 cursor-pointer ${got ? 'line-through text-stone-400' : ''}">
        <span class="font-medium macro">${escapeHtml(fmtQty(it))}</span> ${escapeHtml(it.item)}
      </label>
    </li>`;
  };
  const aisleSection = ([aisle, items]) => {
    if (mode === 'store') {
      const need = items.filter(it => shopItemNeeded(it.item));
      if (!need.length) return '';
      const got = need.filter(it => state.checkedItems[it.item]).length;
      return `<section class="bg-white rounded-lg border border-stone-200 overflow-hidden">
        <div class="flex items-center justify-between px-4 py-2.5 bg-stone-50 border-b border-stone-200">
          <h3 class="font-semibold capitalize">${AISLE_EMOJI[aisle] || ''} ${aisle}</h3>
          <span class="text-xs text-stone-500" data-aisle-count="${aisle}">${got}/${need.length} in cart</span>
        </div>
        <ul class="divide-y divide-stone-100">${need.map(storeRow).join('')}</ul></section>`;
    }
    const needN = items.filter(it => shopItemNeeded(it.item)).length;
    return `<section class="bg-white rounded-lg border border-stone-200 overflow-hidden">
      <div class="flex items-center justify-between px-4 py-2.5 bg-stone-50 border-b border-stone-200">
        <h3 class="font-semibold capitalize">${AISLE_EMOJI[aisle] || ''} ${aisle} <span class="text-xs font-normal normal-case text-stone-500" data-aisle-count="${aisle}">${needN}/${items.length} to buy</span></h3>
        <button data-aisle-toggle="${aisle}" class="no-print text-xs text-emerald-700 underline px-1 py-1">${needN === 0 ? 'Need all' : 'Have all'}</button>
      </div>
      <ul class="divide-y divide-stone-100">${items.map(planRow).join('')}</ul></section>`;
  };
  const haveItems = allItems.filter(it => !shopItemNeeded(it.item));

  root.innerHTML = `<div class="space-y-4 pb-24 sm:pb-0">
    <header>
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0"><h2 class="text-2xl font-semibold">Shopping list</h2>
          <p class="text-sm text-stone-600 mt-1">${selectedMeals.length} meals · <span data-need-count>${neededCount()}</span> of ${allItems.length} items to buy${isConsolidated ? ' · consolidated' : ''}</p></div>
        <a href="#recipes" class="no-print shrink-0 text-sm px-3 py-2 bg-white border border-stone-300 rounded-md hover:bg-stone-100">📖 Recipes</a>
      </div>
      <div class="mt-3 grid grid-cols-2 sm:flex sm:flex-wrap gap-2 no-print">
        <button id="copy-clementine" class="col-span-2 sm:col-auto px-4 py-2.5 bg-emerald-700 text-white rounded-md text-sm font-medium hover:bg-emerald-800">📋 Copy for Clementine (<span data-need-count>${neededCount()}</span>)</button>
        <button id="consolidate-list" class="px-3 py-2 ${isConsolidated ? 'bg-emerald-50 text-emerald-800 border border-emerald-300' : 'bg-amber-600 text-white hover:bg-amber-700'} rounded-md text-sm flex items-center justify-center gap-2">
          <span id="consol-spinner" class="hidden"><span class="spinner"></span></span>
          <span id="consol-label">${isConsolidated ? '✓ Consolidated' : '✨ Consolidate units'}</span>
        </button>
        <button id="share-shopping" class="px-3 py-2 bg-white border border-stone-300 rounded-md text-sm hover:bg-stone-100">📤 Share</button>
        <button id="copy-list" class="px-3 py-2 bg-white border border-stone-300 rounded-md text-sm hover:bg-stone-100">Copy plain list</button>
        <button id="print-list" class="px-3 py-2 bg-white border border-stone-300 rounded-md text-sm hover:bg-stone-100">🖨 Print</button>
      </div>
    </header>

    <section id="share-shopping-panel" class="bg-white p-4 rounded-lg border border-stone-200 hidden no-print">
      <h3 class="font-semibold mb-2">Share this shopping list</h3>
      <p class="text-sm text-stone-600 mb-3">Sends your partner the same list, including what you've marked as already having. Re-share after changes — links are snapshots.</p>
      <div class="flex gap-2 items-center flex-wrap">
        <button id="make-short-shop" class="px-4 py-2 bg-emerald-700 text-white rounded-md text-sm hover:bg-emerald-800 flex items-center gap-2">
          <span id="short-shop-spinner" class="hidden"><span class="spinner"></span></span>
          <span id="short-shop-label">Generate short link</span>
        </button>
        <span id="short-shop-status" class="text-sm text-stone-600"></span>
      </div>
      <div id="short-shop-result" class="mt-3"></div>
      <p class="text-xs text-stone-500 mt-2">${SHARE_PRIVACY_NOTE}</p>
      <details class="mt-4 border-t border-stone-200 pt-3">
        <summary class="text-sm font-medium text-stone-700 hover:text-stone-900">Or use the long link (offline)</summary>
        <div class="mt-2">
          <textarea id="long-shop-link" readonly rows="3" class="w-full px-3 py-2 border border-stone-300 rounded-md font-mono text-xs bg-stone-50"></textarea>
          <button id="copy-long-shop" class="mt-2 px-4 py-2 bg-stone-700 text-white rounded-md text-sm hover:bg-stone-800">Copy long link</button>
        </div>
      </details>
    </section>

    <div class="no-print flex bg-stone-200/70 rounded-lg p-1 text-sm">
      <button data-mode="plan" class="flex-1 py-2 rounded-md ${mode === 'plan' ? 'bg-white shadow-sm font-medium' : 'text-stone-600'}">✅ What we need</button>
      <button data-mode="store" class="flex-1 py-2 rounded-md ${mode === 'store' ? 'bg-white shadow-sm font-medium' : 'text-stone-600'}">🛒 In the store</button>
    </div>

    ${mode === 'plan' ? `
    <p class="no-print text-xs text-stone-500 -mt-1">Uncheck anything you already have — only checked items are copied for Clementine. Tap 📌 to mark an item as always on hand so it's skipped every week.</p>
    <div class="no-print flex gap-2 overflow-x-auto no-scrollbar -mx-4 px-4 pb-1">
      ${pantryNames.length ? chip('have-pantry', '🧺 Have pantry staples') : ''}
      ${hasAisle('spices') ? chip('have-spices', '🧂 Have all spices') : ''}
      ${hasAisle('condiments') ? chip('have-condiments', '🫙 Have all condiments') : ''}
      ${chip('need-all', '☑️ Need everything')}
      ${Object.keys(state.weekHave).length ? chip('reset-week', '↺ Reset choices') : ''}
    </div>
    <details id="clem-panel" class="no-print bg-white rounded-lg border border-stone-200 p-4">
      <summary class="text-sm font-medium text-stone-800">💬 Clementine message — preview & edit</summary>
      <label class="block text-xs font-medium text-stone-700 mt-3 mb-1">Intro sent before the list</label>
      <textarea id="clem-note" rows="3" class="w-full px-3 py-2 border border-stone-300 rounded-md text-sm">${escapeHtml(state.clementineNote)}</textarea>
      <button id="clem-note-reset" class="text-xs text-stone-500 underline mt-1">Reset intro to default</button>
      <label class="block text-xs font-medium text-stone-700 mt-3 mb-1">What gets copied</label>
      <textarea id="clem-preview" readonly rows="10" class="w-full px-3 py-2 border border-stone-300 rounded-md font-mono text-xs bg-stone-50"></textarea>
      <p class="text-xs text-stone-500 mt-1">Copy, then paste into Clementine in Instacart so it can build the cart.</p>
    </details>` : `
    <p class="no-print text-xs text-stone-500 -mt-1">Showing only items you need. Tap each one as it goes in the cart.</p>`}

    <details id="plan-summary" class="bg-white p-4 rounded-lg border border-stone-200 text-sm">
      <summary class="font-semibold">Plan summary · ${selectedMeals.length} meals</summary>
      <ul class="list-disc list-inside text-stone-700 mt-2">
        ${selectedMeals.map(m => {
          const sel = fp.selections[m.id];
          if (m.category === 'dessert') {
            const b = Math.max(1, sel.batches || 1);
            return `<li><strong>${escapeHtml(m.name)}</strong> — ${b} batch${b===1?'':'es'} (dessert, shared)</li>`;
          }
          const aS = getEffectiveServings(fp, auto, m.id, 'a'), bS = getEffectiveServings(fp, auto, m.id, 'b');
          return `<li><strong>${escapeHtml(m.name)}</strong> — ${aS}× ${escapeHtml(nameA)}, ${bS}× ${escapeHtml(nameB)}</li>`;
        }).join('')}
      </ul>
      <div class="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-1 sm:gap-2 text-stone-600">
        <div>${escapeHtml(nameA)} total: ${round(totalMacros.a.kcal)} kcal · ${round(totalMacros.a.protein)}g P · ${round(totalMacros.a.carbs)}g C · ${round(totalMacros.a.fat)}g F</div>
        <div>${escapeHtml(nameB)} total: ${round(totalMacros.b.kcal)} kcal · ${round(totalMacros.b.protein)}g P · ${round(totalMacros.b.carbs)}g C · ${round(totalMacros.b.fat)}g F</div>
      </div>
      <div class="mt-2 text-xs text-stone-500">Daily kcal target: ${escapeHtml(nameA)} ${fp.profiles?.a?.kcalTarget || '?'}, ${escapeHtml(nameB)} ${fp.profiles?.b?.kcalTarget || '?'}.</div>
    </details>

    ${orderedGroups.map(aisleSection).join('')}

    ${mode === 'store' && haveItems.length ? `<details class="bg-white rounded-lg border border-stone-200 p-4 text-sm no-print">
      <summary class="font-medium text-stone-600">Already have (${haveItems.length}) — not on the list</summary>
      <ul class="mt-2 text-stone-500 space-y-0.5">${haveItems.map(it => `<li>${escapeHtml(it.item)}</li>`).join('')}</ul></details>` : ''}

    <div class="pt-4 border-t border-stone-200 flex gap-3 flex-wrap no-print">
      <a href="#review" class="px-5 py-2.5 bg-white border border-stone-300 rounded-md hover:bg-stone-100">← Back to finalize</a>
      ${mode === 'store' ? `<button id="reset-check" class="px-5 py-2.5 bg-white border border-stone-300 rounded-md hover:bg-stone-100 text-sm">Clear cart checks</button>` : ''}
    </div>

    <div class="sm:hidden no-print fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur border-t border-stone-200 px-4 pt-3 safe-bottom">
      <button id="copy-clementine-bar" class="w-full py-3 bg-emerald-700 text-white rounded-lg font-medium active:bg-emerald-800">📋 Copy <span data-need-count>${neededCount()}</span> items for Clementine</button>
    </div>
  </div>`;

  // Desktop: open the summary by default; phones keep it collapsed.
  const summaryEl = document.getElementById('plan-summary');
  if (summaryEl && window.matchMedia && window.matchMedia('(min-width: 640px)').matches) summaryEl.open = true;

  const rerender = () => renderShopping(root);
  const refreshCounts = () => {
    const n = neededCount();
    document.querySelectorAll('[data-need-count]').forEach(el => { el.textContent = n; });
    orderedGroups.forEach(([aisle, items]) => {
      const el = document.querySelector(`[data-aisle-count="${aisle}"]`);
      if (mode === 'plan') {
        const needN = items.filter(it => shopItemNeeded(it.item)).length;
        if (el) el.textContent = `${needN}/${items.length} to buy`;
        const tg = document.querySelector(`[data-aisle-toggle="${aisle}"]`);
        if (tg) tg.textContent = needN === 0 ? 'Need all' : 'Have all';
      } else if (el) {
        const need = items.filter(it => shopItemNeeded(it.item));
        el.textContent = `${need.filter(it => state.checkedItems[it.item]).length}/${need.length} in cart`;
      }
    });
    const pv = document.getElementById('clem-preview');
    if (pv) pv.value = buildClementineText(orderedGroups).text;
  };
  refreshCounts();

  // Plan mode: need / have toggles (updated in place so the page doesn't jump)
  document.querySelectorAll('input[data-need]').forEach(cb => {
    cb.onchange = () => {
      setItemNeeded(cb.getAttribute('data-need'), cb.checked); saveState();
      const li = cb.closest('li'), lbl = li.querySelector('[data-label]');
      lbl.classList.toggle('line-through', !cb.checked); lbl.classList.toggle('text-stone-400', !cb.checked);
      li.classList.toggle('print-hide', !cb.checked);
      refreshCounts();
    };
  });
  document.querySelectorAll('[data-always]').forEach(btn => {
    btn.onclick = () => { toggleAlwaysHave(btn.getAttribute('data-always')); rerender(); };
  });
  document.querySelectorAll('[data-aisle-toggle]').forEach(btn => {
    btn.onclick = () => {
      const aisle = btn.getAttribute('data-aisle-toggle');
      const items = (orderedGroups.find(([a]) => a === aisle) || [, []])[1];
      const makeNeeded = items.every(it => !shopItemNeeded(it.item));
      items.forEach(it => setItemNeeded(it.item, makeNeeded));
      saveState(); rerender();
    };
  });
  document.querySelectorAll('[data-chip]').forEach(btn => {
    btn.onclick = () => {
      const c = btn.getAttribute('data-chip');
      const inAisle = a => (orderedGroups.find(([x]) => x === a) || [, []])[1];
      if (c === 'have-pantry') allItems.filter(it => pantryNames.includes(it.item)).forEach(it => setItemNeeded(it.item, false));
      if (c === 'have-spices') inAisle('spices').forEach(it => setItemNeeded(it.item, false));
      if (c === 'have-condiments') inAisle('condiments').forEach(it => setItemNeeded(it.item, false));
      if (c === 'need-all') allItems.forEach(it => setItemNeeded(it.item, true));
      if (c === 'reset-week') state.weekHave = {};
      saveState(); rerender();
    };
  });
  // Store mode: in-cart check-off
  document.querySelectorAll('input[data-got]').forEach(cb => {
    cb.onchange = () => {
      const item = cb.getAttribute('data-got');
      if (cb.checked) state.checkedItems[item] = true; else delete state.checkedItems[item];
      saveState();
      const lbl = cb.closest('li').querySelector('[data-label]');
      lbl.classList.toggle('line-through', cb.checked); lbl.classList.toggle('text-stone-400', cb.checked);
      refreshCounts();
    };
  });
  document.querySelectorAll('[data-mode]').forEach(btn => {
    btn.onclick = () => { state.shopMode = btn.getAttribute('data-mode'); saveState(); rerender(); };
  });
  const resetCheck = document.getElementById('reset-check');
  if (resetCheck) resetCheck.onclick = () => { state.checkedItems = {}; saveState(); rerender(); };

  // Clementine copy
  const copyForClementine = async () => {
    const { text, count } = buildClementineText(orderedGroups);
    if (!count) { toast('Nothing to buy — every item is marked as have-it'); return; }
    const ok = await copyToClipboard(text, `Copied ${count} items — paste into Clementine`);
    if (!ok) {
      const panel = document.getElementById('clem-panel');
      if (panel) { panel.open = true; const pv = document.getElementById('clem-preview'); pv.focus(); pv.select(); }
    }
  };
  document.getElementById('copy-clementine').onclick = copyForClementine;
  const barBtn = document.getElementById('copy-clementine-bar'); if (barBtn) barBtn.onclick = copyForClementine;
  const note = document.getElementById('clem-note');
  if (note) note.oninput = () => { state.clementineNote = note.value; saveState(); refreshCounts(); };
  const noteReset = document.getElementById('clem-note-reset');
  if (noteReset) noteReset.onclick = () => { state.clementineNote = DEFAULT_CLEMENTINE_NOTE; note.value = DEFAULT_CLEMENTINE_NOTE; saveState(); refreshCounts(); };

  document.getElementById('copy-list').onclick = () => copyToClipboard(buildPlainListText(orderedGroups));
  document.getElementById('print-list').onclick = () => window.print();
  document.getElementById('consolidate-list').onclick = async () => {
    if (!state.apiKey) { toast('Set your API key in Setup first'); return; }
    const sp = document.getElementById('consol-spinner'), lbl = document.getElementById('consol-label');
    sp.classList.remove('hidden'); lbl.textContent = 'Consolidating…';
    try {
      const flat = [];
      Object.keys(groups).forEach(aisle => (groups[aisle] || []).forEach(it => flat.push({
        item: it.item, amount: round(it.amount, 3), unit: it.unit, aisle,
      })));
      const consolidated = await callClaudeForConsolidatedList(flat);
      state.consolidatedShopping = { hash: consolHash, items: consolidated };
      saveState();
      toast('Consolidated — ' + consolidated.length + ' items'); rerender();
    } catch (e) {
      toast('Error: ' + e.message); console.error(e);
      sp.classList.add('hidden'); lbl.textContent = isConsolidated ? '✓ Consolidated' : '✨ Consolidate units';
    }
  };
  const sharePanel = document.getElementById('share-shopping-panel');
  document.getElementById('share-shopping').onclick = () => {
    sharePanel.classList.toggle('hidden');
    const compressed = LZString.compressToEncodedURIComponent(JSON.stringify(buildFinalPlanPayload()));
    const ta = document.getElementById('long-shop-link'); if (ta) ta.value = location.origin + location.pathname + '#shopping?d=' + compressed;
  };
  document.getElementById('copy-long-shop').onclick = () => {
    const ta = document.getElementById('long-shop-link'); if (ta) copyToClipboard(ta.value);
  };
  document.getElementById('make-short-shop').onclick = async () => {
    const sp = document.getElementById('short-shop-spinner'), lbl = document.getElementById('short-shop-label');
    const stat = document.getElementById('short-shop-status'), result = document.getElementById('short-shop-result');
    sp.classList.remove('hidden'); lbl.textContent = 'Uploading…'; stat.textContent = ''; result.innerHTML = '';
    try {
      const compressed = LZString.compressToEncodedURIComponent(JSON.stringify(buildFinalPlanPayload()));
      const id = await postToPasteService(compressed);
      const shortUrl = location.origin + location.pathname + '#shopping?p=' + id;
      result.innerHTML = `<label class="block text-sm font-medium text-stone-700 mb-1">Share this link:</label>
        <div class="flex gap-2">
          <input id="short-shop-url" readonly value="${escapeHtml(shortUrl)}" class="flex-1 min-w-0 px-3 py-2 border border-stone-300 rounded-md font-mono text-xs bg-emerald-50">
          <button id="copy-short-shop" class="px-4 py-2 bg-emerald-700 text-white rounded-md text-sm hover:bg-emerald-800">Copy</button>
        </div><p class="text-xs text-stone-500 mt-1">${shortUrl.length} chars.</p>`;
      document.getElementById('copy-short-shop').onclick = () => copyToClipboard(shortUrl);
    } catch (e) { stat.innerHTML = `<span class="text-red-700">Error: ${escapeHtml(e.message)}. Use long link below.</span>`; }
    finally { sp.classList.add('hidden'); lbl.textContent = 'Generate short link'; }
  };
}
function hashShoppingInput(groups) {
  const flat = [];
  Object.keys(groups).sort().forEach(aisle => {
    (groups[aisle] || []).forEach(it => {
      flat.push(`${aisle}|${it.item}|${it.unit}|${(Number(it.amount) || 0).toFixed(3)}`);
    });
  });
  return flat.join('\n');
}

function aggregateShoppingList(fp, autoServings) {
  const groups = {}; const totalMacros = { a:{kcal:0,protein:0,carbs:0,fat:0}, b:{kcal:0,protein:0,carbs:0,fat:0} };
  const selectedMeals = [];
  const addIng = (item, amount, unit, aisle, source) => {
    aisle = (aisle || 'other').toLowerCase(); if (!AISLES.includes(aisle)) aisle = 'other';
    item = (item || '').toLowerCase().trim(); unit = (unit || '').toLowerCase().trim();
    if (!item || !Number.isFinite(amount) || amount <= 0) return;
    if (!groups[aisle]) groups[aisle] = [];
    const existing = groups[aisle].find(x => x.item === item && x.unit === unit);
    if (existing) { existing.amount += amount; if (source && existing.source && !existing.source.split(',').includes(source)) existing.source = existing.source + ',' + source; }
    else groups[aisle].push({ item, unit, amount, source: source || 'meals' });
  };
  CATEGORIES.forEach(cat => (fp.picks[cat] || []).forEach(m0 => {
    const m = m0.category ? m0 : { ...m0, category: cat };
    const sel = fp.selections[m.id]; if (!sel || !sel.selected) return;
    if (m.category === 'dessert') {
      // Dessert: whole batches for the week, shared. Not part of per-person macro totals.
      selectedMeals.push(m);
      const scale = Math.max(1, sel.batches || 1);
      (m.ingredients || []).forEach(i => { addIng(i.item, (Number(i.amount)||0) * scale, i.unit, i.aisle, 'meals'); });
      return;
    }
    selectedMeals.push(m);
    const aServ = getEffectiveServings(fp, autoServings, m.id, 'a');
    const bServ = getEffectiveServings(fp, autoServings, m.id, 'b');
    const servingsTotal = aServ + bServ; if (servingsTotal === 0) return;
    const scale = servingsTotal / Math.max(1, m.servings || 1);
    (m.ingredients || []).forEach(i => { addIng(i.item, (Number(i.amount)||0) * scale, i.unit, i.aisle, 'meals'); });
    const macros = m.macrosPerServing || {};
    ['kcal','protein','carbs','fat'].forEach(k => { totalMacros.a[k] += (macros[k]||0) * aServ; totalMacros.b[k] += (macros[k]||0) * bServ; });
  }));
  (fp.pantryStaples || []).forEach(s => { if (s.enabled) addIng(s.item, Number(s.amount)||0, s.unit, s.aisle, 'pantry staple'); });
  (fp.weeklyExtrasA || []).forEach(x => addIng(x.item, Number(x.amount)||0, x.unit, x.aisle, 'A'));
  (fp.weeklyExtrasB || []).forEach(x => addIng(x.item, Number(x.amount)||0, x.unit, x.aisle, 'B'));
  Object.keys(groups).forEach(a => groups[a].sort((x,y) => x.item.localeCompare(y.item)));
  return { groups, totalMacros, selectedMeals };
}

/* ----- RECIPES VIEW ----------------------------------------- */
function findMealForRecipes(mealId) {
  const fp = state.finalPlan;
  if (fp) {
    for (const cat of CATEGORIES) {
      const list = fp.picks[cat] || [];
      const idx = list.findIndex(m => m.id === mealId);
      if (idx >= 0) return { meal: list[idx], save: url => { list[idx].recipeUrl = url; saveState(); } };
    }
  }
  const gen = state.lastGeneration?.meals || {};
  for (const cat of CATEGORIES) {
    const list = gen[cat] || [];
    const idx = list.findIndex(m => m.id === mealId);
    if (idx >= 0) return { meal: list[idx], save: url => { list[idx].recipeUrl = url; saveState(); } };
  }
  const favIdx = state.favorites.findIndex(f => f.id === mealId);
  if (favIdx >= 0) return { meal: state.favorites[favIdx], save: url => { state.favorites[favIdx].recipeUrl = url; saveState(); } };
  return null;
}
function recipesViewMeals() {
  const fp = state.finalPlan;
  if (fp) {
    const out = [];
    CATEGORIES.forEach(cat => {
      (fp.picks[cat] || []).forEach(m => { const sel = fp.selections[m.id]; if (sel && sel.selected) out.push({ meal: m, category: cat }); });
    });
    if (out.length > 0) return { meals: out, label: "meals you're cooking this week" };
  }
  const gen = state.lastGeneration?.meals;
  if (gen && state.picks) {
    const out = [];
    CATEGORIES.forEach(cat => {
      (state.picks[cat] || []).forEach(id => { const m = (gen[cat] || []).find(x => x.id === id); if (m) out.push({ meal: m, category: cat }); });
    });
    if (out.length > 0) return { meals: out, label: 'your top picks' };
  }
  if (gen) {
    const out = [];
    CATEGORIES.forEach(cat => { (gen[cat] || []).forEach(m => out.push({ meal: m, category: cat })); });
    if (out.length > 0) return { meals: out, label: 'all generated meals this week' };
  }
  return { meals: [], label: '' };
}
function renderRecipes(root, encodedD, shortP) {
  // Cross-device sharing: fetch finalPlan from URL params if needed
  if (shortP && (!state.finalPlan || state.finalPlan.encoded !== '__SHORT__' + shortP)) {
    root.innerHTML = `<div class="text-stone-600 flex items-center gap-2"><span class="spinner"></span> Fetching shared recipes…</div>`;
    fetchFromPasteService(shortP).then(compressed => {
      const payload = decodeShare(compressed);
      if (!payload) { root.innerHTML = `<div class="bg-red-50 border border-red-200 p-4 rounded-md">Could not decode.</div>`; return; }
      applyIncomingFinalPlan(payload, '__SHORT__' + shortP);
      renderRecipes(root);
    }).catch(e => { root.innerHTML = `<div class="bg-red-50 border border-red-200 p-4 rounded-md">Could not fetch: ${escapeHtml(e.message)}</div>`; });
    return;
  }
  if (encodedD && (!state.finalPlan || state.finalPlan.encoded !== encodedD)) {
    const payload = decodeShare(encodedD);
    if (payload && payload.kind === 'finalPlan') applyIncomingFinalPlan(payload, encodedD);
    else { root.innerHTML = `<div class="bg-red-50 border border-red-200 p-4 rounded-md">Could not decode recipes link.</div>`; return; }
  }

  const { meals, label } = recipesViewMeals();
  if (meals.length === 0) {
    root.innerHTML = `<div class="bg-amber-50 border border-amber-200 p-4 rounded-md"><p>No recipes to show yet. <a href="#generate" class="underline">Generate meals</a>, pick some, finalize a plan, or <a href="#history" class="underline">re-use a past week</a>.</p></div>`;
    return;
  }

  // Compute target servings per meal (only meaningful if finalPlan exists)
  const fp = state.finalPlan;
  const targetServings = {};
  let canScale = false;
  if (fp && label === "meals you're cooking this week") {
    const autoSrv = autoServingsForFinalPlan(fp);
    meals.forEach(({ meal, category }) => {
      if (category === 'dessert') {
        const sel = fp.selections[meal.id];
        const batches = Math.max(1, sel?.batches || 1);
        targetServings[meal.id] = batches * Math.max(1, meal.servings || 1);
      } else {
        const a = getEffectiveServings(fp, autoSrv, meal.id, 'a');
        const b = getEffectiveServings(fp, autoSrv, meal.id, 'b');
        targetServings[meal.id] = a + b;
      }
    });
    canScale = true;
  }
  const freshScaled = meal => {
    const t = targetServings[meal.id]; const c = state.scaledRecipes?.[meal.id];
    return (t && c && c.targetServings === t) ? c : null;
  };

  // Which meals need scaling (no cached scaled version, or target servings changed)
  const needsScaling = canScale ? meals.filter(({ meal }) => targetServings[meal.id] > 0 && !freshScaled(meal)) : [];
  const scaledCount = canScale ? meals.filter(({ meal }) => targetServings[meal.id] > 0 && freshScaled(meal)).length : 0;

  // Cook-day time estimate (uses scaled times where available)
  let totalMin = 0, handsOn = 0;
  const missingTimes = [];
  meals.forEach(({ meal }) => {
    const t = mealTimes(freshScaled(meal) || meal);
    if (t) { totalMin += t.total; handsOn += t.prep; } else missingTimes.push(meal);
  });

  const scaleBannerHtml = (() => {
    if (!canScale) return `<div class="bg-stone-50 border border-stone-200 p-3 rounded text-sm text-stone-600 no-print">
      ℹ️ Recipe scaling is available after you finalize a plan (when you know each person's target servings).
    </div>`;
    if (needsScaling.length === 0 && scaledCount > 0) return `<div class="bg-emerald-50 border border-emerald-200 p-3 rounded text-sm flex items-center justify-between gap-3 no-print">
      <span class="text-emerald-800">✓ All ${scaledCount} recipe${scaledCount===1?' is':'s are'} scaled to this week's servings.</span>
      <button id="rescale-all" class="text-xs px-3 py-1 bg-white border border-emerald-300 text-emerald-700 rounded hover:bg-emerald-50 flex items-center gap-1.5">
        <span id="scale-spinner" class="hidden"><span class="spinner"></span></span><span id="scale-label">Re-scale</span></button>
    </div>`;
    return `<div class="bg-amber-50 border border-amber-200 p-3 rounded text-sm flex items-center justify-between gap-3 flex-wrap no-print">
      <div class="text-amber-900">
        ${needsScaling.length} recipe${needsScaling.length===1?'':'s'} ${needsScaling.length===1?'is':'are'} unscaled (still shows original batch sizes).
      </div>
      <button id="scale-all" class="px-3 py-1.5 bg-amber-600 text-white rounded text-sm hover:bg-amber-700 flex items-center gap-2">
        <span id="scale-spinner" class="hidden"><span class="spinner"></span></span>
        <span id="scale-label">✨ Scale to weekly servings</span>
      </button>
    </div>`;
  })();
  const timeBannerHtml = `<div class="bg-sky-50 border border-sky-200 p-3 rounded text-sm flex items-center justify-between gap-3 flex-wrap">
      <div class="text-sky-900">${totalMin ? `⏱ Cook-day estimate: <strong>~${fmtMinutes(totalMin)}</strong> if made one after another (${fmtMinutes(handsOn)} hands-on). Overlapping oven and stovetop time will shorten it.` : '⏱ No time estimates yet.'}
        ${missingTimes.length ? `<span class="block text-xs mt-0.5">${missingTimes.length} recipe${missingTimes.length===1?' has':'s have'} no time estimate.</span>` : ''}</div>
      ${missingTimes.length ? `<button id="estimate-times" class="no-print px-3 py-1.5 bg-sky-700 text-white rounded text-sm hover:bg-sky-800 flex items-center gap-2">
        <span id="times-spinner" class="hidden"><span class="spinner"></span></span><span id="times-label">Estimate times</span></button>` : ''}
    </div>`;

  root.innerHTML = `<div class="space-y-5">
    <header class="flex items-start justify-between gap-3 flex-wrap">
      <div><h2 class="text-2xl font-semibold">📖 Recipes</h2>
        <p class="text-stone-600 mt-1">Full ingredients & instructions for ${label} (${meals.length} recipe${meals.length===1?'':'s'}). Tap ✎ to save a website link to a recipe.</p></div>
      <div class="flex gap-2 no-print flex-wrap">
        ${fp ? `<button id="share-recipes" class="px-4 py-2 bg-emerald-700 text-white rounded-md text-sm hover:bg-emerald-800">📤 Share recipes</button>` : ''}
        <button id="print-recipes" class="px-4 py-2 bg-stone-700 text-white rounded-md text-sm hover:bg-stone-800">Print all</button>
      </div></header>
    ${timeBannerHtml}
    ${scaleBannerHtml}
    <section id="share-recipes-panel" class="bg-white p-4 rounded-lg border border-stone-200 hidden no-print">
      <h3 class="font-semibold mb-2">Share these recipes</h3>
      <p class="text-sm text-stone-600 mb-3">Generates a link that opens directly to this recipes view (with scaled versions if you've scaled them). Same payload as the shopping share — your partner can navigate to either.</p>
      <div class="flex gap-2 items-center">
        <button id="make-short-rec" class="px-4 py-2 bg-emerald-700 text-white rounded-md text-sm hover:bg-emerald-800 flex items-center gap-2">
          <span id="short-rec-spinner" class="hidden"><span class="spinner"></span></span>
          <span id="short-rec-label">Generate short link</span>
        </button>
        <span id="short-rec-status" class="text-sm text-stone-600"></span>
      </div>
      <div id="short-rec-result" class="mt-3"></div>
      <p class="text-xs text-stone-500 mt-2">${SHARE_PRIVACY_NOTE}</p>
    </section>
    ${CATEGORIES.map(cat => {
      const items = meals.filter(x => x.category === cat);
      if (items.length === 0) return '';
      return `<section><h3 class="text-lg font-semibold mb-3 mt-2 border-b border-stone-200 pb-1">${CAT_LABELS[cat]}</h3>
        <div class="space-y-5">${items.map(x => recipeCard(x.meal, targetServings[x.meal.id])).join('')}</div></section>`;
    }).join('')}
  </div>`;
  document.getElementById('print-recipes').onclick = () => window.print();
  document.querySelectorAll('[data-recipe-edit]').forEach(btn => {
    btn.onclick = () => {
      const id = btn.getAttribute('data-recipe-edit');
      const ed = document.querySelector(`[data-recipe-editor="${id}"]`), dp = document.querySelector(`[data-recipe-display="${id}"]`);
      if (ed) ed.classList.toggle('hidden'); if (dp) dp.classList.toggle('hidden');
      const inp = ed?.querySelector('input'); if (inp && !ed.classList.contains('hidden')) inp.focus();
    };
  });
  document.querySelectorAll('[data-recipe-save]').forEach(btn => {
    btn.onclick = () => {
      const id = btn.getAttribute('data-recipe-save');
      const inp = document.querySelector(`[data-recipe-input="${id}"]`); if (!inp) return;
      const url = inp.value.trim();
      const r = findMealForRecipes(id); if (!r) { toast('Could not find meal'); return; }
      r.save(url || null);
      toast(url ? 'Recipe link saved' : 'Recipe link cleared');
      renderRecipes(root);
    };
  });
  // Toggle original/scaled per recipe
  document.querySelectorAll('[data-toggle-orig]').forEach(btn => {
    btn.onclick = () => {
      const id = btn.getAttribute('data-toggle-orig');
      const orig = document.querySelector(`[data-recipe-orig="${id}"]`);
      const scaled = document.querySelector(`[data-recipe-scaled="${id}"]`);
      if (!orig || !scaled) return;
      const showingScaled = !scaled.classList.contains('hidden');
      scaled.classList.toggle('hidden', showingScaled);
      orig.classList.toggle('hidden', !showingScaled);
      btn.textContent = showingScaled ? 'Show scaled' : 'Show original';
    };
  });
  // Estimate missing times
  const estBtn = document.getElementById('estimate-times');
  if (estBtn) estBtn.onclick = async () => {
    if (!state.apiKey) { toast('Set your API key in Setup first'); return; }
    const sp = document.getElementById('times-spinner'), lbl = document.getElementById('times-label');
    sp.classList.remove('hidden'); lbl.textContent = 'Estimating…'; estBtn.disabled = true;
    try {
      const est = await callClaudeForTimes(missingTimes);
      est.forEach(t => {
        if (!t || !t.id) return;
        const patch = { prepMinutes: Number(t.prepMinutes) || 0, cookMinutes: Number(t.cookMinutes) || 0,
                        totalMinutes: Number(t.totalMinutes) || ((Number(t.prepMinutes) || 0) + (Number(t.cookMinutes) || 0)) };
        updateMealEverywhere(t.id, patch);
      });
      saveState(); toast(`Estimated times for ${est.length} recipe${est.length===1?'':'s'}`); renderRecipes(root);
    } catch (e) {
      toast('Error: ' + e.message); console.error(e);
      sp.classList.add('hidden'); lbl.textContent = 'Estimate times'; estBtn.disabled = false;
    }
  };
  // Scale-all and re-scale handlers
  const scaleBtn = document.getElementById('scale-all') || document.getElementById('rescale-all');
  if (scaleBtn) {
    scaleBtn.onclick = async () => {
      if (!state.apiKey) { toast('Set your API key in Setup first'); return; }
      const targets = (scaleBtn.id === 'scale-all' ? needsScaling : meals).map(({ meal }) => ({
        meal, targetServings: targetServings[meal.id] || 0,
      })).filter(x => x.targetServings > 0);
      if (targets.length === 0) { toast('Nothing to scale'); return; }
      const sp = document.getElementById('scale-spinner'), lbl = document.getElementById('scale-label');
      if (sp) sp.classList.remove('hidden'); if (lbl) lbl.textContent = `Scaling ${targets.length}…`;
      scaleBtn.disabled = true;
      try {
        const scaled = await callClaudeForScaledRecipes(targets);
        if (!state.scaledRecipes) state.scaledRecipes = {};
        scaled.forEach(r => {
          if (!r.id) return;
          state.scaledRecipes[r.id] = {
            targetServings: Number(r.targetServings) || 0, name: r.name,
            ingredients: r.ingredients || [], instructions: r.instructions || '',
            prepNotes: r.prepNotes || '',
            prepMinutes: Number(r.prepMinutes) || 0, cookMinutes: Number(r.cookMinutes) || 0, totalMinutes: Number(r.totalMinutes) || 0,
          };
        });
        saveState();
        toast(`Scaled ${scaled.length} recipe${scaled.length===1?'':'s'}`);
        renderRecipes(root);
      } catch (e) { toast('Error: ' + e.message); console.error(e); if (sp) sp.classList.add('hidden'); scaleBtn.disabled = false; }
    };
  }
  // Share recipes panel
  const shareBtn = document.getElementById('share-recipes');
  if (shareBtn) {
    const panel = document.getElementById('share-recipes-panel');
    shareBtn.onclick = () => panel.classList.toggle('hidden');
    document.getElementById('make-short-rec').onclick = async () => {
      const sp = document.getElementById('short-rec-spinner'), lbl = document.getElementById('short-rec-label');
      const stat = document.getElementById('short-rec-status'), result = document.getElementById('short-rec-result');
      sp.classList.remove('hidden'); lbl.textContent = 'Uploading…'; stat.textContent = ''; result.innerHTML = '';
      try {
        const compressed = LZString.compressToEncodedURIComponent(JSON.stringify(buildFinalPlanPayload()));
        const id = await postToPasteService(compressed);
        const shortUrl = location.origin + location.pathname + '#recipes?p=' + id;
        result.innerHTML = `<label class="block text-sm font-medium text-stone-700 mb-1">Share this link:</label>
          <div class="flex gap-2">
            <input id="short-rec-url" readonly value="${escapeHtml(shortUrl)}" class="flex-1 min-w-0 px-3 py-2 border border-stone-300 rounded-md font-mono text-xs bg-emerald-50">
            <button id="copy-short-rec" class="px-4 py-2 bg-emerald-700 text-white rounded-md text-sm hover:bg-emerald-800">Copy</button>
          </div><p class="text-xs text-stone-500 mt-1">${shortUrl.length} chars. Re-share after scaling or changing selections.</p>`;
        document.getElementById('copy-short-rec').onclick = () => copyToClipboard(shortUrl);
      } catch (e) { stat.innerHTML = `<span class="text-red-700">Error: ${escapeHtml(e.message)}</span>`; }
      finally { sp.classList.add('hidden'); lbl.textContent = 'Generate short link'; }
    };
  }
}
function recipeCard(m, targetServings) {
  const macros = m.macrosPerServing || {};
  const urlDisplay = m.recipeUrl
    ? `<a href="${escapeHtml(m.recipeUrl)}" target="_blank" rel="noopener" class="text-emerald-700 underline break-all">${escapeHtml(m.recipeUrl)}</a>`
    : `<span class="text-stone-400 italic">no link saved</span>`;
  const scaled = state.scaledRecipes?.[m.id];
  const hasFreshScaled = scaled && targetServings && scaled.targetServings === targetServings;
  const ingredientsBlock = (servingsLabel, ings) => `
    <h5 class="font-semibold text-sm text-stone-800 mb-1">Ingredients</h5>
    <p class="text-xs text-stone-500 mb-1">${servingsLabel}</p>
    <ul class="text-sm text-stone-700 space-y-0.5">
      ${(ings || []).map(i => `<li><strong>${escapeHtml(i.amount)} ${escapeHtml(i.unit)}</strong> ${escapeHtml(i.item)}${i.notes ? ` <span class="text-stone-500">(${escapeHtml(i.notes)})</span>` : ''}</li>`).join('')}
    </ul>`;
  const instructionsBlock = (instr, notes) => `
    <h5 class="font-semibold text-sm text-stone-800 mb-1">Instructions</h5>
    <div class="text-sm text-stone-700 recipe-body">${escapeHtml(instr || '')}</div>
    ${notes ? `<div class="mt-3 text-xs text-stone-600 italic"><strong>Prep tip:</strong> ${escapeHtml(notes)}</div>` : ''}`;
  const scaledHtml = hasFreshScaled ? `<div data-recipe-scaled="${m.id}" class="mt-4 grid grid-cols-1 md:grid-cols-3 gap-4">
    <div class="md:col-span-1 bg-emerald-50 p-3 rounded">
      ${ingredientsBlock(`✨ scaled to ${scaled.targetServings} servings (this week)`, scaled.ingredients)}
    </div>
    <div class="md:col-span-2">
      ${instructionsBlock(scaled.instructions, scaled.prepNotes)}
    </div></div>` : '';
  const originalHtml = `<div data-recipe-orig="${m.id}" class="${hasFreshScaled ? 'hidden' : ''} mt-4 grid grid-cols-1 md:grid-cols-3 gap-4">
    <div class="md:col-span-1">
      ${ingredientsBlock(`original batch of ${m.servings || '?'}`, m.ingredients)}
    </div>
    <div class="md:col-span-2">
      ${instructionsBlock(m.instructions, m.prepNotes)}
    </div></div>`;
  const toggleBtn = hasFreshScaled ? `<button data-toggle-orig="${m.id}" class="text-xs text-emerald-700 underline ml-3 no-print">Show original</button>` : '';
  return `<article class="bg-white p-4 sm:p-5 rounded-lg border border-stone-200">
    <div class="flex items-start justify-between gap-3 mb-2 flex-wrap">
      <div class="flex-1 min-w-[12rem]"><h4 class="font-semibold text-lg">${escapeHtml(m.name)}${hasFreshScaled ? ` <span class="text-xs font-normal text-emerald-700 align-middle">· ✨ scaled to ${scaled.targetServings}</span>` : ''}${toggleBtn}</h4>
        <p class="text-sm text-stone-600">${escapeHtml(m.description || '')}</p></div>
      <div class="flex flex-wrap gap-1 macro text-xs sm:justify-end">
        ${timePill(hasFreshScaled && mealTimes(scaled) ? scaled : m)}
        <span class="pill bg-stone-100 text-stone-700">${macros.kcal||'?'} kcal</span>
        <span class="pill bg-rose-100 text-rose-800">${macros.protein||'?'}g P</span>
        <span class="pill bg-amber-100 text-amber-800">${macros.carbs||'?'}g C</span>
        <span class="pill bg-yellow-100 text-yellow-800">${macros.fat||'?'}g F</span>
      </div></div>
    <div class="text-sm mt-3">
      <span class="font-medium text-stone-700">Source:</span>
      <span data-recipe-display="${m.id}">${urlDisplay} <button data-recipe-edit="${m.id}" class="text-stone-500 hover:text-emerald-700 ml-1 no-print" title="Edit link">✎</button></span>
      <div data-recipe-editor="${m.id}" class="hidden mt-1 flex gap-2">
        <input data-recipe-input="${m.id}" type="url" placeholder="https://..." value="${escapeHtml(m.recipeUrl || '')}" class="flex-1 min-w-0 px-2 py-1 border border-stone-300 rounded text-xs">
        <button data-recipe-save="${m.id}" class="px-3 py-1 bg-emerald-700 text-white rounded text-xs hover:bg-emerald-800">Save</button>
        <button data-recipe-edit="${m.id}" class="px-3 py-1 bg-white border border-stone-300 text-stone-700 rounded text-xs hover:bg-stone-100">Cancel</button>
      </div></div>
    ${scaledHtml}
    ${originalHtml}
  </article>`;
}

/* ----- HISTORY VIEW ----------------------------------------- */
let historyFilter = '';
function findHistoryMeal(hid, mid) {
  const h = state.history.find(x => x.id === hid);
  return h ? { h, m: (h.meals || []).find(x => x.id === mid) } : {};
}
/** Load a past week as the current plan (same meals and servings), then open Finalize. */
function reuseHistoryWeek(hid) {
  const h = state.history.find(x => x.id === hid); if (!h) return;
  if (state.finalPlan && state.finalPlan.historyId !== hid && selectedMealsOf(state.finalPlan).length &&
      !confirm("This replaces the current week's plan (it stays in History). Continue?")) return;
  archiveCurrentWeek();
  const picks = emptyMeals(), selections = {};
  (h.meals || []).forEach(m0 => {
    const m = clone(m0); const oldId = m.id; m.id = uid();
    const cat = CATEGORIES.includes(m.category) ? m.category : 'dinner'; m.category = cat;
    picks[cat].push(m);
    const s = clone(h.selections?.[oldId] || (cat === 'dessert' ? { batches: 1 } : { servingsA: null, servingsB: null, servingsManual: false }));
    s.selected = true;
    selections[m.id] = s;
  });
  const cats = CATEGORIES.filter(c => picks[c].length);
  const now = Date.now();
  state.lastGeneration = { prompt: h.prompt || '', timestamp: now, meals: clone(picks), fromHistory: hid };
  state.picks = emptyMeals(); cats.forEach(c => { state.picks[c] = picks[c].slice(0, 3).map(m => m.id); });
  state.activeCategories = cats.length ? cats : state.activeCategories;
  state.weeklyExtrasA = clone(h.weeklyExtrasA || []);
  resetWeekState();
  state.finalPlan = { encoded: '__LOCAL__' + uid(), from: state.profiles.a.name, profiles: state.profiles, prompt: h.prompt || '',
                      picks, activeCategories: cats, selections, pantryStaples: state.pantryStaples,
                      weeklyExtrasA: clone(h.weeklyExtrasA || []), weeklyExtrasB: clone(h.weeklyExtrasB || []),
                      genTs: now, historyId: uid() };
  saveState();
  toast('Week loaded — check servings, then build the shopping list');
  go('review');
}
/** Add one past recipe to this week's options (and pick it if there's room). */
function addHistoryMealToWeek(hid, mid) {
  const { m: src } = findHistoryMeal(hid, mid); if (!src) return;
  const m = clone(src); m.id = uid();
  const cat = CATEGORIES.includes(m.category) ? m.category : 'dinner'; m.category = cat;
  if (!state.lastGeneration) state.lastGeneration = { prompt: '', timestamp: Date.now(), meals: emptyMeals() };
  if (!state.lastGeneration.meals[cat]) state.lastGeneration.meals[cat] = [];
  state.lastGeneration.meals[cat].push(m);
  if (!activeCats().includes(cat)) { const set = new Set(activeCats()); set.add(cat); state.activeCategories = CATEGORIES.filter(c => set.has(c)); }
  const picked = (state.picks[cat] || (state.picks[cat] = [])).length < 3;
  if (picked) state.picks[cat].push(m.id);
  saveState();
  toast(picked ? `Added & picked "${m.name}" — see 2. Pick` : `Added "${m.name}" to ${cat} options (3 already picked)`);
}
function historyMealRow(h, m) {
  const macros = m.macrosPerServing || {}, diet = DIET_META[m.diet], fav = isFavorite(m);
  return `<li class="py-2.5">
    <div class="flex items-start gap-2">
      <div class="flex-1 min-w-0">
        <div class="font-medium leading-snug">${escapeHtml(m.name)}</div>
        <div class="flex flex-wrap gap-1 mt-1 text-xs macro">
          <span class="pill bg-stone-100 text-stone-700">${macros.kcal || '?'} kcal · ${macros.protein || '?'}g P</span>
          ${timePill(m)}
          ${diet ? `<span class="pill ${diet.cls}">${diet.label}</span>` : ''}
        </div>
      </div>
      <button data-hist-add="${h.id}|${m.id}" class="shrink-0 text-xs px-3 py-1.5 border border-emerald-300 text-emerald-700 rounded-full hover:bg-emerald-50">+ This week</button>
      <button data-hist-fav="${h.id}|${m.id}" class="star-btn shrink-0 text-xl leading-none px-1 ${fav ? 'text-amber-400' : 'text-stone-300 hover:text-amber-400'}" title="${fav ? 'Unfavorite' : 'Save to favorites'}">★</button>
    </div>
    <details class="mt-1">
      <summary class="text-xs text-emerald-700 font-medium">Recipe</summary>
      <div class="mt-2 text-sm space-y-2">
        <div class="text-stone-600">${escapeHtml(m.description || '')}</div>
        <div><div class="font-medium text-stone-700">Ingredients (batch of ${m.servings || '?'}):</div>
          <ul class="list-disc list-inside text-stone-700">${(m.ingredients || []).map(i => `<li>${escapeHtml(i.amount)} ${escapeHtml(i.unit)} ${escapeHtml(i.item)}</li>`).join('')}</ul></div>
        <div><div class="font-medium text-stone-700">Instructions:</div><div class="text-stone-700 recipe-body">${escapeHtml(m.instructions || '')}</div></div>
        ${m.recipeUrl ? `<a href="${escapeHtml(m.recipeUrl)}" target="_blank" rel="noopener" class="text-emerald-700 underline">Recipe link ↗</a>` : ''}
      </div>
    </details>
  </li>`;
}
function historyWeekCard(h, meals) {
  const isCurrent = state.finalPlan?.historyId === h.id;
  const totalMin = (h.meals || []).reduce((s, m) => s + (mealTimes(m)?.total || 0), 0);
  return `<article class="bg-white rounded-lg border ${isCurrent ? 'border-emerald-300' : 'border-stone-200'} p-4 sm:p-5">
    <div class="flex items-start justify-between gap-3 flex-wrap">
      <div class="min-w-0">
        <h3 class="font-semibold text-lg">Week of ${fmtDate(h.createdAt)} ${isCurrent ? '<span class="pill bg-emerald-100 text-emerald-800 align-middle">current</span>' : ''}</h3>
        ${h.prompt ? `<p class="text-sm text-stone-500 italic">"${escapeHtml(h.prompt)}"</p>` : ''}
        <p class="text-xs text-stone-500 mt-1">${(h.meals || []).length} recipes${totalMin ? ` · ⏱ ~${fmtMinutes(totalMin)} total cooking` : ''}</p>
      </div>
      <div class="flex gap-2">
        ${isCurrent ? `<a href="#shopping" class="px-3 py-2 bg-white border border-stone-300 rounded-md text-sm hover:bg-stone-100">Open list</a>`
          : `<button data-reuse="${h.id}" class="px-3 py-2 bg-emerald-700 text-white rounded-md text-sm hover:bg-emerald-800">↻ Re-use this week</button>`}
        <button data-del-week="${h.id}" class="px-3 py-2 text-red-700 hover:bg-red-50 rounded-md text-sm" title="Delete this week">🗑</button>
      </div>
    </div>
    <div class="mt-3 space-y-3">
      ${CATEGORIES.map(cat => {
        const items = meals.filter(m => m.category === cat); if (!items.length) return '';
        return `<div><div class="text-xs font-semibold uppercase tracking-wide text-stone-500">${CAT_LABELS[cat]}</div>
          <ul class="divide-y divide-stone-100">${items.map(m => historyMealRow(h, m)).join('')}</ul></div>`;
      }).join('')}
    </div>
  </article>`;
}
function renderHistory(root) {
  const hist = state.history || [];
  root.innerHTML = `<div class="space-y-5">
    <header><h2 class="text-2xl font-semibold">🗓 History</h2>
      <p class="text-stone-600 mt-1">Each week is saved here automatically once you open its shopping list (last ${HISTORY_CAP} weeks). Re-use a whole week, or pull single recipes into this week's picks.</p></header>
    ${hist.length ? `<input id="history-search" type="search" value="${escapeHtml(historyFilter)}" placeholder="Search past recipes (e.g. salmon, curry, oats)…"
        class="w-full px-3 py-2.5 border border-stone-300 rounded-md text-sm bg-white">` : ''}
    <div id="history-list"></div>
  </div>`;
  const list = document.getElementById('history-list');
  const drawList = () => {
    const q = historyFilter.trim().toLowerCase();
    const weeks = hist.map(h => ({ h, meals: (h.meals || []).filter(m => !q ||
        (m.name || '').toLowerCase().includes(q) || (m.description || '').toLowerCase().includes(q) ||
        (m.ingredients || []).some(i => (i.item || '').toLowerCase().includes(q))) }))
      .filter(x => x.meals.length);
    list.innerHTML = !hist.length
      ? `<div class="bg-white p-6 rounded-lg border border-stone-200 text-stone-600 text-sm">No past weeks yet. Finalize a plan and open its shopping list — it'll show up here.</div>`
      : !weeks.length ? `<div class="text-sm text-stone-500">No past recipes match "${escapeHtml(historyFilter)}".</div>`
      : `<div class="space-y-4">${weeks.map(({ h, meals }) => historyWeekCard(h, meals)).join('')}</div>`;
    list.querySelectorAll('[data-reuse]').forEach(b => { b.onclick = () => reuseHistoryWeek(b.getAttribute('data-reuse')); });
    list.querySelectorAll('[data-del-week]').forEach(b => {
      b.onclick = () => {
        if (!confirm('Delete this week from History?')) return;
        state.history = state.history.filter(h => h.id !== b.getAttribute('data-del-week'));
        saveState(); renderHistory(root);
      };
    });
    list.querySelectorAll('[data-hist-add]').forEach(b => {
      b.onclick = () => { const [hid, mid] = b.getAttribute('data-hist-add').split('|'); addHistoryMealToWeek(hid, mid); };
    });
    list.querySelectorAll('[data-hist-fav]').forEach(b => {
      b.onclick = () => {
        const [hid, mid] = b.getAttribute('data-hist-fav').split('|');
        const { m } = findHistoryMeal(hid, mid); if (!m) return;
        toggleFavorite(m);
        const fav = isFavorite(m);
        b.className = `star-btn shrink-0 text-xl leading-none px-1 ${fav ? 'text-amber-400' : 'text-stone-300 hover:text-amber-400'}`;
      };
    });
  };
  drawList();
  const search = document.getElementById('history-search');
  if (search) search.oninput = () => { historyFilter = search.value; drawList(); };
}

/* ----- FAVORITES VIEW --------------------------------------- */
function renderFavorites(root) {
  const favs = state.favorites || [];
  root.innerHTML = `<div class="space-y-5">
    <header class="flex items-baseline justify-between gap-2">
      <div><h2 class="text-2xl font-semibold">★ Favorite meals</h2>
        <p class="text-stone-600 mt-1">${favs.length} saved. Toggle "Bias toward favorites" on Generate to use them.</p></div>
      ${favs.length ? `<button id="clear-favs" class="text-sm px-3 py-1.5 text-red-700 hover:bg-red-50 rounded">Clear all</button>` : ''}
    </header>
    ${favs.length === 0 ? `<div class="bg-white p-6 rounded-lg border border-stone-200 text-stone-600 text-sm">No favorites yet. Tap the ★ on any meal card to save it.</div>` : ''}
    ${CATEGORIES.map(cat => {
      const items = favs.filter(f => f.category === cat); if (items.length === 0) return '';
      return `<section><h3 class="text-lg font-semibold mb-3">${CAT_LABELS[cat]}</h3>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">${items.map(m => mealCard(m, cat, false)).join('')}</div></section>`;
    }).join('')}
  </div>`;
  attachMealCardHandlers();
  const clr = document.getElementById('clear-favs');
  if (clr) clr.onclick = () => { if (!confirm('Remove all favorites?')) return; state.favorites = []; saveState(); render(); };
}

/* ----- PANTRY VIEW ------------------------------------------ */
const COMMON_ON_HAND = ['salt', 'kosher salt', 'black pepper', 'olive oil', 'vegetable oil', 'garlic powder', 'onion powder', 'cumin', 'paprika', 'chili powder', 'dried oregano', 'red pepper flakes'];
function renderPantry(root) {
  const staples = state.pantryStaples || [];
  const always = state.alwaysHave || [];
  root.innerHTML = `<div class="space-y-5">
    <header><h2 class="text-2xl font-semibold">🧺 Pantry</h2>
      <p class="text-stone-600 mt-1">Staples you <em>buy</em> every week, and ingredients you always <em>have</em> so they're never added to the cart.</p></header>
    <section class="bg-white p-5 rounded-lg border border-stone-200">
      <h3 class="font-semibold">Weekly staples</h3>
      <p class="text-sm text-stone-600 mb-3">Added to every shopping list when enabled. You can still mark them "have it" on the list for a given week.</p>
      <div id="staples-list" class="space-y-2 mb-3">${staples.map((x,i) => stapleRow(x,i)).join('')}</div>
      <div class="flex gap-2 flex-wrap">
        <button id="add-staple" class="text-sm px-3 py-1.5 bg-white border border-emerald-300 text-emerald-700 rounded-md hover:bg-emerald-50">+ Add staple</button>
        <button id="reset-staples" class="text-sm px-3 py-1.5 text-stone-600 hover:bg-stone-100 rounded">Reset to defaults</button>
      </div>
    </section>
    <section class="bg-white p-5 rounded-lg border border-stone-200">
      <h3 class="font-semibold">📌 Always on hand</h3>
      <p class="text-sm text-stone-600 mb-3">Things you keep stocked (salt, oils, your spice rack). They start unchecked on every shopping list, so they aren't copied to Clementine; you can still check one in a week you're running low. Fastest way to add: tap 📌 next to an item on the shopping list.</p>
      <div class="flex flex-wrap gap-2 mb-3">
        ${always.length ? always.map((a, i) => `<span class="inline-flex items-center gap-1 pl-3 pr-1 py-1 bg-amber-50 border border-amber-200 text-amber-900 rounded-full text-sm">${escapeHtml(a)}
          <button data-always-remove="${i}" class="w-6 h-6 rounded-full hover:bg-amber-100" title="Remove">✕</button></span>`).join('')
          : '<span class="text-sm text-stone-400 italic">Nothing yet.</span>'}
      </div>
      <div class="flex gap-2">
        <input id="always-input" placeholder="e.g. kosher salt, olive oil, cumin" class="flex-1 min-w-0 px-3 py-2 border border-stone-300 rounded-md text-sm">
        <button id="always-add" class="px-4 py-2 bg-emerald-700 text-white rounded-md text-sm hover:bg-emerald-800">Add</button>
      </div>
      <p class="text-xs text-stone-500 mt-1">Separate several with commas. Names should match the shopping list (singular/plural is fine).</p>
      <button id="always-common" class="mt-3 text-sm px-3 py-1.5 bg-white border border-stone-300 rounded-md hover:bg-stone-100">+ Add common basics (salt, pepper, oils, everyday spices)</button>
    </section>
  </div>`;
  document.getElementById('add-staple').onclick = () => { state.pantryStaples.push({ item:'', amount:1, unit:'', aisle:'pantry', enabled:true }); saveState(); render(); };
  document.getElementById('reset-staples').onclick = () => { if (!confirm('Reset staples to defaults?')) return; state.pantryStaples = DEFAULT_PANTRY.map(x => ({ ...x })); saveState(); render(); };
  document.querySelectorAll('[data-staple-idx]').forEach(row => {
    const idx = Number(row.getAttribute('data-staple-idx'));
    row.querySelectorAll('[data-staple-field]').forEach(inp => {
      inp.onchange = () => {
        const field = inp.getAttribute('data-staple-field'); const list = state.pantryStaples; if (!list[idx]) return;
        if (field === 'enabled') list[idx][field] = inp.checked;
        else if (field === 'amount') list[idx][field] = Number(inp.value) || 0;
        else list[idx][field] = inp.value;
        saveState();
      };
    });
  });
  document.querySelectorAll('[data-staple-remove]').forEach(btn => {
    btn.onclick = () => { state.pantryStaples.splice(Number(btn.getAttribute('data-staple-remove')),1); saveState(); render(); };
  });
  const addAlways = names => {
    let added = 0;
    names.map(n => n.toLowerCase().trim()).filter(Boolean).forEach(n => { if (!isAlwaysHave(n)) { state.alwaysHave.push(n); added++; } });
    saveState(); render(); if (added) toast(`Added ${added} item${added === 1 ? '' : 's'}`);
  };
  document.getElementById('always-add').onclick = () => addAlways(document.getElementById('always-input').value.split(','));
  document.getElementById('always-input').onkeydown = e => { if (e.key === 'Enter') addAlways(e.target.value.split(',')); };
  document.getElementById('always-common').onclick = () => addAlways(COMMON_ON_HAND);
  document.querySelectorAll('[data-always-remove]').forEach(btn => {
    btn.onclick = () => { state.alwaysHave.splice(Number(btn.getAttribute('data-always-remove')), 1); saveState(); render(); };
  });
}
function stapleRow(x, idx) {
  return `<div class="flex flex-wrap items-center gap-2 text-sm" data-staple-idx="${idx}">
    <input type="checkbox" data-staple-field="enabled" ${x.enabled?'checked':''} class="w-4 h-4 accent-emerald-600">
    <input type="number" step="0.1" min="0" data-staple-field="amount" value="${escapeHtml(x.amount)}" class="w-20 px-2 py-1 border border-stone-300 rounded">
    <input type="text" data-staple-field="unit" value="${escapeHtml(x.unit)}" class="w-24 px-2 py-1 border border-stone-300 rounded" placeholder="unit">
    <input type="text" data-staple-field="item" value="${escapeHtml(x.item)}" class="flex-1 min-w-[180px] px-2 py-1 border border-stone-300 rounded" placeholder="item">
    <select data-staple-field="aisle" class="px-2 py-1 border border-stone-300 rounded">
      ${AISLES.map(a => `<option value="${a}" ${x.aisle===a?'selected':''}>${a}</option>`).join('')}
    </select>
    <button data-staple-remove="${idx}" class="px-2 py-1 text-red-600 hover:bg-red-50 rounded">✕</button>
  </div>`;
}

/* ----- BOOT ------------------------------------------------- */
if (!location.hash) location.hash = 'setup';
render();
