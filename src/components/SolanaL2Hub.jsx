import React, { useEffect, useRef } from 'react';
import { useGame } from '../context/GameContext';

export default function SolanaL2Hub({ onClose }) {
  const { l2ExperimentEnabled, switchGameLayer, user } = useGame();
  const rootRef = useRef(null);
  const switchLayerRef = useRef(switchGameLayer);
  switchLayerRef.current = switchGameLayer;

  useEffect(() => {
    if (!l2ExperimentEnabled || !rootRef.current) return undefined;
    let dispose;
    import('../../server/l2-solana/ui/l2-experiment.js').then(({ mountL2Experiment }) => {
      if (rootRef.current) {
        dispose = mountL2Experiment(
          rootRef.current,
          { VITE_ENABLE_L2_EXPERIMENT: 'true' },
          { token: user?.token, onLayerChange: layer => switchLayerRef.current(layer) }
        );
      }
    }).catch(error => {
      if (rootRef.current) rootRef.current.textContent = `Could not load the L2 hub: ${error.message}`;
    });
    return () => dispose?.();
  }, [l2ExperimentEnabled, user?.token]);

  if (!l2ExperimentEnabled) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-md"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="max-h-[90vh] w-full max-w-5xl overflow-auto rounded-2xl border border-cyan-700/50 bg-[#101722] p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="text-xl font-bold text-cyan-200">Solana L2 Hub</h2>
            <p className="text-xs text-amber-300">
              Experimental explorer, staking, prover, NFT, and bridge views.
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg px-3 py-2 text-slate-300 hover:bg-slate-800">
            Close
          </button>
        </div>
        <div ref={rootRef} />
      </section>
    </div>
  );
}
