// L2 experiment panel. Mount only when VITE_ENABLE_L2_EXPERIMENT === 'true'.
export const formatAtomicAmount = (value) => {
  const atomic = BigInt(value ?? 0);
  const negative = atomic < 0n;
  const absolute = negative ? -atomic : atomic;
  const rounded = (absolute + 50_000_000n) / 100_000_000n;
  const whole = (rounded / 10_000n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = String(rounded % 10_000n).padStart(4, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
};

const short = value => value ? `${value.slice(0, 10)}…${value.slice(-4)}` : '';
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));
const decimalToAtomic = value => {
  const text = String(value || '').trim();
  if (!/^\d+(?:\.\d{1,12})?$/.test(text)) throw new Error('Enter a valid amount with at most 12 decimal places');
  const [whole, fraction = ''] = text.split('.');
  return (BigInt(whole) * 10n ** 12n + BigInt(fraction.padEnd(12, '0'))).toString();
};

export function mountL2Experiment(root, env = {}, { base = '', token = '', onLayerChange = null } = {}) {
  if (String(env.VITE_ENABLE_L2_EXPERIMENT) !== 'true') return null;
  const st = { layer: localStorage.getItem('gameLayer') || 'l1', tab: 'explorer', message: '', busy: false };
  const headers = () => token ? { Authorization: `Bearer ${token}` } : {};
  const request = async (path, options = {}) => {
    const response = await fetch(base + path, {
      ...options,
      headers: {
        ...headers(),
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {})
      }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    return data;
  };
  const post = (operation, body) => request(`/api/l2/actions/${operation}`, {
    method: 'POST', body: JSON.stringify(body)
  });
  const layerControls = onLayerChange ? '' : `
    <button data-layer="l1">🛡️ L1 Privacy Mode</button>
    <button data-layer="l2">⚡ L2 Fast Solana Mode</button>`;
  root.innerHTML = `
    <div class="l2x">
      <div class="l2x-bar">
        ${layerControls}
        <span class="l2x-tabs">${['explorer', 'staking', 'provers', 'nft', 'bridge'].map(tab => `<a href="#" data-tab="${tab}">${tab}</a>`).join(' ')}</span>
      </div>
      <p class="l2x-message" role="status"></p>
      <div class="l2x-body"></div>
    </div>`;
  const body = root.querySelector('.l2x-body');
  const message = root.querySelector('.l2x-message');

  window.gameLayerHeaders = () => st.layer === 'l2' ? { 'X-Game-Layer': 'l2' } : {};

  const views = {
    async explorer() {
      const [status, blocks, anchors] = await Promise.all([
        request('/api/l2/status'), request('/api/l2/blocks?limit=15'), request('/api/l2/anchors')
      ]);
      const account = await request('/api/l2/account');
      const tokenBalances = account.tokens.map(item => `${formatAtomicAmount(item.amount)} ${item.mint}`).join(' · ');
      const slotRewardRate = formatAtomicAmount(status.playerSlotRewardAtomic || '100000000');
      const slotEarned = formatAtomicAmount(account.slotRewards || '0');
      return `<h3>Slot ${status.slot} · epoch ${status.epoch} · ${status.slotMs}ms slots · root ${short(status.stateRoot)}</h3>
        <p>Address: <code>${esc(account.address)}</code><br>Balance: ${formatAtomicAmount(account.balanceAtomic)} L2-NUM (+${slotRewardRate} L2-NUM/slot · ${slotEarned} L2-NUM earned from slots)${tokenBalances ? ` · ${esc(tokenBalances)}` : ''}</p>
        ${status.faucetEnabled ? '<button data-faucet>Request 10 dev L2-NUM</button><p>Development-only unbacked funds cannot be withdrawn through the L1 bridge.</p>' : ''}
        <table><tr><th>slot</th><th>leader</th><th>txs</th><th>root</th></tr>
        ${blocks.map(block => `<tr><td>${block.slot}</td><td>${esc(short(block.leader) || 'admin')}</td><td>${block.txCount}</td><td>${esc(short(block.stateRoot))}</td></tr>`).join('')}</table>
        <h4>L1 anchors</h4>${anchors.map(anchor => `<div>epoch ${anchor.l2Epoch} → ${esc(short(anchor.txid))} (${esc(short(anchor.stateRoot))})</div>`).join('') || 'none yet'}`;
    },
    async staking() {
      const [validators, account] = await Promise.all([
        request('/api/l2/validators'), request('/api/l2/account')
      ]);
      const details = await request(`/api/l2/address/${encodeURIComponent(account.address)}`);
      const delegations = details.delegations || [];
      const active = delegations.reduce((sum, item) => sum + BigInt(item.amount || 0), 0n);
      const pending = delegations.flatMap(item => item.pending || []);
      return `<h3>Your stake: ${formatAtomicAmount(active)} L2-NUM</h3>
        <p>Lifetime PoS rewards: ${formatAtomicAmount(details.stakingRewards)} L2-NUM · Unstake cooldown entries: ${pending.length}.</p>
        <form data-form="stake"><label>Validator <input name="validator" value="${esc(account.address)}" required></label>
          <label>Amount (L2-NUM) <input name="amount" inputmode="decimal" placeholder="1.0000"></label>
          <label>Commission bps <input name="commissionBps" type="number" min="0" max="10000" value="1000"></label>
          <button name="type" value="stake_deposit">Become validator</button>
          <button name="type" value="stake_delegate">Delegate</button>
          <button name="type" value="stake_unstake">Unstake</button>
          <button name="type" value="stake_withdraw">Withdraw matured stake</button></form>
        <table><tr><th>validator</th><th>active stake</th><th>commission</th><th>eligible</th></tr>
        ${validators.map(item => `<tr><td>${esc(short(item.address))}</td><td>${formatAtomicAmount(item.active)} L2-NUM</td><td>${(item.commissionBps / 100).toFixed(2)}%</td><td>${item.eligible ? 'yes' : 'no'}</td></tr>`).join('')}</table>
        ${pending.map(item => `<p>${formatAtomicAmount(item.amount)} L2-NUM available at epoch ${item.availableEpoch}</p>`).join('')}`;
    },
    async provers() {
      const provers = await request('/api/l2/provers');
      return `<p>Connect a GPU prover to <code>stratum+tcp://&lt;host&gt;:3335</code> with worker <code>numL2_address.worker</code>.</p>
        <table><tr><th>prover</th><th>shares</th><th>sealed</th><th>workers</th></tr>${provers.map(item => `<tr><td>${esc(short(item.address))}</td><td>${item.accepted ?? item.shares ?? 0}</td><td>${item.sealed ?? 0}</td><td>${esc((item.workers || []).join(', '))}</td></tr>`).join('')}</table>`;
    },
    async nft() {
      const [collections, account] = await Promise.all([request('/api/l2/collections'), request('/api/l2/account')]);
      const [nfts, listings] = await Promise.all([
        request(`/api/l2/address/${encodeURIComponent(account.address)}/nfts`),
        request('/api/l2/market/listings')
      ]);
      return `<form data-form="collection"><h3>Create NFT collection (10% creator royalty)</h3>
        <label>Name <input name="name" maxlength="64" required></label>
        <label>Symbol <input name="symbol" maxlength="10" value="WTY" required></label>
        <button>Create collection</button></form>
        <form data-form="mint"><h3>Mint to your L2 wallet (optional catalog metadata is not independently verified)</h3>
          <label>Collection <select name="collectionId" required>${collections.filter(item => item.mintAuthority === account.address).map(item => `<option value="${esc(item.id)}">${esc(item.name)} (${esc(item.symbol)})</option>`).join('')}</select></label>
          <label>Name <input name="name" maxlength="64" required></label>
          <label>Metadata URI <input name="metadataUri" maxlength="256"></label>
          <label>Numista catalog ID (user-supplied; not verified) <input name="catalogId" maxlength="64"></label>
          <label>Year <input name="year" maxlength="12"></label>
          <label>Country <input name="country" maxlength="64"></label>
          <label>Denomination <input name="denomination" maxlength="64"></label>
          <label>Metal <input name="metal" maxlength="24"></label>
          <label>Weight (g) <input name="weightGrams" inputmode="decimal" maxlength="24"></label>
          <label>Purity <input name="purity" inputmode="decimal" maxlength="24"></label>
          <button>Mint NFT</button></form>
        <h3>Your NFTs</h3>${nfts.map(nft => `<div class="l2x-card"><b>${esc(nft.name || nft.mintId)}</b> <code>${esc(short(nft.mintId))}</code>
          <form data-form="nft-list"><input type="hidden" name="mintId" value="${esc(nft.mintId)}">
          <label>Price (L2-NUM) <input name="price" inputmode="decimal" required></label>
          <p>10% creator royalty is paid on sale.</p><button>List</button></form></div>`).join('') || '<p>No NFTs yet.</p>'}
        <h3>Marketplace listings</h3>${listings.filter(item => item.kind === 'nft' && item.status === 'active').map(item =>
          `<div class="l2x-card">${esc(item.title || item.assetRef)} · ${esc(item.price)} L2-NUM · 10% creator royalty (${(Number(item.price) * 0.1).toFixed(4)} L2-NUM) · by ${esc(item.sellerName)}
            <button data-buy-nft="${esc(item.id)}">Buy</button></div>`).join('') || '<p>No active NFT listings.</p>'}
        <h3>Collections</h3><table><tr><th>collection</th><th>symbol</th><th>royalty</th><th>minted</th></tr>
        ${collections.map(item => `<tr><td>${esc(item.name)}</td><td>${esc(item.symbol)}</td><td>${item.royaltyBps / 100}%</td><td>${item.minted}/${item.maxSupply || '∞'}</td></tr>`).join('')}</table>`;
    },
    async bridge() {
      const [bridge, account, exits] = await Promise.all([
        request('/api/l2/bridge/status'), request('/api/l2/account'), request('/api/l2/bridge/exits')
      ]);
      return `<h3>L1 backing limit</h3><p>${formatAtomicAmount(bridge.backing)} L2-NUM available to exit. Deposits are credited after L1 confirmation.</p>
        <button data-deposit-address>Generate shielded L1 → L2 payment-ID address</button>
        <p class="l2x-deposit-result"></p>
        <p>Your address: <code>${esc(account.address)}</code></p>
        <form data-form="withdraw"><h3>L2 → L1 stealth withdrawal</h3>
          <label>Amount (L2-NUM) <input name="amount" inputmode="decimal" required></label>
          <label>L1 stealth destination <input name="l1Address" minlength="20" maxlength="200" required></label>
          <button>Submit withdrawal</button></form>
        <h3>Your exits</h3>${exits.map(exit => `<p>${formatAtomicAmount(exit.amount)} L2-NUM · epoch ${exit.epoch} · ${esc(short(exit.exitId))}</p>`).join('') || '<p>No exits submitted.</p>'}
        <p>Withdrawal is subject to bridge backing and is paid only after the containing epoch is anchored.</p>`;
    }
  };

  async function render() {
    root.querySelectorAll('[data-layer]').forEach(button => button.classList.toggle('active', button.dataset.layer === st.layer));
    message.textContent = st.message;
    try { body.innerHTML = await views[st.tab](); }
    catch (error) { body.textContent = `L2 request failed: ${error.message}`; }
  }

  async function perform(action) {
    if (st.busy) return;
    st.busy = true;
    st.message = 'Submitting…';
    await render();
    try {
      const result = await action();
      st.message = `Confirmed${result.slot ? ` in slot ${result.slot}` : ''}${result.signature ? ` · ${short(result.signature)}` : ''}.`;
    } catch (error) {
      st.message = error.message;
    } finally {
      st.busy = false;
      await render();
    }
  }

  root.addEventListener('click', event => {
    const target = event.target.closest('[data-tab],[data-layer],[data-buy-nft],[data-deposit-address],[data-faucet]');
    if (!target) return;
    event.preventDefault();
    if (target.dataset.tab) {
      st.tab = target.dataset.tab;
      st.message = '';
      render();
    } else if (target.dataset.layer) {
      st.layer = target.dataset.layer;
      localStorage.setItem('gameLayer', st.layer);
      window.dispatchEvent(new CustomEvent('game-layer-changed', { detail: st.layer }));
    } else if (target.dataset.buyNft) {
      perform(() => post('nft-buy', { listingId: target.dataset.buyNft }));
    } else if (target.hasAttribute('data-deposit-address')) {
      perform(() => request('/api/l2/bridge/deposit-address').then(data => {
        const output = root.querySelector('.l2x-deposit-result');
        if (output) output.textContent = `Payment ID ${data.paymentId} · L1 integrated address ${data.l1Address}`;
        return data;
      }));
    } else if (target.hasAttribute('data-faucet')) {
      perform(() => post('faucet', { amount: '10' }));
    }
  });

  root.addEventListener('submit', event => {
    const form = event.target.closest('form[data-form]');
    if (!form) return;
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    if (form.dataset.form === 'stake') {
      const submitter = event.submitter;
      const amount = submitter?.value === 'stake_withdraw' ? '0' : decimalToAtomic(data.amount);
      perform(() => post('stake', {
        type: submitter?.value, validator: data.validator, amount,
        commissionBps: Number(data.commissionBps)
      }));
    } else if (form.dataset.form === 'collection') {
      perform(() => post('collection-create', data));
    } else if (form.dataset.form === 'mint') {
      const { catalogId, year, country, denomination, metal, weightGrams, purity, ...mintData } = data;
      const attributes = Object.fromEntries(Object.entries({
        catalogId, year, country, denomination, metal, weightGrams, purity
      }).filter(([, value]) => value));
      perform(() => post('nft-mint', { ...mintData, attributes }));
    } else if (form.dataset.form === 'nft-list') {
      perform(() => post('nft-list', { mintId: data.mintId, price: data.price }));
    } else if (form.dataset.form === 'withdraw') {
      perform(() => post('bridge-withdraw', data));
    }
  });

  render();
  const timer = setInterval(() => { if (st.tab === 'explorer' && !st.busy) render(); }, 1000);
  return () => clearInterval(timer);
}
