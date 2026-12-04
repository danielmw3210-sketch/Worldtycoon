// L2 experiment panel. Mount only when VITE_ENABLE_L2_EXPERIMENT === 'true'.
//   import { mountL2Experiment } from './l2-experiment.js';
//   mountL2Experiment(document.getElementById('l2'), { VITE_ENABLE_L2_EXPERIMENT: import.meta.env.VITE_ENABLE_L2_EXPERIMENT });
export const formatAtomicAmount = (a) => {
  const atomic = BigInt(a ?? 0);
  const negative = atomic < 0n;
  const absolute = negative ? -atomic : atomic;
  const rounded = (absolute + 50_000_000n) / 100_000_000n;
  const whole = (rounded / 10_000n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = String(rounded % 10_000n).padStart(4, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
};
const fmt = formatAtomicAmount;
const short = (s) => (s ? `${s.slice(0, 10)}…${s.slice(-4)}` : '');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function mountL2Experiment(root, env = {}, { base = '', onLayerChange = null } = {}) {
  if (String(env.VITE_ENABLE_L2_EXPERIMENT) !== 'true') return null;
  const get = (p) => fetch(base + p).then((r) => r.json());
  const st = { layer: localStorage.getItem('gameLayer') || 'l1', tab: 'explorer' };
  const layerControls = onLayerChange ? '' : `
        <button data-layer="l1">L1 Privacy Mode</button>
        <button data-layer="l2">L2 Fast Solana Mode</button>`;
  root.innerHTML = `
    <div class="l2x">
      <div class="l2x-bar">
        ${layerControls}
        <span class="l2x-tabs">${['explorer', 'staking', 'provers', 'nft', 'bridge'].map((t) => `<a href="#" data-tab="${t}">${t}</a>`).join(' ')}</span>
      </div>
      <div class="l2x-body"></div>
    </div>`;
  const body = root.querySelector('.l2x-body');

  // Existing game fetches pick the layer up from this header (server routes `X-Game-Layer: l2` to /api/l2/game/*).
  window.gameLayerHeaders = () => (st.layer === 'l2' ? { 'X-Game-Layer': 'l2' } : {});

  const views = {
    async explorer() {
      const [s, blocks, anchors] = await Promise.all([get('/api/l2/status'), get('/api/l2/blocks?limit=15'), get('/api/l2/anchors')]);
      return `<h3>Slot ${s.slot} · epoch ${s.epoch} · ${s.slotMs}ms slots · root ${short(s.stateRoot)}</h3>
        <table><tr><th>slot</th><th>leader</th><th>txs</th><th>root</th></tr>
        ${blocks.map((b) => `<tr><td>${b.slot}</td><td>${esc(short(b.leader) || 'admin')}</td><td>${b.txCount}</td><td>${short(b.stateRoot)}</td></tr>`).join('')}</table>
        <h4>L1 anchors</h4>${anchors.map((a) => `<div>epoch ${a.l2Epoch} → ${short(a.txid)} (${short(a.stateRoot)})</div>`).join('') || 'none yet'}`;
    },
    async staking() {
      const v = await get('/api/l2/validators');
      return `<table><tr><th>validator</th><th>active stake</th><th>commission</th></tr>
        ${v.map((x) => `<tr><td>${short(x.address)}</td><td>${fmt(x.active)} L2-NUM</td><td>${(x.commissionBps / 100).toFixed(2)}%</td></tr>`).join('')}</table>`;
    },
    async provers() {
      const p = await get('/api/l2/provers');
      return `<p>stratum+tcp://HOST:3335 — user: numL2_address.worker</p><table><tr><th>prover</th><th>shares</th></tr>
        ${p.map((x) => `<tr><td>${short(x.address)}</td><td>${x.shares}</td></tr>`).join('')}</table>`;
    },
    async nft() {
      const c = await get('/api/l2/collections');
      return `<table><tr><th>collection</th><th>symbol</th><th>royalty</th><th>minted</th></tr>
        ${c.map((x) => `<tr><td>${esc(x.name)}</td><td>${esc(x.symbol)}</td><td>${x.royaltyBps / 100}%</td><td>${x.minted}/${x.maxSupply || '∞'}</td></tr>`).join('')}</table>
        <p>Create collections and mint by submitting signed txs to POST /api/l2/tx (see tx.js).</p>`;
    },
    async bridge() {
      const b = await get('/api/l2/bridge/status');
      return `<pre>${esc(JSON.stringify(b, null, 2))}</pre>
        <p>Bridge-in: GET /api/l2/bridge/deposit-address?address=numL2_… → send shielded L1 NUM to the integrated address.<br>
        Bridge-out: burn L2-NUM with bridge_withdraw (L1 stealth address UG…); paid once the epoch is anchored on L1.</p>`;
    },
  };

  async function render() {
    root.querySelectorAll('[data-layer]').forEach((b) => b.classList.toggle('active', b.dataset.layer === st.layer));
    try { body.innerHTML = await views[st.tab](); } catch (e) { body.textContent = `L2 node unreachable: ${e.message}`; }
  }
  root.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tab],[data-layer]');
    if (!t) return;
    e.preventDefault();
    if (t.dataset.tab) st.tab = t.dataset.tab;
    if (t.dataset.layer) {
      st.layer = t.dataset.layer;
      localStorage.setItem('gameLayer', st.layer);
      window.dispatchEvent(new CustomEvent('game-layer-changed', { detail: st.layer }));
    }
    render();
  });
  render();
  const timer = setInterval(render, 2000);
  return () => clearInterval(timer);
}
