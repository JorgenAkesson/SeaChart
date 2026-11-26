import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.seachart.app',
  appName: 'SeaChart',
  webDir: 'dist',
  plugins: {
    // Routes fetch() through native HTTP so chart downloads aren't blocked by CORS.
    CapacitorHttp: { enabled: true },
  },
  android: {
    allowMixedContent: true,
  },
};

export default config;
