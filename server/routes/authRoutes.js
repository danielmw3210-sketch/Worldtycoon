import crypto from 'crypto';
import { gameStore } from '../data/store.js';
import { userManager } from '../data/users.js';
import { chainLedger } from '../data/chainLedger.js';
import { chainAdapter } from '../numista/chainAdapter.js';
import { numistaRpc } from '../numista/rpc.js';

export function registerAuthRoutes(app, { requireSessionUser, getOrCreateReceiveAddress, walletView }) {
app.post('/api/auth/register', async (req, res) => {
  try {
    const { username, password } = req.body;

    const result = userManager.register({
      username,
      password
    });

    chainLedger.ensure(result.username);

    const receiveAddress = await getOrCreateReceiveAddress(
      result.username
    );

    res.json({
      success: true,
      username: result.username,
      role: result.role,
      token: result.token,
      receiveAddress
    });
  } catch (err) {
    console.error('REGISTER ERROR:', err);
    res.status(400).json({
      error: err.message
    });
  }
});

function makeIdentityReceipt({ address, username, secretPassword, txHash = null, blockHeight = null }) {
  return {
    address: address || null,
    username: username ? String(username).toLowerCase() : null,
    secretPassword: secretPassword || null,
    txHash: txHash || null,
    blockHeight: blockHeight ?? null
  };
}

function upsertWalletUser({ username, password, role, receiveAddress, identityReceipt }) {
  const clean = String(username || '').trim().toLowerCase();
  let user = userManager.getUser(clean);
  if (!user) {
    userManager.register({ username: clean, password });
    user = userManager.getUser(clean);
  }
  if (!user) throw new Error('Could not create wallet user');
  user.password = password;
  user.role = role;
  user.receiveAddress = {
    address: receiveAddress.address,
    accountIndex: Number(receiveAddress.accountIndex) || 0,
    addressIndex: Number(receiveAddress.addressIndex) || 0
  };
  user.chainIdentity = 'registered';
  user.identityReceipt = identityReceipt;
  userManager.save();
  return user;
}

app.post('/api/auth/wallet-register', async (req, res) => {
  try {
    const capabilities = await chainAdapter.capabilities();
    if (capabilities.mode === 'simulate') {
      const username = `sim_${crypto.randomBytes(8).toString('hex')}`;
      const secretPassword = crypto.randomBytes(32).toString('hex');
      const created = userManager.register({ username, password: secretPassword });
      const user = userManager.getUser(username);
      user.identityReceipt = {
        ...makeIdentityReceipt({ username, secretPassword }),
        simulated: true
      };
      userManager.save();
      chainLedger.ensure(username);
      return res.json({
        success: true,
        simulated: true,
        address: null,
        accountIndex: null,
        username,
        displayHandle: username,
        txHash: null,
        blockHeight: null,
        secretPassword,
        role: created.role,
        token: created.token
      });
    }

    const created = await numistaRpc.registerWalletAddress();
    const role = created.accountIndex === 0 && userManager.isConfiguredAdmin(created.username)
      ? 'admin'
      : 'user';
    const accountPassword = role === 'admin'
      ? process.env.NUMISTA_ADMIN_PASSWORD
      : created.secretPassword;
    const identityReceipt = makeIdentityReceipt({
      address: created.address,
      username: created.username,
      secretPassword: created.secretPassword,
      txHash: created.txHash,
      blockHeight: created.blockHeight
    });
    upsertWalletUser({
      username: created.username,
      password: accountPassword,
      role,
      receiveAddress: { address: created.address, accountIndex: created.accountIndex, addressIndex: 0 },
      identityReceipt
    });
    const token = userManager.issueToken(created.username);
    res.json({
      success: true,
      address: created.address,
      accountIndex: created.accountIndex,
      username: created.username,
      displayHandle: created.displayHandle,
      txHash: created.txHash,
      blockHeight: created.blockHeight,
      secretPassword: created.secretPassword,
      role,
      token
    });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/auth/wallet-login', async (req, res) => {
  try {
    const id = String(req.body?.identifier || req.body?.username || '').trim();
    const pw = String(req.body?.password || '').trim();

    // A saved receipt is the durable fast path. It also keeps secret login
    // working after the registration transaction falls outside the recent
    // block scan window.
    const stored = userManager.findByAddress(id) || userManager.getUser(id.replace(/^@/, '').trim().toLowerCase());
    const storedSecret = stored?.identityReceipt?.secretPassword;
    if (storedSecret && pw && storedSecret.toLowerCase() === pw.toLowerCase()) {
      const token = userManager.issueToken(stored.username);
      return res.json({
        success: true,
        address: stored.identityReceipt.address || stored.receiveAddress?.address,
        accountIndex: stored.receiveAddress?.accountIndex,
        username: stored.username,
        displayHandle: stored.username,
        txHash: stored.identityReceipt.txHash || null,
        blockHeight: stored.identityReceipt.blockHeight ?? null,
        secretPassword: storedSecret,
        role: userManager.getRole(stored.username),
        token
      });
    }

    const verified = await numistaRpc.authenticateByAddressOrName(id, pw);
    const role = verified.accountIndex === 0 && userManager.isConfiguredAdmin(verified.username)
      ? 'admin'
      : 'user';
    const accountPassword = role === 'admin'
      ? process.env.NUMISTA_ADMIN_PASSWORD
      : pw;
    const identityReceipt = makeIdentityReceipt({
      address: verified.address,
      username: verified.username,
      secretPassword: role === 'admin' ? null : pw,
      txHash: verified.txHash,
      blockHeight: null
    });
    upsertWalletUser({
      username: verified.username,
      password: accountPassword,
      role,
      receiveAddress: { address: verified.address, accountIndex: verified.accountIndex, addressIndex: 0 },
      identityReceipt
    });
    const token = userManager.issueToken(verified.username);
    res.json({
      success: true,
      address: verified.address,
      accountIndex: verified.accountIndex,
      username: verified.username,
      displayHandle: verified.displayHandle || verified.username,
      txHash: verified.txHash,
      blockHeight: null,
      secretPassword: identityReceipt.secretPassword,
      role: userManager.getRole(verified.username),
      token
    });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.get('/api/auth/identity-receipt', (req, res) => {
  const username = requireSessionUser(req, res);
  if (!username) return;
  const user = userManager.getUser(username);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const receipt = user.identityReceipt || null;
  const fallbackSecret = String(user.password || '').length === 64 ? user.password : null;
  res.json({
    username: user.username,
    address: receipt?.address || user.receiveAddress?.address || null,
    secretPassword: receipt?.secretPassword || fallbackSecret,
    txHash: receipt?.txHash || null,
    blockHeight: receipt?.blockHeight ?? null
  });
});
app.post("/api/auth/claim-username", async (req, res) => { try { const cur = requireSessionUser(req, res); if (!cur) return; const recv = await getOrCreateReceiveAddress(cur); const u = userManager.getUser(cur); const feeJob = gameStore._enqueueNumTransfer({ type: 'handle_mint', from: cur, to: 'crown_treasury', amount: 1, description: 'Mint Tradeable @Handle (1 NUM)' }); const claimed = await numistaRpc.claimOnChainUsername(recv.accountIndex, req.body?.username, u?.password || ""); chainLedger.enqueueUsernameRegistration(claimed, recv.address); if (!userManager.users.has(claimed)) userManager.register({ username: claimed, password: u?.password }); userManager.setReceiveAddress(claimed, recv); const loginRes = userManager.login({ username: claimed, password: u?.password }); res.json({ success: true, username: claimed, address: recv.address, token: loginRes.token }); } catch (e) { res.status(400).json({ error: e.message }); } });
app.post('/api/titles/buy', (req, res) => {
  try {
    const username = requireSessionUser(req, res);
    if (!username) return;
    const purchase = gameStore.purchasePeerage(username, String(req.body?.titleKey || '').toLowerCase());
    res.json({ success: true, ...purchase, wallet: walletView(username) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body;

    let result;
    try {
      result = userManager.login({ username, password });
    } catch (loginErr) {
      const uname = String(username || '').trim().toLowerCase();
      if (!uname || !password || userManager.users.has(uname)) {
        throw loginErr;
      }
      const verified = await numistaRpc.authenticateWalletUser(uname, password);
      if (!verified) {
        throw new Error('Account not found on Numista blockchain. Please register first.');
      }
      userManager.register({ username: uname, password });
      userManager.setReceiveAddress(uname, {
        address: verified.address,
        accountIndex: verified.accountIndex,
        addressIndex: 0
      });
      result = userManager.login({ username: uname, password });
    }

    res.json({
      success: true,
      username: result.username,
      role: result.role,
      token: result.token
    });
  } catch (err) {
    console.error('LOGIN ERROR:', err);
    res.status(400).json({
      error: err.message
    });
  }
});

app.get('/api/auth/me', (req, res) => {
  const username = requireSessionUser(req, res);

  if (!username) return;

  const user = userManager.getUser(username);

  if (!user) {
    return res.status(404).json({
      error: 'User not found'
    });
  }

  res.json({
    username: user.username,
    role: userManager.getRole(user.username),
    title: gameStore.playerTitles[user.username] || null,
    receiveAddress: user.receiveAddress || null,
    wallet: walletView(user.username)
  });
});

}
