import React from 'react';
import { useGame } from './context/GameContext';
import Navbar from './components/Navbar';
import MapView from './components/MapView';
import PlotDetailsModal from './components/PlotDetailsModal';
import TownHallView from './components/TownHallView';
import BankModal from './components/BankModal';
import AuctionHouseModal from './components/AuctionHouseModal';
import StockBrokerModal from './components/StockBrokerModal';
import BrowserMinerModal from './components/BrowserMinerModal';
import BuyCryptoModal from './components/BuyCryptoModal';
import WalletStatus from './components/WalletStatus';
import BlockchainSyncModal from './components/BlockchainSyncModal';
import BlockExplorerModal from './components/BlockExplorerModal';
import AuthModal from './components/AuthModal';
import AccountModal from './components/AccountModal';
import DeedsModal from './components/DeedsModal';
import PeerageModal from './components/PeerageModal';
import CastlesModal from './components/CastlesModal';
import CoinCollectionModal from './components/CoinCollectionModal';
import ArmyModal from './components/ArmyModal';
import SoldierModal from './components/SoldierModal';
import ResourceManagementModal from './components/ResourceManagementModal';
import AdminModal from './components/AdminModal';
import TransactionToast from './components/TransactionToast';
import DesktopWorkspaceNav from './components/DesktopWorkspaceNav';
import DesktopNodeDashboard from './components/DesktopNodeDashboard';
import DesktopMiningPanel from './components/DesktopMiningPanel';
import DesktopWalletPanel from './components/DesktopWalletPanel';
import DesktopExplorerPanel from './components/DesktopExplorerPanel';
import DiplomacyModal from './components/DiplomacyModal';
import SolanaL2Hub from './components/SolanaL2Hub';

export default function App() {
  const { user, activeModal, setActiveModal, loading } = useGame();
  const hasDesktopNode = typeof window !== 'undefined' && Boolean(window.numistaDesktop);
  const [desktopTab, setDesktopTab] = React.useState('game');
  const [desktopWalletAddress, setDesktopWalletAddress] = React.useState('');
  const [depositRequest, setDepositRequest] = React.useState(null);
  const depositRequestId = React.useRef(0);

  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (user && params.has('onramp')) setActiveModal('buy_crypto');
  }, [user, setActiveModal]);

  React.useEffect(() => {
    if (!hasDesktopNode || desktopTab !== 'game') return undefined;
    const frame = requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    return () => cancelAnimationFrame(frame);
  }, [hasDesktopNode, desktopTab]);

  const openWalletDeposit = address => {
    depositRequestId.current += 1;
    setDepositRequest({ address, id: depositRequestId.current });
    setDesktopTab('wallet');
    setActiveModal(null);
  };

  if (loading) {
    return (
      <div className="h-screen w-screen flex flex-col items-center justify-center bg-[#0b0e14] text-white">
        <div className="w-16 h-16 rounded-2xl bg-gradient-to-tr from-orange-600 to-amber-500 flex items-center justify-center animate-spin shadow-2xl shadow-orange-500/50">
          <div className="w-8 h-8 rounded-lg bg-[#0b0e14]"></div>
        </div>
        <div className="mt-4 font-mono text-sm tracking-widest uppercase font-bold text-orange-400">
          Loading Worldtycoon...
        </div>
        <div className="text-xs text-slate-500 font-mono mt-1">Connecting to Numista Monero RPC Daemon</div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#0b0e14]">
      {hasDesktopNode && <DesktopWorkspaceNav activeTab={desktopTab} onSelect={setDesktopTab} />}
      <TransactionToast />

      <div className={hasDesktopNode && desktopTab !== 'game' ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>
        <Navbar />
        <main className="relative min-h-[480px] flex-1">
          <MapView />
        </main>

        {(!user || activeModal === 'auth') && (
          <AuthModal onLoginSuccess={() => setActiveModal(null)} />
        )}

        {activeModal === 'plot_details' && <PlotDetailsModal />}
        {activeModal === 'town_hall' && <TownHallView />}
        {activeModal === 'bank' && <BankModal />}
        {activeModal === 'auction' && <AuctionHouseModal />}
        {activeModal === 'stock' && <StockBrokerModal />}
        {activeModal === 'miner' && <BrowserMinerModal />}
        {activeModal === 'buy_crypto' && <BuyCryptoModal />}
        {activeModal === 'wallet_details' && <WalletStatus onDepositMinedNum={openWalletDeposit} />}
        {activeModal === 'sync_settings' && <BlockchainSyncModal />}
        {activeModal === 'explorer' && <BlockExplorerModal />}
        {activeModal === 'account' && <AccountModal />}
        {activeModal === 'deeds' && <DeedsModal />}
        {activeModal === 'peerage' && <PeerageModal />}
        {activeModal === 'castles' && <CastlesModal />}
        {activeModal === 'coins' && <CoinCollectionModal />}
        {activeModal === 'army' && <ArmyModal />}
        {activeModal === 'soldiers' && <SoldierModal />}
        {activeModal === 'resources' && <ResourceManagementModal />}
        {activeModal === 'admin' && <AdminModal />}
        {activeModal === 'diplomacy' && <DiplomacyModal />}
        {activeModal === 'l2_hub' && <SolanaL2Hub onClose={() => setActiveModal(null)} />}
      </div>

      {hasDesktopNode && (
        <>
          <div className={desktopTab === 'node' ? 'block flex-1' : 'hidden'}><DesktopNodeDashboard active={desktopTab === 'node'} /></div>
          <div className={desktopTab === 'mining' ? 'block flex-1' : 'hidden'}><DesktopMiningPanel active={desktopTab === 'mining'} walletAddress={desktopWalletAddress} onOpenWallet={() => setDesktopTab('wallet')} /></div>
          <div className={desktopTab === 'wallet' ? 'block flex-1' : 'hidden'}><DesktopWalletPanel active={desktopTab === 'wallet'} onAddressChange={setDesktopWalletAddress} user={user} depositRequest={depositRequest} /></div>
          <div className={desktopTab === 'explorer' ? 'block flex-1' : 'hidden'}><DesktopExplorerPanel active={desktopTab === 'explorer'} /></div>
        </>
      )}
    </div>
  );
}
