import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.exmall.pricechecker',
  appName: '评论区查价',
  webDir: 'dist',
  android: {
    allowMixedContent: false,
    backgroundColor: '#f6f7fb',
  },
  plugins: {
    CapacitorHttp: {
      enabled: false,
    },
    StatusBar: {
      overlaysWebView: false,
      style: 'LIGHT',
      backgroundColor: '#ffffff',
    },
  },
};

export default config;
