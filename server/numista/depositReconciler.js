import { CONFIG } from '../config.js';
import { chainLedger } from '../data/chainLedger.js';
import { CURRENCY_ASSET_TYPE, CURRENCY_SCHEMA, metadataHash, toUnits, NUM_ASSET_ID } from '../data/deedRegistry.js';
import { chainAdapter } from './chainAdapter.js';
import { mintQueue } from './mintQueue.js';
import { numistaRpc } from './rpc.js';

const activeJobs = new Map();

export async function autoCreditNativeDeposits(username, receiveAddress, receiveInfo) {
  if (chainAdapter.mode !== 'live') return null;
  if (activeJobs.has(username)) return null;
  if (mintQueue.jobs.some(job => job.username === username && ['deposit', 'currency_mint'].includes(job.type))) return null;

  const minConf = Number(CONFIG.CHAIN.CONFIRMATIONS) || 10;
  const incoming = (receiveInfo.incomingTransfers || []).filter(
    transfer => transfer.status === 'confirmed' &&
      Number(transfer.confirmations) >= minConf &&
      Number(transfer.amount) > 0 &&
      Number(transfer.subaddrIndex) === Number(receiveAddress.addressIndex) &&
      transfer.txHash &&
      !chainLedger.hasNativeDepositTx(transfer.txHash)
  ).filter((transfer, index, list) =>
    list.findIndex(candidate => candidate.txHash === transfer.txHash) === index
  );
  if (!incoming.length) return null;

  const depositTxHashes = incoming.map(transfer => transfer.txHash);
  const nativeAmountReceived = +incoming.reduce((sum, transfer) => sum + Number(transfer.amount), 0).toFixed(4);
  const idempotencyKey = `native-deposit:${[...depositTxHashes].sort().join(':')}`;
  const existingJob = [...mintQueue.jobs, ...mintQueue.history]
    .find(job => job.idempotencyKey === idempotencyKey);
  if (existingJob) {
    chainLedger.markNativeDepositTxs(depositTxHashes, existingJob.id);
    return existingJob;
  }

  const fee = +(Number(CONFIG.ECONOMY.TRANSFER_NETWORK_FEE_NUM) || 0.05).toFixed(4);
  const gasReserve = 0.02;
  const nativeAmount = +(nativeAmountReceived - gasReserve).toFixed(4);
  const creditAmount = +(nativeAmount - fee).toFixed(4);
  if (creditAmount < 0.1) return null;
  if (Number(receiveInfo.unlockedBalance || 0) < +(nativeAmount + 0.01).toFixed(4)) return null;

  const jobPromise = (async () => {
    const balanceBeforeUnits = Number(await chainAdapter.getAssetBalance(NUM_ASSET_ID, username));
    const vaultInfo = await numistaRpc.getWalletAddress(0, 0);
    const nativeTx = await numistaRpc.sendTransfer({
      toAddress: vaultInfo.address,
      amountNum: nativeAmount,
      accountIndex: receiveAddress.accountIndex
    });

    const steps = [];
    const assetExists = await chainAdapter.getAsset(NUM_ASSET_ID);
    if (!assetExists) {
      steps.push({
        key: 'create_currency',
        label: 'Create fungible NUM currency asset',
        operation: {
          kind: 'create_asset',
          accountIndex: 0,
          assetId: NUM_ASSET_ID,
          assetType: CURRENCY_ASSET_TYPE,
          maxSupply: CONFIG.CHAIN.MAX_SUPPLY_UNITS,
          metadataHash: metadataHash(CURRENCY_SCHEMA)
        }
      });
    }
    const existingReg = chainLedger.getUsernameRecord(username) || await chainAdapter.getUsernameKey(username);
    if (!existingReg) {
      steps.push({
        key: 'register_user',
        label: `Register @${username} on-chain`,
        operation: {
          kind: 'register_username',
          accountIndex: 0,
          username,
          key: CONFIG.CHAIN.ISSUER_PUBLIC_KEY
        }
      });
    }
    steps.push({
      key: 'mint',
      label: `Auto-convert ${creditAmount} native NUM to in-game NUM`,
      operation: {
        kind: 'mint',
        accountIndex: 0,
        assetId: NUM_ASSET_ID,
        assetType: CURRENCY_ASSET_TYPE,
        recipient: username,
        amountUnits: toUnits(creditAmount)
      }
    });

    const job = mintQueue.enqueue({
      type: 'deposit',
      username,
      assetId: NUM_ASSET_ID,
      idempotencyKey,
      snapshot: {
        amount: creditAmount,
        balanceBeforeUnits,
        fee,
        nativeTxHash: nativeTx.txHash,
        depositTxHash: depositTxHashes[0],
        depositTxHashes,
        nativeDepositTxHashes: depositTxHashes
      },
      meta: { name: `Auto-convert ${creditAmount} native NUM to in-game NUM` },
      steps
    });
    chainLedger.markNativeDepositTxs(depositTxHashes, job.id);
    chainLedger.addPending(username, creditAmount);
    return job;
  })();

  activeJobs.set(username, jobPromise);
  try {
    return await jobPromise;
  } finally {
    activeJobs.delete(username);
  }
}
