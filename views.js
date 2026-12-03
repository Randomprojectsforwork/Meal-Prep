/* ============================================================
 * MEAL PREP COORDINATOR — views.js (loaded after app.js)
 * Contains: Claude API calls, picks view, extras editor,
 *           paste service, share view, incoming-link handling
 * ============================================================ */

/* ----- CLAUDE API ------------------------------------------- */
/* Streams the response so long generations show progress and never sit silently.
 * onText(fullTextSoFar) fires as text arrives. Aborts after timeoutMs. */
async function callClaude(body, { onText = null, timeoutMs = 6 * 60 * 1000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': state.apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({ ...body, stream: true }),
      signal: ctrl.signal,
    });
    if (!res.ok) { const txt = await res.text(); throw new Error(`API ${res.status}: ${txt.slice(0,400)}`); }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '', text = '', stopReason = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        let ev; try { ev = JSON.parse(line.slice(5).trim()); } catch { continue; }
        if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') { text += ev.delta.text; if (onText) onText(text); }
        else if (ev.type === 'message_delta' && ev.delta?.stop_reason) stopReason = ev.delta.stop_reason;
        else if (ev.type === 'error') throw new Error(`API error: ${ev.error?.message || 'unknown error'}`);
      }
    }
    if (stopReason === 'max_tokens' && !extractJson(text)) throw new Error('Claude\'s reply was cut off before it finished. Try again, or pick fewer categories.');
    return text;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`Claude didn't finish within ${Math.round(timeoutMs / 60000)} minutes. Try again, or switch to a faster model in Setup.`);
    if (e instanceof TypeError) throw new Error(`Couldn't reach the Claude API (${e.message}). Check your connection and API key.`);
    throw e;
  } finally { clearTimeout(timer); }
}
const currentModel = () => state.model || DEFAULT_MODEL;

const MEAL_SCHEMA_SPEC = `Each Meal object:
{
  "name": "string", "description": "1-2 sentence", "servings": <int>,
  "diet": "vegetarian" | "flexitarian" | "meat",
  "ingredients": [ { "item": "lowercase name", "amount": <number>, "unit": "cup|tbsp|tsp|oz|lb|g|ml|whole|clove|pinch|...", "aisle": "produce|meat|seafood|dairy|eggs|pantry|bakery|frozen|condiments|spices|other", "notes": "optional" } ],
  "instructions": "Numbered steps separated by newlines",
  "prepNotes": "1 sentence bulk-prep tip",
  "prepMinutes": <int hands-on minutes: chopping, mixing, assembling>,
  "cookMinutes": <int cooking/baking/simmering minutes>,
  "totalMinutes": <int start-to-finish minutes, including resting/marinating>,
  "macrosPerServing": { "kcal": <int>, "protein": <int>, "carbs": <int>, "fat": <int> },
  "recipeUrl": null OR "https://real-public-url"
}
Rules: amount must be number (0.25, 0.5 — never strings like "1/4"). recipeUrl only when HIGH CONFIDENCE real, otherwise null. All ingredient quantities are TOTAL for the batch. Times are realistic for a home cook making the full batch.
diet field: "vegetarian" = no meat/poultry/fish; "meat" = built around meat, poultry, or seafood; "flexitarian" = plant-forward where the meat/fish is a small accent or is easily omitted.`;

async function callClaudeForMeals(userPrompt, onProgress = null) {
  const pA = state.profiles.a, pB = state.profiles.b;
  const cats = activeCats();
  const favsBlock = (state.includeFavoritesInGen && state.favorites.length > 0)
    ? `\n\nUSER'S FAVORITED MEALS (lean toward similar styles):\n${state.favorites.map(f => `- ${f.name} (${f.category}): ${f.description}`).join('\n')}`
    : '';
  // Anti-repetition memory: tell the model what NOT to repeat.
  const recent = (state.recentMeals || []).slice(0, 40);
  const avoidBlock = recent.length
    ? `\n\nDO NOT REPEAT these recently suggested meals (or close variants). Pick genuinely different dishes, cuisines, and proteins:\n${recent.map(n => `- ${n}`).join('\n')}`
    : '';
  // One request per category, run in parallel: much faster than one giant reply, and one
  // slow or failed category doesn't sink the rest.
  const buildPrompts = cat => {
  const shape = `{ "${cat}": [Meal x${OPTIONS_PER_CATEGORY}] }`;
  const categoryGuidance = [
    cat === 'snack'   ? 'Snacks: simple, ~150-350 kcal, servings=1 each.' : '',
    cat === 'dessert' ? 'Desserts: make-ahead treats meant as ONE shared batch for the week (servings = the whole batch, e.g. 8-12). Keep them reasonable in sugar.' : '',
  ].filter(Boolean).join(' ');
  const dietRule = ['breakfast','lunch','dinner'].includes(cat)
    ? `\nDIET VARIETY (important): deliberately spread the "diet" field across the ${OPTIONS_PER_CATEGORY} options so they include at least two "vegetarian", at least two "meat", and at least one "flexitarian". Never return all-vegetarian or all-meat unless THIS WEEK explicitly asks for a single diet.`
    : '';
  const otherCats = cats.filter(c => c !== cat);
  const sys = `You are a meal prep assistant for a couple. Output ONLY a JSON object — no prose, no markdown.
${shape}
${MEAL_SCHEMA_SPEC}
${categoryGuidance}
Vary cuisines, proteins, and cooking methods widely unless the prompt requests a theme. Optimize for bulk prep (holds 3-5 days refrigerated).${dietRule}`;
  const userMsg = `Generate this week's ${cat} options. Provide exactly ${OPTIONS_PER_CATEGORY} options.${otherCats.length ? ` (Other meals this week — ${otherCats.join(', ')} — are planned separately; keep ${cat} distinct from typical ${otherCats.join('/')} dishes.)` : ''}

PERSON A: ${pA.name}
- ${pA.weightLbs} lbs, ${pA.gender}
- ${pA.activity}
- Goal: ${pA.goal}
- Daily: ~${pA.kcalTarget} kcal, ~${pA.proteinTarget}g protein, carbs ${pA.carbRangeLow}-${pA.carbRangeHigh}g
- Notes: ${pA.notes}

PERSON B: ${pB.name}
- ${pB.weightLbs} lbs, ${pB.gender}
- ${pB.activity}
- Goal: ${pB.goal}
- Daily: ~${pB.kcalTarget} kcal, ~${pB.proteinTarget}g protein, carbs ${pB.carbRangeLow}-${pB.carbRangeHigh}g
- Notes: ${pB.notes}

GENERAL STYLE: ${state.styleNotes || '(none)'}${favsBlock}${avoidBlock}

THIS WEEK: ${userPrompt}

Size macros at A's per-meal needs (~25% kcal breakfast, ~30% lunch, ~30% dinner, ~15% snacks); B simply eats fewer servings of the same dish. Return ONLY JSON with the key: ${cat}.`;
  return { sys, userMsg };
  };

  const progress = {};
  cats.forEach(c => { progress[c] = { done: 0, status: 'writing' }; });
  const report = () => { if (onProgress) onProgress(progress); };
  report();
  const results = await Promise.allSettled(cats.map(async cat => {
    const { sys, userMsg } = buildPrompts(cat);
    const text = await callClaude(
      { model: currentModel(), max_tokens: 16000, temperature: 1, system: sys, messages: [{ role: 'user', content: userMsg }] },
      { onText: t => { const n = (t.match(/"name"\s*:/g) || []).length; if (n !== progress[cat].done) { progress[cat].done = n; report(); } } });
    const parsed = extractJson(text);
    const arr = Array.isArray(parsed) ? parsed : (parsed && (parsed[cat] || parsed.meals));
    if (!Array.isArray(arr) || !arr.length) throw new Error('could not read the reply');
    arr.forEach(m => { m.id = uid(); m.category = cat; });
    progress[cat] = { done: arr.length, status: 'done' }; report();
    return arr;
  }));
  const out = emptyMeals(), failures = [];
  results.forEach((r, i) => {
    const cat = cats[i];
    if (r.status === 'fulfilled') out[cat] = r.value;
    else { failures.push(`${cat}: ${r.reason?.message || r.reason}`); progress[cat].status = 'failed'; }
  });
  report();
  if (failures.length === cats.length) throw new Error(failures.join(' · '));
  out._failures = failures; // partial success: caller shows which categories failed
  return out;
}
async function callClaudeForMoreLikeThis(referenceMeal, category, count = 2) {
  const sys = `Output ONLY a JSON array of exactly ${count} Meal objects.\n${MEAL_SCHEMA_SPEC}`;
  const userMsg = `Generate ${count} more ${category} ideas similar to the reference. Different recipes, same vibe.

REFERENCE:
${JSON.stringify(referenceMeal, null, 2)}

A: ~${state.profiles.a.kcalTarget} kcal/day. B: ~${state.profiles.b.kcalTarget} kcal/day (B just eats fewer servings).

Return ONLY a JSON array of ${count} Meal objects.`;
  const text = await callClaude({ model: currentModel(), max_tokens: 8000, temperature: 1, system: sys, messages: [{ role:'user', content: userMsg }] });
  const parsed = extractJson(text);
  if (!parsed) throw new Error('Could not parse JSON. First 200 chars: ' + text.slice(0,200));
  const arr = Array.isArray(parsed) ? parsed : (parsed.meals || []);
  if (!Array.isArray(arr) || arr.length === 0) throw new Error('No meals in response');
  return arr;
}

async function callClaudeForImportedRecipe(recipeText, category) {
  const isDessert = category === 'dessert';
  const sys = `You convert a pasted recipe into ONE Meal JSON object. Output ONLY the JSON object — no prose, no markdown.
${MEAL_SCHEMA_SPEC}
Guidance:
- Read the pasted recipe and capture its real ingredients, amounts, and steps. Convert fractions to decimals (1/2 -> 0.5).
- If the recipe states servings/yield, use it; otherwise estimate a sensible batch size.
- Estimate macrosPerServing from the ingredients if the recipe doesn't give them. Reasonable estimates are fine.
- Use the recipe's stated prep/cook times if given; otherwise estimate them.
- Assign each ingredient a grocery "aisle". Set the "diet" field accurately.
${isDessert ? '- This is a DESSERT: servings should be the whole make-ahead batch (e.g. 8-12).' : ''}
- If a source URL appears in the text and looks like a real public recipe page, put it in recipeUrl; otherwise null.
Return ONLY the JSON object for this ${category}.`;
  const userMsg = `Category: ${category}\n\nPASTED RECIPE:\n${recipeText}\n\nReturn ONLY one Meal JSON object.`;
  const text = await callClaude({ model: currentModel(), max_tokens: 4000, system: sys, messages: [{ role:'user', content: userMsg }] });
  const parsed = extractJson(text);
  if (!parsed) throw new Error('Could not parse recipe. First 200 chars: ' + text.slice(0,200));
  const meal = Array.isArray(parsed) ? parsed[0] : (parsed.name ? parsed : (parsed.meal || null));
  if (!meal || !meal.name) throw new Error('Could not read a recipe from that text');
  if (!Array.isArray(meal.ingredients)) meal.ingredients = [];
  if (!meal.macrosPerServing) meal.macrosPerServing = {};
  if (!meal.servings) meal.servings = 1;
  return meal;
}

/** Estimate prep/cook times for meals saved before times existed. Returns [{ id, prepMinutes, cookMinutes, totalMinutes }]. */
async function callClaudeForTimes(meals) {
  const sys = `You estimate realistic home-cook times for recipes. Output ONLY a JSON array, no prose.
Each element: { "id": "<original id>", "prepMinutes": <int hands-on>, "cookMinutes": <int cooking/baking>, "totalMinutes": <int start-to-finish incl. resting/marinating> }.
Base times on the batch size given (servings) and the instructions. Preserve each id verbatim.`;
  const compact = meals.map(m => ({
    id: m.id, name: m.name, servings: m.servings || 1,
    ingredients: (m.ingredients || []).map(i => `${i.amount} ${i.unit} ${i.item}`),
    instructions: m.instructions || '',
  }));
  const text = await callClaude({ model: currentModel(), max_tokens: 3000, system: sys,
    messages: [{ role: 'user', content: `Estimate times for:\n\n${JSON.stringify(compact, null, 2)}\n\nReturn ONLY a JSON array.` }] });
  const parsed = extractJson(text);
  const arr = Array.isArray(parsed) ? parsed : (parsed?.recipes || parsed?.times || []);
  if (!Array.isArray(arr) || !arr.length) throw new Error('Could not read time estimates');
  return arr;
}

function extractJson(text) {
  try { return JSON.parse(text); } catch {}
  const f = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (f) { try { return JSON.parse(f[1]); } catch {} }
  const fb = text.indexOf('['), lb = text.lastIndexOf(']'), fbr = text.indexOf('{'), lbr = text.lastIndexOf('}');
  if (fb >= 0 && lb > fb && (fbr < 0 || fb < fbr)) { try { return JSON.parse(text.slice(fb, lb+1)); } catch {} }
  if (fbr >= 0 && lbr > fbr) { try { return JSON.parse(text.slice(fbr, lbr+1)); } catch {} }
  return null;
}

async function callClaudeForScaledRecipes(mealsWithTargets) {
  // mealsWithTargets: [{ meal, targetServings }]
  const sys = `You are a precise recipe scaler. Output ONLY a JSON array. No prose, no markdown.

For each recipe in the input, scale it to the target servings. Rules:
- Multiply ingredient amounts proportionally. Round to practical kitchen measures (1/4, 1/3, 1/2, 2/3, 3/4, whole numbers).
- Adjust cooking times only when meaningfully different (e.g., doubled batch on one sheet pan = ~25% more time; same batch on two pans = same time).
- Mention pan size / vessel upgrades when needed for the larger volume.
- Keep instructions numbered and clear.
- All ingredient quantities are TOTAL for the scaled batch.
- Re-estimate prepMinutes / cookMinutes / totalMinutes for the scaled batch (more chopping = more prep).
- Preserve the original meal id verbatim.

Each output object:
{ "id": "<original id>", "name": "<original name>", "targetServings": <int>,
  "ingredients": [{ "item": "lowercase", "amount": <number>, "unit": "...", "aisle": "produce|meat|seafood|dairy|eggs|bakery|pantry|frozen|condiments|spices|other", "notes": "optional" }],
  "instructions": "1. step\\n2. step",
  "prepNotes": "1 sentence",
  "prepMinutes": <int>, "cookMinutes": <int>, "totalMinutes": <int> }`;
  const compact = mealsWithTargets.map(({ meal, targetServings }) => ({
    id: meal.id, name: meal.name,
    originalServings: meal.servings || 1,
    targetServings,
    ingredients: meal.ingredients || [],
    instructions: meal.instructions || '',
    prepNotes: meal.prepNotes || '',
    prepMinutes: meal.prepMinutes ?? null, cookMinutes: meal.cookMinutes ?? null, totalMinutes: meal.totalMinutes ?? null,
  }));
  const userMsg = `Scale each recipe to its targetServings. Input:\n\n${JSON.stringify(compact, null, 2)}\n\nReturn ONLY a JSON array.`;
  const text = await callClaude({ model: currentModel(), max_tokens: 16000, system: sys, messages: [{ role:'user', content: userMsg }] });
  const parsed = extractJson(text);
  if (!parsed) throw new Error('Could not parse scaled recipes. First 200 chars: ' + text.slice(0,200));
  const arr = Array.isArray(parsed) ? parsed : (parsed.recipes || []);
  if (!Array.isArray(arr) || arr.length === 0) throw new Error('No recipes in scaling response');
  return arr;
}

async function callClaudeForConsolidatedList(items) {
  // items: [{ item, amount, unit, aisle }]
  const sys = `You are a shopping list consolidator. Output ONLY a JSON array. No prose, no markdown.

Merge duplicate items (same ingredient appearing in multiple lines) by converting units when reliable:
- "1 cup spinach (loose)" ≈ 1 oz; pack ≈ 5 oz.
- "1 cup chopped onion" ≈ 1 medium onion; "1 medium onion" ≈ 6 oz.
- "1 tbsp olive oil" = 0.5 oz; standard bottle = 17 oz.
- "1 clove garlic" stays as cloves.
- "1 lb chicken breast" stays as lb.
- If conversion is unreliable or items are meaningfully different (e.g., "spinach" vs "baby spinach"), keep them separate.
- After merging, round amounts UP to practical purchase quantities when relevant (e.g., 4.2 oz spinach → buy 5 oz bag).
- Keep item names exactly as given when an item is not merged.
- Preserve the aisle field. Sort within aisle by item name.

Output format: same shape as input.
[{ "item": "lowercase", "amount": <number>, "unit": "oz|lb|cup|tbsp|tsp|clove|whole|...", "aisle": "..." }, ...]`;
  const userMsg = `Consolidate this shopping list. Input:\n\n${JSON.stringify(items, null, 2)}\n\nReturn ONLY a JSON array of consolidated items.`;
  const text = await callClaude({ model: currentModel(), max_tokens: 8000, system: sys, messages: [{ role:'user', content: userMsg }] });
  const parsed = extractJson(text);
  if (!parsed) throw new Error('Could not parse consolidated list. First 200 chars: ' + text.slice(0,200));
  const arr = Array.isArray(parsed) ? parsed : (parsed.items || []);
  if (!Array.isArray(arr)) throw new Error('Expected array in consolidation response');
  return arr;
}

/* ----- PICKS VIEW ------------------------------------------- */
function renderPicks(root) {
  if (!state.lastGeneration) {
    root.innerHTML = `<div class="bg-amber-50 border border-amber-200 p-4 rounded-md"><p>No meals generated yet. <a href="#generate" class="underline">Generate some first</a> or <a href="#history" class="underline">re-use a past week</a>.</p></div>`;
    return;
  }
  const meals = state.lastGeneration.meals;
  const order = CATEGORY_META.filter(([k]) => activeCats().includes(k) || (meals[k] || []).length > 0);
  root.innerHTML = `<div class="space-y-5">
    <header><h2 class="text-2xl font-semibold">Pick your top 3 in each category</h2>
      <p class="text-stone-600 mt-1">Select up to 3 per category. ★ saves meals; "More like this" adds 2 similar ideas.</p></header>
    ${order.map(([k,l,e]) => `
      <section data-category="${k}">
        <div class="flex items-baseline justify-between mb-3">
          <h3 class="text-lg font-semibold">${e} ${l}</h3>
          <span class="text-sm text-stone-600" data-count="${k}">${state.picks[k].length} / 3 selected</span>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3" id="grid-${k}">
          ${(meals[k] || []).map(m => mealCard(m, k, true, state.picks[k].includes(m.id))).join('')}
        </div>
      </section>`).join('')}
    ${renderExtrasEditor()}
    <div class="pt-4 border-t border-stone-200 flex gap-3">
      <a href="#generate" class="px-5 py-2.5 bg-white border border-stone-300 rounded-md hover:bg-stone-100">← Back</a>
      <button id="go-share" class="px-5 py-2.5 bg-emerald-700 text-white rounded-md font-medium hover:bg-emerald-800">Next: share →</button>
    </div>
  </div>`;
  attachMealCardHandlers();
  attachExtrasHandlers('A');
  document.getElementById('go-share').onclick = () => {
    const all = activeCats().every(c => (state.picks[c] || []).length > 0);
    if (!all && !confirm("You haven't picked in every category. Continue anyway?")) return;
    go('share');
  };
}

/* ----- EXTRAS EDITOR ---------------------------------------- */
function renderExtrasEditor(otherPersonExtras = null) {
  const extras = state.weeklyExtrasA || [];
  const otherBlock = otherPersonExtras ? `
    <div class="text-sm bg-stone-50 border border-stone-200 rounded p-3 mb-3">
      <div class="font-medium text-stone-700 mb-1">Partner's added items:</div>
      ${otherPersonExtras.length === 0 ? `<div class="text-stone-500 italic">(none)</div>` : `<ul class="list-disc list-inside text-stone-700">${otherPersonExtras.map(x => `<li>${escapeHtml(x.amount)} ${escapeHtml(x.unit)} ${escapeHtml(x.item)}</li>`).join('')}</ul>`}
    </div>` : '';
  return `<section class="bg-white p-5 rounded-lg border border-stone-200">
    <h3 class="font-semibold mb-2">Anything else for the shopping list?</h3>
    <p class="text-sm text-stone-600 mb-3">Items not in any meal. Pantry staples are managed in <a href="#pantry" class="underline">🧺 Pantry</a>.</p>
    ${otherBlock}
    <div id="extras-list" class="space-y-2 mb-3">${extras.map((x,i) => extrasRow(x,i)).join('')}</div>
    <button id="add-extra" class="text-sm px-3 py-1.5 bg-white border border-emerald-300 text-emerald-700 rounded-md hover:bg-emerald-50">+ Add item</button>
  </section>`;
}
function extrasRow(x, idx) {
  return `<div class="flex flex-wrap items-center gap-2 text-sm" data-extra-idx="${idx}">
    <input type="number" step="0.1" min="0" data-extra-field="amount" value="${escapeHtml(x.amount)}" class="w-20 px-2 py-1 border border-stone-300 rounded" placeholder="amt">
    <input type="text" data-extra-field="unit" value="${escapeHtml(x.unit)}" class="w-24 px-2 py-1 border border-stone-300 rounded" placeholder="unit">
    <input type="text" data-extra-field="item" value="${escapeHtml(x.item)}" class="flex-1 min-w-[180px] px-2 py-1 border border-stone-300 rounded" placeholder="item">
    <select data-extra-field="aisle" class="px-2 py-1 border border-stone-300 rounded">
      ${AISLES.map(a => `<option value="${a}" ${x.aisle===a?'selected':''}>${a}</option>`).join('')}
    </select>
    <button data-extra-remove="${idx}" class="px-2 py-1 text-red-600 hover:bg-red-50 rounded">✕</button>
  </div>`;
}
function attachExtrasHandlers(person) {
  const getList = () => person === 'A' ? state.weeklyExtrasA : (state.finalPlan.weeklyExtrasB || (state.finalPlan.weeklyExtrasB = []));
  const addBtn = document.getElementById('add-extra');
  if (addBtn) addBtn.onclick = () => { getList().push({ item:'', amount:1, unit:'', aisle:'other' }); saveState(); render(); };
  document.querySelectorAll('[data-extra-idx]').forEach(row => {
    const idx = Number(row.getAttribute('data-extra-idx'));
    row.querySelectorAll('[data-extra-field]').forEach(inp => {
      inp.onchange = () => {
        const field = inp.getAttribute('data-extra-field');
        const list = getList(); if (!list[idx]) return;
        list[idx][field] = field === 'amount' ? (Number(inp.value)||0) : inp.value;
        saveState();
      };
    });
  });
  document.querySelectorAll('[data-extra-remove]').forEach(btn => {
    btn.onclick = () => { getList().splice(Number(btn.getAttribute('data-extra-remove')),1); saveState(); render(); };
  });
}

/* ----- PASTE SERVICE ---------------------------------------- */
async function postToPasteService(text) {
  const form = new URLSearchParams();
  form.append('content', text); form.append('syntax', 'text');
  form.append('expiry_days', '180'); form.append('title', 'mealprep-share');
  const res = await fetch('https://dpaste.com/api/v2/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  if (!res.ok) throw new Error(`Paste service returned ${res.status}`);
  const url = (await res.text()).trim();
  const m = url.match(/\/([A-Za-z0-9]+)$/);
  if (!m) throw new Error('Could not parse short-id: ' + url);
  return m[1];
}
async function fetchFromPasteService(id) {
  if (!/^[A-Za-z0-9]{3,40}$/.test(id)) throw new Error('Invalid share ID');
  const res = await fetch(`https://dpaste.com/${id}.txt`);
  if (!res.ok) throw new Error(`Paste service returned ${res.status}`);
  return (await res.text()).trim();
}

/* ----- SHARE VIEW ------------------------------------------- */
/** Profiles trimmed for sharing: only what the partner's device needs for servings math.
 *  Weight, gender, activity, goal and notes stay on this device. */
function shareProfiles(p) {
  const pick = x => x ? { name: x.name, kcalTarget: x.kcalTarget, proteinTarget: x.proteinTarget,
                          carbRangeLow: x.carbRangeLow, carbRangeHigh: x.carbRangeHigh } : x;
  return { a: pick(p?.a), b: pick(p?.b) };
}
const SHARE_PRIVACY_NOTE = 'Uses dpaste.com (180-day expiry). Anyone with the link can view it. It includes meal picks, first names and calorie/protein targets — not weights, notes, or your API key.';

function buildPayload() {
  const meals = state.lastGeneration.meals;
  const cats = activeCats();
  const picked = {};
  cats.forEach(cat => {
    picked[cat] = (state.picks[cat] || []).map(id => (meals[cat] || []).find(m => m.id === id)).filter(Boolean);
  });
  return { v: 2, profiles: shareProfiles(state.profiles), prompt: state.lastGeneration.prompt, picks: picked,
           activeCategories: cats, genTs: state.lastGeneration.timestamp,
           weeklyExtrasA: state.weeklyExtrasA, pantryStaples: state.pantryStaples, from: state.profiles.a.name };
}
function buildShareLink() {
  const payload = buildPayload();
  const compressed = LZString.compressToEncodedURIComponent(JSON.stringify(payload));
  return { url: location.origin + location.pathname + '#review?d=' + compressed, compressed, payload };
}
function renderShare(root) {
  if (!state.lastGeneration) {
    root.innerHTML = `<div class="bg-amber-50 border border-amber-200 p-4 rounded-md"><p>No meals generated yet. <a href="#generate" class="underline">Generate some first</a>.</p></div>`;
    return;
  }
  const { url, compressed } = buildShareLink();
  const pickSummary = activeCats().map(c => `${(state.picks[c] || []).length} ${c}`).join(', ');
  root.innerHTML = `<div class="space-y-5">
    <header><h2 class="text-2xl font-semibold">Share with your partner</h2>
      <p class="text-stone-600 mt-1">Generate a short link they can tap from their phone.</p></header>
    <section class="bg-white p-5 rounded-lg border border-stone-200">
      <div class="text-sm text-stone-600 mb-3">Your picks: ${pickSummary}. Plus ${state.weeklyExtrasA.length} extra item${state.weeklyExtrasA.length===1?'':'s'}.</div>
      <div class="mb-5">
        <label class="block text-sm font-medium text-stone-700 mb-1">Short link (SMS-friendly) ⭐</label>
        <div class="flex gap-2 flex-wrap">
          <button id="make-short" class="px-4 py-2 bg-emerald-700 text-white rounded-md hover:bg-emerald-800 text-sm flex items-center gap-2">
            <span id="short-spinner" class="hidden"><span class="spinner"></span></span>
            <span id="short-label">Generate short link</span>
          </button>
          <span id="short-status" class="text-sm text-stone-600 self-center"></span>
        </div>
        <div id="short-result" class="mt-2"></div>
        <p class="text-xs text-stone-500 mt-1">${SHARE_PRIVACY_NOTE}</p>
      </div>
      <details class="border-t border-stone-200 pt-4">
        <summary class="text-sm font-medium text-stone-700 hover:text-stone-900">Or use the long link / code (offline-friendly)</summary>
        <div class="mt-3 space-y-3">
          <div><label class="block text-sm font-medium text-stone-700 mb-1">Full link (${url.length} chars)</label>
            <div class="flex gap-2">
              <input id="share-url" readonly value="${escapeHtml(url)}" class="flex-1 min-w-0 px-3 py-2 border border-stone-300 rounded-md font-mono text-xs bg-stone-50">
              <button id="copy-link" class="px-4 py-2 bg-stone-700 text-white rounded-md hover:bg-stone-800 text-sm">Copy</button>
            </div></div>
          <div><label class="block text-sm font-medium text-stone-700 mb-1">Or copy this code (paste in partner's app)</label>
            <textarea id="share-code" readonly class="w-full px-3 py-2 border border-stone-300 rounded-md font-mono text-xs bg-stone-50" rows="3">${escapeHtml(compressed)}</textarea>
            <button id="copy-code" class="mt-2 px-4 py-2 bg-stone-700 text-white rounded-md text-sm hover:bg-stone-800">Copy code</button>
          </div>
        </div>
      </details>
    </section>
    <section class="bg-white p-5 rounded-lg border border-stone-200">
      <h3 class="font-semibold mb-2">Receiving a link from your partner?</h3>
      <p class="text-sm text-stone-600 mb-2">Paste a picks link (to review) <em>or</em> a shopping-list link (to view final shopping list).</p>
      <textarea id="paste-code" placeholder="Paste here..." rows="2" class="w-full px-3 py-2 border border-stone-300 rounded-md font-mono text-xs"></textarea>
      <button id="open-paste" class="mt-2 px-4 py-2 bg-emerald-700 text-white rounded-md text-sm hover:bg-emerald-800">Open</button>
    </section>
    <div class="pt-4 border-t border-stone-200 flex gap-3 flex-wrap">
      <a href="#picks" class="px-5 py-2.5 bg-white border border-stone-300 rounded-md hover:bg-stone-100">← Back</a>
      <button id="self-review" class="px-5 py-2.5 bg-stone-800 text-white rounded-md hover:bg-stone-900">Or finalize myself →</button>
    </div>
  </div>`;
  document.getElementById('copy-link').onclick = () => copyToClipboard(url);
  document.getElementById('copy-code').onclick = () => copyToClipboard(compressed);
  document.getElementById('self-review').onclick = () => go('review', { d: compressed });
  document.getElementById('open-paste').onclick = () => {
    const raw = document.getElementById('paste-code').value.trim();
    if (!raw) { toast('Paste something first'); return; }
    handleIncomingShare(raw);
  };
  document.getElementById('make-short').onclick = async () => {
    const sp = document.getElementById('short-spinner'), lbl = document.getElementById('short-label');
    const stat = document.getElementById('short-status'), result = document.getElementById('short-result');
    sp.classList.remove('hidden'); lbl.textContent = 'Uploading…'; stat.textContent = ''; result.innerHTML = '';
    try {
      const id = await postToPasteService(compressed);
      const shortUrl = location.origin + location.pathname + '#review?u=' + id;
      result.innerHTML = `<label class="block text-sm font-medium text-stone-700 mb-1">Your short link:</label>
        <div class="flex gap-2">
          <input id="short-url" readonly value="${escapeHtml(shortUrl)}" class="flex-1 min-w-0 px-3 py-2 border border-stone-300 rounded-md font-mono text-xs bg-emerald-50">
          <button id="copy-short" class="px-4 py-2 bg-emerald-700 text-white rounded-md text-sm hover:bg-emerald-800">Copy</button>
        </div><p class="text-xs text-stone-500 mt-1">Length: ${shortUrl.length} chars. Safe for SMS.</p>`;
      document.getElementById('copy-short').onclick = () => copyToClipboard(shortUrl);
    } catch (e) { stat.innerHTML = `<span class="text-red-700">Error: ${escapeHtml(e.message)}. Use the long link below.</span>`; }
    finally { sp.classList.add('hidden'); lbl.textContent = 'Generate short link'; }
  };
}
async function handleIncomingShare(raw) {
  const s = raw.trim();
  if (s.indexOf('#shopping') >= 0 || s.indexOf('#recipes') >= 0) return handleIncomingShopping(s);
  let stage = '', val = '';
  const ri = s.indexOf('#review');
  if (ri >= 0) {
    const tail = s.slice(ri); const qi = tail.indexOf('?');
    if (qi < 0) { toast('Link has no params'); return; }
    tail.slice(qi+1).split('&').forEach(pair => {
      const eq = pair.indexOf('='); const k = pair.slice(0,eq), v = pair.slice(eq+1);
      if (k === 'd') { stage='D'; val=v; } else if (k === 'u') { stage='U'; val=v; }
    });
  } else if (/^[A-Za-z0-9]{3,40}$/.test(s)) { stage='U'; val=s; }
  else { stage='D'; val=s; }
  if (stage === 'U') {
    toast('Fetching shared plan…');
    try {
      const compressed = await fetchFromPasteService(val);
      const payload = decodeShare(compressed);
      if (payload && payload.kind === 'finalPlan') go('shopping', { p: val });
      else go('review', { d: compressed });
    } catch (e) { toast('Fetch failed: ' + e.message); }
  } else if (stage === 'D') {
    const payload = decodeShare(val);
    if (payload && payload.kind === 'finalPlan') go('shopping', { d: val });
    else go('review', { d: val });
  }
}
async function handleIncomingShopping(raw) {
  let s = raw.trim();
  const si = Math.max(s.indexOf('#shopping'), s.indexOf('#recipes')); const ri = s.indexOf('#review');
  if (si >= 0) {
    const route = s.indexOf('#recipes') >= 0 ? 'recipes' : 'shopping';
    const qi = s.indexOf('?', si); if (qi < 0) { toast('Link missing params'); return; }
    let target = null;
    s.slice(qi+1).split('&').forEach(pair => {
      const eq = pair.indexOf('='); const k = pair.slice(0,eq), v = pair.slice(eq+1);
      if (k === 'd') target = { kind:'d', val:v }; else if (k === 'p') target = { kind:'p', val:v };
    });
    if (!target) { toast('Link missing d/p param'); return; }
    if (target.kind === 'p') go(route, { p: target.val }); else go(route, { d: target.val });
  } else if (ri >= 0) handleIncomingShare(raw);
  else if (/^[A-Za-z0-9]{3,40}$/.test(s)) go('shopping', { p: s });
  else go('shopping', { d: s });
}
