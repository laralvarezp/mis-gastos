// ============================================================
// Mis Gastos — lógica de la app
// Estructura: 1) helpers  2) acceso a datos (Supabase)
// 3) estado  4) render  5) eventos  6) auth
// Podés pedirle a Claude que edite cualquiera de estas secciones
// por separado sin romper el resto.
// ============================================================

const supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const TABLE = "budget_data";

// ---------- 1) Helpers ----------
const MESES = ["enero","febrero","marzo","abril","mayo","junio","julio","agosto","septiembre","octubre","noviembre","diciembre"];
const monthKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
const monthLabel = (key) => { const [y, m] = key.split("-").map(Number); return `${MESES[m - 1]} ${y}`; };
const fmt = (n) => (Number(n) || 0).toLocaleString("es-AR", { maximumFractionDigits: 0 });
const todayISO = () => new Date().toISOString().slice(0, 10);
const fmtDate = (iso) => { if (!iso) return ""; const [y, m, d] = iso.split("-"); return `${d}/${m}`; };
const uid = () => Math.random().toString(36).slice(2, 10);
const onlyDigits = (s) => s.replace(/[^0-9]/g, "");
const daysUntil = (iso) => { if (!iso) return null; const d = new Date(iso + "T00:00:00"); const t = new Date(todayISO() + "T00:00:00"); return Math.round((d - t) / 86400000); };

// Detecta patrones tipo "cuota 6/9" y devuelve la versión con el número siguiente.
// Si ya era la última cuota (ej 9/9), devuelve isLast:true y no la copia.
function advanceCuota(name) {
  const re = /(cuota\s*)(\d+)(\s*\/\s*)(\d+)/i;
  const m = name.match(re);
  if (!m) return { newName: name, hadCuota: false, isLast: false };
  const current = parseInt(m[2], 10);
  const total = parseInt(m[4], 10);
  if (current >= total) return { newName: name, hadCuota: true, isLast: true };
  const next = current + 1;
  const newName = name.replace(re, `${m[1]}${next}${m[3]}${total}`);
  return { newName, hadCuota: true, isLast: next >= total };
}

const DEFAULT_TEMPLATES = ["Alquiler", "Luz", "AGIP", "Monotributo", "Psicóloga"];
const DEFAULT_GOALS = [{ id: uid(), name: "Vacaciones", target: 1000000, saved: 0, deadline: "2027-01-01" }];
const emptyMonthData = () => ({ incomes: [], expenses: [], cardItems: [], goalContributions: [] });

// ---------- 2) Acceso a datos (Supabase) ----------
async function dbGet(dataKey) {
  const { data: rows, error } = await supabase.from(TABLE).select("data_value").eq("data_key", dataKey).maybeSingle();
  if (error) throw error;
  return rows ? rows.data_value : null;
}
async function dbSet(dataKey, value) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return;
  const { error } = await supabase.from(TABLE).upsert(
    { user_id: user.id, data_key: dataKey, data_value: value, updated_at: new Date().toISOString() },
    { onConflict: "user_id,data_key" }
  );
  if (error) throw error;
}

// ---------- 3) Estado ----------
let current = new Date();
let key = monthKey(current);
let data = emptyMonthData();
let goals = [];
let templates = DEFAULT_TEMPLATES;
let viewMode = "confirmed";
let expandedIncome = null;
let expandedExpense = null;
let addingIncome = false;
let addingExpense = false;
let addingCard = false;
let addingGoal = false;
let contributingGoal = null;
let monthSaveTimer = null;
let goalsSaveTimer = null;

function showError(msg) {
  const el = document.getElementById("error-banner");
  el.textContent = msg;
  el.classList.remove("hidden");
  setTimeout(() => el.classList.add("hidden"), 4000);
}

async function flushMonthSave() {
  clearTimeout(monthSaveTimer);
  try { await dbSet(`month-data:${key}`, data); } catch (e) { showError("No se pudo guardar."); }
}
function scheduleMonthSave() {
  clearTimeout(monthSaveTimer);
  monthSaveTimer = setTimeout(flushMonthSave, 400);
}
function scheduleGoalsSave() {
  clearTimeout(goalsSaveTimer);
  goalsSaveTimer = setTimeout(async () => {
    try { await dbSet("goals", goals); } catch (e) { showError("No se pudieron guardar las metas."); }
  }, 400);
}

async function loadMonth() {
  try {
    const stored = await dbGet(`month-data:${key}`);
    data = stored
      ? { incomes: stored.incomes || [], expenses: stored.expenses || [], cardItems: stored.cardItems || [], goalContributions: stored.goalContributions || [] }
      : emptyMonthData();
  } catch (e) {
    data = emptyMonthData();
    showError("No se pudo cargar el mes.");
  }
  renderAll();
}
async function loadGoalsAndTemplates() {
  try { goals = (await dbGet("goals")) || DEFAULT_GOALS; } catch (e) { goals = DEFAULT_GOALS; }
  try { templates = (await dbGet("templates")) || DEFAULT_TEMPLATES; } catch (e) { templates = DEFAULT_TEMPLATES; }
}
function prevMonthKey() {
  const d = new Date(current); d.setDate(1); d.setMonth(d.getMonth() - 1);
  return monthKey(d);
}

// ---------- 4) Render ----------
function renderAll() {
  document.getElementById("month-label").textContent = monthLabel(key);
  renderBalance();
  renderIncomes();
  renderExpenses();
  renderCard();
  renderGoals();
}

function computeTotals() {
  const incomeConfirmed = data.incomes.filter(i => i.done).reduce((s, i) => s + (Number(i.amount) || 0), 0);
  const incomePending = data.incomes.filter(i => !i.done).reduce((s, i) => s + (Number(i.amount) || 0), 0);
  const expenseConfirmed = data.expenses.filter(e => e.paid).reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const expensePending = data.expenses.filter(e => !e.paid).reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const cardTotal = data.cardItems.reduce((s, c) => s + (Number(c.amount) || 0), 0);
  const contribTotal = data.goalContributions.reduce((s, c) => s + (Number(c.amount) || 0), 0);
  const outConfirmed = expenseConfirmed + cardTotal + contribTotal;
  const outAll = expenseConfirmed + expensePending + cardTotal + contribTotal;
  const totalIncome = viewMode === "confirmed" ? incomeConfirmed : incomeConfirmed + incomePending;
  const totalOut = viewMode === "confirmed" ? outConfirmed : outAll;
  return { incomeConfirmed, incomePending, expenseConfirmed, expensePending, cardTotal, contribTotal, totalIncome, totalOut };
}

function renderBalance() {
  const t = computeTotals();
  const balance = t.totalIncome - t.totalOut;
  const over = t.totalOut > t.totalIncome && t.totalIncome > 0;
  const pct = t.totalIncome > 0 ? Math.min(100, (t.totalOut / t.totalIncome) * 100) : 0;

  document.getElementById("balance-label").textContent = over ? "Te falta cubrir" : "Te queda libre";
  const amountEl = document.getElementById("balance-amount");
  amountEl.textContent = (over ? "-" : "") + "$" + fmt(Math.abs(balance));
  amountEl.classList.toggle("over", over);
  document.getElementById("progress-fill").style.width = pct + "%";
  document.getElementById("progress-fill").style.background = over ? "var(--terracotta)" : (pct > 80 ? "var(--butter)" : "var(--green)");
  document.getElementById("sum-income").textContent = "$" + fmt(t.totalIncome);
  document.getElementById("sum-expense").textContent = "$" + fmt(t.totalOut);

  const pendingRow = document.getElementById("pending-row");
  if (viewMode === "confirmed" && (t.incomePending > 0 || t.expensePending > 0)) {
    pendingRow.classList.remove("hidden");
    pendingRow.innerHTML = `<span>Ingresos pendientes: $${fmt(t.incomePending)}</span><span>Gastos pendientes: $${fmt(t.expensePending)}</span>`;
  } else pendingRow.classList.add("hidden");

  const contribRow = document.getElementById("contrib-row");
  if (t.contribTotal > 0) {
    contribRow.classList.remove("hidden");
    contribRow.innerHTML = `<span>🌼 Aportes a metas: -$${fmt(t.contribTotal)}</span><span></span>`;
  } else contribRow.classList.add("hidden");

  document.getElementById("income-subtotal").innerHTML = `<b>$${fmt(t.incomeConfirmed)}</b> cobrado`;
  const pendingCount = data.expenses.filter(e => !e.paid).length;
  document.getElementById("expense-subtotal").innerHTML = `<b>$${fmt(t.expenseConfirmed)}</b> pagado` + (pendingCount > 0 ? ` · ${pendingCount} pendiente${pendingCount > 1 ? "s" : ""}` : "");
  document.getElementById("card-subtotal").innerHTML = `<b>$${fmt(t.cardTotal)}</b>`;
}

function renderIncomes() {
  const list = document.getElementById("income-list");
  list.innerHTML = "";
  data.incomes.forEach((inc) => {
    const isOpen = expandedIncome === inc.id;
    const row = document.createElement("div");
    row.className = "row-card";
    row.innerHTML = `
      <button class="checkbox ${inc.done ? "checked" : ""}" data-action="toggle-income" data-id="${inc.id}">${inc.done ? "✓" : ""}</button>
      <span class="row-name" data-action="expand-income" data-id="${inc.id}">${escapeHtml(inc.name)} <span style="font-size:10px;color:var(--muted-soft)">${isOpen ? "▲" : "▼"}</span></span>
      <span class="muted">$</span>
      <input class="amount-input" type="text" inputmode="numeric" value="${inc.amount}" data-action="income-amount" data-id="${inc.id}" />
      <button class="icon-btn" data-action="delete-income" data-id="${inc.id}">✕</button>
    `;
    list.appendChild(row);
    if (isOpen) {
      const detail = document.createElement("div");
      detail.className = "row-detail";
      detail.style.cssText = "margin-top:-8px;margin-bottom:8px";
      detail.innerHTML = `<div class="row-detail-line">📅 Fecha cobrado
        <input class="date-input" type="date" value="${inc.doneDate || ""}" data-action="income-date" data-id="${inc.id}" /></div>`;
      list.appendChild(detail);
    }
  });
  const addRow = document.getElementById("income-add-row");
  addRow.innerHTML = addingIncome
    ? `<input class="mini-input" id="new-income-name" placeholder="Nombre del ingreso" />
       <input class="mini-input" id="new-income-amount" inputmode="numeric" placeholder="Monto" style="max-width:100px" />
       <button class="mini-btn" data-action="confirm-add-income">Agregar</button>`
    : `<button class="add-btn" data-action="start-add-income">+ Agregar ingreso</button>`;
}

function dueBadgeClass(dueDate, paid) {
  if (!dueDate || paid) return null;
  const d = daysUntil(dueDate);
  if (d < 0) return "overdue";
  if (d <= 2) return "soon";
  return "";
}

function renderExpenses() {
  const list = document.getElementById("expense-list");
  list.innerHTML = "";
  data.expenses.forEach((exp) => {
    const isOpen = expandedExpense === exp.id;
    const badgeClass = exp.dueEnabled ? dueBadgeClass(exp.dueDate, exp.paid) : null;
    const row = document.createElement("div");
    row.className = "row-card" + (exp.paid ? " done" : "");
    row.innerHTML = `
      <button class="checkbox ${exp.paid ? "checked" : ""}" data-action="toggle-expense" data-id="${exp.id}">${exp.paid ? "✓" : ""}</button>
      <span class="row-name ${exp.paid ? "strike" : ""}" data-action="expand-expense" data-id="${exp.id}">
        ${escapeHtml(exp.name)}
        ${badgeClass !== null ? `<span class="due-badge ${badgeClass}">vence ${fmtDate(exp.dueDate)}</span>` : ""}
        <span style="font-size:10px;color:var(--muted-soft)">${isOpen ? "▲" : "▼"}</span>
      </span>
      <span class="muted">$</span>
      <input class="amount-input" type="text" inputmode="numeric" placeholder="0" value="${exp.amount}" data-action="expense-amount" data-id="${exp.id}" />
      <button class="icon-btn" data-action="delete-expense" data-id="${exp.id}">🗑</button>
    `;
    list.appendChild(row);
    if (isOpen) {
      const detail = document.createElement("div");
      detail.className = "row-detail";
      detail.style.cssText = "margin-top:-8px;margin-bottom:8px";
      detail.innerHTML = `
        ${exp.paid ? `<div class="row-detail-line">📅 Fecha pagado
          <input class="date-input" type="date" value="${exp.paidDate || ""}" data-action="expense-paid-date" data-id="${exp.id}" /></div>` : ""}
        <div class="row-detail-line">
          <button class="switch ${exp.dueEnabled ? "on" : ""}" data-action="toggle-due" data-id="${exp.id}"><span class="switch-knob"></span></button>
          Tiene vencimiento
          ${exp.dueEnabled ? `<input class="date-input" type="date" value="${exp.dueDate || ""}" data-action="expense-due-date" data-id="${exp.id}" />` : ""}
        </div>`;
      list.appendChild(detail);
    }
  });

  const chips = document.getElementById("template-chips");
  const available = templates.filter(t => !data.expenses.some(e => e.name.toLowerCase() === t.toLowerCase()));
  chips.innerHTML = available.map(t => `<button class="chip" data-action="add-template-expense" data-name="${escapeHtml(t)}">+ ${escapeHtml(t)}</button>`).join("");

  const addRow = document.getElementById("expense-add-row");
  addRow.innerHTML = addingExpense
    ? `<input class="mini-input" id="new-expense-name" placeholder="Nombre del gasto" />
       <button class="mini-btn" data-action="confirm-add-expense">OK</button>`
    : `<button class="add-btn" data-action="start-add-expense">+ Otro gasto</button>`;
}

function renderCard() {
  const list = document.getElementById("card-list");
  list.innerHTML = "";
  data.cardItems.forEach((item) => {
    const row = document.createElement("div");
    row.className = "row-card";
    row.innerHTML = `
      <span class="row-name">${escapeHtml(item.name)}</span>
      <span class="muted">$</span>
      <input class="amount-input" type="text" inputmode="numeric" placeholder="0" value="${item.amount}" data-action="card-amount" data-id="${item.id}" />
      <button class="icon-btn" data-action="delete-card" data-id="${item.id}">🗑</button>
    `;
    list.appendChild(row);
  });
  const addRow = document.getElementById("card-add-row");
  addRow.innerHTML = addingCard
    ? `<input class="mini-input" id="new-card-name" placeholder="Ej: Purificador cuota 6/9" />
       <input class="mini-input" id="new-card-amount" inputmode="numeric" placeholder="Monto" style="max-width:100px" />
       <button class="mini-btn" data-action="confirm-add-card">Agregar</button>`
    : `<button class="add-btn" data-action="start-add-card">+ Agregar gasto de tarjeta</button>`;
}

function renderGoals() {
  const todayStr = todayISO();
  const list = document.getElementById("goals-list");
  list.innerHTML = "";
  goals.forEach((goal) => {
    const gp = goal.target > 0 ? Math.min(100, ((Number(goal.saved) || 0) / goal.target) * 100) : 0;
    const done = (Number(goal.saved) || 0) >= goal.target && goal.target > 0;
    const overdue = goal.deadline && goal.deadline < todayStr && !done;
    const card = document.createElement("div");
    card.className = "goal-card";
    card.innerHTML = `
      <div class="goal-top">
        <div>
          <div class="goal-name">${escapeHtml(goal.name)} ${done ? "🌼" : ""}</div>
          ${goal.deadline ? `<div class="goal-deadline ${overdue ? "overdue" : ""}">${overdue ? "Venció el " : "Para el "}${fmtDate(goal.deadline)}</div>` : ""}
        </div>
        <button class="icon-btn" data-action="delete-goal" data-id="${goal.id}">🗑</button>
      </div>
      <div class="goal-track"><div class="goal-fill ${done ? "done" : ""}" style="width:${gp}%"></div></div>
      <div class="goal-bottom">
        <span><b>$${fmt(goal.saved)}</b> de $${fmt(goal.target)}</span>
        ${contributingGoal === goal.id
          ? `<span style="display:flex;gap:6px;align-items:center">
               <input class="amount-input" style="width:70px" id="contrib-amount" inputmode="numeric" placeholder="Monto" />
               <button class="mini-btn" data-action="confirm-contribute" data-id="${goal.id}">Sumar</button>
             </span>`
          : `<button class="goal-btn" data-action="start-contribute" data-id="${goal.id}">+ Agregar</button>`}
      </div>
    `;
    list.appendChild(card);
  });
  const addRow = document.getElementById("goal-add-row");
  addRow.innerHTML = addingGoal
    ? `<div style="display:flex;flex-direction:column;gap:8px;background:var(--card);border:1px solid var(--card-border);border-radius:14px;padding:12px">
         <input class="mini-input" id="new-goal-name" placeholder="¿Qué querés lograr?" />
         <div style="display:flex;gap:8px">
           <input class="mini-input" id="new-goal-target" inputmode="numeric" placeholder="Monto objetivo" />
           <button class="mini-btn" data-action="confirm-add-goal" style="background:var(--butter);color:var(--text)">Crear</button>
         </div>
       </div>`
    : `<button class="add-btn" data-action="start-add-goal">+ Nueva misión</button>`;
}

function escapeHtml(s) {
  const div = document.createElement("div");
  div.textContent = s;
  return div.innerHTML;
}

// ---------- 5) Eventos ----------
document.getElementById("prev-month").addEventListener("click", () => changeMonth(-1));
document.getElementById("next-month").addEventListener("click", () => changeMonth(1));

async function changeMonth(delta) {
  await flushMonthSave();
  const d = new Date(current); d.setDate(1); d.setMonth(d.getMonth() + delta);
  current = d; key = monthKey(current);
  await loadMonth();
}

document.getElementById("view-toggle").addEventListener("click", (e) => {
  const btn = e.target.closest(".toggle-btn");
  if (!btn) return;
  viewMode = btn.dataset.mode;
  document.querySelectorAll(".toggle-btn").forEach(b => b.classList.toggle("active", b === btn));
  renderBalance();
});

document.getElementById("export-btn").addEventListener("click", exportExcel);

document.getElementById("copy-expenses-btn").addEventListener("click", async () => {
  try {
    const prevData = await dbGet(`month-data:${prevMonthKey()}`);
    const prevExpenses = (prevData && prevData.expenses) || [];
    const existingNames = new Set(data.expenses.map(e => e.name.toLowerCase()));
    let added = 0;
    prevExpenses.forEach(e => {
      if (!existingNames.has(e.name.toLowerCase())) {
        data.expenses.push({ id: uid(), name: e.name, amount: "", paid: false, paidDate: "", dueEnabled: false, dueDate: "" });
        added++;
      }
    });
    if (added === 0) showError("No hay gastos nuevos para copiar (o ya los tenés todos).");
    scheduleMonthSave(); renderAll();
  } catch (e) { showError("No se pudo copiar el mes anterior."); }
});

document.getElementById("copy-card-btn").addEventListener("click", async () => {
  try {
    const prevData = await dbGet(`month-data:${prevMonthKey()}`);
    const prevCard = (prevData && prevData.cardItems) || [];
    let added = 0;
    prevCard.forEach(item => {
      const { newName, isLast, hadCuota } = advanceCuota(item.name);
      if (hadCuota && isLast) return; // ya se terminó de pagar, no se copia
      data.cardItems.push({ id: uid(), name: newName, amount: "" });
      added++;
    });
    if (added === 0) showError("No hay ítems de tarjeta para copiar.");
    scheduleMonthSave(); renderAll();
  } catch (e) { showError("No se pudo copiar la tarjeta del mes anterior."); }
});

document.addEventListener("click", handleDelegatedClick);
document.addEventListener("input", handleDelegatedInput);
document.addEventListener("change", handleDelegatedChange);

function handleDelegatedClick(e) {
  const el = e.target.closest("[data-action]");
  if (!el) return;
  const action = el.dataset.action;
  const id = el.dataset.id;

  if (action === "toggle-income") {
    const inc = data.incomes.find(i => i.id === id);
    inc.done = !inc.done;
    if (inc.done) { inc.doneDate = inc.doneDate || todayISO(); expandedIncome = id; }
    scheduleMonthSave(); renderAll();
  } else if (action === "expand-income") { expandedIncome = expandedIncome === id ? null : id; renderIncomes(); }
  else if (action === "delete-income") { data.incomes = data.incomes.filter(i => i.id !== id); scheduleMonthSave(); renderAll(); }
  else if (action === "start-add-income") { addingIncome = true; renderIncomes(); document.getElementById("new-income-name").focus(); }
  else if (action === "confirm-add-income") {
    const name = document.getElementById("new-income-name").value.trim();
    const amount = Number(onlyDigits(document.getElementById("new-income-amount").value)) || 0;
    if (name && amount) { data.incomes.push({ id: uid(), name, amount, done: false, doneDate: "" }); scheduleMonthSave(); }
    addingIncome = false; renderAll();
  }

  else if (action === "toggle-expense") {
    const exp = data.expenses.find(x => x.id === id);
    exp.paid = !exp.paid;
    if (exp.paid) { exp.paidDate = exp.paidDate || todayISO(); expandedExpense = id; }
    scheduleMonthSave(); renderAll();
  } else if (action === "expand-expense") { expandedExpense = expandedExpense === id ? null : id; renderExpenses(); }
  else if (action === "delete-expense") { data.expenses = data.expenses.filter(x => x.id !== id); scheduleMonthSave(); renderAll(); }
  else if (action === "toggle-due") { data.expenses.find(x => x.id === id).dueEnabled = !data.expenses.find(x => x.id === id).dueEnabled; scheduleMonthSave(); renderExpenses(); }
  else if (action === "add-template-expense") { data.expenses.push({ id: uid(), name: el.dataset.name, amount: "", paid: false, paidDate: "", dueEnabled: false, dueDate: "" }); scheduleMonthSave(); renderAll(); }
  else if (action === "start-add-expense") { addingExpense = true; renderExpenses(); document.getElementById("new-expense-name").focus(); }
  else if (action === "confirm-add-expense") {
    const name = document.getElementById("new-expense-name").value.trim();
    if (name) { data.expenses.push({ id: uid(), name, amount: "", paid: false, paidDate: "", dueEnabled: false, dueDate: "" }); scheduleMonthSave(); }
    addingExpense = false; renderAll();
  }

  else if (action === "delete-card") { data.cardItems = data.cardItems.filter(c => c.id !== id); scheduleMonthSave(); renderAll(); }
  else if (action === "start-add-card") { addingCard = true; renderCard(); document.getElementById("new-card-name").focus(); }
  else if (action === "confirm-add-card") {
    const name = document.getElementById("new-card-name").value.trim();
    const amount = onlyDigits(document.getElementById("new-card-amount").value);
    if (name) { data.cardItems.push({ id: uid(), name, amount }); scheduleMonthSave(); }
    addingCard = false; renderAll();
  }

  else if (action === "delete-goal") { goals = goals.filter(g => g.id !== id); scheduleGoalsSave(); renderGoals(); }
  else if (action === "start-contribute") { contributingGoal = id; renderGoals(); document.getElementById("contrib-amount").focus(); }
  else if (action === "confirm-contribute") {
    const amt = Number(onlyDigits(document.getElementById("contrib-amount").value)) || 0;
    if (amt > 0) {
      const g = goals.find(x => x.id === id);
      g.saved = Math.max(0, (Number(g.saved) || 0) + amt);
      data.goalContributions.push({ id: uid(), goalId: id, goalName: g.name, amount: amt });
      scheduleGoalsSave(); scheduleMonthSave();
    }
    contributingGoal = null; renderAll();
  } else if (action === "start-add-goal") { addingGoal = true; renderGoals(); document.getElementById("new-goal-name").focus(); }
  else if (action === "confirm-add-goal") {
    const name = document.getElementById("new-goal-name").value.trim();
    const target = Number(onlyDigits(document.getElementById("new-goal-target").value)) || 0;
    if (name && target) { goals.push({ id: uid(), name, target, saved: 0, deadline: "" }); scheduleGoalsSave(); }
    addingGoal = false; renderGoals();
  }
}

function handleDelegatedInput(e) {
  const el = e.target.closest("[data-action]");
  if (!el) return;
  const action = el.dataset.action, id = el.dataset.id;
  if (action === "income-amount") { const inc = data.incomes.find(i => i.id === id); inc.amount = onlyDigits(el.value); el.value = inc.amount; scheduleMonthSave(); renderBalance(); }
  else if (action === "expense-amount") { const exp = data.expenses.find(x => x.id === id); exp.amount = onlyDigits(el.value); el.value = exp.amount; scheduleMonthSave(); renderBalance(); }
  else if (action === "card-amount") { const item = data.cardItems.find(c => c.id === id); item.amount = onlyDigits(el.value); el.value = item.amount; scheduleMonthSave(); renderBalance(); }
}

function handleDelegatedChange(e) {
  const el = e.target.closest("[data-action]");
  if (!el) return;
  const action = el.dataset.action, id = el.dataset.id;
  if (action === "income-date") { data.incomes.find(i => i.id === id).doneDate = el.value; scheduleMonthSave(); }
  else if (action === "expense-paid-date") { data.expenses.find(x => x.id === id).paidDate = el.value; scheduleMonthSave(); }
  else if (action === "expense-due-date") { data.expenses.find(x => x.id === id).dueDate = el.value; scheduleMonthSave(); renderExpenses(); }
}

// ---------- Exportar Excel ----------
function exportExcel() {
  try {
    const t = computeTotals();
    const wb = XLSX.utils.book_new();

    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([{
      "Mes": monthLabel(key),
      "Ingresos confirmados": t.incomeConfirmed,
      "Ingresos proyectados": t.incomeConfirmed + t.incomePending,
      "Gastos confirmados": t.expenseConfirmed + t.cardTotal + t.contribTotal,
      "Gastos proyectados": t.expenseConfirmed + t.expensePending + t.cardTotal + t.contribTotal,
      "Aportes a metas este mes": t.contribTotal,
      "Balance confirmado": t.incomeConfirmed - (t.expenseConfirmed + t.cardTotal + t.contribTotal),
      "Ahorro acumulado (todas las metas)": goals.reduce((s, g) => s + (Number(g.saved) || 0), 0),
    }]), "Resumen");

    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
      data.incomes.map(i => ({ Ingreso: i.name, Monto: Number(i.amount) || 0, Cobrado: i.done ? "Sí" : "No", "Fecha cobrado": i.doneDate || "" }))
    ), "Ingresos");

    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
      data.expenses.map(e => ({ Gasto: e.name, Monto: Number(e.amount) || 0, Pagado: e.paid ? "Sí" : "No", "Fecha pagado": e.paidDate || "", Vencimiento: e.dueEnabled ? e.dueDate : "" }))
    ), "Gastos");

    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
      data.cardItems.map(c => ({ Ítem: c.name, Monto: Number(c.amount) || 0 }))
    ), "Tarjeta");

    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
      goals.map(g => ({ Meta: g.name, Ahorrado: Number(g.saved) || 0, Objetivo: g.target, Fecha: g.deadline || "" }))
    ), "Metas de ahorro");

    XLSX.writeFile(wb, `gastos-${key}.xlsx`);
  } catch (e) { showError("No se pudo generar el Excel."); }
}

// ---------- 6) Auth ----------
document.getElementById("auth-login-btn").addEventListener("click", () => authAction("login"));
document.getElementById("auth-signup-btn").addEventListener("click", () => authAction("signup"));
document.getElementById("logout-btn").addEventListener("click", async () => { await supabase.auth.signOut(); });

async function authAction(kind) {
  const email = document.getElementById("auth-email").value.trim();
  const password = document.getElementById("auth-password").value;
  const errorEl = document.getElementById("auth-error");
  errorEl.textContent = "";
  if (!email || !password) { errorEl.textContent = "Completá email y contraseña."; return; }
  const { error } = kind === "login"
    ? await supabase.auth.signInWithPassword({ email, password })
    : await supabase.auth.signUp({ email, password });
  if (error) errorEl.textContent = error.message;
  else if (kind === "signup") errorEl.textContent = "Cuenta creada. Si pide confirmación, revisá tu email.";
}

async function onAuthReady(session) {
  if (session) {
    document.getElementById("auth-screen").classList.add("hidden");
    document.getElementById("app").classList.remove("hidden");
    document.getElementById("user-email").textContent = session.user.email;
    await loadGoalsAndTemplates();
    await loadMonth();
  } else {
    document.getElementById("app").classList.add("hidden");
    document.getElementById("auth-screen").classList.remove("hidden");
  }
}

supabase.auth.onAuthStateChange((_event, session) => { onAuthReady(session); });
supabase.auth.getSession().then(({ data: { session } }) => onAuthReady(session));
