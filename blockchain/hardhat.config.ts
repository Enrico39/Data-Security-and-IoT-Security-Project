import hardhatToolboxMochaEthersPlugin from "@nomicfoundation/hardhat-toolbox-mocha-ethers";
import { configVariable, defineConfig } from "hardhat/config";

export default defineConfig({
  plugins: [hardhatToolboxMochaEthersPlugin],
  solidity: {
    profiles: {
      default: {
        version: "0.8.34",
      },
      production: {
        version: "0.8.34",
        settings: {
          optimizer: {
            enabled: true,
            runs: 200,
          },
        },
      },
    },
  },
  networks: {
    hardhatMainnet: {
      type: "edr-simulated",
      chainType: "l1",
    },
    hardhatOp: {
      type: "edr-simulated",
      chainType: "op",
    },
    // Rete Besu permissioned locale (backend/docker-compose.yml, servizio ac-besu).
    // URL e chiavi arrivano da variabili d'ambiente (backend/.env): nessuna
    // chiave è scritta in questo file. Il gas costa zero sulla rete privata.
    besu: {
      type: "http",
      chainType: "l1",
      url: configVariable("BESU_RPC_URL"),
      gasPrice: 0,
      accounts: [configVariable("BESU_ADMIN_PRIVATE_KEY"), configVariable("BESU_PUBLISHER_PRIVATE_KEY")],
    },
  },
});
