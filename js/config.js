// Free public endpoints by default. To use Helius, add its URLs first in each list
// (lock the key to this site's domain in the Helius dashboard: anyone can read it here).
export const CONFIG = {
  rpcWs: ['wss://solana-rpc.publicnode.com'],
  rpcHttp: ['https://solana-rpc.publicnode.com'],
  pollMs: 2500,
  maxTxVersion: 1,
  txConcurrency: 3,
  maxQueue: 40,
  ticker: 'BAGTOWN',
};
