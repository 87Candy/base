import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.local.netvaluewatch',
  appName: '净值观察',
  webDir: 'dist',
  bundledWebRuntime: false,
  android: {
    allowMixedContent: false,
    backgroundColor: '#F4F5F7',
  },
  ios: {
    contentInset: 'automatic',
    backgroundColor: '#F4F5F7',
    scheme: 'NetValueWatch',
  },
  plugins: {
    CapacitorHttp: {
      enabled: true,
    },
  },
};

export default config;
