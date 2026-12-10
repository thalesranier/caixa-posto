/* Caixa do Posto — Frontend Interativo (Zero dependências externas) */

const state = {
  view: "grid",
  today: "",
  closingDate: "",
  gridShiftFilter: "all",
  denominations: [],
  settings: {},
  attendants: [],
  badges: { pending_expenses: 0, open_shortages: 0, pending_occurrences: 0 },
  closing: null,

  // Estado local do modal do frentista em edição
  editingBox: null,
  editingDrops: [],
  editingDenoms: {},

  // Estado local do Caixa Geral do Gerente
  mgrDenoms: {},
  mgrBags: [],
  mgrDirty: false,
  mgrAutosaveTimer: null,
  mgrSaving: false,

  // Filtros das listas
  shortageFilter: { status: "aberta", attendant_id: "" },
  expenseFilter: { status: "pendentes" },
  occFilter: { kind: "all", status: "pendentes" },

  // Extrato do frentista atual (para impressão)
  currentExtract: null,

  // Versão e atualização
  versionInfo: { version: "1.2.1", released_at: "", notes: "" },
  updateInfo: null,
};

const SHIFT_LABELS = {
  manha: "Manhã",
  tarde: "Tarde",
  intermediario: "Intermediário",
};

const PIX_STATUSES = [
  { value: "whatsapp_lancado", label: "Mandou no WhatsApp e lancei no EMSYS", badge: "tag-success" },
  { value: "whatsapp_pendente", label: "Mandou no WhatsApp — falta lançar no EMSYS", badge: "tag-warning" },
  { value: "sem_comprovante", label: "Não mandou no grupo (Investigar)", badge: "tag-danger" },
];

const PREMMIA_STATUSES = [
  { value: "aguardando_portal", label: "Aguardando print (Portal do Frentista)", badge: "tag-danger" },
  { value: "solicitada_troca", label: "Troca de Moedas solicitada ao Financeiro", badge: "tag-warning" },
  { value: "concluida", label: "Troca de Moedas concluída", badge: "tag-success" },
];

const EXPENSE_STATUS_LABELS = {
  aguardando_envio: { label: "Falta enviar no Zimbra", cls: "tag-danger" },
  enviada_zimbra: { label: "Enviada Zimbra (Aguardando Fin.)", cls: "tag-warning" },
  lancado_pg_stone: { label: "Lançado na conta PG DISTRB STONE", cls: "tag-info" },
  baixada: { label: "Baixada / NF Arquivada", cls: "tag-success" },
};

const SHORTAGE_CAT_LABELS = {
  impericia: "Imperícia / Troco errado / Negligência",
  premmia: "Premmia (Troca de Moedas)",
  pix_cnpj: "Pix / CNPJ sem comprovante",
  outro: "Outro motivo",
};

// ==================== UTILITÁRIOS ====================

function $(id) {
  return document.getElementById(id);
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function parseMoney(val) {
  if (typeof val === "number") return Math.round(val * 100) / 100;
  let text = String(val ?? "").trim().replace(/R\$/gi, "").replace(/\s+/g, "");
  if (!text) return 0;
  if (text.includes(",") && text.includes(".")) {
    text = text.replace(/\./g, "").replace(",", ".");
  } else if (text.includes(",")) {
    text = text.replace(",", ".");
  }
  const n = Number(text);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function fmtMoney(val, showSign = false) {
  const n = Math.round((Number(val) || 0) * 100) / 100;
  const absFormatted = Math.abs(n).toLocaleString("pt-BR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (n < -0.005) return `-R$ ${absFormatted}`;
  if (showSign && n > 0.005) return `+R$ ${absFormatted}`;
  return `R$ ${absFormatted}`;
}

function fmtInputMoney(val) {
  const n = Math.round((Number(val) || 0) * 100) / 100;
  if (n === 0) return "";
  return n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtDateBR(iso) {
  if (!iso || !iso.includes("-")) return iso || "";
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

function shiftDate(iso, deltaDays) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, "0");
  const dd = String(dt.getDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function calcDenomsTotal(denoms, kindFilter = null) {
  let total = 0;
  for (const d of state.denominations) {
    if (kindFilter && d.kind !== kindFilter) continue;
    const qty = parseInt(denoms[d.key] || 0, 10) || 0;
    if (qty > 0) total += qty * d.value;
  }
  return Math.round(total * 100) / 100;
}

function calcListTotal(list) {
  return Math.round((list || []).reduce((acc, item) => acc + parseMoney(item.amount), 0) * 100) / 100;
}

let toastTimer = null;
function showToast(msg, type = "default") {
  const el = $("toast");
  el.textContent = msg;
  el.className = "toast";
  if (type === "error") el.classList.add("toast-error");
  if (type === "success") el.classList.add("toast-success");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 3200);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Erro HTTP ${res.status}`);
  }
  return data;
}

function updateBadges(badges) {
  if (!badges) return;
  state.badges = badges;

  const setBadge = (id, count) => {
    const el = $(id);
    if (!el) return;
    el.textContent = String(count);
    el.classList.toggle("hidden", !count);
  };
  setBadge("badge-shortages", badges.open_shortages);
  setBadge("badge-expenses", badges.pending_expenses);
  setBadge("badge-occurrences", badges.pending_occurrences);
}

// ==================== NAVEGAÇÃO ====================

async function switchView(viewName) {
  if (state.view === "manager" && state.mgrDirty) {
    await flushManagerAutosave();
  }
  state.view = viewName;
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === viewName);
  });
  document.querySelectorAll(".view").forEach((sec) => {
    sec.classList.toggle("active", sec.id === `view-${viewName}`);
  });

  // Topbar de data/turno aparece em Grade e Caixa Geral
  const showTopbar = viewName === "grid" || viewName === "manager";
  $("closing-topbar").classList.toggle("hidden", !showTopbar);

  if (viewName === "grid" || viewName === "manager") {
    loadClosing();
  } else if (viewName === "shortages") {
    loadShortages();
  } else if (viewName === "expenses") {
    loadExpenses();
  } else if (viewName === "occurrences") {
    loadOccurrences();
  } else if (viewName === "history") {
    loadHistoryCurrentSubtab();
  }
}

// ==================== CARREGAMENTO INICIAL ====================

async function bootstrap() {
  try {
    const data = await api("/api/bootstrap");
    state.today = data.today;
    state.closingDate = data.today;
    state.versionInfo = data.version_info || state.versionInfo;
    state.denominations = data.denominations;
    state.settings = data.settings;
    state.attendants = data.attendants;
    updateBadges(data.badges);

    $("sidebar-version-pill").textContent = `v${state.versionInfo.version}`;
    $("closing-date-input").value = state.closingDate;
    $("sh-date").value = state.today;
    $("exp-date").value = state.today;
    $("occ-date").value = state.today;

    applySettingsToUI();
    populateAttendantSelects();
    buildManagerDenomTables();
    buildAttendantDenomGrid();
    populateOccStatusSelect("occ-status", "pix_cnpj");

    await loadClosing();

    // Verifica imediatamente no repositório assim que o programa abre
    checkUpdates(true);
  } catch (err) {
    showToast(`Falha ao iniciar: ${err.message}`, "error");
  }
}

function applySettingsToUI() {
  const name = state.settings.station_name || "Caixa do Posto";
  $("sidebar-station-name").textContent = name;
  $("set-station-name").value = name;
  $("set-change-fund").value = fmtInputMoney(parseMoney(state.settings.default_change_fund || 250));
  $("whatsapp-marker-input").value = state.settings.whatsapp_pix_marker || "";
  $("whatsapp-marker-updated").textContent = state.settings.whatsapp_pix_marker_updated
    ? `Atualizado em ${state.settings.whatsapp_pix_marker_updated}`
    : "Ainda não definido";
  $("first-run-banner").classList.toggle("hidden", state.settings.first_run_banner !== "1");
}

function populateAttendantSelects() {
  const all = state.attendants;
  const activeOrTrain = all.filter((a) => a.status !== "inativo");

  const fill = (selectId, items, includeEmptyLabel = null) => {
    const sel = $(selectId);
    if (!sel) return;
    const prev = sel.value;
    let html = includeEmptyLabel !== null ? `<option value="">${escapeHtml(includeEmptyLabel)}</option>` : "";
    for (const a of items) {
      const suffix = a.status === "inativo" ? " (Inativo)" : a.status === "treinamento" ? " (Novato)" : "";
      html += `<option value="${a.id}">${escapeHtml(a.name)}${suffix}</option>`;
    }
    sel.innerHTML = html;
    if (prev && [...sel.options].some((o) => o.value === prev)) {
      sel.value = prev;
    }
  };

  fill("sh-attendant", activeOrTrain);
  fill("occ-attendant", activeOrTrain, "Sem frentista específico");
  fill("shortage-attendant-filter", all, "Todos os frentistas");
  fill("extract-attendant-select", all);
}

// ==================== FECHAMENTO (GRADE + CAIXA GERAL) ====================

async function loadClosing() {
  try {
    updateDateShortcutButtons();
    const url = `/api/closings?date=${encodeURIComponent(state.closingDate)}`;
    const data = await api(url);
    state.closing = data.closing;
    updateBadges(data.badges);

    state.mgrDenoms = { ...(state.closing.denominations || {}) };
    state.mgrBags = JSON.parse(JSON.stringify(state.closing.sealed_bags || []));
    state.mgrDirty = false;

    renderTopbarSummary();
    renderAttendantsGrid();
    renderManagerView();
  } catch (err) {
    showToast(`Erro ao carregar fechamento: ${err.message}`, "error");
  }
}

function updateDateShortcutButtons() {
  if (!state.today) return;
  const yesterday = shiftDate(state.today, -1);
  $("btn-yesterday").classList.toggle("active", state.closingDate === yesterday);
  $("btn-today").classList.toggle("active", state.closingDate === state.today);
}

function renderTopbarSummary() {
  if (!state.closing) return;
  const s = state.closing.summary;

  // Progresso de caixas conferidos no dia (exclui folga/atestado)
  const progEl = $("topbar-day-progress");
  const filled = s.filled_boxes || 0;
  const total = s.total_boxes || 0;
  const absent = s.absent_boxes || 0;
  progEl.textContent =
    absent > 0
      ? `${filled} / ${total} caixas conferidos (${absent} retido${absent > 1 ? "s" : ""})`
      : `${filled} / ${total} caixas conferidos`;
  progEl.classList.remove("is-complete", "is-partial");
  if (total > 0 && filled >= total) {
    progEl.classList.add("is-complete");
  } else if (filled > 0) {
    progEl.classList.add("is-partial");
  }

  const pill = $("topbar-manager-pill");
  const diffEl = $("topbar-manager-diff");
  pill.classList.remove("is-ok", "is-short", "is-surplus");

  if (s.caixa_sistema === 0 && s.caixa_fisico === 0) {
    diffEl.textContent = "Não lançado";
  } else if (Math.abs(s.diferenca) < 0.005) {
    pill.classList.add("is-ok");
    diffEl.textContent = "BATEU (R$ 0,00)";
  } else if (s.diferenca < 0) {
    pill.classList.add("is-short");
    diffEl.textContent = `Falta ${fmtMoney(s.diferenca)}`;
  } else {
    pill.classList.add("is-surplus");
    diffEl.textContent = `Sobra ${fmtMoney(s.diferenca, true)}`;
  }
}

function renderGridKpis() {
  if (!state.closing) return;
  const allBoxes = state.closing.attendant_boxes || [];
  const s = state.closing.summary;
  const activeCount = s.total_boxes ?? allBoxes.length;
  const absentCount = s.absent_boxes || 0;
  $("grid-count-tag").textContent =
    absentCount > 0
      ? `${activeCount} ativos • ${absentCount} folga/atestado`
      : `${allBoxes.length} caixa${allBoxes.length === 1 ? "" : "s"}`;
  $("kpi-pista-req").textContent = fmtMoney(s.attendants_requested);
  $("kpi-pista-deliv").textContent = fmtMoney(s.attendants_delivered);
  $("kpi-pista-shortage").textContent = fmtMoney(s.attendants_shortage);
  $("kpi-pista-surplus").textContent = fmtMoney(s.attendants_surplus);
}

function buildAbsenceOverlayHtml(absenceType) {
  const kind = absenceType === "atestado" ? "atestado" : "folga";
  const label = kind === "atestado" ? "ATESTADO" : "FOLGA";
  const strip = `${label} • ${label} • ${label} • ${label}`;
  const openCls = absenceType ? "open" : "";
  return `
    <div class="absence-overlay kind-${kind} ${openCls}" aria-hidden="true">
      <div class="absence-tape tl"><span>${strip}</span></div>
      <div class="absence-tape tr"><span>${strip}</span></div>
      <div class="absence-tape br"><span>${strip}</span></div>
      <div class="absence-tape bl"><span>${strip}</span></div>
      <div class="absence-stamp">${label}</div>
    </div>
  `;
}

function renderAttendantsGrid() {
  if (!state.closing) return;
  const allBoxes = state.closing.attendant_boxes || [];
  const boxes =
    state.gridShiftFilter === "all"
      ? allBoxes
      : allBoxes.filter((b) => b.attendant_shift === state.gridShiftFilter);

  renderGridKpis();

  const container = $("attendants-grid");
  container.classList.toggle("cols-3", boxes.length === 9);

  if (boxes.length === 0) {
    container.innerHTML = `<div class="card" style="grid-column:1/-1;text-align:center;color:var(--text-muted);">Nenhum frentista ativo neste filtro. Verifique a aba <b>Histórico &amp; Equipe</b>.</div>`;
    return;
  }

  container.innerHTML = boxes
    .map((box) => {
      const shiftLbl = SHIFT_LABELS[box.attendant_shift] || box.attendant_shift;
      const absType = box.absence_type || "";
      const isAbsent = absType === "folga" || absType === "atestado";
      const dropsCount = (box.drops || []).filter((d) => d.type !== "malote").length;
      const bagsCount = (box.drops || []).filter((d) => d.type === "malote").length;
      const subDelivParts = [];
      if (dropsCount) subDelivParts.push(`${dropsCount} sangria${dropsCount > 1 ? "s" : ""}`);
      if (bagsCount) subDelivParts.push(`${bagsCount} malote${bagsCount > 1 ? "s" : ""}`);
      if (box.denominations_total > 0 || box.loose_cash > 0) subDelivParts.push("+ moedas/dinheiro");

      let diffText = "Clique para lançar caixa";
      let diffLabel = "";
      if (box.box_status === "falta") {
        diffLabel = "FALTA";
        diffText = fmtMoney(box.difference);
      } else if (box.box_status === "sobra") {
        diffLabel = "SOBRA";
        diffText = fmtMoney(box.difference, true);
      } else if (box.box_status === "bateu") {
        diffLabel = "BATEU";
        diffText = "R$ 0,00";
      }

      const tags = [];
      if (box.linked_shortage) {
        const st = box.linked_shortage.status === "aberta" ? "Transferida p/ Gerente" : "Falta Cobrada";
        tags.push(`<span class="tag ${box.linked_shortage.status === "aberta" ? "tag-danger" : "tag-success"}">${st}</span>`);
      }
      for (const occ of box.occurrences || []) {
        if (occ.kind === "pix_cnpj") {
          const info = PIX_STATUSES.find((p) => p.value === occ.status) || PIX_STATUSES[1];
          tags.push(
            `<span class="tag ${info.badge} zone-occ-chip" data-goto-occ-kind="pix_cnpj" title="Abrir na aba Pix & Premmia">Pix ${fmtMoney(occ.amount)}</span>`
          );
        } else {
          const info = PREMMIA_STATUSES.find((p) => p.value === occ.status) || PREMMIA_STATUSES[0];
          tags.push(
            `<span class="tag ${info.badge} zone-occ-chip" data-goto-occ-kind="premmia" title="Abrir na aba Pix & Premmia">Premmia ${fmtMoney(occ.amount)}</span>`
          );
        }
      }

      return `
        <div class="zone-card status-${box.box_status} ${isAbsent ? "is-absent" : ""}" data-ac-id="${box.id}">
          <div class="zone-head">
            <span class="zone-name">${escapeHtml(box.attendant_name)}</span>
            <div class="zone-head-right">
              <button type="button" class="absence-btn absence-btn-folga ${absType === "folga" ? "active" : ""}" data-abs-btn="${box.id}" data-abs-kind="folga" title="Marcar / desmarcar FOLGA (não contabiliza este caixa)">FOLGA</button>
              <button type="button" class="absence-btn absence-btn-atestado ${absType === "atestado" ? "active" : ""}" data-abs-btn="${box.id}" data-abs-kind="atestado" title="Marcar / desmarcar ATESTADO (não contabiliza este caixa)">ATESTADO</button>
              <span class="shift-tag shift-${box.attendant_shift}">${escapeHtml(shiftLbl)}</span>
            </div>
          </div>

          <div class="zone-body">
            <div class="zone-metrics">
              <div class="zone-metric">
                <span>Pedido Sistema</span>
                <strong class="mono">${fmtMoney(box.system_requested)}</strong>
              </div>
              <div class="zone-metric">
                <span>Entregue ${subDelivParts.length ? `(${escapeHtml(subDelivParts.join(", "))})` : ""}</span>
                <strong class="mono">${fmtMoney(box.total_delivered)}</strong>
              </div>
            </div>

            <div class="zone-diff-banner status-${isAbsent ? "vazio" : box.box_status}">
              ${
                diffLabel
                  ? `<span>${diffLabel}</span><span class="mono">${diffText}</span>`
                  : `<span>${diffText}</span><span>&rarr;</span>`
              }
            </div>

            ${tags.length ? `<div class="zone-tags">${tags.join("")}</div>` : ""}
            ${box.notes ? `<div class="zone-note" title="${escapeHtml(box.notes)}">${escapeHtml(box.notes)}</div>` : ""}
          </div>

          ${buildAbsenceOverlayHtml(absType)}
        </div>
      `;
    })
    .join("");

  container.querySelectorAll(".zone-card").forEach((card) => {
    const acId = Number(card.dataset.acId);
    card.addEventListener("click", () => {
      const box = (state.closing?.attendant_boxes || []).find((b) => b.id === acId);
      if (box && (box.absence_type === "folga" || box.absence_type === "atestado")) {
        const lbl = box.absence_type === "folga" ? "FOLGA" : "ATESTADO";
        showToast(`Caixa retido como ${lbl}. Clique em ${lbl} novamente para destravar.`, "default");
        return;
      }
      openAttendantModal(acId);
    });
  });

  container.querySelectorAll("[data-abs-btn]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const acId = Number(btn.dataset.absBtn);
      const kind = btn.dataset.absKind;
      const card = btn.closest(".zone-card");
      toggleAttendantAbsence(acId, kind, card);
    });
  });

  container.querySelectorAll("[data-goto-occ-kind]").forEach((chip) => {
    chip.addEventListener("click", (e) => {
      e.stopPropagation();
      const kind = chip.dataset.gotoOccKind;
      state.occFilter.kind = kind || "all";
      state.occFilter.status = "all";
      $("occ-kind-filter")
        .querySelectorAll(".chip")
        .forEach((c) => c.classList.toggle("active", c.dataset.kind === state.occFilter.kind));
      $("occ-status-filter")
        .querySelectorAll(".chip")
        .forEach((c) => c.classList.toggle("active", c.dataset.status === "all"));
      switchView("occurrences");
    });
  });
}

async function toggleAttendantAbsence(acId, kind, cardEl) {
  if (!state.closing) return;
  const box = state.closing.attendant_boxes.find((b) => b.id === acId);
  if (!box) return;

  const nextType = box.absence_type === kind ? "" : kind;

  // Aplica a animação das faixas ao vivo no card antes mesmo da resposta do servidor
  if (cardEl) {
    const folgaBtn = cardEl.querySelector('[data-abs-kind="folga"]');
    const atestBtn = cardEl.querySelector('[data-abs-kind="atestado"]');
    folgaBtn?.classList.toggle("active", nextType === "folga");
    atestBtn?.classList.toggle("active", nextType === "atestado");

    cardEl.classList.remove("status-folga", "status-atestado", "is-absent");
    const overlay = cardEl.querySelector(".absence-overlay");

    if (nextType) {
      cardEl.classList.add(`status-${nextType}`, "is-absent");
      if (overlay) {
        const label = nextType === "atestado" ? "ATESTADO" : "FOLGA";
        const strip = `${label} • ${label} • ${label} • ${label}`;
        overlay.classList.remove("open", "kind-folga", "kind-atestado");
        overlay.classList.add(`kind-${nextType}`);
        overlay.querySelectorAll(".absence-tape span").forEach((sp) => (sp.textContent = strip));
        const stamp = overlay.querySelector(".absence-stamp");
        if (stamp) stamp.textContent = label;
        // Força reflow para a animação de abertura das 4 faixas rodar suavemente
        void overlay.offsetWidth;
        requestAnimationFrame(() => overlay.classList.add("open"));
      }
    } else if (overlay) {
      overlay.classList.remove("open");
    }
  }

  try {
    const data = await api(`/api/attendant-closings/${acId}`, {
      method: "PUT",
      body: JSON.stringify({ absence_type: nextType }),
    });
    state.closing = data.closing;
    updateBadges(data.badges);
    renderTopbarSummary();
    renderGridKpis();
    if (cardEl && !nextType) {
      const updatedBox = state.closing.attendant_boxes.find((b) => b.id === acId);
      if (updatedBox) {
        cardEl.classList.add(`status-${updatedBox.box_status}`);
      }
    }
    if (nextType) {
      showToast(`${box.attendant_name} marcado como ${nextType.toUpperCase()} (caixa retido e não contabilizado).`, "default");
    } else {
      showToast(`${box.attendant_name} liberado para contabilização normal.`, "success");
    }
  } catch (err) {
    showToast(`Erro ao atualizar status: ${err.message}`, "error");
    renderAttendantsGrid();
  }
}

// ==================== MODAL DO FRENTISTA ====================

function buildAttendantDenomGrid() {
  const grid = $("att-denom-grid");
  grid.innerHTML = state.denominations
    .map((d) => {
      const iconCls = d.kind === "cedula" ? "denom-mini-icon-bill" : "denom-mini-icon-coin";
      const imgTag = d.icon ? `<img src="${escapeHtml(d.icon)}" alt="${escapeHtml(d.label)}" class="${iconCls}" />` : "";
      return `
        <div class="denom-mini-item">
          <span class="denom-mini-label mono">${imgTag}<b>${escapeHtml(d.label)}</b></span>
          <input type="number" min="0" step="1" data-att-denom="${d.key}" value="0" />
        </div>
      `;
    })
    .join("");

  grid.querySelectorAll("input[data-att-denom]").forEach((inp) => {
    inp.addEventListener("input", () => {
      state.editingDenoms[inp.dataset.attDenom] = Math.max(0, parseInt(inp.value, 10) || 0);
      updateAttendantModalLive();
    });
    inp.addEventListener("focus", () => inp.select());
  });
}

function openAttendantModal(acId) {
  if (!state.closing) return;
  const box = state.closing.attendant_boxes.find((b) => b.id === acId);
  if (!box) return;

  state.editingBox = box;
  state.editingDrops = JSON.parse(JSON.stringify(box.drops || []));
  state.editingDenoms = { ...(box.denominations || {}) };

  $("modal-att-title").textContent = box.attendant_name;
  $("modal-att-subtitle").textContent = `Turno ${SHIFT_LABELS[box.attendant_shift] || box.attendant_shift} • Caixa do dia ${fmtDateBR(state.closingDate)}`;

  $("att-system-requested").value = fmtInputMoney(box.system_requested);
  $("att-loose-cash").value = fmtInputMoney(box.loose_cash);
  $("att-notes").value = box.notes || "";
  $("att-new-drop-amount").value = "";
  $("att-new-drop-note").value = "";
  $("quick-occ-form").classList.add("hidden");

  // Preencher calculadora de cédulas/moedas
  let hasDenoms = false;
  document.querySelectorAll("input[data-att-denom]").forEach((inp) => {
    const qty = parseInt(state.editingDenoms[inp.dataset.attDenom] || 0, 10) || 0;
    inp.value = qty > 0 ? String(qty) : "";
    if (qty > 0) hasDenoms = true;
  });
  $("att-calc-details").open = hasDenoms;

  // Transferência de falta
  if (box.linked_shortage) {
    $("att-transfer-category").value = box.linked_shortage.reason_category || "impericia";
    $("att-transfer-reason").value = box.linked_shortage.reason || box.notes || "";
    $("att-transfer-status-text").innerHTML =
      `Esta falta já está registrada nas suas <b>Faltas a Cobrar</b> (${box.linked_shortage.status === "aberta" ? "em aberto" : "cobrada"}). Clique abaixo para atualizar valor/motivo se alterou algo.`;
    $("btn-transfer-shortage").textContent = "Atualizar Falta no Meu Caixa Geral";
  } else {
    $("att-transfer-category").value = "impericia";
    $("att-transfer-reason").value = box.notes || "";
    $("att-transfer-status-text").textContent =
      "Envie esta falta para sua lista de cobrança (com nome, data e motivo) e ela já entra no seu Caixa Geral.";
    $("btn-transfer-shortage").textContent = "Transferir Falta p/ Meu Caixa Geral";
  }

  renderAttendantDropsList();
  renderAttendantQuickOccurrences();
  updateAttendantModalLive();

  $("modal-attendant").classList.remove("hidden");
  setTimeout(() => $("att-system-requested").focus(), 40);
}

function closeAttendantModal() {
  $("modal-attendant").classList.add("hidden");
  state.editingBox = null;
}

function renderAttendantDropsList() {
  const container = $("att-drops-list");
  if (!state.editingDrops.length) {
    container.innerHTML = `<div class="small-text muted" style="padding:4px 0;">Nenhuma sangria ou malote lançado ainda.</div>`;
  } else {
    container.innerHTML = state.editingDrops
      .map(
        (d, idx) => `
        <div class="drop-item">
          <div class="drop-item-left">
            <span class="tag ${d.type === "malote" ? "tag-info" : "tag-neutral"}">
              ${d.type === "malote" ? "Malote" : "Sangria"}
            </span>
            <span>${escapeHtml(d.note || (d.type === "malote" ? "Envelope / Malote" : `Sangria #${idx + 1}`))}</span>
          </div>
          <div class="drop-item-left">
            <strong class="mono">${fmtMoney(d.amount)}</strong>
            <button type="button" class="btn-link" style="color:var(--danger);" data-remove-drop="${idx}">Remover</button>
          </div>
        </div>
      `
      )
      .join("");

    container.querySelectorAll("[data-remove-drop]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.editingDrops.splice(Number(btn.dataset.removeDrop), 1);
        renderAttendantDropsList();
        updateAttendantModalLive();
      });
    });
  }
  $("att-drops-total").textContent = fmtMoney(calcListTotal(state.editingDrops));
}

function addAttendantDrop() {
  const type = $("att-new-drop-type").value;
  const amount = parseMoney($("att-new-drop-amount").value);
  const note = $("att-new-drop-note").value.trim();
  if (amount <= 0) {
    showToast("Informe um valor maior que zero para a sangria/malote", "error");
    $("att-new-drop-amount").focus();
    return;
  }
  state.editingDrops.push({ type, amount, note });
  $("att-new-drop-amount").value = "";
  $("att-new-drop-note").value = "";
  renderAttendantDropsList();
  updateAttendantModalLive();
  $("att-new-drop-amount").focus();
}

function moveAttDenomsToDrop(type) {
  const total = calcDenomsTotal(state.editingDenoms);
  if (total <= 0) {
    showToast("Digite quantidades de cédulas ou moedas primeiro", "error");
    return;
  }
  const parts = [];
  for (const d of state.denominations) {
    const q = parseInt(state.editingDenoms[d.key] || 0, 10) || 0;
    if (q > 0) parts.push(`${q}x${d.label.replace("R$ ", "")}`);
  }
  state.editingDrops.push({
    type,
    amount: total,
    note: parts.slice(0, 4).join(", ") + (parts.length > 4 ? "..." : ""),
  });
  state.editingDenoms = {};
  document.querySelectorAll("input[data-att-denom]").forEach((inp) => (inp.value = ""));
  renderAttendantDropsList();
  updateAttendantModalLive();
  showToast(`${type === "malote" ? "Malote" : "Sangria"} de ${fmtMoney(total)} adicionado!`, "success");
}

function updateAttendantModalLive() {
  const req = parseMoney($("att-system-requested").value);
  const dropsTotal = calcListTotal(state.editingDrops);
  const denomsTotal = calcDenomsTotal(state.editingDenoms);
  const loose = parseMoney($("att-loose-cash").value);
  const delivered = Math.round((dropsTotal + denomsTotal + loose) * 100) / 100;

  // Ocorrências resolvidas (Pix lançado no EMSYS / Premmia com Troca de Moedas concluída) descontam da falta
  const occs = (state.editingBox && state.editingBox.occurrences) || [];
  const resolvedOcc = Math.round(
    occs
      .filter(
        (o) =>
          (o.kind === "pix_cnpj" && o.status === "whatsapp_lancado") ||
          (o.kind === "premmia" && o.status === "concluida")
      )
      .reduce((acc, o) => acc + parseMoney(o.amount), 0) * 100
  ) / 100;

  const diff = Math.round((delivered + resolvedOcc - req) * 100) / 100;

  $("att-drops-total").textContent = fmtMoney(dropsTotal);
  $("att-denoms-total").textContent = fmtMoney(denomsTotal);
  $("att-live-req").textContent = fmtMoney(req);
  $("att-live-deliv").textContent = fmtMoney(delivered);

  const resRow = $("att-live-resolved-row");
  if (resolvedOcc > 0) {
    resRow.classList.remove("hidden");
    $("att-live-resolved").textContent = `+${fmtMoney(resolvedOcc)}`;
  } else {
    resRow.classList.add("hidden");
  }

  const box = $("att-live-diff-box");
  box.className = "live-diff";
  if (req === 0 && delivered === 0 && resolvedOcc === 0) {
    box.classList.add("neutral");
    $("att-live-diff-label").textContent = "Aguardando valores";
    $("att-live-diff-value").textContent = "R$ 0,00";
  } else if (diff < -0.005) {
    box.classList.add("falta");
    $("att-live-diff-label").textContent = "FALTA NO CAIXA";
    $("att-live-diff-value").textContent = fmtMoney(diff);
  } else if (diff > 0.005) {
    box.classList.add("sobra");
    $("att-live-diff-label").textContent = "SOBRA NO CAIXA";
    $("att-live-diff-value").textContent = fmtMoney(diff, true);
  } else {
    box.classList.add("bateu");
    $("att-live-diff-label").textContent = "CAIXA BATEU";
    $("att-live-diff-value").textContent = "R$ 0,00";
  }

  // Pendências Pix/Premmia ainda em aberto vinculadas
  const pendingJustified = Math.round(
    occs
      .filter(
        (o) =>
          (o.kind === "pix_cnpj" && (o.status === "whatsapp_pendente" || o.status === "sem_comprovante")) ||
          (o.kind === "premmia" && (o.status === "aguardando_portal" || o.status === "solicitada_troca"))
      )
      .reduce((acc, o) => acc + parseMoney(o.amount), 0) * 100
  ) / 100;
  const justRow = $("att-live-justified-row");
  if (pendingJustified > 0 && diff < -0.005) {
    justRow.classList.remove("hidden");
    $("att-live-justified").textContent = fmtMoney(pendingJustified);
    $("att-live-unexplained").textContent = fmtMoney(diff + pendingJustified, true);
  } else {
    justRow.classList.add("hidden");
  }

  // Mostrar cartão de transferir falta se houver falta
  $("att-transfer-box").classList.toggle("hidden", !(diff < -0.005));
}

function renderAttendantQuickOccurrences() {
  const container = $("att-occ-list");
  const occs = (state.editingBox && state.editingBox.occurrences) || [];
  if (!occs.length) {
    container.innerHTML = `<div class="small-text muted">Nenhum Pix/CNPJ ou Premmia registrado neste caixa.</div>`;
    return;
  }
  container.innerHTML = occs
    .map((o) => {
      const isPix = o.kind === "pix_cnpj";
      const list = isPix ? PIX_STATUSES : PREMMIA_STATUSES;
      const st = list.find((x) => x.value === o.status) || list[0];
      return `
        <div class="mini-occ-item">
          <button type="button" class="mini-occ-delete" data-del-box-occ="${o.id}" title="Excluir este registro">&times;</button>
          <div class="section-row" style="margin:0;">
            <strong>${isPix ? "Pix / CNPJ" : "Premmia (Troca)"} — ${fmtMoney(o.amount)}</strong>
            <span class="tag ${st.badge}">${escapeHtml(st.label.split("—")[0].trim())}</span>
          </div>
          ${o.whatsapp_ref || o.notes ? `<span class="muted">${escapeHtml([o.whatsapp_ref, o.notes].filter(Boolean).join(" • "))}</span>` : ""}
        </div>
      `;
    })
    .join("");

  container.querySelectorAll("[data-del-box-occ]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const occId = btn.dataset.delBoxOcc;
      if (!confirm("Excluir este lançamento de Pix/Premmia?")) return;
      try {
        await api(`/api/occurrences/${occId}`, { method: "DELETE" });
        const acId = state.editingBox.id;
        await saveAttendantModal(false);
        const refreshed = state.closing.attendant_boxes.find((b) => b.id === acId);
        if (refreshed) {
          state.editingBox = refreshed;
          renderAttendantQuickOccurrences();
          updateAttendantModalLive();
        }
        showToast("Ocorrência removida do caixa!", "default");
      } catch (err) {
        showToast(`Erro ao excluir: ${err.message}`, "error");
      }
    });
  });
}

function openQuickOccurrenceForm(kind) {
  $("qocc-kind").value = kind;
  $("qocc-title").textContent = kind === "pix_cnpj" ? "Registrar Pix / CNPJ (QRLinx)" : "Registrar Premmia (Troca de Moedas)";
  populateOccStatusSelect("qocc-status", kind);
  $("qocc-amount").value = "";
  $("qocc-ref").placeholder =
    kind === "pix_cnpj" ? "Horário/nome no grupo do WhatsApp" : "Ref. no Portal do Frentista / observação";
  $("qocc-ref").value = "";
  $("quick-occ-form").classList.remove("hidden");
  $("qocc-amount").focus();
}

async function saveQuickOccurrence() {
  if (!state.editingBox) return;
  const kind = $("qocc-kind").value;
  const amount = parseMoney($("qocc-amount").value);
  if (amount <= 0) {
    showToast("Informe o valor da ocorrência", "error");
    return;
  }
  try {
    await api("/api/occurrences", {
      method: "POST",
      body: JSON.stringify({
        kind,
        amount,
        status: $("qocc-status").value,
        occurrence_date: state.closingDate,
        closing_id: state.closing.id,
        attendant_id: state.editingBox.attendant_id,
        whatsapp_ref: $("qocc-ref").value.trim(),
        notes: "",
      }),
    });
    // Salva primeiro o rascunho atual e recarrega o modal atualizado
    await saveAttendantModal(false);
    const refreshed = state.closing.attendant_boxes.find((b) => b.id === state.editingBox.id);
    if (refreshed) {
      state.editingBox = refreshed;
      renderAttendantQuickOccurrences();
      updateAttendantModalLive();
    }
    $("quick-occ-form").classList.add("hidden");
    showToast("Ocorrência registrada no caixa!", "success");
  } catch (err) {
    showToast(err.message, "error");
  }
}

async function saveAttendantModal(shouldClose = true) {
  if (!state.editingBox) return;
  const acId = state.editingBox.id;
  try {
    const data = await api(`/api/attendant-closings/${acId}`, {
      method: "PUT",
      body: JSON.stringify({
        system_requested: parseMoney($("att-system-requested").value),
        drops: state.editingDrops,
        denominations: state.editingDenoms,
        loose_cash: parseMoney($("att-loose-cash").value),
        notes: $("att-notes").value.trim(),
      }),
    });
    state.closing = data.closing;
    updateBadges(data.badges);
    renderTopbarSummary();
    renderAttendantsGrid();
    renderManagerView();
    if (shouldClose) {
      closeAttendantModal();
      showToast("Caixa do frentista salvo!", "success");
    }
  } catch (err) {
    showToast(`Erro ao salvar: ${err.message}`, "error");
  }
}

async function transferAttendantShortage() {
  if (!state.editingBox) return;
  await saveAttendantModal(false);
  const acId = state.editingBox.id;
  try {
    const data = await api(`/api/attendant-closings/${acId}/transfer-shortage`, {
      method: "POST",
      body: JSON.stringify({
        reason_category: $("att-transfer-category").value,
        reason: $("att-transfer-reason").value.trim() || $("att-notes").value.trim(),
      }),
    });
    state.closing = data.closing;
    updateBadges(data.badges);
    state.editingBox = state.closing.attendant_boxes.find((b) => b.id === acId);
    renderTopbarSummary();
    renderAttendantsGrid();
    renderManagerView();
    $("btn-transfer-shortage").textContent = "Atualizar Falta no Meu Caixa Geral";
    showToast("Falta transferida para o Caixa Geral (Faltas a Cobrar)!", "success");
  } catch (err) {
    showToast(err.message, "error");
  }
}

// ==================== CAIXA GERAL DO GERENTE ====================

function buildManagerDenomTables() {
  const billsTbody = $("manager-bills-table").querySelector("tbody");
  const coinsTbody = $("manager-coins-table").querySelector("tbody");

  const makeRow = (d) => {
    const iconCls = d.kind === "cedula" ? "denom-icon-bill" : "denom-icon-coin";
    const imgTag = d.icon
      ? `<img src="${escapeHtml(d.icon)}" alt="${escapeHtml(d.label)}" class="${iconCls}" />`
      : "";
    return `
      <tr>
        <td class="denom-label">
          <span class="denom-cell">${imgTag}<span>${escapeHtml(d.label)}</span></span>
        </td>
        <td><input type="number" min="0" step="1" class="qty-input" data-mgr-denom="${d.key}" placeholder="0" /></td>
        <td class="right mono" data-mgr-sub="${d.key}">R$ 0,00</td>
      </tr>
    `;
  };

  billsTbody.innerHTML = state.denominations.filter((d) => d.kind === "cedula").map(makeRow).join("");
  coinsTbody.innerHTML = state.denominations.filter((d) => d.kind === "moeda").map(makeRow).join("");

  const allInputs = [...document.querySelectorAll("input[data-mgr-denom]")];
  allInputs.forEach((inp, idx) => {
    inp.addEventListener("input", () => {
      state.mgrDenoms[inp.dataset.mgrDenom] = Math.max(0, parseInt(inp.value, 10) || 0);
      markManagerDirty();
      updateManagerLiveSummary();
    });
    inp.addEventListener("focus", () => inp.select());
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const next = allInputs[idx + 1];
        if (next) next.focus();
      }
    });
  });
}

function buildManagerPayload() {
  return {
    system_cash_requested: parseMoney($("mgr-system-requested").value),
    change_fund: parseMoney($("mgr-change-fund").value),
    extra_shortage_manual: parseMoney($("mgr-extra-shortage").value),
    denominations: state.mgrDenoms,
    sealed_bags: state.mgrBags,
    notes: $("mgr-notes").value.trim(),
  };
}

function markManagerDirty() {
  state.mgrDirty = true;
  const el = $("mgr-save-status");
  el.textContent = "Salvando...";
  el.classList.add("dirty");
  scheduleManagerAutosave();
}

function scheduleManagerAutosave() {
  clearTimeout(state.mgrAutosaveTimer);
  state.mgrAutosaveTimer = setTimeout(() => {
    if (state.mgrDirty && state.closing) {
      saveManagerClosing({ silent: true });
    }
  }, 450);
}

async function flushManagerAutosave() {
  clearTimeout(state.mgrAutosaveTimer);
  if (state.mgrDirty && state.closing) {
    await saveManagerClosing({ silent: true });
  }
}

function beaconManagerAutosave() {
  if (!state.mgrDirty || !state.closing || !navigator.sendBeacon) return;
  try {
    const blob = new Blob([JSON.stringify(buildManagerPayload())], { type: "application/json" });
    navigator.sendBeacon(`/api/closings/${state.closing.id}/autosave`, blob);
    state.mgrDirty = false;
  } catch {
    // Fallback silencioso
  }
}

function renderManagerView() {
  if (!state.closing) return;
  const c = state.closing;

  document.querySelectorAll("input[data-mgr-denom]").forEach((inp) => {
    const qty = parseInt(state.mgrDenoms[inp.dataset.mgrDenom] || 0, 10) || 0;
    inp.value = qty > 0 ? String(qty) : "";
  });

  $("mgr-system-requested").value = fmtInputMoney(c.system_cash_requested);
  $("mgr-change-fund").value = fmtInputMoney(c.change_fund);
  $("mgr-extra-shortage").value = fmtInputMoney(c.extra_shortage_manual);
  $("mgr-notes").value = c.notes || "";
  $("mgr-save-status").textContent = "Salvo";
  $("mgr-save-status").classList.remove("dirty");

  renderManagerBagsList();
  updateManagerLiveSummary();
}

function renderManagerBagsList() {
  const list = $("manager-bags-list");
  if (!state.mgrBags.length) {
    list.innerHTML = `<span class="small-text muted">Nenhum malote lacrado listado.</span>`;
  } else {
    list.innerHTML = state.mgrBags
      .map(
        (b, idx) => `
        <span class="bag-chip">
          <span>${escapeHtml(b.label || `Malote #${idx + 1}`)}</span>
          <strong class="mono">${fmtMoney(b.amount)}</strong>
          <button type="button" data-remove-bag="${idx}" title="Remover">&times;</button>
        </span>
      `
      )
      .join("");

    list.querySelectorAll("[data-remove-bag]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.mgrBags.splice(Number(btn.dataset.removeBag), 1);
        markManagerDirty();
        renderManagerBagsList();
        updateManagerLiveSummary();
      });
    });
  }
}

function updateManagerLiveSummary() {
  if (!state.closing) return;
  for (const d of state.denominations) {
    const qty = parseInt(state.mgrDenoms[d.key] || 0, 10) || 0;
    const subEl = document.querySelector(`[data-mgr-sub="${d.key}"]`);
    if (subEl) subEl.textContent = fmtMoney(qty * d.value);
  }

  const cashBills = calcDenomsTotal(state.mgrDenoms, "cedula");
  const moedas = calcDenomsTotal(state.mgrDenoms, "moeda");
  const cashBags = calcListTotal(state.mgrBags);
  const dinheiro = Math.round((cashBills + cashBags) * 100) / 100;
  const changeFund = parseMoney($("mgr-change-fund").value);
  const depositAvail = Math.round((dinheiro + moedas) * 100) / 100;

  const despesas = state.closing.summary.despesas;
  const faltasAbertas = state.closing.summary.faltas_abertas;
  const extraManual = parseMoney($("mgr-extra-shortage").value);
  const faltaDeCaixa = Math.round((faltasAbertas + extraManual) * 100) / 100;

  const caixaFisico = Math.round((dinheiro + moedas + changeFund + despesas + faltaDeCaixa) * 100) / 100;
  const caixaSistema = parseMoney($("mgr-system-requested").value);
  const diferenca = Math.round((caixaFisico - caixaSistema) * 100) / 100;

  $("manager-bills-total").textContent = fmtMoney(cashBills);
  $("manager-coins-total").textContent = fmtMoney(moedas);
  $("manager-bags-total").textContent = fmtMoney(cashBags);
  $("mgr-deposit-available").textContent = fmtMoney(depositAvail);
  $("mgr-ref-attendants").textContent = fmtMoney(state.closing.summary.attendants_delivered);

  $("sum-dinheiro").textContent = fmtMoney(dinheiro);
  $("sum-moedas").textContent = fmtMoney(moedas);
  $("sum-troco").textContent = fmtMoney(changeFund);
  $("sum-despesas").textContent = fmtMoney(despesas);
  $("sum-falta-caixa").textContent = fmtMoney(faltaDeCaixa);
  $("sum-caixa-fisico").textContent = fmtMoney(caixaFisico);
  $("sum-caixa-sistema").textContent = fmtMoney(caixaSistema);

  const banner = $("mgr-result-banner");
  banner.className = "result-banner";
  if (caixaSistema === 0 && caixaFisico === 0) {
    banner.classList.add("neutral");
    $("mgr-result-label").textContent = "Informe o valor pedido pelo sistema";
    $("mgr-result-value").textContent = "R$ 0,00";
  } else if (Math.abs(diferenca) < 0.005) {
    banner.classList.add("is-ok");
    $("mgr-result-label").textContent = "CAIXA GERAL BATEU!";
    $("mgr-result-value").textContent = "R$ 0,00";
  } else if (diferenca < 0) {
    banner.classList.add("is-short");
    $("mgr-result-label").textContent = "FALTA NO CAIXA GERAL";
    $("mgr-result-value").textContent = fmtMoney(diferenca);
  } else {
    banner.classList.add("is-surplus");
    $("mgr-result-label").textContent = "SOBRA NO CAIXA GERAL";
    $("mgr-result-value").textContent = fmtMoney(diferenca, true);
  }

  // Prévia de texto copiável no formato pedido pelo gerente
  const statusStr =
    Math.abs(diferenca) < 0.005
      ? "BATEU (R$ 0,00)"
      : diferenca < 0
      ? `FALTA ${fmtMoney(diferenca)}`
      : `SOBRA ${fmtMoney(diferenca, true)}`;

  const summaryText = [
    `RESUMO DE CAIXA — ${fmtDateBR(state.closingDate)}`,
    `Dinheiro: ${fmtMoney(dinheiro)}`,
    `Moedas: ${fmtMoney(moedas)}`,
    `Troco (reservado para pista): ${fmtMoney(changeFund)}`,
    `Despesas: ${fmtMoney(despesas)}`,
    `Falta de Caixa: ${fmtMoney(faltaDeCaixa)}`,
    `Caixa Físico: ${fmtMoney(caixaFisico)}`,
    `Caixa Sistema: ${fmtMoney(caixaSistema)}`,
    `Diferença: ${statusStr}`,
  ].join("\n");

  $("summary-text-preview").textContent = summaryText;
}

async function saveManagerClosing(opts = {}) {
  if (!state.closing) return;
  const silent = Boolean(opts && opts.silent);
  const closingId = state.closing.id;
  clearTimeout(state.mgrAutosaveTimer);
  state.mgrSaving = true;
  try {
    const data = await api(`/api/closings/${closingId}`, {
      method: "PUT",
      body: JSON.stringify(buildManagerPayload()),
    });
    // Só sobrescreve o estado se o usuário ainda estiver na mesma data
    if (state.closing && state.closing.id === closingId) {
      state.closing = data.closing;
      state.mgrDirty = false;
      updateBadges(data.badges);
      renderTopbarSummary();
      const statusEl = $("mgr-save-status");
      statusEl.textContent = silent ? "Salvo automaticamente ✓" : "Salvo ✓";
      statusEl.classList.remove("dirty");
      if (!silent) {
        renderManagerView();
        showToast("Caixa Geral salvo com sucesso!", "success");
      }
    }
  } catch (err) {
    if (!silent) showToast(`Erro ao salvar Caixa Geral: ${err.message}`, "error");
  } finally {
    state.mgrSaving = false;
  }
}

async function copyManagerSummary() {
  const text = $("summary-text-preview").textContent;
  try {
    await navigator.clipboard.writeText(text);
    showToast("Resumo copiado! Cole no WhatsApp ou Zimbra.", "success");
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    showToast("Resumo copiado!", "success");
  }
}

// ==================== FALTAS A COBRAR ====================

async function loadShortages() {
  try {
    const params = new URLSearchParams();
    params.set("status", state.shortageFilter.status);
    if (state.shortageFilter.attendant_id) params.set("attendant_id", state.shortageFilter.attendant_id);
    const data = await api(`/api/shortages?${params.toString()}`);
    updateBadges(data.badges);

    // Buscar totais globais
    const allData = state.shortageFilter.status === "all" && !state.shortageFilter.attendant_id
      ? data
      : await api("/api/shortages?status=all");
    const openCount = allData.shortages.filter((s) => s.status === "aberta").length;
    $("sh-open-total").textContent = fmtMoney(allData.open_total);
    $("sh-open-count").textContent = String(openCount);
    $("sh-settled-total").textContent = fmtMoney(allData.settled_total);

    const tbody = $("shortages-tbody");
    if (!data.shortages.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="empty-row">Nenhuma falta encontrada neste filtro.</td></tr>`;
      return;
    }

    tbody.innerHTML = data.shortages
      .map((s) => {
        const who = s.origin === "gerente" ? "Caixa Geral (Gerente)" : s.attendant_name || "Frentista";
        const cat = SHORTAGE_CAT_LABELS[s.reason_category] || s.reason_category;
        const isOpen = s.status === "aberta";
        const badge = isOpen
          ? `<span class="tag tag-danger">Em Aberto (Soma no Caixa)</span>`
          : `<span class="tag tag-success">Cobrada / Quitada</span>`;
        const settledInfo = s.settlement_note ? `<div class="small-text muted">${escapeHtml(s.settlement_note)}</div>` : "";
        return `
          <tr>
            <td class="mono">${fmtDateBR(s.shortage_date)}</td>
            <td><strong>${escapeHtml(who)}</strong></td>
            <td>
              <div>${escapeHtml(s.reason || cat)}</div>
              <div class="small-text muted">${escapeHtml(cat)}</div>
            </td>
            <td class="right mono"><strong>${fmtMoney(s.amount)}</strong></td>
            <td>${badge}${settledInfo}</td>
            <td class="right">
              <div class="action-group">
                ${
                  isOpen
                    ? `<button class="btn btn-sm btn-success" data-settle-sh="${s.id}">Quitar / Cobrada</button>`
                    : `<button class="btn btn-sm btn-outline" data-reopen-sh="${s.id}">Reabrir</button>`
                }
                <button class="btn btn-sm btn-ghost" style="color:var(--danger);" data-del-sh="${s.id}">Excluir</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join("");

    tbody.querySelectorAll("[data-settle-sh]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const note = prompt("Observação da quitação (ex: Descontado no pagamento / Pago em dinheiro):", "Cobrado no pagamento");
        if (note === null) return;
        await api(`/api/shortages/${btn.dataset.settleSh}`, {
          method: "PUT",
          body: JSON.stringify({ status: "cobrada", settlement_note: note }),
        });
        showToast("Falta marcada como cobrada/quitada!", "success");
        loadShortages();
      });
    });

    tbody.querySelectorAll("[data-reopen-sh]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await api(`/api/shortages/${btn.dataset.reopenSh}`, {
          method: "PUT",
          body: JSON.stringify({ status: "aberta", settlement_note: "" }),
        });
        showToast("Falta reaberta — voltou a somar no Caixa Geral.", "default");
        loadShortages();
      });
    });

    tbody.querySelectorAll("[data-del-sh]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!confirm("Excluir este registro de falta permanentemente?")) return;
        await api(`/api/shortages/${btn.dataset.delSh}`, { method: "DELETE" });
        showToast("Falta excluída.", "default");
        loadShortages();
      });
    });
  } catch (err) {
    showToast(err.message, "error");
  }
}

// ==================== DESPESAS (ZIMBRA / FINANCEIRO) ====================

async function loadExpenses() {
  try {
    const data = await api(`/api/expenses?status=${encodeURIComponent(state.expenseFilter.status)}`);
    const allData = state.expenseFilter.status === "all" ? data : await api("/api/expenses?status=all");
    updateBadges(data.badges);

    const pendingCount = allData.expenses.filter((e) => e.status !== "baixada").length;
    $("exp-pending-total").textContent = fmtMoney(allData.pending_total);
    $("exp-pending-count").textContent = String(pendingCount);
    $("exp-settled-total").textContent = fmtMoney(allData.settled_total);

    const tbody = $("expenses-tbody");
    if (!data.expenses.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="empty-row">Nenhuma despesa neste filtro.</td></tr>`;
      return;
    }

    tbody.innerHTML = data.expenses
      .map((e) => {
        const st = EXPENSE_STATUS_LABELS[e.status] || EXPENSE_STATUS_LABELS.aguardando_envio;
        let nextAction = "";
        if (e.status === "aguardando_envio") {
          nextAction = `<button class="btn btn-sm btn-outline" data-exp-status="${e.id}" data-next="enviada_zimbra">Enviada Zimbra</button>
                        <button class="btn btn-sm btn-success" data-exp-status="${e.id}" data-next="baixada">Financeiro Baixou</button>`;
        } else if (e.status === "enviada_zimbra" || e.status === "lancado_pg_stone") {
          nextAction = `<button class="btn btn-sm btn-success" data-exp-status="${e.id}" data-next="baixada">Financeiro Baixou (Arquivar NF)</button>`;
        } else {
          nextAction = `<button class="btn btn-sm btn-outline" data-exp-status="${e.id}" data-next="enviada_zimbra">Reabrir</button>`;
        }

        const extraMeta = [
          e.invoice_number ? `NF: ${e.invoice_number}` : "",
          e.notes || "",
          e.settled_at ? `Baixada: ${fmtDateBR(e.settled_at)}` : "",
        ]
          .filter(Boolean)
          .join(" • ");

        return `
          <tr>
            <td class="mono">${fmtDateBR(e.expense_date)}</td>
            <td>
              <strong>${escapeHtml(e.description)}</strong>
              <div class="small-text muted">${escapeHtml(e.category)}</div>
            </td>
            <td class="small-text">${escapeHtml(e.authorized_by || "—")}</td>
            <td class="small-text muted">${escapeHtml(extraMeta || "—")}</td>
            <td class="right mono"><strong>${fmtMoney(e.amount)}</strong></td>
            <td><span class="tag ${st.cls}">${escapeHtml(st.label)}</span></td>
            <td class="right">
              <div class="action-group">
                ${nextAction}
                <button class="btn btn-sm btn-ghost" style="color:var(--danger);" data-del-exp="${e.id}">Excluir</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join("");

    tbody.querySelectorAll("[data-exp-status]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await api(`/api/expenses/${btn.dataset.expStatus}`, {
          method: "PUT",
          body: JSON.stringify({ status: btn.dataset.next }),
        });
        showToast("Status da despesa atualizado!", "success");
        loadExpenses();
      });
    });

    tbody.querySelectorAll("[data-del-exp]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!confirm("Excluir esta despesa?")) return;
        await api(`/api/expenses/${btn.dataset.delExp}`, { method: "DELETE" });
        showToast("Despesa excluída.", "default");
        loadExpenses();
      });
    });
  } catch (err) {
    showToast(err.message, "error");
  }
}

// ==================== PIX/CNPJ & PREMMIA ====================

function populateOccStatusSelect(selectId, kind) {
  const list = kind === "pix_cnpj" ? PIX_STATUSES : PREMMIA_STATUSES;
  $(selectId).innerHTML = list
    .map((s) => `<option value="${s.value}">${escapeHtml(s.label)}</option>`)
    .join("");
}

async function loadOccurrences() {
  try {
    const params = new URLSearchParams();
    params.set("kind", state.occFilter.kind);
    params.set("status", state.occFilter.status);
    const data = await api(`/api/occurrences?${params.toString()}`);
    state.settings = data.settings;
    updateBadges(data.badges);
    applySettingsToUI();

    const tbody = $("occurrences-tbody");
    if (!data.occurrences.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="empty-row">Nenhuma ocorrência neste filtro.</td></tr>`;
      return;
    }

    tbody.innerHTML = data.occurrences
      .map((o) => {
        const isPix = o.kind === "pix_cnpj";
        const options = (isPix ? PIX_STATUSES : PREMMIA_STATUSES)
          .map(
            (st) =>
              `<option value="${st.value}" ${st.value === o.status ? "selected" : ""}>${escapeHtml(st.label)}</option>`
          )
          .join("");
        return `
          <tr>
            <td class="mono">${fmtDateBR(o.occurrence_date)}</td>
            <td><span class="tag ${isPix ? "tag-info" : "tag-warning"}">${isPix ? "Pix / CNPJ" : "Premmia"}</span></td>
            <td><strong>${escapeHtml(o.attendant_name || "Geral / Não informado")}</strong></td>
            <td class="right mono"><strong>${fmtMoney(o.amount)}</strong></td>
            <td>
              <select class="inline-status-select" data-occ-status="${o.id}">${options}</select>
            </td>
            <td class="small-text muted">${escapeHtml([o.whatsapp_ref, o.notes].filter(Boolean).join(" • ") || "—")}</td>
            <td class="right">
              <button class="btn btn-sm btn-ghost" style="color:var(--danger);" data-del-occ="${o.id}">Excluir</button>
            </td>
          </tr>
        `;
      })
      .join("");

    tbody.querySelectorAll("[data-occ-status]").forEach((sel) => {
      sel.addEventListener("change", async () => {
        await api(`/api/occurrences/${sel.dataset.occStatus}`, {
          method: "PUT",
          body: JSON.stringify({ status: sel.value }),
        });
        showToast("Situação atualizada!", "success");
        loadOccurrences();
      });
    });

    tbody.querySelectorAll("[data-del-occ]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!confirm("Excluir esta ocorrência?")) return;
        await api(`/api/occurrences/${btn.dataset.delOcc}`, { method: "DELETE" });
        showToast("Ocorrência excluída.", "default");
        loadOccurrences();
      });
    });
  } catch (err) {
    showToast(err.message, "error");
  }
}

// ==================== HISTÓRICO, EXTRATO & EQUIPE ====================

function loadHistoryCurrentSubtab() {
  const active = document.querySelector("#history-subtabs .subtab.active");
  const sub = active ? active.dataset.subtab : "extract";
  if (sub === "extract") loadAttendantExtract();
  if (sub === "closings") loadClosingsHistory();
  if (sub === "team") renderTeamTable();
}

async function loadAttendantExtract() {
  const attId = $("extract-attendant-select").value;
  if (!attId) return;
  try {
    const data = await api(`/api/history/attendant/${attId}`);
    state.currentExtract = data;

    $("ext-total-entries").textContent = String(data.stats.total_entries);
    $("ext-total-shortage").textContent = fmtMoney(data.stats.total_shortage);
    $("ext-total-surplus").textContent = fmtMoney(data.stats.total_surplus);
    $("ext-open-debt").textContent = fmtMoney(data.stats.open_debt);

    const eBody = $("extract-entries-tbody");
    if (!data.entries.length) {
      eBody.innerHTML = `<tr><td colspan="5" class="empty-row">Nenhum fechamento registrado para este frentista ainda.</td></tr>`;
    } else {
      eBody.innerHTML = data.entries
        .map((e) => {
          const isAbs = e.absence_type === "folga" || e.absence_type === "atestado";
          const diffCls = e.difference < -0.005 ? "color:var(--danger);font-weight:700;" : e.difference > 0.005 ? "color:var(--success);font-weight:700;" : "color:var(--info);font-weight:700;";
          const diffCell = isAbs
            ? `<span class="tag ${e.absence_type === "folga" ? "tag-warning" : "tag-danger"}">${e.absence_type.toUpperCase()}</span>`
            : `<span style="${diffCls}">${fmtMoney(e.difference, true)}</span>`;
          return `
            <tr>
              <td class="mono">${fmtDateBR(e.closing_date)}</td>
              <td class="right mono">${isAbs ? "—" : fmtMoney(e.system_requested)}</td>
              <td class="right mono">${isAbs ? "—" : fmtMoney(e.total_delivered)}</td>
              <td class="right mono">${diffCell}</td>
              <td class="small-text">${escapeHtml(e.notes || (isAbs ? "Não contabilizado" : "—"))}</td>
            </tr>
          `;
        })
        .join("");
    }

    const sBody = $("extract-shortages-tbody");
    if (!data.shortages.length) {
      sBody.innerHTML = `<tr><td colspan="5" class="empty-row">Nenhuma falta transferida para cobrança neste frentista.</td></tr>`;
    } else {
      sBody.innerHTML = data.shortages
        .map((s) => {
          const badge =
            s.status === "aberta"
              ? `<span class="tag tag-danger">Em Aberto</span>`
              : `<span class="tag tag-success">Cobrada / Quitada</span>`;
          return `
            <tr>
              <td class="mono">${fmtDateBR(s.shortage_date)}</td>
              <td>${escapeHtml(s.reason || SHORTAGE_CAT_LABELS[s.reason_category] || "—")}</td>
              <td class="right mono"><strong>${fmtMoney(s.amount)}</strong></td>
              <td>${badge}</td>
              <td class="small-text muted">${escapeHtml(s.settlement_note || (s.settled_at ? fmtDateBR(s.settled_at) : "Pendente"))}</td>
            </tr>
          `;
        })
        .join("");
    }
  } catch (err) {
    showToast(err.message, "error");
  }
}

async function loadClosingsHistory() {
  try {
    const data = await api("/api/history/closings");
    const tbody = $("history-closings-tbody");
    if (!data.closings.length) {
      tbody.innerHTML = `<tr><td colspan="10" class="empty-row">Nenhum fechamento salvo ainda.</td></tr>`;
      return;
    }

    tbody.innerHTML = data.closings
      .map((c) => {
        const s = c.summary;
        const diffCls =
          s.diferenca < -0.005
            ? "color:var(--danger);font-weight:700;"
            : s.diferenca > 0.005
            ? "color:var(--success);font-weight:700;"
            : "color:var(--info);font-weight:700;";
        const progCls =
          c.attendant_count > 0 && c.filled_boxes >= c.attendant_count
            ? "tag-success"
            : c.filled_boxes > 0
            ? "tag-warning"
            : "tag-neutral";
        return `
          <tr>
            <td class="mono"><strong>${fmtDateBR(c.closing_date)}</strong></td>
            <td><span class="tag ${progCls}">${c.filled_boxes} / ${c.attendant_count} caixas</span></td>
            <td class="right mono">${fmtMoney(s.dinheiro)}</td>
            <td class="right mono">${fmtMoney(s.moedas)}</td>
            <td class="right mono">${fmtMoney(s.despesas)}</td>
            <td class="right mono">${fmtMoney(s.falta_de_caixa)}</td>
            <td class="right mono">${fmtMoney(s.caixa_fisico)}</td>
            <td class="right mono">${fmtMoney(s.caixa_sistema)}</td>
            <td class="right mono" style="${diffCls}">${fmtMoney(s.diferenca, true)}</td>
            <td class="right">
              <button class="btn btn-sm btn-outline" data-open-closing-date="${c.closing_date}">Abrir</button>
            </td>
          </tr>
        `;
      })
      .join("");

    tbody.querySelectorAll("[data-open-closing-date]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.closingDate = btn.dataset.openClosingDate;
        $("closing-date-input").value = state.closingDate;
        switchView("grid");
      });
    });
  } catch (err) {
    showToast(err.message, "error");
  }
}

function renderTeamTable() {
  const tbody = $("team-tbody");
  tbody.innerHTML = state.attendants
    .map(
      (a) => `
      <tr data-team-row="${a.id}">
        <td style="width:68px;">
          <input type="number" class="team-order" value="${a.display_order}" min="1" style="width:58px;padding:5px;text-align:center;" />
        </td>
        <td>
          <input type="text" class="team-name" value="${escapeHtml(a.name)}" />
        </td>
        <td style="width:140px;">
          <select class="team-shift">
            <option value="manha" ${a.shift === "manha" ? "selected" : ""}>Manhã</option>
            <option value="tarde" ${a.shift === "tarde" ? "selected" : ""}>Tarde</option>
            <option value="intermediario" ${a.shift === "intermediario" ? "selected" : ""}>Intermediário</option>
          </select>
        </td>
        <td style="width:190px;">
          <select class="team-status">
            <option value="ativo" ${a.status === "ativo" ? "selected" : ""}>Ativo (opera caixa)</option>
            <option value="treinamento" ${a.status === "treinamento" ? "selected" : ""}>Em treinamento (sem caixa)</option>
            <option value="inativo" ${a.status === "inativo" ? "selected" : ""}>Inativo (arquivado)</option>
          </select>
        </td>
        <td style="width:142px;">
          <input type="date" class="team-active-from" value="${escapeHtml(a.active_from && a.active_from !== "2000-01-01" ? a.active_from : "")}" title="Data a partir da qual este caixa aparece (vazio = desde o início)" />
        </td>
        <td>
          <input type="text" class="team-notes" value="${escapeHtml(a.notes || "")}" placeholder="Observação" />
        </td>
        <td class="right" style="white-space:nowrap;">
          <button class="btn btn-sm btn-primary" data-save-att="${a.id}">Salvar</button>
          <button class="btn btn-sm btn-ghost" style="color:var(--danger);" data-del-att="${a.id}">Remover</button>
        </td>
      </tr>
    `
    )
    .join("");

  tbody.querySelectorAll("[data-save-att]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.saveAtt;
      const row = tbody.querySelector(`tr[data-team-row="${id}"]`);
      try {
        const activeFromVal = row.querySelector(".team-active-from").value;
        const payload = {
          display_order: parseInt(row.querySelector(".team-order").value, 10) || 1,
          name: row.querySelector(".team-name").value.trim(),
          shift: row.querySelector(".team-shift").value,
          status: row.querySelector(".team-status").value,
          notes: row.querySelector(".team-notes").value.trim(),
        };
        if (activeFromVal) payload.active_from = activeFromVal;
        const data = await api(`/api/attendants/${id}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        state.attendants = data.attendants;
        populateAttendantSelects();
        renderTeamTable();
        showToast("Salvo! Alterações valem de hoje em diante (dias anteriores preservados).", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });

  tbody.querySelectorAll("[data-del-att]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!confirm("Remover este frentista? (Se já houver histórico de caixa, ele será movido para Inativo para não perder registros.)")) return;
      try {
        const data = await api(`/api/attendants/${btn.dataset.delAtt}`, { method: "DELETE" });
        state.attendants = data.attendants;
        populateAttendantSelects();
        renderTeamTable();
        showToast(data.message || "Frentista removido.", "default");
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });
}

// ==================== FOLHA A4 ("ESPINHA DORSAL") & IMPRESSÃO ====================

function buildA4SheetHtml() {
  if (!state.closing) return "";
  const boxes = state.closing.attendant_boxes || [];
  let layout = $("a4-layout-select").value || "auto";
  if (layout === "auto") {
    if (boxes.length <= 8) layout = "2x4";
    else if (boxes.length === 9) layout = "3x3";
    else layout = "2x5";
  }

  const slotCount = layout === "2x4" ? 8 : layout === "3x3" ? 9 : 10;
  const cells = [];

  for (let i = 0; i < Math.max(slotCount, boxes.length); i++) {
    const box = boxes[i];
    if (!box) {
      cells.push(`
        <div class="a4-zone" style="border-style:dashed;border-color:#cbd5e1;color:#94a3b8;">
          <div class="a4-zone-head">
            <span class="a4-zone-name">Caixa livre / Reserva</span>
            <span class="a4-zone-shift">—</span>
          </div>
          <div class="a4-zone-result" style="color:#94a3b8;border-style:dashed;">—</div>
          <div class="a4-zone-details"></div>
          <div class="a4-zone-foot"><span>Visto: _______________</span></div>
        </div>
      `);
      continue;
    }

    const shiftLbl = SHIFT_LABELS[box.attendant_shift] || box.attendant_shift;
    let resCls = "";
    let resText = "SEM LANÇAMENTO";
    if (box.box_status === "folga") {
      resCls = "is-folga";
      resText = "FOLGA";
    } else if (box.box_status === "atestado") {
      resCls = "is-atestado";
      resText = "ATESTADO";
    } else if (box.box_status === "falta") {
      resCls = "is-falta";
      resText = `FALTA: ${fmtMoney(box.difference)}`;
    } else if (box.box_status === "sobra") {
      resCls = "is-sobra";
      resText = `SOBRA: ${fmtMoney(box.difference, true)}`;
    } else if (box.box_status === "bateu") {
      resCls = "is-bateu";
      resText = "BATEU: R$ 0,00";
    }

    const dropsSummary = (box.drops || [])
      .map((d) => `${d.type === "malote" ? "M" : "S"}:${fmtMoney(d.amount).replace("R$ ", "")}`)
      .join(" | ");

    const occLines = (box.occurrences || []).map((o) => {
      const kind = o.kind === "pix_cnpj" ? "Pix/CNPJ" : "Premmia";
      const list = o.kind === "pix_cnpj" ? PIX_STATUSES : PREMMIA_STATUSES;
      const st = (list.find((x) => x.value === o.status) || list[0]).label.split("—")[0].trim();
      return `<div><b>${kind}:</b> ${fmtMoney(o.amount)} (${escapeHtml(st)})</div>`;
    });

    cells.push(`
      <div class="a4-zone">
        <div>
          <div class="a4-zone-head">
            <span class="a4-zone-name">${escapeHtml(box.attendant_name)}</span>
            <span class="a4-zone-shift">${escapeHtml(shiftLbl)}</span>
          </div>
          <div class="a4-zone-nums">
            <span>Pedido: <b class="mono">${fmtMoney(box.system_requested)}</b></span>
            <span>Entregue: <b class="mono">${fmtMoney(box.total_delivered)}</b></span>
          </div>
          <div class="a4-zone-result ${resCls}">${resText}</div>
        </div>

        <div class="a4-zone-details">
          ${dropsSummary ? `<div><b>Sangrias/Malotes:</b> ${escapeHtml(dropsSummary)}</div>` : ""}
          ${occLines.join("")}
          ${box.notes ? `<div><b>Obs:</b> ${escapeHtml(box.notes)}</div>` : ""}
        </div>

        <div class="a4-zone-foot">
          <span>${box.linked_shortage ? "Falta no Caixa Geral" : ""}</span>
          <span>Visto: _______________</span>
        </div>
      </div>
    `);
  }

  const s = state.closing.summary;
  const includeSummary = $("a4-include-summary").checked;
  const diffStr =
    Math.abs(s.diferenca) < 0.005
      ? "BATEU"
      : s.diferenca < 0
      ? `FALTA ${fmtMoney(s.diferenca)}`
      : `SOBRA ${fmtMoney(s.diferenca, true)}`;

  const summaryFooter = includeSummary
    ? `
      <div class="a4-summary-footer">
        <span>Dinheiro: <strong>${fmtMoney(s.dinheiro)}</strong></span>
        <span>Moedas: <strong>${fmtMoney(s.moedas)}</strong></span>
        <span>Troco: <strong>${fmtMoney(s.troco ?? s.change_fund)}</strong></span>
        <span>Despesas: <strong>${fmtMoney(s.despesas)}</strong></span>
        <span>Falta Cx: <strong>${fmtMoney(s.falta_de_caixa)}</strong></span>
        <span>Cx Físico: <strong>${fmtMoney(s.caixa_fisico)}</strong></span>
        <span>Cx Sistema: <strong>${fmtMoney(s.caixa_sistema)}</strong></span>
        <span>Dif.: <strong>${diffStr}</strong></span>
      </div>
    `
    : "";

  const stationName = state.settings.station_name || "Caixa do Posto";
  return `
    <div class="a4-sheet">
      <div class="a4-header">
        <h1>${escapeHtml(stationName)} — Conferência de Caixas</h1>
        <div class="a4-header-meta">Caixa do dia ${fmtDateBR(state.closingDate)} • ${boxes.length} caixas</div>
      </div>
      <div class="a4-grid layout-${layout}">
        ${cells.join("")}
      </div>
      ${summaryFooter}
    </div>
  `;
}

async function openA4Preview() {
  if (!state.closing) await loadClosing();
  $("a4-preview-container").innerHTML = buildA4SheetHtml();
  $("modal-a4").classList.remove("hidden");
}

function printA4Now() {
  $("print-root").innerHTML = buildA4SheetHtml();
  window.print();
}

function printAttendantExtract() {
  const data = state.currentExtract;
  if (!data) return;
  const station = state.settings.station_name || "Caixa do Posto";
  const rowsHtml = data.entries.length
    ? data.entries
        .map((e) => {
          const isAbs = e.absence_type === "folga" || e.absence_type === "atestado";
          return `
        <tr>
          <td>${fmtDateBR(e.closing_date)}</td>
          <td>${isAbs ? "—" : fmtMoney(e.system_requested)}</td>
          <td>${isAbs ? "—" : fmtMoney(e.total_delivered)}</td>
          <td><b>${isAbs ? e.absence_type.toUpperCase() : fmtMoney(e.difference, true)}</b></td>
          <td>${escapeHtml(e.notes || (isAbs ? "Não contabilizado" : "—"))}</td>
        </tr>
      `;
        })
        .join("")
    : `<tr><td colspan="5">Sem registros.</td></tr>`;

  const shHtml = data.shortages.length
    ? data.shortages
        .map(
          (s) => `
        <tr>
          <td>${fmtDateBR(s.shortage_date)}</td>
          <td>${escapeHtml(s.reason || SHORTAGE_CAT_LABELS[s.reason_category] || "—")}</td>
          <td><b>${fmtMoney(s.amount)}</b></td>
          <td>${s.status === "aberta" ? "Em Aberto" : "Cobrada/Quitada"}</td>
          <td>${escapeHtml(s.settlement_note || "—")}</td>
        </tr>
      `
        )
        .join("")
    : `<tr><td colspan="5">Nenhuma falta pendente/registrada.</td></tr>`;

  $("print-root").innerHTML = `
    <div class="extract-print-sheet">
      <h1>${escapeHtml(station)} — Extrato de Caixa do Frentista</h1>
      <p><b>Frentista:</b> ${escapeHtml(data.attendant.name)} &nbsp;|&nbsp; <b>Turno:</b> ${escapeHtml(SHIFT_LABELS[data.attendant.shift] || data.attendant.shift)} &nbsp;|&nbsp; <b>Emissão:</b> ${fmtDateBR(state.today)}</p>
      <p><b>Faltas acumuladas:</b> ${fmtMoney(data.stats.total_shortage)} &nbsp;|&nbsp; <b>Sobras acumuladas:</b> ${fmtMoney(data.stats.total_surplus)} &nbsp;|&nbsp; <b>Em aberto p/ cobrar:</b> ${fmtMoney(data.stats.open_debt)}</p>
      <h3>Fechamentos Registrados</h3>
      <table>
        <thead><tr><th>Data</th><th>Pedido</th><th>Entregue</th><th>Diferença</th><th>Observação</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <h3 style="margin-top:8mm;">Faltas Herdadas (Cobrança)</h3>
      <table>
        <thead><tr><th>Data</th><th>Motivo</th><th>Valor</th><th>Status</th><th>Quitação</th></tr></thead>
        <tbody>${shHtml}</tbody>
      </table>
    </div>
  `;
  window.print();
}

// ==================== ATUALIZAÇÃO AUTOMÁTICA ====================

async function checkUpdates(silent = false) {
  const btn = $("btn-check-update");
  if (!silent) {
    btn.disabled = true;
    showToast("Verificando atualizações no GitHub...", "default");
  }
  try {
    const info = await api("/api/update/check");
    state.updateInfo = info;
    const pill = $("sidebar-version-pill");

    if (info.ok && info.update_available) {
      btn.classList.add("btn-update-available");
      btn.title = `Nova versão v${info.latest_version} disponível — clique para atualizar agora`;
      pill.textContent = `v${info.latest_version}`;
      $("update-banner-title").textContent = `Nova versão disponível: v${info.latest_version} (atual: v${info.current_version})`;
      $("update-banner-notes").textContent = info.notes || "Melhorias e correções disponíveis no GitHub.";
      $("update-banner").classList.remove("hidden");
      if (!silent) {
        showToast(`Nova versão v${info.latest_version} encontrada!`, "success");
      }
    } else {
      btn.classList.remove("btn-update-available");
      btn.title = "Verificar se há nova versão no GitHub";
      pill.textContent = `v${info.current_version || state.versionInfo.version}`;
      $("update-banner").classList.add("hidden");
      if (!silent) {
        if (info.offline) {
          showToast("Sem internet no momento — não foi possível consultar o GitHub.", "default");
        } else if (!info.ok) {
          showToast(info.error || "Não foi possível verificar atualizações.", "error");
        } else {
          showToast(`Você já está na versão mais recente (v${info.current_version})!`, "success");
        }
      }
    }
  } catch (err) {
    if (!silent) {
      const msg = String(err.message || "");
      if (msg.toLowerCase().includes("rota não encontrada") || msg.includes("404")) {
        showToast("Reinicie o programa (clique em Encerrar Programa e abra de novo) para ativar o atualizador.", "error");
      } else {
        showToast(`Erro ao verificar atualização: ${msg}`, "error");
      }
    }
  } finally {
    if (!silent) btn.disabled = false;
  }
}

async function applyUpdateNow() {
  const latest = state.updateInfo && state.updateInfo.latest_version ? `v${state.updateInfo.latest_version}` : "a nova versão";
  if (!confirm(`Atualizar o Caixa do Posto para ${latest} agora?\n\nUm backup automático do seu banco de dados será salvo antes da atualização.`)) {
    return;
  }

  $("modal-updating").classList.remove("hidden");
  $("updating-status-text").textContent = "Fazendo backup do banco e baixando nova versão...";

  try {
    const res = await api("/api/update/apply", { method: "POST" });
    $("updating-status-text").textContent = `Atualizado para v${res.new_version}! Reiniciando aplicativo...`;

    // Aguarda o servidor reiniciar na mesma porta e recarrega a interface
    const startedAt = Date.now();
    const waitRestart = async () => {
      await new Promise((r) => setTimeout(r, 900));
      while (Date.now() - startedAt < 20000) {
        try {
          const h = await fetch(`/api/health?t=${Date.now()}`, { cache: "no-store" });
          if (h.ok) {
            window.location.reload();
            return;
          }
        } catch {
          // Servidor ainda reiniciando
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      $("updating-status-text").textContent = "Atualização concluída! Feche e abra novamente o Caixa do Posto.";
    };
    waitRestart();
  } catch (err) {
    $("modal-updating").classList.add("hidden");
    showToast(`Erro ao atualizar: ${err.message}`, "error");
  }
}

// ==================== EVENTOS ====================

function bindEvents() {
  // Menu lateral
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  // Topbar: Data do caixa (Ontem / Hoje / Setas) — salva alterações pendentes antes de mudar de dia
  const changeClosingDate = async (newDate) => {
    await flushManagerAutosave();
    state.closingDate = newDate || state.today;
    $("closing-date-input").value = state.closingDate;
    loadClosing();
  };
  $("closing-date-input").addEventListener("change", (e) => changeClosingDate(e.target.value));
  $("btn-prev-day").addEventListener("click", () => changeClosingDate(shiftDate(state.closingDate, -1)));
  $("btn-next-day").addEventListener("click", () => changeClosingDate(shiftDate(state.closingDate, 1)));
  $("btn-yesterday").addEventListener("click", () => changeClosingDate(shiftDate(state.today, -1)));
  $("btn-today").addEventListener("click", () => changeClosingDate(state.today));

  // Garante salvamento automático imediato se o usuário fechar a janela por acidente
  window.addEventListener("beforeunload", beaconManagerAutosave);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") beaconManagerAutosave();
  });

  $("topbar-manager-pill").addEventListener("click", () => switchView("manager"));

  // Banner boas-vindas
  $("btn-go-team-banner").addEventListener("click", () => {
    switchView("history");
    document.querySelector('#history-subtabs .subtab[data-subtab="team"]').click();
  });
  $("btn-dismiss-banner").addEventListener("click", async () => {
    const data = await api("/api/settings", { method: "PUT", body: JSON.stringify({ first_run_banner: "0" }) });
    state.settings = data.settings;
    applySettingsToUI();
  });

  // Filtro de turno na Grade
  $("grid-shift-filter").querySelectorAll(".chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      state.gridShiftFilter = chip.dataset.shift;
      $("grid-shift-filter").querySelectorAll(".chip").forEach((c) => c.classList.toggle("active", c === chip));
      renderAttendantsGrid();
    });
  });

  // Modal Frentista
  $("btn-close-att-modal").addEventListener("click", closeAttendantModal);
  $("btn-cancel-att-modal").addEventListener("click", closeAttendantModal);
  $("btn-save-att-modal").addEventListener("click", () => saveAttendantModal(true));
  $("btn-add-att-drop").addEventListener("click", addAttendantDrop);
  $("att-new-drop-amount").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addAttendantDrop();
    }
  });
  $("att-new-drop-note").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addAttendantDrop();
    }
  });
  $("att-system-requested").addEventListener("input", updateAttendantModalLive);
  $("att-loose-cash").addEventListener("input", updateAttendantModalLive);
  $("btn-att-denom-to-sangria").addEventListener("click", () => moveAttDenomsToDrop("sangria"));
  $("btn-att-denom-to-malote").addEventListener("click", () => moveAttDenomsToDrop("malote"));
  $("btn-att-denom-clear").addEventListener("click", () => {
    state.editingDenoms = {};
    document.querySelectorAll("input[data-att-denom]").forEach((inp) => (inp.value = ""));
    updateAttendantModalLive();
  });
  $("btn-transfer-shortage").addEventListener("click", transferAttendantShortage);
  $("btn-quick-pix").addEventListener("click", () => openQuickOccurrenceForm("pix_cnpj"));
  $("btn-quick-premmia").addEventListener("click", () => openQuickOccurrenceForm("premmia"));
  $("btn-cancel-qocc").addEventListener("click", () => $("quick-occ-form").classList.add("hidden"));
  $("btn-save-qocc").addEventListener("click", saveQuickOccurrence);

  // Caixa Geral do Gerente
  ["mgr-system-requested", "mgr-change-fund", "mgr-extra-shortage", "mgr-notes"].forEach((id) => {
    $(id).addEventListener("input", () => {
      markManagerDirty();
      updateManagerLiveSummary();
    });
  });

  $("btn-add-manager-bag").addEventListener("click", () => {
    const label = $("new-bag-label").value.trim() || `Malote #${state.mgrBags.length + 1}`;
    const amount = parseMoney($("new-bag-amount").value);
    if (amount <= 0) {
      showToast("Informe o valor do malote/envelope", "error");
      return;
    }
    state.mgrBags.push({ label, amount });
    $("new-bag-label").value = "";
    $("new-bag-amount").value = "";
    markManagerDirty();
    renderManagerBagsList();
    updateManagerLiveSummary();
  });

  $("btn-clear-manager-denoms").addEventListener("click", () => {
    if (!confirm("Zerar todas as quantidades de cédulas e moedas deste turno?")) return;
    state.mgrDenoms = {};
    document.querySelectorAll("input[data-mgr-denom]").forEach((inp) => (inp.value = ""));
    markManagerDirty();
    updateManagerLiveSummary();
  });

  $("btn-save-manager").addEventListener("click", saveManagerClosing);
  $("btn-copy-summary").addEventListener("click", copyManagerSummary);
  $("btn-copy-summary-2").addEventListener("click", copyManagerSummary);

  document.querySelectorAll("[data-jump]").forEach((el) => {
    el.addEventListener("click", () => switchView(el.dataset.jump));
  });

  // Faltas a Cobrar
  $("sh-origin").addEventListener("change", (e) => {
    $("sh-attendant-wrap").classList.toggle("hidden", e.target.value === "gerente");
  });

  $("form-new-shortage").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("/api/shortages", {
        method: "POST",
        body: JSON.stringify({
          origin: $("sh-origin").value,
          attendant_id: $("sh-attendant").value,
          shortage_date: $("sh-date").value || state.today,
          amount: parseMoney($("sh-amount").value),
          reason_category: $("sh-category").value,
          reason: $("sh-reason").value.trim(),
        }),
      });
      $("sh-amount").value = "";
      $("sh-reason").value = "";
      showToast("Falta registrada! Já somada no Caixa Geral.", "success");
      loadShortages();
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  $("shortage-status-filter").querySelectorAll(".chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      state.shortageFilter.status = chip.dataset.status;
      $("shortage-status-filter").querySelectorAll(".chip").forEach((c) => c.classList.toggle("active", c === chip));
      loadShortages();
    });
  });
  $("shortage-attendant-filter").addEventListener("change", (e) => {
    state.shortageFilter.attendant_id = e.target.value;
    loadShortages();
  });

  // Despesas
  $("form-new-expense").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("/api/expenses", {
        method: "POST",
        body: JSON.stringify({
          description: $("exp-desc").value.trim(),
          amount: parseMoney($("exp-amount").value),
          expense_date: $("exp-date").value || state.today,
          invoice_number: $("exp-nf").value.trim(),
          authorized_by: $("exp-authorized-by").value.trim(),
          category: $("exp-category").value,
          status: $("exp-status").value,
          notes: $("exp-notes").value.trim(),
        }),
      });
      $("exp-desc").value = "";
      $("exp-amount").value = "";
      $("exp-nf").value = "";
      $("exp-authorized-by").value = "";
      $("exp-notes").value = "";
      showToast("Despesa lançada! Contabilizando no Caixa Geral até a baixa do financeiro.", "success");
      loadExpenses();
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  $("expense-status-filter").querySelectorAll(".chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      state.expenseFilter.status = chip.dataset.status;
      $("expense-status-filter").querySelectorAll(".chip").forEach((c) => c.classList.toggle("active", c === chip));
      loadExpenses();
    });
  });

  // Pix & Premmia
  $("btn-save-whatsapp-marker").addEventListener("click", async () => {
    try {
      const data = await api("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ whatsapp_pix_marker: $("whatsapp-marker-input").value.trim() }),
      });
      state.settings = data.settings;
      applySettingsToUI();
      showToast("Marcador do WhatsApp salvo!", "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  $("occ-kind").addEventListener("change", (e) => {
    const kind = e.target.value;
    populateOccStatusSelect("occ-status", kind);
    $("occ-ref-label").textContent =
      kind === "pix_cnpj" ? "Ref. WhatsApp (horário / remetente)" : "Ref. Portal do Frentista / Foto";
  });

  $("form-new-occurrence").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("/api/occurrences", {
        method: "POST",
        body: JSON.stringify({
          kind: $("occ-kind").value,
          attendant_id: $("occ-attendant").value || null,
          occurrence_date: $("occ-date").value || state.today,
          amount: parseMoney($("occ-amount").value),
          status: $("occ-status").value,
          whatsapp_ref: $("occ-ref").value.trim(),
          notes: $("occ-notes").value.trim(),
        }),
      });
      $("occ-amount").value = "";
      $("occ-ref").value = "";
      $("occ-notes").value = "";
      showToast("Ocorrência registrada!", "success");
      loadOccurrences();
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  $("occ-kind-filter").querySelectorAll(".chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      state.occFilter.kind = chip.dataset.kind;
      $("occ-kind-filter").querySelectorAll(".chip").forEach((c) => c.classList.toggle("active", c === chip));
      loadOccurrences();
    });
  });
  $("occ-status-filter").querySelectorAll(".chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      state.occFilter.status = chip.dataset.status;
      $("occ-status-filter").querySelectorAll(".chip").forEach((c) => c.classList.toggle("active", c === chip));
      loadOccurrences();
    });
  });

  // Histórico & Equipe
  $("history-subtabs").querySelectorAll(".subtab").forEach((tab) => {
    tab.addEventListener("click", () => {
      const sub = tab.dataset.subtab;
      $("history-subtabs").querySelectorAll(".subtab").forEach((t) => t.classList.toggle("active", t === tab));
      document.querySelectorAll(".subtab-panel").forEach((p) => p.classList.toggle("active", p.id === `subtab-${sub}`));
      loadHistoryCurrentSubtab();
    });
  });

  $("extract-attendant-select").addEventListener("change", loadAttendantExtract);
  $("btn-print-extract").addEventListener("click", printAttendantExtract);

  $("form-settings").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const data = await api("/api/settings", {
        method: "PUT",
        body: JSON.stringify({
          station_name: $("set-station-name").value.trim() || "Caixa do Posto",
          default_change_fund: String(parseMoney($("set-change-fund").value) || 250),
        }),
      });
      state.settings = data.settings;
      applySettingsToUI();
      showToast("Configurações salvas!", "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  $("form-new-attendant").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const data = await api("/api/attendants", {
        method: "POST",
        body: JSON.stringify({
          name: $("att-new-name").value.trim(),
          shift: $("att-new-shift").value,
          status: $("att-new-status").value,
        }),
      });
      state.attendants = data.attendants;
      $("att-new-name").value = "";
      populateAttendantSelects();
      renderTeamTable();
      showToast("Frentista adicionado!", "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // Folha A4
  $("btn-open-a4-sidebar").addEventListener("click", openA4Preview);
  $("btn-open-a4-grid").addEventListener("click", openA4Preview);

  // Atualização automática: se já há nova versão (botão verde), aplica direto; senão verifica
  $("btn-check-update").addEventListener("click", () => {
    if (state.updateInfo && state.updateInfo.ok && state.updateInfo.update_available) {
      applyUpdateNow();
    } else {
      checkUpdates(false);
    }
  });
  $("btn-apply-update").addEventListener("click", applyUpdateNow);
  $("btn-dismiss-update").addEventListener("click", () => $("update-banner").classList.add("hidden"));

  // Encerrar servidor oculto (salva alterações pendentes antes de encerrar)
  $("btn-shutdown-app").addEventListener("click", async () => {
    if (!confirm("Encerrar o Caixa do Posto agora?")) return;
    await flushManagerAutosave();
    try {
      await api("/api/shutdown", { method: "POST" });
    } catch {
      // Servidor já encerrando
    }
    showToast("Programa encerrado. Você já pode fechar esta janela.", "default");
    setTimeout(() => window.close(), 350);
  });
  $("btn-close-a4").addEventListener("click", () => $("modal-a4").classList.add("hidden"));
  $("a4-layout-select").addEventListener("change", () => {
    $("a4-preview-container").innerHTML = buildA4SheetHtml();
  });
  $("a4-include-summary").addEventListener("change", () => {
    $("a4-preview-container").innerHTML = buildA4SheetHtml();
  });
  $("btn-print-a4-now").addEventListener("click", printA4Now);

  // Atalhos de teclado globais
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!$("modal-attendant").classList.contains("hidden")) closeAttendantModal();
      if (!$("modal-a4").classList.contains("hidden")) $("modal-a4").classList.add("hidden");
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      if (!$("modal-attendant").classList.contains("hidden")) {
        e.preventDefault();
        saveAttendantModal(true);
      } else if (state.view === "manager") {
        e.preventDefault();
        saveManagerClosing();
      }
    }
  });
}

document.addEventListener("DOMContentLoaded", () => {
  bindEvents();
  bootstrap();
});
