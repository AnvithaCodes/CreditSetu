import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.creditsetu.app',
  appName: 'CreditSetu',
  webDir: 'dist',

  server: {
    androidScheme: 'http',
    hostname: 'localhost',
  },

  plugins: {
    SplashScreen: {
      launchShowDuration: 2000,
      launchAutoHide: true,
      backgroundColor: '#1746D2',
      showSpinner: false,
      androidScaleType: 'CENTER_INSIDE'
    }
  }
};

export default config;