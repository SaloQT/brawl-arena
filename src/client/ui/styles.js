// One stylesheet, injected once, scoped under `.bui` so it can never leak into the
// canvas or the HUD. Colours follow the reference's palette (deep navy, warm accent).

const CSS = `
.bui{position:absolute;inset:0;z-index:60;display:none;overflow:auto;
  font-family:system-ui,"Segoe UI",Roboto,Arial,sans-serif;color:#f2f3fa;
  font-size:clamp(12px,1.35vw,16px);line-height:1.35;
  --bg:#0b0d1a;--card:#161a30;--card2:#1d2240;--ln:#343a68;--ln2:#4a5290;
  --fg:#f2f3fa;--dim:#a9aed0;--ac:#ff5a4e;--ac2:#ffd43b;--ok:#51d88a;--warn:#ff9f43;--bad:#ff5a6e;
  padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)}
.bui.is-on{display:flex;align-items:flex-start;justify-content:center;pointer-events:auto}
.bui::before{content:"";position:fixed;inset:0;z-index:-1;
  background:radial-gradient(ellipse at 50% 35%,rgba(10,12,30,.62),rgba(6,8,20,.9));
  backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px)}
.bui[data-veil="light"]::before{background:radial-gradient(ellipse at 50% 35%,rgba(10,12,30,.25),rgba(6,8,20,.6));backdrop-filter:none;-webkit-backdrop-filter:none}
.bui *{box-sizing:border-box}
.bui[data-reduced="1"] *,.bui[data-reduced="1"] *::before,.bui[data-reduced="1"] *::after{
  transition:none!important;animation:none!important}

.bui-panel{background:rgba(18,21,44,.93);border:1px solid var(--ln);border-radius:18px;
  padding:clamp(12px,2vw,22px) clamp(14px,2.4vw,30px);max-width:min(1120px,96vw);width:100%;
  max-height:96vh;overflow:auto;display:flex;flex-direction:column;gap:12px;
  box-shadow:0 14px 60px rgba(0,0,0,.6)}
.bui-panel--narrow{max-width:min(620px,96vw)}
.bui-panel--wide{max-width:min(1180px,96vw)}

.bui-title{margin:0;font-size:clamp(22px,4vw,44px);letter-spacing:.12em;font-weight:900;
  background:linear-gradient(90deg,#ff5a4e,#ffd43b);-webkit-background-clip:text;background-clip:text;
  color:transparent;filter:drop-shadow(0 2px 0 rgba(0,0,0,.5))}
.bui-sub{letter-spacing:.24em;font-size:.78em;color:var(--dim);text-transform:uppercase;margin-top:-6px}
.bui-h2{margin:0;font-size:1.05em;letter-spacing:.14em;text-transform:uppercase;color:var(--ac2)}
.bui-h3{margin:0;font-size:.82em;letter-spacing:.18em;text-transform:uppercase;color:var(--dim)}
.bui-note{color:var(--dim);font-size:.86em}
.bui-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.bui-row--center{justify-content:center}
.bui-row--between{justify-content:space-between}
.bui-col{display:flex;flex-direction:column;gap:8px}
.bui-grow{flex:1 1 auto;min-width:0}
.bui-split{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:14px;align-items:start}
@media(max-width:820px){.bui-split{grid-template-columns:1fr}}

.bui-btn{background:var(--card);color:var(--fg);border:2px solid var(--ln);border-radius:10px;
  padding:7px 14px;font:inherit;font-weight:650;cursor:pointer;transition:transform .12s,border-color .12s,background .12s}
.bui-btn:hover:not(:disabled){transform:translateY(-1px);border-color:#6a74c0}
.bui-btn:active:not(:disabled){transform:translateY(0)}
.bui-btn:disabled{opacity:.45;cursor:not-allowed}
.bui-btn:focus-visible,.bui-card:focus-visible,.bui-input:focus-visible,.bui-tab:focus-visible,
.bui-range:focus-visible,.bui-toggle:focus-visible{outline:3px solid var(--ac2);outline-offset:2px}
.bui-btn--primary{background:linear-gradient(180deg,#ff6f5e,#e63e30);border-color:#ff9a8c;color:#fff;
  font-weight:800;letter-spacing:.08em;box-shadow:0 4px 18px rgba(255,90,78,.38)}
.bui-btn--primary:hover:not(:disabled){border-color:#fff}
.bui-btn--ghost{background:transparent;border-color:transparent;color:var(--dim)}
.bui-btn--ghost:hover:not(:disabled){color:var(--fg);border-color:var(--ln)}
.bui-btn--danger{border-color:#7a2a3a;background:#2a1420}
.bui-btn--xl{font-size:1.25em;padding:12px 26px;border-radius:14px}
.bui-btn--l{font-size:1.05em;padding:9px 18px}
.bui-btn--s{font-size:.85em;padding:4px 10px}
.bui-btn.is-on{border-color:var(--ac);background:#3a2030;box-shadow:0 0 14px rgba(255,90,78,.35)}

.bui-cards{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(150px,1fr))}
.bui-cards--fighters{grid-template-columns:repeat(2,minmax(0,1fr))}
.bui-cards--stages{grid-template-columns:repeat(auto-fit,minmax(190px,1fr))}
.bui-card{background:var(--card);border:2px solid var(--ln);border-radius:14px;padding:10px 12px;
  text-align:left;cursor:pointer;color:inherit;font:inherit;display:flex;flex-direction:column;gap:6px;
  transition:transform .12s}
.bui-card:hover:not(:disabled){transform:translateY(-2px);border-color:#6a74c0}
.bui-card.is-sel,.bui-card.is-sel:hover:not(:disabled){border-color:var(--ac);background:linear-gradient(180deg,#3a2030,#231a36);
  box-shadow:0 0 18px rgba(255,90,78,.35)}
.bui-card .bui-card__sel{display:none}
.bui-card.is-sel .bui-card__sel{display:inline-block}
.bui-card:disabled{opacity:.45;cursor:not-allowed}
.bui-card__name{font-weight:800;letter-spacing:.06em;font-size:1.08em}
.bui-card__tag{color:var(--dim);font-size:.82em}
.bui-badge{display:inline-block;margin:0 4px;padding:1px 8px;border-radius:999px;font-size:.72em;font-weight:800;
  letter-spacing:.1em;text-transform:uppercase;background:var(--card2);border:1px solid var(--ln2);color:var(--dim)}
.bui-badge--xl{color:#ffd43b;border-color:#7a6a2a}
.bui-badge--ok{color:var(--ok);border-color:#2a6a4a}
.bui-badge--warn{color:var(--warn);border-color:#7a552a}
.bui-badge--bad{color:var(--bad);border-color:#7a2a3a}

.bui-meter{display:grid;grid-template-columns:5.2em 1fr;gap:6px;align-items:center;font-size:.78em;color:var(--dim)}
.bui-meter__track{display:block;height:7px;border-radius:4px;background:#0d1024;border:1px solid #262b52;overflow:hidden}
.bui-meter__fill{display:block;height:100%;background:linear-gradient(90deg,#4e8bff,#2ee6d6)}

.bui-prev{position:relative;background:radial-gradient(ellipse at 50% 70%,#232a55,#0d1024 70%);
  border:1px solid var(--ln);border-radius:14px;overflow:hidden;min-height:300px;
  display:flex;align-items:center;justify-content:center}
.bui-prev canvas{display:block;width:100%;height:100%;max-height:340px}
.bui-prev__cap{position:absolute;left:10px;right:10px;bottom:8px;display:flex;justify-content:space-between;
  gap:8px;font-size:.78em;color:var(--dim);pointer-events:none}
.bui-prev__phase{color:var(--ac2);font-weight:700;letter-spacing:.1em;text-transform:uppercase}

.bui-input{background:#0d1024;color:var(--fg);border:2px solid var(--ln);border-radius:10px;
  padding:6px 10px;font:inherit;font-weight:650;text-align:center;min-width:8em}
.bui-input:focus{border-color:var(--ac2);outline:none}
.bui-input--wide{text-align:left;min-width:14em;width:100%}

.bui-tabs{display:flex;gap:6px;flex-wrap:wrap;border-bottom:1px solid var(--ln);padding-bottom:8px}
.bui-tab{background:transparent;border:2px solid transparent;border-radius:10px;padding:6px 12px;
  color:var(--dim);font:inherit;font-weight:700;letter-spacing:.08em;text-transform:uppercase;cursor:pointer}
.bui-tab.is-sel{color:var(--fg);border-color:var(--ac);background:#3a2030}

.bui-field{display:grid;grid-template-columns:minmax(9em,1fr) minmax(0,1.25fr);gap:10px;align-items:center;
  padding:7px 10px;background:var(--card);border:1px solid #262b52;border-radius:10px}
.bui-field__label{font-weight:650}
.bui-field__hint{grid-column:1/-1;color:var(--dim);font-size:.8em;margin-top:-4px}
@media(max-width:560px){.bui-field{grid-template-columns:1fr}}
.bui-range{width:100%;accent-color:#ff5a4e}
.bui-toggle{display:inline-flex;align-items:center;gap:8px;background:var(--card2);border:2px solid var(--ln);
  border-radius:999px;padding:4px 12px 4px 6px;color:inherit;font:inherit;font-weight:700;cursor:pointer}
.bui-toggle__dot{width:16px;height:16px;border-radius:50%;background:#59608f;transition:background .12s}
.bui-toggle.is-on{border-color:var(--ok)}
.bui-toggle.is-on .bui-toggle__dot{background:var(--ok)}
.bui-seg{display:inline-flex;gap:4px;flex-wrap:wrap}
.bui-seg .bui-btn.is-on{border-color:var(--ac)}

.bui-table{width:100%;border-collapse:collapse;font-size:.92em}
.bui-table th{text-align:left;color:var(--dim);font-size:.78em;letter-spacing:.14em;text-transform:uppercase;
  padding:4px 8px;border-bottom:1px solid var(--ln)}
.bui-table td{padding:5px 8px;border-bottom:1px solid #1f2447;vertical-align:middle}
.bui-table tr.is-local td{background:rgba(255,212,59,.09)}
.bui-table tr.is-out td{color:var(--dim)}
.bui-kbd{display:inline-block;background:#0b0d1c;border:1px solid var(--ln);border-bottom-width:3px;
  border-radius:5px;padding:0 6px;font:inherit;font-size:.82em;font-weight:700;margin:0 2px 2px 0}
.bui-keyrow{display:flex;gap:4px;flex-wrap:wrap;align-items:center}

.bui-status{display:flex;gap:8px;flex-wrap:wrap;align-items:center;font-size:.86em}
.bui-dot{width:9px;height:9px;border-radius:50%;background:var(--dim);display:inline-block}
.bui-dot--ok{background:var(--ok)} .bui-dot--warn{background:var(--warn)} .bui-dot--bad{background:var(--bad)}
.bui-link{color:var(--ac2);font-weight:700;user-select:all;word-break:break-all}

.bui-winner{font-size:clamp(20px,3.2vw,34px);font-weight:900;letter-spacing:.08em;text-align:center}
.bui-swatch{width:10px;height:10px;border-radius:3px;display:inline-block;margin-right:6px;
  border:1px solid rgba(255,255,255,.5)}
.bui-map{width:100%;height:auto;max-height:110px;display:block;background:#0d1024;border-radius:8px;border:1px solid #262b52;object-fit:contain}
.bui-legend{display:grid;grid-template-columns:auto 1fr;gap:4px 10px;font-size:.84em;color:var(--dim);align-items:center}
.bui-scroll{overflow:auto;max-height:50vh}
.bui-foot{display:flex;gap:8px;flex-wrap:wrap;justify-content:space-between;align-items:center;
  border-top:1px solid var(--ln);padding-top:10px;margin-top:2px}
.bui-hint{color:var(--dim);font-size:.8em}
.bui-capture{position:fixed;inset:0;z-index:99;display:flex;align-items:center;justify-content:center;
  background:rgba(6,8,20,.55);color:var(--fg);font-size:1.3em;font-weight:800;letter-spacing:.1em;text-align:center}
`;

const STYLE_ID = 'brawl-ui-styles';

export function injectStyles() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const s = document.createElement('style');
  s.id = STYLE_ID;
  s.textContent = CSS;
  document.head.appendChild(s);
}
