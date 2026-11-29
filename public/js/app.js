/* ============================================================
   RUNE — Dota 2 meta intelligence
   Vanilla SPA. No build step, no framework.
   ============================================================ */

(() => {
  "use strict";

  const CDN = "https://cdn.cloudflare.steamstatic.com";
  const PLACEHOLDER =
    "data:image/svg+xml;charset=UTF-8," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160">' +
        '<rect width="160" height="160" fill="#0d121b"/>' +
        '<path d="M80 34 124 59v42L80 126 36 101V59L80 34Z" fill="none" stroke="#465a78" stroke-width="2.5"/>' +
        '<path d="M80 62v36M62 80h36" stroke="#6d86ab" stroke-width="2.5" stroke-linecap="round"/>' +
        '<circle cx="80" cy="80" r="4" fill="#f2b84b" opacity=".8"/>' +
      "</svg>"
    );

  const TALENT_ICON =
    "data:image/svg+xml;charset=UTF-8," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">' +
        '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
        '<stop stop-color="#3b2a10"/><stop offset="1" stop-color="#12100b"/>' +
        "</linearGradient></defs>" +
        '<rect width="64" height="64" fill="url(#g)"/>' +
        '<path d="M32 11l5.6 15.4L53 32l-15.4 5.6L32 53l-5.6-15.4L11 32l15.4-5.6L32 11Z" fill="#f2b84b"/>' +
        '<circle cx="32" cy="32" r="4.5" fill="#1a1206"/>' +
      "</svg>"
    );

  const ROLE_LABELS = {
    Carry: "Керри",
    Support: "Поддержка",
    Nuker: "Нюкер",
    Disabler: "Дизейблер",
    Jungler: "Лесник",
    Durable: "Танк",
    Escape: "Побег",
    Pusher: "Пушер",
    Initiator: "Инициатор",
  };

  const ATTR_LABELS = {
    str: "Сила",
    agi: "Ловкость",
    int: "Интеллект",
    all: "Универсал",
  };

  const TIER_LABELS = {
    S: "Мета",
    A: "Сильные",
    B: "Стабильные",
    C: "Ситуативные",
  };

  const TIER_ORDER = ["S", "A", "B", "C"];
  const FILTER_ROLES = [
    "Carry",
    "Support",
    "Nuker",
    "Initiator",
    "Durable",
    "Escape",
    "Disabler",
    "Pusher",
    "Jungler",
  ];
  const HERO_TABS = [
    ["overview", "Обзор"],
    ["build", "Сборка"],
    ["matchups", "Матчапы"],
    ["abilities", "Способности"],
  ];

  const state = {
    heroes: [],
    totals: {},
    generatedAt: null,
    tierCounts: {},
    filters: { search: "", role: "all", attr: "any", sort: "meta" },
    route: "meta",
    heroId: null,
    heroDetail: null,
    heroTab: "overview",
    metaLoaded: false,
    retry: null,
    skillRequest: null,
    skillToken: 0,
  };

  const app = document.getElementById("app");
  const searchInput = document.getElementById("global-search");
  const statusPill = document.getElementById("data-status");
  const footerUpdated = document.getElementById("footer-updated");
  const tooltip = document.getElementById("tooltip");
  const toast = document.getElementById("toast");

  /* ------------------------------------------------------------
     Helpers
     ------------------------------------------------------------ */

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => {
      const map = {
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      };
      return map[character];
    });
  }

  function pct(value, digits = 1) {
    const number = Number(value);
    return Number.isFinite(number) ? `${number.toFixed(digits)}%` : "—";
  }

  function fixed(value, digits = 0) {
    const number = Number(value);
    return Number.isFinite(number) ? number.toFixed(digits) : "—";
  }

  function num(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return "—";
    return new Intl.NumberFormat("ru-RU").format(Math.round(number));
  }

  function attrLabel(attr) {
    return ATTR_LABELS[attr] || attr || "—";
  }

  function attackTypeLabel(type) {
    if (type === "Melee") return "Ближний бой";
    if (type === "Ranged") return "Дальний бой";
    return type || "—";
  }

  function roleLabel(role) {
    return ROLE_LABELS[role] || role;
  }

  function tierLabel(tier) {
    return TIER_LABELS[tier] || tier;
  }

  function wrColor(winrate) {
    const value = Number(winrate) || 0;
    if (value >= 53) return "#4ade80";
    if (value >= 51) return "#a3e635";
    if (value >= 49) return "#f2b84b";
    return "#ff6b6b";
  }

  function imgUrl(path) {
    if (!path) return PLACEHOLDER;
    if (/^(https?:\/\/|\/)/i.test(path)) return path;
    return CDN + path;
  }

  function heroArt(hero) {
    return imgUrl(hero && hero.img);
  }

  function heroIcon(hero) {
    return imgUrl((hero && (hero.icon || hero.img)) || "");
  }

  function timeAgo(iso) {
    if (!iso) return "—";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "—";
    const diff = Date.now() - date.getTime();
    if (diff < 0) return "только что";
    if (diff < 60 * 1000) return "только что";
    if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} мин назад`;
    if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / 3600000)} ч назад`;
    return new Intl.DateTimeFormat("ru-RU", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  }

  function trendHtml(value) {
    const number = Number(value) || 0;
    if (Math.abs(number) < 0.2) {
      return '<span class="trend trend--flat">—</span>';
    }
    const direction = number > 0 ? "up" : "down";
    return `<span class="trend trend--${direction}">${number > 0 ? "▲" : "▼"} ${Math.abs(number).toFixed(1)}</span>`;
  }

  function tierBadge(tier) {
    return `<span class="tier-badge tier-badge--${String(tier).toLowerCase()}">${esc(tier)}</span>`;
  }

  function roleTags(roles) {
    return (roles || [])
      .map((role) => `<span class="role-tag">${esc(roleLabel(role))}</span>`)
      .join("");
  }

  function statCard(label, value, sub = "") {
    return `<div class="stat-card">
      <span class="stat-card__label">${esc(label)}</span>
      <span class="stat-card__value">${esc(value)}</span>
      ${sub ? `<span class="stat-card__sub">${esc(sub)}</span>` : ""}
    </div>`;
  }

  function itemCard(item) {
    const description = item.desc ? item.desc.slice(0, 280) : "";
    const tip = `${item.name}${item.cost ? ` · ${item.cost}g` : ""}${description ? `\n${description}` : ""}`;
    return `<div class="item-card" data-tooltip="${esc(tip)}">
      <span class="item-card__icon"><img src="${esc(imgUrl(item.img))}" alt="${esc(item.name)}" loading="lazy" decoding="async"></span>
      <span class="item-card__name">${esc(item.name)}</span>
      ${item.cost ? `<span class="item-card__cost">${num(item.cost)}</span>` : ""}
      <span class="item-card__bar"><i style="width:${Math.max(4, Number(item.share) || 0)}%"></i></span>
    </div>`;
  }

  function abilityCard(ability) {
    const meta = [];
    if (ability.mc) meta.push(`Мана: ${ability.mc}`);
    if (ability.cd) meta.push(`КД: ${ability.cd}`);
    if (ability.dmg_type) meta.push(ability.dmg_type);
    if (ability.behavior) meta.push(ability.behavior);
    return `<article class="ability-card">
      <span class="ability-card__icon"><img src="${esc(imgUrl(ability.img))}" alt="" loading="lazy" decoding="async"></span>
      <div class="ability-card__body">
        <h3 class="ability-card__name">${esc(ability.name)}</h3>
        <p class="ability-card__desc">${esc(ability.desc || "Описание недоступно.")}</p>
        ${
          meta.length
            ? `<div class="ability-card__meta">${meta
                .map((item) => `<span class="meta-tag">${esc(item)}</span>`)
                .join("")}</div>`
            : ""
        }
      </div>
    </article>`;
  }

  function matchupRow(row) {
    const color = Number(row.winrate) >= 50 ? "#4ade80" : "#ff7b7b";
    const width = Math.min(100, Math.max(5, Math.abs(Number(row.advantage) || 0) * 2 + 8));
    const tip = `${row.name}: ${pct(row.winrate)} побед в ${num(row.games)} матчах`;
    return `<div class="matchup-row" data-tooltip="${esc(tip)}">
      <img class="matchup-row__icon" src="${esc(imgUrl(row.img))}" alt="" loading="lazy" decoding="async">
      <div class="matchup-row__main">
        <span class="matchup-row__name">${esc(row.name)}</span>
        <span class="matchup-row__games">${num(row.games)} игр</span>
      </div>
      <div class="matchup-row__stats">
        <span class="matchup-row__wr" style="color:${color}">${pct(row.winrate)}</span>
        <span class="matchup-row__bar"><i style="width:${width}%;background:${color}"></i></span>
      </div>
    </div>`;
  }

  function matchupList(kind, title, rows) {
    return `<section class="matchup-list">
      <div class="matchup-list__head">
        <h3 class="matchup-list__title matchup-list__title--${kind}">${esc(title)}</h3>
        <span class="panel-sub">${rows.length}</span>
      </div>
      ${rows.length ? rows.map(matchupRow).join("") : '<p class="panel-sub">Нет данных.</p>'}
    </section>`;
  }

  function heroCard(hero) {
    const winrate = Number(hero.winrate) || 0;
    return `<a class="hero-card" href="#/hero/${hero.id}" aria-label="${esc(hero.localized_name)} — открыть сборку">
      <span class="hero-card__art"><img src="${esc(heroArt(hero))}" alt="" loading="lazy" decoding="async"></span>
      <span class="hero-card__shade"></span>
      <span class="hero-card__top">
        ${tierBadge(hero.tier)}
        <span class="hero-card__rank">#${hero.rank}</span>
      </span>
      <span class="hero-card__body">
        <span class="hero-card__name">${esc(hero.localized_name)}</span>
        <span class="hero-card__roles">${esc((hero.roles || []).slice(0, 2).map(roleLabel).join(" · "))}</span>
        <span class="hero-card__bottom">
          <span class="hero-card__stat"><span>Винрейт</span><strong style="color:${wrColor(winrate)}">${pct(winrate)}</strong></span>
          <span class="hero-card__stat"><span>Пикрейт</span><strong>${pct(hero.pickrate)}</strong></span>
          <span class="wr-ring" style="--wr:${winrate};--ring-color:${wrColor(winrate)}"><span>${winrate.toFixed(1)}</span></span>
        </span>
      </span>
    </a>`;
  }

  function spotlightCard(hero) {
    return `<a class="spotlight" href="#/hero/${hero.id}">
      <span class="spotlight__art"><img src="${esc(heroArt(hero))}" alt="" loading="lazy" decoding="async"></span>
      <span class="spotlight__shade"></span>
      <span class="spotlight__content">
        <span class="spotlight__rank">#${hero.rank} В МЕТЕ · ${esc(tierLabel(hero.tier).toUpperCase())}</span>
        <h3 class="spotlight__name">${esc(hero.localized_name)}</h3>
        <p class="spotlight__roles">${esc((hero.roles || []).map(roleLabel).join(" · "))}</p>
        <span class="spotlight__stats">
          <span class="spotlight__stat"><span>Винрейт</span><strong style="color:${wrColor(hero.winrate)}">${pct(hero.winrate)}</strong></span>
          <span class="spotlight__stat"><span>Пикрейт</span><strong>${pct(hero.pickrate)}</strong></span>
          <span class="spotlight__stat"><span>Meta score</span><strong>${fixed(hero.meta_score)}</strong></span>
        </span>
      </span>
    </a>`;
  }

  function tierColumn(tier, heroes) {
    const list = heroes
      .filter((hero) => hero.tier === tier)
      .sort((left, right) => left.rank - right.rank)
      .slice(0, 8);
    const total = state.tierCounts[tier] || list.length;
    return `<div class="tier-column">
      <div class="tier-column__head">
        ${tierBadge(tier)}
        <span class="tier-column__title">${esc(tierLabel(tier))}</span>
        <span class="tier-column__count">${total}</span>
      </div>
      ${list
        .map(
          (hero) => `<a class="tier-row" href="#/hero/${hero.id}">
            <img class="tier-row__icon" src="${esc(heroIcon(hero))}" alt="" loading="lazy" decoding="async">
            <span class="tier-row__name">${esc(hero.localized_name)}<small>${esc((hero.roles || [])[0] ? roleLabel(hero.roles[0]) : "")}</small></span>
            <span class="tier-row__wr" style="color:${wrColor(hero.winrate)}">${pct(hero.winrate)}</span>
            <span class="tier-row__pr">${pct(hero.pickrate)}</span>
          </a>`
        )
        .join("")}
    </div>`;
  }

  /* ------------------------------------------------------------
     API
     ------------------------------------------------------------ */

  async function getJSON(path) {
    const response = await fetch(path, { headers: { Accept: "application/json" } });
    if (!response.ok) {
      let message = `HTTP ${response.status}`;
      try {
        const body = await response.json();
        if (body && body.error) message = body.error;
      } catch (error) {
        /* ignore */
      }
      throw new Error(message);
    }
    return response.json();
  }

  async function ensureMeta() {
    if (state.metaLoaded) return;
    const data = await getJSON("/api/meta");
    state.heroes = data.heroes || [];
    state.totals = data.totals || {};
    state.generatedAt = data.generated_at;
    state.tierCounts = data.tier_counts || {};
    state.metaLoaded = true;
    setStatus(`Обновлено ${timeAgo(state.generatedAt)}`);
    footerUpdated.textContent = `Данные: OpenDota · обновлено ${timeAgo(state.generatedAt)}`;
  }

  async function ensureSkill() {
    const detail = state.heroDetail;
    if (!detail || !detail.hero || detail.skill) return;
    const heroId = detail.hero.id;
    if (state.skillRequest && state.skillRequest.heroId === heroId) {
      return state.skillRequest.promise;
    }
    const token = (state.skillToken || 0) + 1;
    state.skillToken = token;
    const promise = getJSON(`/api/hero/${heroId}/skill`)
      .then((skill) => {
        if (state.skillToken !== token) return;
        if (!state.heroDetail || state.heroDetail.hero.id !== heroId) return;
        state.heroDetail.skill = skill;
      })
      .catch(() => {
        if (state.skillToken !== token) return;
        if (!state.heroDetail || state.heroDetail.hero.id !== heroId) return;
        state.heroDetail.skill = { levels: [], priority: [], games: 0, available: false };
      })
      .finally(() => {
        if (state.skillToken !== token) return;
        state.skillRequest = null;
        if (
          state.route === "hero" &&
          state.heroId === heroId &&
          state.heroDetail &&
          state.heroDetail.hero.id === heroId &&
          state.heroTab === "build"
        ) {
          const scrollY = window.scrollY;
          renderHeroDetailView();
          window.scrollTo(0, scrollY);
        }
      });
    state.skillRequest = { heroId, promise };
    return promise;
  }

  /* ------------------------------------------------------------
     Status / states
     ------------------------------------------------------------ */

  function setStatus(text, kind = "ok") {
    if (!statusPill) return;
    statusPill.classList.toggle("is-stale", kind === "stale");
    statusPill.classList.toggle("is-error", kind === "error");
    const label = statusPill.querySelector(".status-text");
    if (label) label.textContent = text;
  }

  function renderLoader() {
    app.innerHTML = `<div class="page-loader"><div class="rune-loader" aria-hidden="true"></div><p>Собираем мету…</p></div>`;
  }

  function renderError(error, retry) {
    state.retry = retry;
    setStatus("Ошибка", "error");
    app.innerHTML = `<div class="error-panel">
      <span class="error-panel__code">ERROR</span>
      <h2>Не удалось загрузить данные</h2>
      <p>${esc(error && error.message ? error.message : "Проверьте соединение с интернетом и попробуйте ещё раз.")}</p>
      <button class="button" type="button" data-retry>Повторить</button>
    </div>`;
  }

  function showToast(message, isError = false) {
    if (!toast) return;
    toast.textContent = message;
    toast.classList.toggle("is-error", isError);
    toast.classList.add("is-visible");
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => toast.classList.remove("is-visible"), 3600);
  }

  /* ------------------------------------------------------------
     Meta page
     ------------------------------------------------------------ */

  function renderMetaPage() {
    const top = state.heroes.slice(0, 3);
    const top12 = state.heroes.slice(0, 12);
    const matches = Math.round((Number(state.totals.pub_picks) || 0) / 10);

    app.innerHTML = `
      <section class="page-head">
        <div>
          <p class="eyebrow">Dota 2 · meta intelligence</p>
          <h1 class="page-title">Мета, которая<br><span>имеет значение.</span></h1>
          <p class="lede">Винрейты, пикрейты, сборки и матчапы на основе реальных публичных матчей. Без воды — только цифры, по которым можно выбирать героя.</p>
        </div>
        <div class="kpi-row">
          <div class="kpi"><span class="kpi__label">Героев</span><span class="kpi__value">${state.heroes.length}</span></div>
          <div class="kpi"><span class="kpi__label">Матчей в выборке</span><span class="kpi__value">${num(matches)}</span></div>
          <div class="kpi"><span class="kpi__label">Обновлено</span><span class="kpi__value" style="font-size:13px">${esc(timeAgo(state.generatedAt))}</span></div>
        </div>
      </section>

      <section class="section">
        <div class="section-head">
          <div><h2 class="section-title">Герои меты</h2><p class="section-sub">Топ-3 по совокупности винрейта и пикрейта</p></div>
          <a class="text-link" href="#/heroes">Все герои →</a>
        </div>
        <div class="spotlight-grid">${top.map(spotlightCard).join("")}</div>
      </section>

      <section class="section">
        <div class="section-head">
          <div><h2 class="section-title">Tier list</h2><p class="section-sub">S — мета, A — сильные, B — стабильные, C — ситуативные</p></div>
          <span class="section-sub">${state.heroes.length} героев</span>
        </div>
        <div class="tier-columns">${TIER_ORDER.map((tier) => tierColumn(tier, state.heroes)).join("")}</div>
      </section>

      <section class="section">
        <div class="section-head">
          <div><h2 class="section-title">Топ-12 по мете</h2><p class="section-sub">Нажмите на героя, чтобы открыть сборки и матчапы</p></div>
          <a class="text-link" href="#/heroes">Открыть всех →</a>
        </div>
        <div class="hero-grid">${top12.map(heroCard).join("")}</div>
      </section>
    `;
    updateNav();
    updateSearchFromState();
  }

  /* ------------------------------------------------------------
     Heroes page
     ------------------------------------------------------------ */

  function roleChips() {
    const chips = [
      `<button class="chip ${state.filters.role === "all" ? "is-active" : ""}" type="button" data-role="all">Все</button>`,
    ];
    for (const role of FILTER_ROLES) {
      chips.push(
        `<button class="chip ${state.filters.role === role ? "is-active" : ""}" type="button" data-role="${role}">${esc(roleLabel(role))}</button>`
      );
    }
    return chips.join("");
  }

  function attrChips() {
    const options = [
      ["any", "Все"],
      ["str", "Сила"],
      ["agi", "Ловкость"],
      ["int", "Интеллект"],
      ["all", "Универсал"],
    ];
    return options
      .map(
        ([value, label]) =>
          `<button class="chip ${state.filters.attr === value ? "is-active" : ""}" type="button" data-attr="${value}">${esc(label)}</button>`
      )
      .join("");
  }

  function renderHeroesPage() {
    app.innerHTML = `
      <section class="page-head page-head--compact">
        <div>
          <p class="eyebrow">Все герои</p>
          <h1 class="page-title page-title--compact">Выбери своего<br><span>героя.</span></h1>
          <p class="lede">Фильтруй по роли и атрибуту, сортируй по винрейту или пикрейту. Данные подтягиваются из OpenDota и кэшируются.</p>
        </div>
        <div class="kpi-row">
          <div class="kpi"><span class="kpi__label">В выборке</span><span class="kpi__value">${state.heroes.length}</span></div>
          <div class="kpi"><span class="kpi__label">Обновлено</span><span class="kpi__value" style="font-size:13px">${esc(timeAgo(state.generatedAt))}</span></div>
        </div>
      </section>

      <div class="toolbar">
        <div class="toolbar__group">
          <span class="toolbar__label">Роль</span>
          ${roleChips()}
        </div>
        <div class="toolbar__group">
          <span class="toolbar__label">Атрибут</span>
          ${attrChips()}
        </div>
        <div class="toolbar__spacer"></div>
        <label class="select">
          <span>Сортировка</span>
          <select id="sort-select">
            <option value="meta" ${state.filters.sort === "meta" ? "selected" : ""}>По мете</option>
            <option value="winrate" ${state.filters.sort === "winrate" ? "selected" : ""}>По винрейту</option>
            <option value="pickrate" ${state.filters.sort === "pickrate" ? "selected" : ""}>По пикрейту</option>
            <option value="trend" ${state.filters.sort === "trend" ? "selected" : ""}>По росту винрейта</option>
            <option value="name" ${state.filters.sort === "name" ? "selected" : ""}>По имени</option>
          </select>
        </label>
      </div>

      <div class="section-head" style="margin-top:20px">
        <div><h2 class="section-title">Результаты</h2><p class="section-sub" id="results-count"></p></div>
      </div>
      <div id="hero-grid" class="hero-grid"></div>
    `;
    updateNav();
    updateSearchFromState();
    updateHeroesView();
  }

  function filteredHeroes() {
    const query = state.filters.search.trim().toLowerCase();
    let list = state.heroes.filter((hero) => {
      if (state.filters.role !== "all" && !(hero.roles || []).includes(state.filters.role)) {
        return false;
      }
      if (state.filters.attr !== "any" && hero.primary_attr !== state.filters.attr) {
        return false;
      }
      if (query) {
        const haystack = [
          hero.localized_name,
          hero.name,
          ...(hero.aliases || []),
          ...(hero.roles || []),
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });

    const sort = state.filters.sort;
    if (sort === "winrate") {
      list = list.slice().sort((left, right) => Number(right.winrate) - Number(left.winrate));
    } else if (sort === "pickrate") {
      list = list.slice().sort((left, right) => Number(right.pickrate) - Number(left.pickrate));
    } else if (sort === "trend") {
      list = list.slice().sort((left, right) => Number(right.trend) - Number(left.trend));
    } else if (sort === "name") {
      list = list.slice().sort((left, right) =>
        String(left.localized_name).localeCompare(String(right.localized_name), "en")
      );
    } else {
      list = list.slice().sort((left, right) => left.rank - right.rank);
    }
    return list;
  }

  function updateHeroesView() {
    const grid = document.getElementById("hero-grid");
    if (!grid) return;
    const list = filteredHeroes();
    grid.innerHTML = list.length
      ? list.map(heroCard).join("")
      : `<div class="empty-state" style="grid-column:1/-1">
          <h3>Ничего не найдено</h3>
          <p>Попробуйте изменить фильтры или поисковый запрос.</p>
        </div>`;
    const count = document.getElementById("results-count");
    if (count) count.textContent = `${list.length} из ${state.heroes.length} героев`;
    document.querySelectorAll("[data-role]").forEach((button) => {
      button.classList.toggle("is-active", button.dataset.role === state.filters.role);
    });
    document.querySelectorAll("[data-attr]").forEach((button) => {
      button.classList.toggle("is-active", button.dataset.attr === state.filters.attr);
    });
    const select = document.getElementById("sort-select");
    if (select) select.value = state.filters.sort;
  }

  /* ------------------------------------------------------------
     Hero page
     ------------------------------------------------------------ */

  async function renderHeroPage() {
    if (!state.heroId) {
      location.hash = "#/heroes";
      return;
    }
    updateNav();
    if (state.heroDetail && state.heroDetail.hero && state.heroDetail.hero.id === state.heroId) {
      state.skillRequest = null;
      renderHeroDetailView();
      ensureSkill();
      return;
    }
    app.innerHTML = `<div class="breadcrumbs"><a href="#/heroes">Герои</a><span>/</span><span>Загрузка…</span></div>
      <div class="skeleton" style="height:280px;border-radius:24px"></div>
      <div class="skeleton" style="height:48px;margin-top:22px;border-radius:12px"></div>
      <div class="skeleton" style="height:240px;margin-top:14px;border-radius:16px"></div>`;
    try {
      const data = await getJSON(`/api/hero/${state.heroId}`);
      state.heroDetail = data;
      state.heroTab = "overview";
      state.skillRequest = null;
      renderHeroDetailView();
      ensureSkill();
      updateSearchFromState();
    } catch (error) {
      renderError(error, () => {
        state.heroDetail = null;
        renderHeroPage();
      });
    }
  }

  function renderHeroDetailView() {
    const detail = state.heroDetail;
    if (!detail || !detail.hero) return;
    const hero = detail.hero;
    const image = heroArt(hero);
    const tabs = HERO_TABS.map(
      ([key, label]) => `<button class="tab ${state.heroTab === key ? "is-active" : ""}" type="button" role="tab" aria-selected="${state.heroTab === key}" data-tab="${key}">${label}</button>`
    ).join("");

    app.innerHTML = `
      <div class="breadcrumbs"><a href="#/heroes">Герои</a><span>/</span><span>${esc(hero.localized_name)}</span></div>
      <section class="hero-banner" style="--hero-image:url('${esc(image)}')">
        <div class="hero-banner__bg"></div>
        <div class="hero-banner__shade"></div>
        <div class="hero-banner__content">
          <img class="hero-banner__portrait" src="${esc(image)}" alt="${esc(hero.localized_name)}" decoding="async">
          <div class="hero-banner__main">
            <div class="hero-banner__eyebrow">${tierBadge(hero.tier)}<span>${esc(attrLabel(hero.primary_attr))} · ${esc(attackTypeLabel(hero.attack_type))}</span></div>
            <h1 class="hero-banner__title">${esc(hero.localized_name)}</h1>
            <div class="hero-banner__roles">${roleTags(hero.roles)}</div>
            <div class="hero-banner__kpis">
              <div class="kpi"><span class="kpi__label">Винрейт</span><span class="kpi__value" style="color:${wrColor(hero.winrate)}">${pct(hero.winrate)} ${trendHtml(hero.trend)}</span></div>
              <div class="kpi"><span class="kpi__label">Пикрейт</span><span class="kpi__value">${pct(hero.pickrate)}</span></div>
              <div class="kpi"><span class="kpi__label">Meta score</span><span class="kpi__value">${fixed(hero.meta_score)}<small>/100</small></span></div>
              <div class="kpi"><span class="kpi__label">Ранг</span><span class="kpi__value">#${hero.rank}</span></div>
            </div>
          </div>
        </div>
      </section>
      <div class="tabs" role="tablist">${tabs}</div>
      <div id="hero-tab-content">${renderHeroTab()}</div>
    `;
    updateNav();
    if (state.heroTab === "build") ensureSkill();
  }

  function renderHeroTab() {
    if (!state.heroDetail) return "";
    switch (state.heroTab) {
      case "build":
        return renderBuildTab();
      case "matchups":
        return renderMatchupsTab();
      case "abilities":
        return renderAbilitiesTab();
      default:
        return renderOverviewTab();
    }
  }

  function renderOverviewTab() {
    const detail = state.heroDetail;
    const hero = detail.hero;
    const build = detail.build || {};
    const matchups = detail.matchups || { good: [], bad: [] };
    const strength = Number(hero.base_str) || 0;
    const agility = Number(hero.base_agi) || 0;
    const intelligence = Number(hero.base_int) || 0;
    const health = (Number(hero.base_health) || 0) + strength * 22;
    const mana = (Number(hero.base_mana) || 0) + intelligence * 12;
    const armor = (Number(hero.base_armor) || 0) + agility / 6;
    const isUniversal = hero.primary_attr === "all";
    const primaryValue =
      hero.primary_attr === "str"
        ? strength
        : hero.primary_attr === "agi"
          ? agility
          : hero.primary_attr === "int"
            ? intelligence
            : isUniversal
              ? 0.7 * (strength + agility + intelligence)
              : null;
    const damageMin = Number(hero.base_attack_min) + (primaryValue || 0);
    const damageMax = Number(hero.base_attack_max) + (primaryValue || 0);
    const bat = Number(hero.attack_rate) > 0
      ? Number(hero.attack_rate)
      : Number(hero.base_attack_time) > 10
        ? Number(hero.base_attack_time) / 100
        : Number(hero.base_attack_time);

    const stats = [
      ["HP на 1 ур.", Math.round(health), `база ${hero.base_health}`],
      ["Мана на 1 ур.", Math.round(mana), `база ${hero.base_mana}`],
      ["Броня", fixed(armor, 1), `база ${fixed(hero.base_armor, 1)} · MR ${fixed(hero.base_mr)}%`],
      ["Урон", `${Math.round(damageMin)}–${Math.round(damageMax)}`, isUniversal ? "база + 0.7 × атрибуты" : primaryValue === null ? "база" : `база + ${attrLabel(hero.primary_attr)}`],
      ["Скорость атаки", `${fixed(bat, 2)} с`, "BAT"],
      ["Скорость", hero.move_speed, "ед./с"],
      ["Дальность", hero.attack_range, "ед."],
      ["Сила", hero.base_str, `+${fixed(hero.str_gain, 1)} за ур.`],
      ["Ловкость", hero.base_agi, `+${fixed(hero.agi_gain, 1)} за ур.`],
      ["Интеллект", hero.base_int, `+${fixed(hero.int_gain, 1)} за ур.`],
      ["Обзор", `${hero.day_vision} / ${hero.night_vision}`, "день / ночь"],
    ];
    const core = (build.core || []).slice(0, 5);

    return `
      <div class="two-col">
        <section class="panel">
          <div class="panel-head">
            <div><h3 class="panel-title">Базовые характеристики</h3><p class="panel-sub">Значения на 1 уровне</p></div>
          </div>
          <div class="stat-grid">${stats.map(([label, value, sub]) => statCard(label, value, sub)).join("")}</div>
        </section>

        <section class="panel">
          <div class="panel-head">
            <div><h3 class="panel-title">Ключевые предметы</h3><p class="panel-sub">По популярности в текущем патче</p></div>
            <button class="link-button" type="button" data-tab="build">Вся сборка →</button>
          </div>
          <div class="item-row">${core.length ? core.map(itemCard).join("") : '<p class="panel-sub">Нет данных по предметам.</p>'}</div>
          <div class="panel-head" style="margin-top:20px">
            <div><h3 class="panel-title">Роли</h3><p class="panel-sub">${esc(attrLabel(hero.primary_attr))} · ${esc(attackTypeLabel(hero.attack_type))}</p></div>
          </div>
          <div class="hero-banner__roles">${roleTags(hero.roles)}</div>
        </section>
      </div>

      <section class="section">
        <div class="section-head">
          <div><h2 class="section-title">Матчапы</h2><p class="section-sub">Кого герой бьёт и от кого страдает</p></div>
          <button class="link-button" type="button" data-tab="matchups">Все матчапы →</button>
        </div>
        <div class="matchup-grid">
          ${matchupList("good", "Хорош против", (matchups.good || []).slice(0, 4))}
          ${matchupList("bad", "Слаб против", (matchups.bad || []).slice(0, 4))}
        </div>
      </section>
    `;
  }

  function renderBuildTab() {
    const detail = state.heroDetail;
    const build = detail.build || {};
    const skill = detail.skill;
    const skillPending = skill === null || skill === undefined;
    const skillData = skill || { levels: [], priority: [], games: 0, available: false };
    const talents = detail.talents || [];
    const groups = [
      ["start", "Стартовые предметы", "Что берут на старте"],
      ["early", "Ранняя игра", "Первые покупки"],
      ["core", "Кор-предметы", "Основная сила героя"],
      ["late", "Лейт-гейм", "Финальные слоты"],
      ["situational", "Ситуативные", "По ситуации"],
    ];
    const groupHtml = groups
      .map(([key, title, hint]) => {
        const items = build[key] || [];
        if (!items.length) return "";
        return `<section class="build-group ${key === "core" ? "build-group--wide" : ""}">
          <div class="build-group__head"><h3 class="build-group__title">${title}</h3><span class="build-group__hint">${hint}</span></div>
          <div class="item-row">${items.map(itemCard).join("")}</div>
        </section>`;
      })
      .join("");

    const skillHtml = skillPending
      ? `<p class="panel-sub">Загружаем порядок прокачки из OpenDota… Это может занять до минуты.</p>`
      : skillData.available
        ? `<div class="skill-timeline">${skillData.levels
            .map(
              (step) => `<div class="skill-step ${step.type === "talent" ? "skill-step--talent" : ""}" data-tooltip="${esc(step.type === "talent" ? `Талант: ${step.name}` : step.name)}">
                <span class="skill-step__level">${step.level}</span>
                <span class="skill-step__icon"><img src="${esc(step.type === "talent" ? TALENT_ICON : imgUrl(step.img))}" alt="" loading="lazy" decoding="async"></span>
                <span class="skill-step__name">${esc(step.name)}</span>
              </div>`
            )
            .join("")}</div>`
        : `<p class="panel-sub">OpenDota не вернула данные по прокачке для этого героя. Можно попробовать ещё раз.</p>
           <button class="button" type="button" data-retry-skill>Повторить запрос</button>`;

    const priorityHtml = !skillPending && (skillData.priority || []).length
      ? `<div class="priority-row">${skillData.priority
          .map(
            (ability, index) =>
              `<span class="priority-item"><img src="${esc(imgUrl(ability.img))}" alt="" loading="lazy">${index + 1}. ${esc(ability.name)}</span>`
          )
          .join("")}</div>`
      : "";

    const talentsHtml = talents.length
      ? `<div class="talent-grid">${talents
          .map(
            (level) => `<div class="talent-level">
              <h4 class="talent-level__title">${level.level} уровень</h4>
              ${level.options
                .map(
                  (option) =>
                    `<div class="talent-option"><img src="${esc(option.img ? imgUrl(option.img) : TALENT_ICON)}" alt="" loading="lazy"><span>${esc(option.name)}</span></div>`
                )
                .join("")}
            </div>`
          )
          .join("")}</div>`
      : '<p class="panel-sub">Нет данных по талантам.</p>';

    return `<div class="build-grid">
      ${groupHtml || '<p class="panel-sub">Нет данных по предметам.</p>'}
      <section class="build-group build-group--wide">
        <div class="build-group__head">
          <h3 class="build-group__title">Порядок прокачки</h3>
          <span class="build-group__hint">${skillPending ? "загрузка…" : skillData.games ? `${num(skillData.games)} матчей` : "по последним матчам"}</span>
        </div>
        ${skillHtml}
        ${priorityHtml}
      </section>
      <section class="build-group build-group--wide">
        <div class="build-group__head">
          <h3 class="build-group__title">Таланты</h3>
          <span class="build-group__hint">Выбор на 10 / 15 / 20 / 25</span>
        </div>
        ${talentsHtml}
      </section>
    </div>`;
  }

  function renderMatchupsTab() {
    const matchups = state.heroDetail.matchups || { good: [], bad: [] };
    const hero = state.heroDetail.hero;
    if (!(matchups.good || []).length && !(matchups.bad || []).length) {
      return `<div class="empty-state"><h3>Матчапы пока недоступны</h3><p>OpenDota не вернула данные по этому герою. Попробуйте позже.</p></div>`;
    }
    return `<div class="matchup-grid">
      ${matchupList("good", "Хорош против", matchups.good || [])}
      ${matchupList("bad", "Слаб против", matchups.bad || [])}
    </div>
    <p class="section-sub" style="margin-top:12px">Матчапы по публичным матчам, минимум 20 игр. Винрейт указан со стороны ${esc(hero.localized_name)}.</p>`;
  }

  function renderAbilitiesTab() {
    const detail = state.heroDetail;
    const abilities = detail.abilities || [];
    const talents = detail.talents || [];
    return `<div class="ability-grid">${abilities.map(abilityCard).join("")}</div>
      ${
        talents.length
          ? `<section class="section">
              <div class="section-head"><div><h2 class="section-title">Таланты</h2><p class="section-sub">Дерево талантов ${esc(detail.hero.localized_name)}</p></div></div>
              <div class="talent-grid">${talents
                .map(
                  (level) => `<div class="talent-level">
                    <h4 class="talent-level__title">${level.level} уровень</h4>
                    ${level.options
                      .map(
                        (option) =>
                          `<div class="talent-option"><img src="${esc(option.img ? imgUrl(option.img) : TALENT_ICON)}" alt="" loading="lazy"><span>${esc(option.name)}</span></div>`
                      )
                      .join("")}
                  </div>`
                )
                .join("")}</div>
            </section>`
          : ""
      }`;
  }

  /* ------------------------------------------------------------
     About page
     ------------------------------------------------------------ */

  function renderAboutPage() {
    app.innerHTML = `
      <section class="page-head page-head--compact">
        <div>
          <p class="eyebrow">О данных</p>
          <h1 class="page-title page-title--compact">Честная статистика<br><span>без магии.</span></h1>
          <p class="lede">RUNE собирает публичную статистику матчей и превращает её в понятную мету: винрейты, пикрейты, сборки, матчапы и порядок прокачки.</p>
        </div>
        <div class="kpi-row">
          <div class="kpi"><span class="kpi__label">Источник</span><span class="kpi__value" style="font-size:15px">OpenDota</span></div>
          <div class="kpi"><span class="kpi__label">Обновлено</span><span class="kpi__value" style="font-size:13px">${esc(timeAgo(state.generatedAt))}</span></div>
        </div>
      </section>

      <div class="about-grid">
        <article class="about-card">
          <h3>Откуда цифры</h3>
          <p>Винрейты и пикрейты считаются по агрегированной публичной статистике OpenDota. Сборки предметов — по частоте покупок в матчах, порядок прокачки — по самым популярным последовательностям улучшений способностей.</p>
          <p>Сайт не является официальным продуктом Valve и не связан с Dotabuff.</p>
        </article>
        <article class="about-card">
          <h3>Как считается мета</h3>
          <p>Сначала считаются винрейт и пикрейт каждого героя. Затем оба показателя нормализуются (z-score) и складываются с весами 70% и 30%.</p>
          <span class="formula">score = 0.7 × z(winrate) + 0.3 × z(pickrate)</span>
          <p style="margin-top:8px">Meta score — перцентиль рейтинга: 100 у лучшего героя, 0 у худшего. S — топ-8%, A — следующие 22%, B — следующие 35%, C — остальные.</p>
        </article>
        <article class="about-card">
          <h3>Сборки и матчапы</h3>
          <p>Стартовые, ранние, кор- и лейт-предметы берутся из популярности покупок. Матчапы учитывают только пары с минимум 20 матчами, чтобы случайные игры не искажали картину.</p>
        </article>
        <article class="about-card">
          <h3>Ограничения</h3>
          <p>Данные могут отставать от официального клиента на несколько часов. Патчи меняют баланс, поэтому перед рейтинговой игрой проверяйте актуальность. Кэш обновляется автоматически.</p>
        </article>
      </div>

      <section class="section">
        <div class="panel">
          <div class="panel-head">
            <div><h3 class="panel-title">Обновить данные</h3><p class="panel-sub">Запустить повторный сбор статистики из OpenDota. Это может занять до минуты.</p></div>
            <button class="button" type="button" data-refresh>Обновить</button>
          </div>
        </div>
      </section>
    `;
    updateNav();
    updateSearchFromState();
  }

  /* ------------------------------------------------------------
     Navigation / search
     ------------------------------------------------------------ */

  function updateNav() {
    const active = state.route === "hero" ? "heroes" : state.route;
    document.querySelectorAll("[data-nav]").forEach((link) => {
      link.classList.toggle("is-active", link.dataset.nav === active);
    });
  }

  function updateSearchFromState() {
    if (!searchInput) return;
    if (document.activeElement !== searchInput) {
      searchInput.value = state.filters.search;
    }
  }

  async function refreshData(button) {
    const original = button.textContent;
    button.disabled = true;
    button.textContent = "Обновление…";
    try {
      const response = await fetch("/api/refresh", { method: "POST" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      showToast("Обновление запущено. Новые данные появятся через минуту.");
    } catch (error) {
      showToast("Не удалось запустить обновление.", true);
    } finally {
      button.disabled = false;
      button.textContent = original;
    }
  }

  /* ------------------------------------------------------------
     Router
     ------------------------------------------------------------ */

  async function route() {
    const hash = location.hash || "#/";
    const raw = hash.replace(/^#/, "");
    const [pathPart, queryPart] = raw.split("?");
    const params = new URLSearchParams(queryPart || "");
    const parts = pathPart.split("/").filter(Boolean);
    const name = parts[0] || "meta";

    if (name === "hero" && parts[1]) {
      state.route = "hero";
      state.heroId = Number(parts[1]);
      updateNav();
      await ensureMeta().catch(() => {});
      await renderHeroPage();
      return;
    }

    if (name === "heroes") {
      state.route = "heroes";
      if (params.has("q")) state.filters.search = params.get("q") || "";
      await ensureMeta();
      renderHeroesPage();
      return;
    }

    if (name === "about") {
      state.route = "about";
      await ensureMeta();
      renderAboutPage();
      return;
    }

    state.route = "meta";
    await ensureMeta();
    renderMetaPage();
  }

  /* ------------------------------------------------------------
     Events
     ------------------------------------------------------------ */

  document.addEventListener("click", (event) => {
    const roleButton = event.target.closest("[data-role]");
    if (roleButton) {
      state.filters.role = roleButton.dataset.role;
      updateHeroesView();
      return;
    }

    const attrButton = event.target.closest("[data-attr]");
    if (attrButton) {
      state.filters.attr = attrButton.dataset.attr;
      updateHeroesView();
      return;
    }

    const tabButton = event.target.closest("[data-tab]");
    if (tabButton) {
      state.heroTab = tabButton.dataset.tab;
      renderHeroDetailView();
      return;
    }

    const retrySkillButton = event.target.closest("[data-retry-skill]");
    if (retrySkillButton) {
      event.preventDefault();
      if (!state.heroDetail) return;
      state.heroDetail.skill = null;
      state.skillRequest = null;
      renderHeroDetailView();
      ensureSkill();
      return;
    }

    const retryButton = event.target.closest("[data-retry]");
    if (retryButton) {
      event.preventDefault();
      if (state.retry) state.retry();
      return;
    }

    const refreshButton = event.target.closest("[data-refresh]");
    if (refreshButton) {
      event.preventDefault();
      refreshData(refreshButton);
    }
  });

  document.addEventListener("change", (event) => {
    if (event.target && event.target.id === "sort-select") {
      state.filters.sort = event.target.value;
      updateHeroesView();
    }
  });

  if (searchInput) {
    searchInput.addEventListener("input", () => {
      state.filters.search = searchInput.value;
      if (state.route === "heroes") updateHeroesView();
    });

    searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        const query = searchInput.value.trim();
        if (state.route !== "heroes") {
          location.hash = `#/heroes${query ? `?q=${encodeURIComponent(query)}` : ""}`;
        } else {
          state.filters.search = query;
          updateHeroesView();
        }
      }
      if (event.key === "Escape") {
        searchInput.value = "";
        state.filters.search = "";
        if (state.route === "heroes") updateHeroesView();
        searchInput.blur();
      }
    });
  }

  document.addEventListener("keydown", (event) => {
    if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    event.preventDefault();
    if (searchInput) {
      searchInput.focus();
      searchInput.select();
    }
  });

  /* ------------------------------------------------------------
     Tooltip
     ------------------------------------------------------------ */

  function positionTooltip(x, y) {
    const rect = tooltip.getBoundingClientRect();
    const margin = 14;
    let left = x + margin;
    let top = y + margin;
    if (left + rect.width > window.innerWidth - 8) left = x - rect.width - margin;
    if (top + rect.height > window.innerHeight - 8) top = y - rect.height - margin;
    tooltip.style.transform = `translate(${Math.max(8, left)}px, ${Math.max(8, top)}px)`;
  }

  function showTooltip(element, x, y) {
    const text = element.getAttribute("data-tooltip");
    if (!text) return;
    tooltip.textContent = text;
    tooltip.classList.add("is-visible");
    positionTooltip(x, y);
  }

  document.addEventListener("mouseover", (event) => {
    const element = event.target.closest("[data-tooltip]");
    if (!element) return;
    showTooltip(element, event.clientX, event.clientY);
  });

  document.addEventListener("mousemove", (event) => {
    if (!tooltip.classList.contains("is-visible")) return;
    positionTooltip(event.clientX, event.clientY);
  });

  document.addEventListener("mouseout", (event) => {
    const element = event.target.closest("[data-tooltip]");
    if (!element) return;
    if (event.relatedTarget && element.contains(event.relatedTarget)) return;
    tooltip.classList.remove("is-visible");
  });

  document.addEventListener("focusin", (event) => {
    const element = event.target.closest("[data-tooltip]");
    if (!element) return;
    const rect = element.getBoundingClientRect();
    showTooltip(element, rect.left, rect.bottom);
  });

  document.addEventListener("focusout", (event) => {
    if (event.target.closest("[data-tooltip]")) {
      tooltip.classList.remove("is-visible");
    }
  });

  /* ------------------------------------------------------------
     Image fallback
     ------------------------------------------------------------ */

  window.addEventListener(
    "error",
    (event) => {
      const target = event.target;
      if (!(target instanceof HTMLImageElement)) return;
      if (target.dataset.fallbackApplied) return;
      target.dataset.fallbackApplied = "1";
      target.src = PLACEHOLDER;
    },
    true
  );

  /* ------------------------------------------------------------
     Boot
     ------------------------------------------------------------ */

  async function init() {
    renderLoader();
    try {
      await ensureMeta();
      await route();
    } catch (error) {
      renderError(error, init);
    }
  }

  window.addEventListener("hashchange", () => {
    route().catch((error) => renderError(error, route));
  });

  setInterval(() => {
    if (!state.metaLoaded || !state.generatedAt) return;
    if (statusPill && statusPill.classList.contains("is-error")) return;
    const ago = timeAgo(state.generatedAt);
    setStatus(`Обновлено ${ago}`);
    if (footerUpdated) footerUpdated.textContent = `Данные: OpenDota · обновлено ${ago}`;
  }, 60000);

  init();
})();
