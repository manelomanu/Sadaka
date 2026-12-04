// Ajustes compartidos del registro público (prototipo).
export const RELAYS = ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net', 'wss://offchain.pub'];
export const KIND = 30078; // NIP-78: datos de aplicación
export const eventTag = (ev) => `sadaka-event-${ev}`;
// Claves de arranque admitidas además del arranque de fábrica: GrapheneOS (grapheneos.org/install/cli).
export const GRAPHENEOS_BOOT_KEYS_HEX = [
  'd8f879d10419eddc9fcda6280718be763f6bf12299e1f72df3ea8ad8a8eb7f80', // Pixel 10a
  '55a2d44103e56d5ec65496399c417987ba77730e6488fc60ba058d09fc3caee3', // Pixel 10 Pro Fold
  '141d7fc32af7958a416f2661b37cf6f27bfb376fb5ce616aeaa27a82c7a04f74', // Pixel 10 Pro XL
  '4e8ee8f717754052198ca6d2d3aaa232e2461b4293c0d6f297e519cc778de093', // Pixel 10 Pro
  '3f7415ea26f5df5b14ea6d153256071a7a1af9ce7b0970b7311cc463c7ea02c7', // Pixel 10
  '0508de44ee00bfb49ece32c418af1896391abde0f05b64f41bc9a2dfb589445b', // Pixel 9a
  'af4d2c6e62be0fec54f0271b9776ff061dd8392d9f51cf6ab1551d346679e24c', // Pixel 9 Pro Fold
  '55d3c2323db91bb91f20d38d015e85112d038f6b6b5738fe352c1a80dba57023', // Pixel 9 Pro XL
  'f729cab861da1b83fdfab402fc9480758f2ae78ee0b61c1f2137dd1ab7076e86', // Pixel 9 Pro
  '9e6a8f3e0d761a780179f93acd5721ba1ab7c8c537c7761073c0a754b0e932de', // Pixel 9
  '096b8bd6d44527a24ac1564b308839f67e78202185cbff9cfdcb10e63250bc5e', // Pixel 8a
  '896db2d09d84e1d6bb747002b8a114950b946e5825772a9d48ba7eb01d118c1c', // Pixel 8 Pro
  'cd7479653aa88208f9f03034810ef9b7b0af8a9d41e2000e458ac403a2acb233', // Pixel 8
  '508d75dea10c5cbc3e7632260fc0b59f6055a8a49dd84e693b6d8899edbb01e4', // Pixel 7a
  'bc1c0dd95664604382bb888412026422742eb333071ea0b2d19036217d49182f', // Pixel 7 Pro
  '3efe5392be3ac38afb894d13de639e521675e62571a8a9b3ef9fc8c44fd17fa1', // Pixel 7
];
export const BOOT_KEYS_B64 = GRAPHENEOS_BOOT_KEYS_HEX.map((h) => Buffer.from(h, 'hex').toString('base64'));
export const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
